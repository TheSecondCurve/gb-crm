import { z } from "zod";

// K46 LLM 打标配置（ai_config 单行表，OpenAI 兼容接口）。
// GET 响应：apiKey 永不全量返回，只回 apiKeySet + 掩码 apiKeyMasked。
// PATCH：单行、单管理员，有意不做 OCC（偏离 K24 内核，见 modules/system 注释）。

export const aiConfigGetSchema = z.object({
  provider: z.string().nullable(),
  baseUrl: z.string().nullable(),
  model: z.string().nullable(),
  apiKeySet: z.boolean(),
  apiKeyMasked: z.string().nullable(),
});
export type AiConfigGet = z.infer<typeof aiConfigGetSchema>;

export const aiConfigPatchSchema = z.object({
  provider: z.string().trim().max(100).nullable().optional(),
  baseUrl: z.string().trim().max(500).nullable().optional(),
  model: z.string().trim().max(100).nullable().optional(),
  /** 传非空串才更新 key；空串/缺席保留旧值（placeholder 语义） */
  apiKey: z.string().trim().min(1).max(500).optional(),
});
export type AiConfigPatch = z.infer<typeof aiConfigPatchSchema>;

// ── 角色→页面权限（配置层：前端功能级权限；安全层仍为 can()）──
// 存储为 system_configs code='pageAccess'（value = { operator: string[], assistant: string[], intern: string[] }）。
// admin 固定全量，不参与配置（防锁死管理页）。配置只能在各角色 can() 允许集内收缩。

// ── S3 兼容对象存储凭证（远程备份 K53 code='s3'；资料存储 K57 code='materialsS3'）──
// GET 掩码同 LLM 配置：secretAccessKey 永不全量返回。
// PATCH：secretAccessKey 空/缺席保留旧值（placeholder 语义）；enabled=true 时四要素必须齐
// （endpoint/bucket/accessKeyId/secretAccessKey，服务端完整性校验 422）。

const httpUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\/\S+$/.test(v), { message: "Endpoint 必须是 http(s) 地址" });

/** 桶名字符集放宽到主流兼容实现（MinIO/OSS/COS/R2），仅挡空格与路径分隔符 */
const bucketNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Bucket 名只能包含字母、数字、点、下划线、连字符");

const s3CredentialsGetShape = {
  enabled: z.boolean(),
  endpoint: z.string().nullable(),
  region: z.string().nullable(),
  bucket: z.string().nullable(),
  /** 归一化后的对象 key 前缀："" 或 "xxx/"（无开头斜杠） */
  prefix: z.string().nullable(),
  accessKeyId: z.string().nullable(),
  secretKeySet: z.boolean(),
  secretKeyMasked: z.string().nullable(),
};

const s3CredentialsPatchShape = {
  enabled: z.boolean().optional(),
  endpoint: httpUrlSchema.nullable().optional(),
  region: z.string().trim().max(100).nullable().optional(),
  bucket: bucketNameSchema.nullable().optional(),
  /** 服务端归一化为 "" 或 "xxx/"（去首尾/重复斜杠） */
  prefix: z.string().trim().max(400).nullable().optional(),
  accessKeyId: z.string().trim().max(200).nullable().optional(),
  /** 传非空串才更新；空串/缺席保留旧值（placeholder 语义，同 LLM apiKey） */
  secretAccessKey: z.string().trim().min(1).max(500).optional(),
};

/** 资料存储（K57，system_configs code='materialsS3'）：无 keep */
export const materialsS3ConfigGetSchema = z.object(s3CredentialsGetShape);
export type MaterialsS3ConfigGet = z.infer<typeof materialsS3ConfigGetSchema>;

export const materialsS3ConfigPatchSchema = z.object(s3CredentialsPatchShape);
export type MaterialsS3ConfigPatch = z.infer<typeof materialsS3ConfigPatchSchema>;

/** 工作台分发（K61，system_configs code='workbenchS3'）：无 keep（版本保留数是代码常量） */
export const workbenchS3ConfigGetSchema = z.object(s3CredentialsGetShape);
export type WorkbenchS3ConfigGet = z.infer<typeof workbenchS3ConfigGetSchema>;

export const workbenchS3ConfigPatchSchema = z.object(s3CredentialsPatchShape);
export type WorkbenchS3ConfigPatch = z.infer<typeof workbenchS3ConfigPatchSchema>;

/** 远程备份（K53，code='s3'）：在凭证之上多 keep */
export const s3ConfigGetSchema = z.object({
  ...s3CredentialsGetShape,
  /** 远端滚动保留份数（1~30，默认 7） */
  keep: z.number().int().min(1).max(30),
});
export type S3ConfigGet = z.infer<typeof s3ConfigGetSchema>;

export const s3ConfigPatchSchema = z.object({
  ...s3CredentialsPatchShape,
  /** 远端滚动保留份数（1~30）；缺席保留旧值，未配置时默认 7 */
  keep: z.number().int().min(1).max(30).optional(),
});
export type S3ConfigPatch = z.infer<typeof s3ConfigPatchSchema>;

export const s3TestResultSchema = z.object({
  ok: z.literal(true),
  /** 实际探测写入又删除的对象 key */
  probeKey: z.string(),
});
export type S3TestResult = z.infer<typeof s3TestResultSchema>;

const pageAccessKeySchema = z.string().min(1).max(64);

export const pageAccessPatchSchema = z.object({
  roles: z.object({
    // H5：至少保留一个页面，防止把角色配成空集导致该角色登录后无处可去
    operator: z.array(pageAccessKeySchema).min(1).optional(),
    assistant: z.array(pageAccessKeySchema).min(1).optional(),
    // K69：实习生也参与配置（默认资料专区/素材库/客户标签词表，admin 可在此收缩）
    intern: z.array(pageAccessKeySchema).min(1).optional(),
  }),
});
export type PageAccessPatch = z.infer<typeof pageAccessPatchSchema>;

const rolePageStateSchema = z.object({
  /** can() 硬下限允许的菜单页 */
  allowed: z.array(pageAccessKeySchema),
  /** 配置后实际生效的菜单页（⊆ allowed） */
  enabled: z.array(pageAccessKeySchema),
});

export const pageAccessGetSchema = z.object({
  roles: z.object({
    operator: rolePageStateSchema,
    assistant: rolePageStateSchema,
    intern: rolePageStateSchema,
  }),
});
export type PageAccessGet = z.infer<typeof pageAccessGetSchema>;

// ── 文案工作台 system prompt（K60+；system_configs code='copywritingPrompts'）──
// GET 返回生效值：已配置用配置，未配置/空串回退内置默认（女商红线版，见 api prompts.ts）。
// PATCH：键存在才生效；传 null/空串恢复该项为内置默认；有意不做 OCC（同 ai-config 单管理员）。

export const COPYWRITING_PROMPT_MAX = 4000;

export const copywritingPromptsGetSchema = z.object({
  generateSystemPrompt: z.string(),
  auditSystemPrompt: z.string(),
  reviewSystemPrompt: z.string(),
  /** 是否有自定义项（false = 全部走内置默认） */
  customized: z.boolean(),
  updatedAt: z.number().nullable(),
  updatedBy: z.number().nullable(),
});
export type CopywritingPromptsGet = z.infer<typeof copywritingPromptsGetSchema>;

export const copywritingPromptsPatchSchema = z.object({
  /** 传非空串设置；null/纯空白恢复内置默认；缺席不动（service 侧把空串归一为 null） */
  generateSystemPrompt: z.string().trim().max(COPYWRITING_PROMPT_MAX).nullable().optional(),
  auditSystemPrompt: z.string().trim().max(COPYWRITING_PROMPT_MAX).nullable().optional(),
  reviewSystemPrompt: z.string().trim().max(COPYWRITING_PROMPT_MAX).nullable().optional(),
});
export type CopywritingPromptsPatch = z.infer<typeof copywritingPromptsPatchSchema>;

// ── 文案专用 LLM（K60++；system_configs code='copywritingLlm'）──
// 生成/逆向检查/审计优先走这里；未配置或不完整（baseUrl/model/apiKey 缺一）→ 回退系统级 code='llm'。
// GET 掩码同 ai-config；PATCH 空串/缺席保留旧值，apiKey 传 null 显式清除（撤掉专用配置）。

export const copywritingLlmGetSchema = z.object({
  provider: z.string().nullable(),
  baseUrl: z.string().nullable(),
  model: z.string().nullable(),
  apiKeySet: z.boolean(),
  apiKeyMasked: z.string().nullable(),
  /** 专用配置是否完整可用（true → 文案三端点走这里；false → 回退系统 LLM） */
  dedicatedReady: z.boolean(),
  updatedAt: z.number().nullable(),
  updatedBy: z.number().nullable(),
});
export type CopywritingLlmGet = z.infer<typeof copywritingLlmGetSchema>;

export const copywritingLlmPatchSchema = z.object({
  provider: z.string().trim().max(100).nullable().optional(),
  baseUrl: z.string().trim().max(500).nullable().optional(),
  model: z.string().trim().max(100).nullable().optional(),
  /** 传非空串才更新 key；空串/缺席保留旧值；传 null 显式清除（区别于 ai-config：专用配置需要可撤） */
  apiKey: z.string().trim().min(1).max(500).nullable().optional(),
});
export type CopywritingLlmPatch = z.infer<typeof copywritingLlmPatchSchema>;

// ── 素材识别 LLM（K63；system_configs code='assetsLlm'）──
// 需 vision 能力：素材图片 AI 识别（描述/标签/归档建议）优先走这里；
// 未配置或不完整 → 回退系统级 code='llm'（此时要求该模型支持图片输入）。
// GET/PATCH 语义与 copywritingLlm 完全同构。

export const assetsLlmGetSchema = copywritingLlmGetSchema;
export type AssetsLlmGet = CopywritingLlmGet;

export const assetsLlmPatchSchema = copywritingLlmPatchSchema;
export type AssetsLlmPatch = CopywritingLlmPatch;
