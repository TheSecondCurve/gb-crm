// system 配置业务规则（K46/K50/K53，存储为 system_configs code='llm'/'pageAccess'/'s3'）：
// - GET 只回掩码：secret 永不全量返回（LLM apiKey / S3 secretAccessKey）；
// - PATCH：单配置、单管理员，有意不做 OCC（偏离 K24 内核：无并发写场景，做了反而要
//   每次先 GET 拿 updatedAt，纯负担）；secret 空/缺席保留旧值（placeholder 语义）。
import type {
  AiConfigGet,
  AiConfigPatch,
  AssetsLlmGet,
  AssetsLlmPatch,
  CommissionDefaultGet,
  CommissionDefaultPatch,
  CopywritingLlmGet,
  CopywritingLlmPatch,
  CopywritingPromptsGet,
  CopywritingPromptsPatch,
  MaterialsS3ConfigGet,
  MaterialsS3ConfigPatch,
  S3ConfigGet,
  S3ConfigPatch,
  S3TestResult,
  WorkbenchS3ConfigGet,
  WorkbenchS3ConfigPatch,
} from "@gb-crm/shared";
import {
  canAllowedPageKeys,
  computeEffectivePages,
  PAGE_ACCESS_ROLES,
  type PageAccessConfig,
  type PageAccessGet,
  type PageAccessPatch,
  type PageKey,
  type SystemRole,
} from "@gb-crm/shared";

import { s3Probe, S3Error, type S3ClientConfig } from "../../lib/s3.js";
import { chatJson, LlmError } from "../../lib/llm.js";
import { ApiError, llmError, s3Error, unprocessable } from "../../plugins/error-handler.js";
import type { Db } from "../../db/client.js";
import { findLiveUserIds } from "../deal-commissions/repo.js";
import {
  DEFAULT_AUDIT_SYSTEM_PROMPT,
  DEFAULT_GENERATE_SYSTEM_PROMPT,
  DEFAULT_REVIEW_SYSTEM_PROMPT,
} from "../copywriting/prompts.js";
import {
  getAiConfig,
  getAssetsLlmConfig,
  getCommissionDefault,
  getCopywritingLlmConfig,
  getCopywritingPromptsConfig,
  getMaterialsS3Config,
  getPageAccessConfig,
  getS3Config,
  getWorkbenchS3Config,
  isLlmConfigReady,
  isS3RemoteReady,
  upsertAiConfig,
  upsertAssetsLlmConfig,
  upsertCommissionDefault,
  upsertCopywritingLlmConfig,
  upsertCopywritingPromptsConfig,
  upsertMaterialsS3Config,
  upsertPageAccessConfig,
  upsertS3Config,
  upsertWorkbenchS3Config,
  type S3CredentialsValue,
} from "./repo.js";

/** 参与页面权限配置的角色（shared 单一来源；K69 起含 intern）。admin 固定全量，不在此列 */
const CONFIGURABLE_ROLES = PAGE_ACCESS_ROLES;

/** 掩码规则通用（LLM apiKey / S3 secretAccessKey）：≤8 位全遮，否则首 4…末 4 */
export function maskSecret(key: string | null): string | null {
  if (!key) return null;
  if (key.length <= 8) return "••••••••";
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

export function getAiConfigResult(db: Db): AiConfigGet {
  const row = getAiConfig(db);
  const apiKey = row?.apiKey ?? null;
  return {
    provider: row?.provider ?? null,
    baseUrl: row?.baseUrl ?? null,
    model: row?.model ?? null,
    apiKeySet: apiKey !== null && apiKey !== "",
    apiKeyMasked: maskSecret(apiKey),
  };
}

export function patchAiConfig(
  db: Db,
  patch: AiConfigPatch,
  ctx: { now: number; userId: number },
): AiConfigGet {
  const current = getAiConfig(db);
  upsertAiConfig(db, {
    provider: patch.provider !== undefined ? patch.provider : (current?.provider ?? null),
    baseUrl: patch.baseUrl !== undefined ? patch.baseUrl : (current?.baseUrl ?? null),
    model: patch.model !== undefined ? patch.model : (current?.model ?? null),
    // 空/缺席保留旧值
    apiKey: patch.apiKey !== undefined ? patch.apiKey : (current?.apiKey ?? null),
    updatedAt: ctx.now,
    updatedBy: ctx.userId,
  });
  return getAiConfigResult(db);
}

// ---- 角色→页面权限（配置层；only admin 经 requireCan("system") 访问）----
// 配置只能在 can() 允许集内收缩；超发（如给 assistant 配 users）在 PATCH 时 422 拒绝。
// admin 固定全量、不参与配置（防锁死管理页）。

function assertAllowedPageKeys(role: SystemRole, keys: string[]): PageKey[] {
  const allowed = new Set(canAllowedPageKeys(role));
  for (const k of keys) {
    if (!allowed.has(k as PageKey)) {
      throw new ApiError(422, "VALIDATION", `角色 ${role} 无权访问页面 ${k}`);
    }
  }
  return keys as PageKey[];
}

/** 单角色的「硬下限允许 / 配置后生效」页面集 */
function pageStateOf(role: SystemRole, config: PageAccessConfig | undefined) {
  return {
    allowed: canAllowedPageKeys(role),
    enabled: computeEffectivePages(role, config),
  };
}

// 角色键显式列出（不用循环 + 断言）：漏一个由 PageAccessGet 的类型在编译期报出，与 shared 的 schema 对齐
export function getPageAccessMatrix(db: Db): PageAccessGet {
  const config = getPageAccessConfig(db);
  return {
    roles: {
      operator: pageStateOf("operator", config),
      assistant: pageStateOf("assistant", config),
      intern: pageStateOf("intern", config),
    },
  };
}

export function patchPageAccess(
  db: Db,
  patch: PageAccessPatch,
  ctx: { now: number; userId: number },
): PageAccessGet {
  const next: PageAccessConfig = { ...getPageAccessConfig(db) };
  for (const role of CONFIGURABLE_ROLES) {
    const arr = patch.roles[role];
    if (arr !== undefined) {
      next[role] = assertAllowedPageKeys(role, arr);
    }
  }
  upsertPageAccessConfig(db, next, ctx.now, ctx.userId);
  return getPageAccessMatrix(db);
}

// ---- S3 兼容对象存储（code='s3'，K53；仅 admin 经 requireCan("system") 访问）----
// enabled=true 时四要素必须齐备（endpoint/bucket/accessKeyId/secretAccessKey），
// 防止存出「启用但残缺」的配置导致每日备份静默不上传。

/** prefix 归一化：去开头/结尾/重复斜杠；空 → "" */
export function normalizeS3Prefix(prefix: string | null): string | null {
  if (prefix === null) return null;
  const trimmed = prefix
    .split("/")
    .filter((seg) => seg !== "")
    .join("/");
  return trimmed === "" ? "" : `${trimmed}/`;
}

function s3ConfigToClientConfig(cfg: S3CredentialsValue): S3ClientConfig {
  // 调用方先用 isS3RemoteReady 断言过四要素
  return {
    endpoint: cfg.endpoint!,
    region: cfg.region,
    bucket: cfg.bucket!,
    accessKeyId: cfg.accessKeyId!,
    secretAccessKey: cfg.secretAccessKey!,
  };
}

function credentialsToGet(cfg: S3CredentialsValue | undefined): MaterialsS3ConfigGet {
  const secret = cfg?.secretAccessKey ?? null;
  return {
    enabled: cfg?.enabled ?? false,
    endpoint: cfg?.endpoint ?? null,
    region: cfg?.region ?? null,
    bucket: cfg?.bucket ?? null,
    prefix: cfg?.prefix ?? null,
    accessKeyId: cfg?.accessKeyId ?? null,
    secretKeySet: secret !== null,
    secretKeyMasked: maskSecret(secret),
  };
}

export function getS3ConfigResult(db: Db): S3ConfigGet {
  const cfg = getS3Config(db);
  return { ...credentialsToGet(cfg), keep: cfg?.keep ?? 7 };
}

export function getMaterialsS3ConfigResult(db: Db): MaterialsS3ConfigGet {
  return credentialsToGet(getMaterialsS3Config(db));
}

export function patchS3Config(
  db: Db,
  patch: S3ConfigPatch,
  ctx: { now: number; userId: number },
): S3ConfigGet {
  const current = getS3Config(db);
  const next = {
    enabled: patch.enabled !== undefined ? patch.enabled : (current?.enabled ?? false),
    endpoint: patch.endpoint !== undefined ? patch.endpoint : (current?.endpoint ?? null),
    region: patch.region !== undefined ? patch.region : (current?.region ?? null),
    bucket: patch.bucket !== undefined ? patch.bucket : (current?.bucket ?? null),
    prefix:
      patch.prefix !== undefined
        ? normalizeS3Prefix(patch.prefix)
        : normalizeS3Prefix(current?.prefix ?? null),
    accessKeyId:
      patch.accessKeyId !== undefined ? patch.accessKeyId : (current?.accessKeyId ?? null),
    // 空/缺席保留旧值
    secretAccessKey:
      patch.secretAccessKey !== undefined
        ? patch.secretAccessKey
        : (current?.secretAccessKey ?? null),
    keep: patch.keep !== undefined ? patch.keep : (current?.keep ?? 7),
    updatedAt: ctx.now,
    updatedBy: ctx.userId,
  };
  if (next.enabled && !isS3RemoteReady(next)) {
    throw unprocessable("启用远程备份需先完整填写 Endpoint / Bucket / AccessKeyId / SecretAccessKey");
  }
  upsertS3Config(db, next);
  return getS3ConfigResult(db);
}

export function patchMaterialsS3Config(
  db: Db,
  patch: MaterialsS3ConfigPatch,
  ctx: { now: number; userId: number },
): MaterialsS3ConfigGet {
  const current = getMaterialsS3Config(db);
  const next: S3CredentialsValue & { updatedAt: number; updatedBy: number } = {
    enabled: patch.enabled !== undefined ? patch.enabled : (current?.enabled ?? false),
    endpoint: patch.endpoint !== undefined ? patch.endpoint : (current?.endpoint ?? null),
    region: patch.region !== undefined ? patch.region : (current?.region ?? null),
    bucket: patch.bucket !== undefined ? patch.bucket : (current?.bucket ?? null),
    prefix:
      patch.prefix !== undefined
        ? normalizeS3Prefix(patch.prefix)
        : normalizeS3Prefix(current?.prefix ?? null),
    accessKeyId:
      patch.accessKeyId !== undefined ? patch.accessKeyId : (current?.accessKeyId ?? null),
    secretAccessKey:
      patch.secretAccessKey !== undefined
        ? patch.secretAccessKey
        : (current?.secretAccessKey ?? null),
    updatedAt: ctx.now,
    updatedBy: ctx.userId,
  };
  if (next.enabled && !isS3RemoteReady(next)) {
    throw unprocessable("启用资料存储需先完整填写 Endpoint / Bucket / AccessKeyId / SecretAccessKey");
  }
  upsertMaterialsS3Config(db, next);
  return getMaterialsS3ConfigResult(db);
}

export function getWorkbenchS3ConfigResult(db: Db): WorkbenchS3ConfigGet {
  return credentialsToGet(getWorkbenchS3Config(db));
}

export function patchWorkbenchS3Config(
  db: Db,
  patch: WorkbenchS3ConfigPatch,
  ctx: { now: number; userId: number },
): WorkbenchS3ConfigGet {
  const current = getWorkbenchS3Config(db);
  const next: S3CredentialsValue & { updatedAt: number; updatedBy: number } = {
    enabled: patch.enabled !== undefined ? patch.enabled : (current?.enabled ?? false),
    endpoint: patch.endpoint !== undefined ? patch.endpoint : (current?.endpoint ?? null),
    region: patch.region !== undefined ? patch.region : (current?.region ?? null),
    bucket: patch.bucket !== undefined ? patch.bucket : (current?.bucket ?? null),
    prefix:
      patch.prefix !== undefined
        ? normalizeS3Prefix(patch.prefix)
        : normalizeS3Prefix(current?.prefix ?? null),
    accessKeyId:
      patch.accessKeyId !== undefined ? patch.accessKeyId : (current?.accessKeyId ?? null),
    secretAccessKey:
      patch.secretAccessKey !== undefined
        ? patch.secretAccessKey
        : (current?.secretAccessKey ?? null),
    updatedAt: ctx.now,
    updatedBy: ctx.userId,
  };
  if (next.enabled && !isS3RemoteReady(next)) {
    throw unprocessable("启用工作台分发需先完整填写 Endpoint / Bucket / AccessKeyId / SecretAccessKey");
  }
  upsertWorkbenchS3Config(db, next);
  return getWorkbenchS3ConfigResult(db);
}

async function probeS3Config(
  cfg: S3CredentialsValue | undefined,
  opts: { fetchFn?: typeof fetch },
): Promise<S3TestResult> {
  if (!cfg || !isS3RemoteReady(cfg)) {
    throw unprocessable("请先保存完整的对象存储配置");
  }
  try {
    const probeKey = await s3Probe(s3ConfigToClientConfig(cfg), cfg.prefix ?? "", {
      fetchFn: opts.fetchFn,
    });
    return { ok: true, probeKey };
  } catch (err) {
    if (err instanceof S3Error) throw s3Error(err.message);
    throw err;
  }
}

/** 连通性测试：写探针对象再删除；配置未保存/不完整 → 422，上游失败 → 502 S3_ERROR */
export async function testS3Connection(
  db: Db,
  opts: { fetchFn?: typeof fetch } = {},
): Promise<S3TestResult> {
  return probeS3Config(getS3Config(db), opts);
}

export async function testMaterialsS3Connection(
  db: Db,
  opts: { fetchFn?: typeof fetch } = {},
): Promise<S3TestResult> {
  return probeS3Config(getMaterialsS3Config(db), opts);
}

export async function testWorkbenchS3Connection(
  db: Db,
  opts: { fetchFn?: typeof fetch } = {},
): Promise<S3TestResult> {
  return probeS3Config(getWorkbenchS3Config(db), opts);
}

/** 供 /auth/me 计算当前角色实际可见的菜单页（含安全边界交集） */
export function getEffectivePages(db: Db, role: SystemRole | null): PageKey[] {
  return computeEffectivePages(role, getPageAccessConfig(db));
}

// ---- K56 成交分红全局默认方案（仅 admin 经 requireCan("system") 访问）----
// 未配置的成交动态套用该方案；Σ percentage ≤ 1；source=user 的 userId 必须为 live 用户。

export function getCommissionDefaultResult(db: Db): CommissionDefaultGet {
  return getCommissionDefault(db);
}

export function patchCommissionDefault(
  db: Db,
  patch: CommissionDefaultPatch,
  ctx: { now: number; userId: number },
): CommissionDefaultGet {
  validateCommissionDefault(db, patch);
  upsertCommissionDefault(db, patch, ctx.now, ctx.userId);
  return getCommissionDefaultResult(db);
}

function validateCommissionDefault(
  db: Db,
  scheme: CommissionDefaultPatch,
): void {
  let sum = 0;
  const userIds: number[] = [];
  for (const rule of scheme.rules) {
    sum += rule.percentage;
    if (rule.userId !== undefined) userIds.push(rule.userId);
  }
  if (sum > 1) {
    throw unprocessable("默认分成比例总和不能超过 100%", [
      { path: "rules", message: `Σpercentage = ${Math.round(sum * 10000) / 10000} > 1` },
    ]);
  }
  const live = findLiveUserIds(db, [...new Set(userIds)]);
  const missing = [...new Set(userIds)].filter((id) => !live.has(id));
  if (missing.length > 0) {
    throw unprocessable("分成人不存在或已删除", [
      { path: "rules", message: `无效 user_id: ${missing.join(",")}` },
    ]);
  }
}

// ---- 文案工作台 system prompt（code='copywritingPrompts'，K60+；仅 admin 经 requireCan("system")）----
// GET 返回生效值：配置缺失/字段为空串 → 回退内置默认（女商红线版，prompts.ts 为最后真相）；
// PATCH：键存在才生效，null/空串恢复该项默认，另一项保留；同 ai-config 单管理员不做 OCC。

export function getCopywritingPromptsResult(db: Db): CopywritingPromptsGet {
  const row = getCopywritingPromptsConfig(db);
  return {
    generateSystemPrompt: row?.generateSystemPrompt ?? DEFAULT_GENERATE_SYSTEM_PROMPT,
    auditSystemPrompt: row?.auditSystemPrompt ?? DEFAULT_AUDIT_SYSTEM_PROMPT,
    reviewSystemPrompt: row?.reviewSystemPrompt ?? DEFAULT_REVIEW_SYSTEM_PROMPT,
    customized:
      row !== undefined &&
      (row.generateSystemPrompt !== null || row.auditSystemPrompt !== null || row.reviewSystemPrompt !== null),
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

export function patchCopywritingPrompts(
  db: Db,
  patch: CopywritingPromptsPatch,
  ctx: { now: number; userId: number },
): CopywritingPromptsGet {
  const current = getCopywritingPromptsConfig(db);
  const next = {
    generateSystemPrompt:
      patch.generateSystemPrompt !== undefined
        ? patch.generateSystemPrompt || null // 空串（Zod 已 trim）→ 恢复默认
        : (current?.generateSystemPrompt ?? null),
    auditSystemPrompt:
      patch.auditSystemPrompt !== undefined
        ? patch.auditSystemPrompt || null
        : (current?.auditSystemPrompt ?? null),
    reviewSystemPrompt:
      patch.reviewSystemPrompt !== undefined
        ? patch.reviewSystemPrompt || null
        : (current?.reviewSystemPrompt ?? null),
    updatedAt: ctx.now,
    updatedBy: ctx.userId,
  };
  upsertCopywritingPromptsConfig(db, next);
  return getCopywritingPromptsResult(db);
}

// ---- 文案专用 LLM（code='copywritingLlm'，K60++；仅 admin 经 requireCan("system")）----
// 生成/逆向检查/审计优先走专用配置；未配置或不完整 → 回退系统级 code='llm'（调用方口径见 copywriting service）。
// PATCH：apiKey 空串/缺席保留旧值（placeholder 语义），传 null 显式清除；其余字段 nullable，传 null 清空。
// test：可用请求体现值覆盖在已保存配置上探测（未保存的表单值也能测），不完整 → 422，上游失败 → 502 LLM_ERROR。

export function getCopywritingLlmResult(db: Db): CopywritingLlmGet {
  const row = getCopywritingLlmConfig(db);
  const apiKey = row?.apiKey ?? null;
  return {
    provider: row?.provider ?? null,
    baseUrl: row?.baseUrl ?? null,
    model: row?.model ?? null,
    apiKeySet: apiKey !== null && apiKey !== "",
    apiKeyMasked: maskSecret(apiKey),
    dedicatedReady: isLlmConfigReady(row),
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

export function patchCopywritingLlm(
  db: Db,
  patch: CopywritingLlmPatch,
  ctx: { now: number; userId: number },
): CopywritingLlmGet {
  const current = getCopywritingLlmConfig(db);
  upsertCopywritingLlmConfig(db, {
    provider: patch.provider !== undefined ? patch.provider : (current?.provider ?? null),
    baseUrl: patch.baseUrl !== undefined ? patch.baseUrl : (current?.baseUrl ?? null),
    model: patch.model !== undefined ? patch.model : (current?.model ?? null),
    // 非空串更新；缺席保留旧值；null 显式清除（撤掉专用配置）
    apiKey: patch.apiKey !== undefined ? patch.apiKey : (current?.apiKey ?? null),
    updatedAt: ctx.now,
    updatedBy: ctx.userId,
  });
  return getCopywritingLlmResult(db);
}

// ---- 素材识别 LLM（code='assetsLlm'，K63；仅 admin；语义与 copywritingLlm 同构）----
// 素材图片 AI 识别优先走专用配置（需 vision 能力）；未配置或不完整 → 回退系统级 code='llm'。

export function getAssetsLlmResult(db: Db): AssetsLlmGet {
  const row = getAssetsLlmConfig(db);
  const apiKey = row?.apiKey ?? null;
  return {
    provider: row?.provider ?? null,
    baseUrl: row?.baseUrl ?? null,
    model: row?.model ?? null,
    apiKeySet: apiKey !== null && apiKey !== "",
    apiKeyMasked: maskSecret(apiKey),
    dedicatedReady: isLlmConfigReady(row),
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

export function patchAssetsLlm(
  db: Db,
  patch: AssetsLlmPatch,
  ctx: { now: number; userId: number },
): AssetsLlmGet {
  const current = getAssetsLlmConfig(db);
  upsertAssetsLlmConfig(db, {
    provider: patch.provider !== undefined ? patch.provider : (current?.provider ?? null),
    baseUrl: patch.baseUrl !== undefined ? patch.baseUrl : (current?.baseUrl ?? null),
    model: patch.model !== undefined ? patch.model : (current?.model ?? null),
    // 非空串更新；缺席保留旧值；null 显式清除（撤掉专用配置，回退系统 LLM）
    apiKey: patch.apiKey !== undefined ? patch.apiKey : (current?.apiKey ?? null),
    updatedAt: ctx.now,
    updatedBy: ctx.userId,
  });
  return getAssetsLlmResult(db);
}

/** 连通性测试：body 体现值覆盖在已保存配置之上；不完整 → 422；探测失败 → 502 */
export async function testAssetsLlmConnection(
  db: Db,
  override: AssetsLlmPatch = {},
  opts: { fetchFn?: typeof fetch } = {},
): Promise<{ ok: true }> {
  const current = getAssetsLlmConfig(db);
  const candidate = {
    provider: override.provider !== undefined ? override.provider : (current?.provider ?? null),
    baseUrl: override.baseUrl !== undefined ? override.baseUrl : (current?.baseUrl ?? null),
    model: override.model !== undefined ? override.model : (current?.model ?? null),
    apiKey: override.apiKey !== undefined ? override.apiKey : (current?.apiKey ?? null),
  };
  if (!isLlmConfigReady(candidate)) {
    throw unprocessable("请先完整填写素材识别 LLM 配置（Base URL / 模型 / API Key）");
  }
  try {
    await chatJson({
      settings: candidate,
      fetchFn: opts.fetchFn,
      temperature: 0,
      messages: [
        { role: "system", content: "你是连通性测试端点，只输出 {\"ok\":true} 形状的 JSON，不要输出任何其他内容。" },
        { role: "user", content: "ping" },
      ],
    });
    return { ok: true };
  } catch (err) {
    if (err instanceof LlmError) throw llmError(err.message);
    throw err;
  }
}

/** 连通性测试：body 体现值覆盖在已保存配置之上，合并后三要素不齐 → 422；发最小 chat 探测，失败 → 502 */
export async function testCopywritingLlmConnection(
  db: Db,
  override: CopywritingLlmPatch = {},
  opts: { fetchFn?: typeof fetch } = {},
): Promise<{ ok: true }> {
  const current = getCopywritingLlmConfig(db);
  const candidate = {
    provider: override.provider !== undefined ? override.provider : (current?.provider ?? null),
    baseUrl: override.baseUrl !== undefined ? override.baseUrl : (current?.baseUrl ?? null),
    model: override.model !== undefined ? override.model : (current?.model ?? null),
    apiKey: override.apiKey !== undefined ? override.apiKey : (current?.apiKey ?? null),
  };
  if (!isLlmConfigReady(candidate)) {
    throw unprocessable("请先完整填写文案专用 LLM 配置（Base URL / 模型 / API Key）");
  }
  try {
    await chatJson({
      settings: candidate,
      fetchFn: opts.fetchFn,
      temperature: 0,
      messages: [
        { role: "system", content: "你是连通性测试端点，只输出 {\"ok\":true} 形状的 JSON，不要输出任何其他内容。" },
        { role: "user", content: "ping" },
      ],
    });
    return { ok: true };
  } catch (err) {
    if (err instanceof LlmError) throw llmError(err.message);
    throw err;
  }
}
