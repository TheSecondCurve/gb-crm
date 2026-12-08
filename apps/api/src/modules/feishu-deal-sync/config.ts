// K72 飞书成交同步配置（system_configs code='feishuDealSync'）编解码 + 就绪校验。
// value = { enabled, baseUrl, appId, appSecret, appToken, tableId, productMap,
//           externalProductId, assistantChannelMap, watermark: { lastModifiedMs } }：
// - appId/appSecret：飞书自建应用凭证（只需 bitable 只读权限，且应用被加为该 Base 协作者）；
// - appToken/tableId：「成交登记总表」坐标；
// - productMap：飞书「购买产品」自由文本 → CRM products.id。键支持 `产品写法|付款平台` 复合
//   形式（先查复合键再退纯产品键，如「365连麦|微店」→ 365连麦(微店)）；
// - externalProductId：productMap 两级都未命中的报单统一落到该「外部分销产品」行，
//   具体是什么产品由合成备注里的「购买产品：原文」标记；未配置且未命中 → 挂起；
// - assistantChannelMap：「成交小助手」昵称 → channels.id（渠道号）。归属人 = 渠道的
//   channel_owners（恰好 1 人才用，0/多人留空），同时该渠道挂为客户来源渠道；
// - assistantUserMap：「成交小助手」昵称 → users.id（直配团队用户，报单里有时写人名
//   有时写渠道号——两种昵称各自映射，都能归到正确的人；直配不挂来源渠道）；
// - watermark：记录 last_modified_time 水位（每轮结束回写本行）。
// 配置无管理 UI（对齐 K64）：admin 经 agent SQL 一次性写入；appSecret 与 LLM apiKey
// 同级（库文件 chmod 600 + 内网），任何 API 响应不回读本行。
import type { Db } from "../../db/client.js";
import { unprocessable } from "../../plugins/error-handler.js";
import { getConfigRow, upsertConfigRow } from "../system/repo.js";

export const FEISHU_DEAL_SYNC_CONFIG_CODE = "feishuDealSync";

export interface FeishuDealSyncWatermark {
  /** 记录最后更新时间水位（epoch 毫秒；小于等于它的记录被跳过） */
  lastModifiedMs: number;
}

export interface FeishuDealSyncConfigValue {
  enabled: boolean;
  baseUrl: string | null;
  appId: string | null;
  appSecret: string | null;
  appToken: string | null;
  tableId: string | null;
  productMap: Record<string, number>;
  externalProductId: number | null;
  assistantChannelMap: Record<string, number>;
  assistantUserMap: Record<string, number>;
  watermark: FeishuDealSyncWatermark;
}

/** 已校验齐备的同步配置（assertFeishuDealSyncReady 返回类型） */
export interface ReadyFeishuDealSyncConfig extends FeishuDealSyncConfigValue {
  baseUrl: string;
  appId: string;
  appSecret: string;
  appToken: string;
  tableId: string;
}

export const ZERO_WATERMARK: FeishuDealSyncWatermark = { lastModifiedMs: 0 };

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function intOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

function intMap(v: unknown): Record<string, number> {
  if (typeof v !== "object" || v === null) return {};
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(v as Record<string, unknown>)) {
    const trimmed = key.trim();
    if (trimmed !== "" && typeof value === "number" && Number.isInteger(value) && value > 0) {
      out[trimmed] = value;
    }
  }
  return out;
}

function parseWatermark(v: unknown): FeishuDealSyncWatermark {
  const raw = typeof v === "object" && v !== null ? (v as Record<string, unknown>).lastModifiedMs : undefined;
  const ms = typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0;
  return { lastModifiedMs: ms };
}

/** 读同步配置；行缺席 / JSON 损坏 / 非对象 → undefined（与 S3/miniprogramSync 同口径） */
export function getFeishuDealSyncConfig(db: Db): FeishuDealSyncConfigValue | undefined {
  const row = getConfigRow(db, FEISHU_DEAL_SYNC_CONFIG_CODE);
  if (!row) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const obj = parsed as Record<string, unknown>;
  return {
    enabled: obj.enabled === true,
    baseUrl: strOrNull(obj.baseUrl),
    appId: strOrNull(obj.appId),
    appSecret: strOrNull(obj.appSecret),
    appToken: strOrNull(obj.appToken),
    tableId: strOrNull(obj.tableId),
    productMap: intMap(obj.productMap),
    externalProductId: intOrNull(obj.externalProductId),
    assistantChannelMap: intMap(obj.assistantChannelMap),
    assistantUserMap: intMap(obj.assistantUserMap),
    watermark: parseWatermark(obj.watermark),
  };
}

/** 任务推进水位：读-改-写整行 value（保留其它键）；配置行被移除 → 422 中断本批 */
export function saveFeishuDealSyncWatermark(
  db: Db,
  watermark: FeishuDealSyncWatermark,
  updatedAt: number,
  updatedBy: number | null,
): void {
  const current = getFeishuDealSyncConfig(db);
  if (!current) {
    throw unprocessable("飞书成交同步配置已不存在，水印无法落库", [
      { path: "feishuDealSync", message: "配置行被移除" },
    ]);
  }
  upsertConfigRow(
    db,
    FEISHU_DEAL_SYNC_CONFIG_CODE,
    JSON.stringify({ ...current, watermark }),
    updatedAt,
    updatedBy,
  );
}

/** 就绪校验（任务创建预检 + 执行前复验）：配置存在且 enabled、凭证与表坐标齐备 → 返回窄化配置 */
export function assertFeishuDealSyncReady(db: Db): ReadyFeishuDealSyncConfig {
  const cfg = getFeishuDealSyncConfig(db);
  if (!cfg) {
    throw unprocessable("请先配置飞书成交同步（system_configs code='feishuDealSync'）", [
      { path: "feishuDealSync", message: "缺少配置行" },
    ]);
  }
  if (!cfg.enabled) {
    throw unprocessable("飞书成交同步未启用（feishuDealSync.enabled=false）", [
      { path: "feishuDealSync.enabled", message: "未启用" },
    ]);
  }
  const missing: string[] = [];
  if (cfg.appId === null) missing.push("appId");
  if (cfg.appSecret === null) missing.push("appSecret");
  if (cfg.appToken === null) missing.push("appToken");
  if (cfg.tableId === null) missing.push("tableId");
  if (missing.length > 0) {
    throw unprocessable("飞书成交同步配置不完整", [
      { path: "feishuDealSync", message: `缺少 ${missing.join("、")}` },
    ]);
  }
  return {
    ...cfg,
    baseUrl: cfg.baseUrl ?? "https://open.feishu.cn",
    appId: cfg.appId as string,
    appSecret: cfg.appSecret as string,
    appToken: cfg.appToken as string,
    tableId: cfg.tableId as string,
  };
}
