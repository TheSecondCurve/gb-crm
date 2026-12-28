// K72 飞书成交同步执行核心（feishu-deals-sync 任务）：
// CRM 侧拉模式——经飞书开放平台 bitable records/search 全量拉「成交登记总表」，
// 按 last_modified_time 水位跳过未变更行，upsert 进 deals。单向：只读飞书、只写 CRM。
// 低风险纪律：
// - 匹配顺序：deals.source_ref（结构化 1:1，live 唯一索引兜底）→ order_no（收养无来源的
//   live 成交）→ 新建（stage=paid）；source_ref 命中软删行 → 跳过不复活；
// - 客户只按手机号精确匹配 live 行，匹配不上 → 挂起（failures），绝不自动建客户；
// - 「购买产品」经 productMap 归一，未收录写法 → 挂起（防脏产品进统计）；
// - 字段所有权：飞书覆盖 金额/成交日期/订单编号/备注；productId/ownerId 只填空；
//   deliveryDate 只在 CRM 为空时填（K71 权益回填协调不破坏，人工值永不碰）；stage 已有成交不改；
// - 单行独立事务，坏行跳过计数不中断整批；收养（order_no 命中无来源成交）会补写 source 两列；
// - 水位推进：成功处理（含挂起/软删跳过）的行推进；意外失败行不推进，下轮自动重试。
import type { Db } from "../../db/client.js";
import { deals } from "../../db/schema.js";
import { createAudit, type AuditContext } from "../../lib/audit.js";
import { ApiError, unprocessable } from "../../plugins/error-handler.js";
import { findLiveProductIds, findLiveUserIds, insertDeal, occUpdateDeal } from "../deals/repo.js";
import { createCustomer } from "../customers/service.js";
import { recomputeCustomerIdentities } from "../identities/sync.js";
import { getTenantAccessToken, searchAllRecords, type FeishuRecord } from "./client.js";
import {
  ZERO_WATERMARK,
  assertFeishuDealSyncReady,
  saveFeishuDealSyncWatermark,
  type FeishuDealSyncWatermark,
  type ReadyFeishuDealSyncConfig,
} from "./config.js";
import {
  ensureCustomerSourceChannel,
  findAnyBySourceRef,
  findChannelOwnerIds,
  findLiveByOrderNo,
  findLiveCustomerByPhone,
  findLiveCustomersByExactName,
  findLiveCustomersByNameSubstring,
  listLivePaidBySourceType,
} from "./repo.js";

/** 同步来源标识（deals.source_type） */
export const FEISHU_SOURCE_TYPE = "feishu_bitable";
/** K75 系统因源表删行自动退款时写入备注的专属标记（与人工在 CRM 标 refunded 区分，仅带此标记的允许源行重现自动恢复） */
export const DELETE_REFUND_MARK = "多维表删行自动标记";
const DELETE_REFUND_NOTE = `已退款（${DELETE_REFUND_MARK}）`;
/** result.failures 明细上限（防大批次故障撑爆 result 列） */
const FAILURE_DETAIL_MAX = 20;

export interface FeishuDealSyncFailure {
  recordId: string | null;
  nickname: string | null;
  orderNo: string | null;
  message: string;
}

export interface FeishuDealSyncJobResult {
  /** 源表记录总数（本轮拉取） */
  total: number;
  /** 水位之后实际处理的记录数 */
  scanned: number;
  created: number;
  updated: number;
  /** order_no 命中无来源成交并补写 source 列 */
  adopted: number;
  /** 模糊匹配落空后自动新建的客户数（昵称兜底「飞书客户#recId」） */
  customersCreated: number;
  /** 全量比对后无任何字段变化（bitable search 不回传修改时间，每轮全扫，靠此计数保持零写入） */
  unchanged: number;
  /** 挂起（客户多候选待人工确认；产品未归一仅新建路径挂起；源端修改或 full 重扫自动重试） */
  pending: number;
  skippedDeleted: number;
  /** 因源表删行被自动标 refunded 的成交数（单独计数，不混入 updated，K75） */
  refundedMissing: number;
  failed: number;
  failures: FeishuDealSyncFailure[];
  watermark: FeishuDealSyncWatermark;
  cancelled: boolean;
}

export interface FeishuDealSyncJobOptions {
  fetchFn?: typeof fetch;
  isCancelled?: () => boolean;
  onProgress?: (p: { processed: number; total: number; succeeded: number; failed: number }) => void;
}

function inTx<T>(db: Db, fn: (tx: Db) => T): T {
  return db.transaction((tx) => fn(tx as unknown as Db));
}

// ---- 单元格取值工具（bitable 字段类型异构，宽容解析） ----

/** 文本/多段富文本/select → 首选字符串；空 → null */
function cellText(v: unknown): string | null {
  if (typeof v === "string") {
    const t = v.trim();
    return t === "" ? null : t;
  }
  if (Array.isArray(v)) {
    const s = v
      .map((seg) => {
        if (typeof seg === "string") return seg;
        if (typeof seg === "object" && seg !== null && typeof (seg as Record<string, unknown>).text === "string") {
          return (seg as Record<string, unknown>).text as string;
        }
        return "";
      })
      .join("")
      .trim();
    return s === "" ? null : s;
  }
  if (typeof v === "number") return String(v);
  return null;
}

/** 数字字段（金额，元）→ number；无法解析 → null */
function cellNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** 日期字段 → epoch 毫秒（bitable date 字段返回毫秒时间戳）；无法解析 → null */
function cellDateMs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return Math.floor(v);
  if (typeof v === "string" && v.trim() !== "") {
    const ms = Date.parse(v);
    if (!Number.isNaN(ms)) return ms;
  }
  return null;
}

/** 交付日期文本（"2026-09-05" / "-"）→ epoch 毫秒。口径对齐 Web parseLocalDay：本地时区
 * （生产 TZ=Asia/Shanghai）当日零点 = UTC 当日零点减 8h；其余（"-" 等）→ null */
function parseDeliveryDateText(v: unknown): number | null {
  const text = cellText(v);
  if (!text) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0) - 8 * 3600 * 1000;
}

interface ParsedRecord {
  recordId: string;
  lastModifiedMs: number;
  /** 客户昵称（飞书列原文，不再与姓名合并） */
  nickname: string | null;
  /** 客户姓名（飞书列原文） */
  realName: string | null;
  phone: string | null;
  dealDateMs: number;
  amountCents: number | null;
  productText: string | null;
  orderNo: string | null;
  assistant: string | null;
  platform: string | null;
  source: string | null;
  remark: string | null;
  sourceMsgId: string | null;
  deliveryDateMs: number | null;
}

function parseRecord(rec: FeishuRecord): ParsedRecord | null {
  const f = rec.fields;
  const dealDateMs = cellDateMs(f["成交日期"]);
  if (dealDateMs === null) return null;
  const yuan = cellNumber(f["金额"]);
  return {
    recordId: rec.recordId,
    lastModifiedMs: rec.lastModifiedMs,
    nickname: cellText(f["客户昵称"]),
    realName: cellText(f["客户姓名"]),
    phone: cellText(f["客户手机号"]),
    dealDateMs,
    amountCents: yuan === null ? null : Math.round(yuan * 100),
    productText: cellText(f["购买产品"]),
    orderNo: cellText(f["订单编号"]),
    assistant: cellText(f["成交小助手"]),
    platform: cellText(f["付款平台"]),
    source: cellText(f["来源"]),
    remark: cellText(f["备注"]),
    sourceMsgId: cellText(f["源消息ID"]),
    deliveryDateMs: parseDeliveryDateText(f["交付日期"]),
  };
}

/** 备注合成：沿用历史迁移的【飞书成交登记】格式，空值段跳过，末尾恒带 记录：recId */
function composeRemark(rec: ParsedRecord): string {
  const parts: string[] = [];
  if (rec.assistant) parts.push(`成交小助手：${rec.assistant}`);
  if (rec.platform) parts.push(`付款平台：${rec.platform}`);
  if (rec.source) parts.push(`来源：${rec.source}`);
  if (rec.productText) parts.push(`购买产品：${rec.productText}`);
  if (rec.remark) parts.push(`备注：${rec.remark}`);
  if (rec.sourceMsgId) parts.push(`源消息：${rec.sourceMsgId}`);
  parts.push(`记录：${rec.recordId}`);
  return `【飞书成交登记】${parts.join("；")}`;
}

function pushFailure(result: FeishuDealSyncJobResult, failure: FeishuDealSyncFailure): void {
  if (result.failures.length < FAILURE_DETAIL_MAX) result.failures.push(failure);
}

// ---- 单行 upsert（每行独立事务，一行坏不拖垮整批）----

type SyncOutcome = "created" | "updated" | "adopted" | "unchanged" | "pending" | "skippedDeleted";

interface SyncOneResult {
  outcome: SyncOutcome;
  /** outcome=pending 时的挂起原因（进 result.failures） */
  pendingMessage?: string;
  /** outcome=created 且本单新建了客户 */
  customersCreated?: number;
}

/** 产品归一：`产品|付款平台` 复合键 → 纯产品键 → 外部分销产品兜底；全落空且无兜底 → 挂起 */
function resolveProduct(
  db: Db,
  rec: ParsedRecord,
  cfg: ReadyFeishuDealSyncConfig,
): { productId: number | null; pendingMessage?: string } {
  if (!rec.productText) return { productId: null };
  const tryKeys = rec.platform ? [`${rec.productText}|${rec.platform}`, rec.productText] : [rec.productText];
  for (const key of tryKeys) {
    const mapped = cfg.productMap[key];
    if (mapped !== undefined && findLiveProductIds(db, [mapped]).has(mapped)) return { productId: mapped };
  }
  if (cfg.externalProductId !== null && findLiveProductIds(db, [cfg.externalProductId]).has(cfg.externalProductId)) {
    return { productId: cfg.externalProductId };
  }
  return {
    productId: null,
    pendingMessage: `挂起：产品「${rec.productText}」未在 productMap 映射且未配置外部分销产品兜底`,
  };
}

/**
 * 归属判定：飞书「成交小助手」昵称 → assistantChannelMap 指定的渠道 → 渠道的 channel_owners
 * （恰好 1 人且 live 才采用，0/多人留空不猜）；同时把该渠道挂为客户来源渠道（教义：客户 →
 * 来源渠道 M2M → 渠道管理人 = 归属销售）。
 */
function resolveOwnerViaChannel(
  db: Db,
  assistant: string | null,
  cfg: Pick<ReadyFeishuDealSyncConfig, "assistantUserMap" | "assistantChannelMap">,
): { ownerId: number | null; channelId: number | null } {
  if (!assistant) return { ownerId: null, channelId: null };
  // 直配用户：报单里写的是团队成员本名（如 小胖/气球/登登/慢持）
  const directUser = cfg.assistantUserMap[assistant];
  if (directUser !== undefined) {
    return findLiveUserIds(db, [directUser]).has(directUser)
      ? { ownerId: directUser, channelId: null }
      : { ownerId: null, channelId: null };
  }
  // 渠道号：报单里写的是助手号昵称 → 渠道 → channel_owners 归属人
  const channelId = cfg.assistantChannelMap[assistant];
  if (channelId === undefined) return { ownerId: null, channelId: null };
  const ownerIds = findChannelOwnerIds(db, channelId);
  const ownerId =
    ownerIds.length === 1 && findLiveUserIds(db, ownerIds).has(ownerIds[0]!) ? ownerIds[0]! : null;
  return { ownerId, channelId };
}

function resolveCustomerLadder(
  db: Db,
  rec: ParsedRecord,
):
  | { kind: "found"; customerId: number }
  | { kind: "ambiguous"; name: string; candidates: string[] }
  | { kind: "none" } {
  // 手机号精确（最优先）
  if (rec.phone) {
    const byPhone = findLiveCustomerByPhone(db, rec.phone);
    if (byPhone) return { kind: "found", customerId: byPhone.id };
  }
  // 昵称 / 姓名，逐名两级：精确（多候选挂起）→ 子串（最小 2 字，多候选挂起）
  const names = [...new Set([rec.nickname, rec.realName].filter((n): n is string => !!n))];
  for (const name of names) {
    const exact = findLiveCustomersByExactName(db, name);
    if (exact.length === 1) return { kind: "found", customerId: exact[0]!.id };
    if (exact.length > 1) {
      return {
        kind: "ambiguous",
        name,
        candidates: exact.slice(0, 5).map((c) => c.nickname ?? `#${c.id}`),
      };
    }
    if ([...name].length >= 2) {
      const sub = findLiveCustomersByNameSubstring(db, name);
      if (sub.length === 1) return { kind: "found", customerId: sub[0]!.id };
      if (sub.length > 1) {
        return {
          kind: "ambiguous",
          name,
          candidates: sub.slice(0, 5).map((c) => c.nickname ?? `#${c.id}`),
        };
      }
    }
  }
  return { kind: "none" };
}

function syncOneRecord(
  db: Db,
  rec: ParsedRecord,
  cfg: ReadyFeishuDealSyncConfig,
  ctx: AuditContext,
): SyncOneResult {
  const audit = createAudit(ctx);

  // 1) 成交匹配先行：source_ref（含软删）→ order_no 收养 → 新建。
  //    命中已有成交（更新/收养）时以成交上的 customerId 为准——不做客户匹配、永不因此挂起
  //    （上轮已按当时信息落档；记录缺手机号也一样照常更新）。
  const byRef = findAnyBySourceRef(db, FEISHU_SOURCE_TYPE, rec.recordId);
  const byOrder = byRef === undefined && rec.orderNo ? findLiveByOrderNo(db, rec.orderNo) : undefined;
  const isCreate = byRef === undefined && byOrder === undefined;

  // 2) 客户定位：仅新建路径需要。三级：手机号精确 → 昵称/姓名精确 → 子串（最小 2 字）；
  //    多候选 → 挂起待人工；全落空 → 自动新建客户（昵称兜底「飞书客户#recId」）。
  let ladder: ReturnType<typeof resolveCustomerLadder> | null = null;
  let pendingMessage: string | undefined;
  if (isCreate) {
    ladder = resolveCustomerLadder(db, rec);
    if (ladder.kind === "ambiguous") {
      pendingMessage = `挂起：客户「${ladder.name}」匹配到多个候选（${ladder.candidates.join("、")}），请人工确认`;
    }
  }

  // 3) 产品归一：`产品|付款平台` 复合键 → 纯产品键 → 外部分销兜底。
  //    未归一只在【新建】路径挂起；更新/收养照常进行、只是不碰产品（保留既有值）。
  const product = resolveProduct(db, rec, cfg);
  if (isCreate && !pendingMessage && product.pendingMessage) {
    pendingMessage = product.pendingMessage;
  }
  const productId = product.productId;
  const { ownerId, channelId } = resolveOwnerViaChannel(db, rec.assistant, cfg);
  const remark = composeRemark(rec);

  if (pendingMessage) return { outcome: "pending", pendingMessage };

  return inTx(db, (tx) => {
    if (byRef) {
      // 渠道有映射 → 顺手挂为客户来源渠道（已存在则不动）
      if (channelId !== null) ensureCustomerSourceChannel(tx, byRef.customerId, channelId);
      if (byRef.deletedAt !== null) return { outcome: "skippedDeleted" };
      // 更新：飞书拥有字段覆盖；productId/ownerId 只填空；deliveryDate 只填空；stage 一般不改（K74 退款例外除外）。
      // K74：已同步 paid 成交对应飞书行金额改为 0（amountCents===0，空金额 null 不触发）且备注含「已退款」→ 自动标 refunded。
      // 「已退款」三字不含于「不退款/未退款」；改成 refunded 后走下方既有重算清理仅靠本单产生的 auto 会籍身份。
      const remarkText = rec.remark ?? "";
      const zeroRefundNow = rec.amountCents === 0 && remarkText.includes("已退款");
      const autoRefund = byRef.stage === "paid" && zeroRefundNow;
      // K75：曾被本同步因源表删行自动标 refunded 的单，源行重现且当前非「0+已退款」形态 → 自动恢复 paid（备注 composeRemark 重写自动去标记）
      const restoreFromMissing =
        byRef.stage === "refunded" &&
        !zeroRefundNow &&
        (byRef.paymentRemark ?? "").includes(DELETE_REFUND_MARK);
      // 变更检测：与当前行逐键比对，完全一致 → unchanged（零写入，不动 updated_at）
      const fields: Partial<typeof deals.$inferInsert> = {
        amountCents: rec.amountCents,
        dealDate: rec.dealDateMs,
        orderNo: rec.orderNo,
        paymentRemark: remark,
        ...(autoRefund
          ? { stage: "refunded" as const }
          : restoreFromMissing
            ? { stage: "paid" as const }
            : {}),
        ...(byRef.productId === null && productId !== null ? { productId } : {}),
        ...(byRef.ownerId === null && ownerId !== null ? { ownerId } : {}),
        ...(byRef.deliveryDate === null && rec.deliveryDateMs !== null
          ? { deliveryDate: rec.deliveryDateMs }
          : {}),
      };
      const changed = (Object.keys(fields) as (keyof typeof fields)[]).some(
        (k) => JSON.stringify((byRef as Record<string, unknown>)[k]) !== JSON.stringify(fields[k]),
      );
      if (!changed) return { outcome: "unchanged" };
      if (occUpdateDeal(tx, byRef.id, byRef.updatedAt, { ...fields, ...audit }) === 0) {
        throw unprocessable(`成交#${byRef.id} 更新时发生并发冲突`);
      }
      recomputeCustomerIdentities(tx, [byRef.customerId], ctx);
      return { outcome: "updated" };
    }

    if (byOrder) {
      if (channelId !== null) ensureCustomerSourceChannel(tx, byOrder.deal.customerId, channelId);
      if (byOrder.hasSource) {
        throw unprocessable(`订单号 ${rec.orderNo} 已被其它来源成交#${byOrder.deal.id} 引用`);
      }
      // 收养：单次 OCC 写——source 两列 + 所有权语义字段 + 审计（不拆两次写，避免撞自己 bump 的 updated_at）
      const set: Parameters<typeof occUpdateDeal>[3] = {
        sourceType: FEISHU_SOURCE_TYPE,
        sourceRef: rec.recordId,
        amountCents: rec.amountCents,
        dealDate: rec.dealDateMs,
        paymentRemark: remark,
        ...(byOrder.deal.productId === null && productId !== null ? { productId } : {}),
        ...(byOrder.deal.ownerId === null && ownerId !== null ? { ownerId } : {}),
        ...(byOrder.deal.deliveryDate === null && rec.deliveryDateMs !== null
          ? { deliveryDate: rec.deliveryDateMs }
          : {}),
        ...audit,
      };
      if (occUpdateDeal(tx, byOrder.deal.id, byOrder.deal.updatedAt, set) === 0) {
        throw unprocessable(`成交#${byOrder.deal.id} 收养时发生并发冲突`);
      }
      recomputeCustomerIdentities(tx, [byOrder.deal.customerId], ctx);
      return { outcome: "adopted" };
    }

    // 4) 新建：客户定位（三级命中复用 / 落空自动建客）→ stage=paid 成交 + source 两列 + K70 身份重算
    let customerId: number;
    let newCustomer = false;
    if (ladder && ladder.kind === "found") {
      customerId = ladder.customerId;
    } else {
      customerId = createCustomer(
        tx,
        {
          nickname: rec.nickname ?? rec.realName ?? `飞书客户#${rec.recordId}`,
          realName: rec.realName,
          phone: rec.phone,
          customerType: "customer",
        },
        ctx,
      ).id;
      newCustomer = true;
    }
    if (channelId !== null) ensureCustomerSourceChannel(tx, customerId, channelId);
    insertDeal(tx, {
      customerId,
      productId,
      ownerId,
      stage: "paid",
      orderNo: rec.orderNo,
      paymentRemark: remark,
      dealDate: rec.dealDateMs,
      deliveryDate: rec.deliveryDateMs,
      amountCents: rec.amountCents,
      sourceType: FEISHU_SOURCE_TYPE,
      sourceRef: rec.recordId,
      ...audit,
    });
    recomputeCustomerIdentities(tx, [customerId], ctx);
    return { outcome: "created", customersCreated: newCustomer ? 1 : 0 };
  });
}

// ---- 任务主循环 ----

/**
 * 同步主流程：就绪校验 → 全量拉取 → 按水位跳过未变更 → 逐行 upsert → 末尾落水位。
 * params.full=true 忽略水位全量重扫（幂等，靠 source_ref/order_no 去重）。
 * 水位推进口径：成功处理（created/updated/adopted/pending/skippedDeleted）的行推进；
 * 意外失败行不推进（下轮自动重试）；取消时只推进到已处理部分。
 */
export async function runFeishuDealSyncJob(
  db: Db,
  params: { full?: boolean; syncMissingRefunds?: boolean },
  ctx: AuditContext,
  opts: FeishuDealSyncJobOptions = {},
): Promise<FeishuDealSyncJobResult> {
  const cfg = assertFeishuDealSyncReady(db);
  let watermark: FeishuDealSyncWatermark = params.full === true ? { ...ZERO_WATERMARK } : { ...cfg.watermark };

  const result: FeishuDealSyncJobResult = {
    total: 0,
    scanned: 0,
    created: 0,
    updated: 0,
    adopted: 0,
    customersCreated: 0,
    unchanged: 0,
    pending: 0,
    skippedDeleted: 0,
    refundedMissing: 0,
    failed: 0,
    failures: [],
    watermark,
    cancelled: false,
  };
  const report = () =>
    opts.onProgress?.({
      processed: result.scanned,
      total: result.total,
      succeeded: result.created + result.updated + result.adopted,
      failed: result.failed + result.pending,
    });

  const token = await getTenantAccessToken(cfg, opts.fetchFn);
  const records = await searchAllRecords(cfg, token, opts.fetchFn);
  result.total = records.length;
  report();
  if (records.length === 0) {
    saveFeishuDealSyncWatermark(db, watermark, ctx.now, ctx.userId);
    return result;
  }

  let maxProcessedMs = watermark.lastModifiedMs;
  for (const rec of records) {
    if (opts.isCancelled?.()) {
      result.cancelled = true;
      break;
    }
    if (!params.full && rec.lastModifiedMs > 0 && rec.lastModifiedMs <= watermark.lastModifiedMs) {
      continue;
    }
    const parsed = parseRecord(rec);
    if (parsed === null) {
      result.failed += 1;
      pushFailure(result, { recordId: rec.recordId, nickname: null, orderNo: null, message: "源记录无法解析（缺成交日期）" });
      report();
      continue;
    }
    result.scanned += 1;
    try {
      const { outcome, pendingMessage, customersCreated } = syncOneRecord(db, parsed, cfg, ctx);
      if (outcome === "created") result.created += 1;
      else if (outcome === "updated") result.updated += 1;
      else if (outcome === "adopted") result.adopted += 1;
      else if (outcome === "unchanged") result.unchanged += 1;
      else if (outcome === "pending") {
        result.pending += 1;
        pushFailure(result, {
          recordId: rec.recordId,
          nickname: parsed.nickname,
          orderNo: parsed.orderNo,
          message: pendingMessage ?? "挂起",
        });
      } else {
        result.skippedDeleted += 1;
      }
      if (customersCreated) result.customersCreated += customersCreated;
      if (rec.lastModifiedMs > maxProcessedMs) maxProcessedMs = rec.lastModifiedMs;
    } catch (err) {
      result.failed += 1;
      pushFailure(result, {
        recordId: rec.recordId,
        nickname: parsed.nickname,
        orderNo: parsed.orderNo,
        message: err instanceof ApiError ? err.message : String(err),
      });
    }
    report();
  }

  // K75：删行视同退款清扫——仅在本轮多维表完整拉取（searchAllRecords 任一页失败已提前抛错）、非空且未取消时执行。
  // 对象严格限定 source_type='feishu_bitable' 且 live（未软删）且 stage='paid' 且 source_ref 不在本轮全部源 record_id 集合中；
  // 单独计 refundedMissing 不混入 updated；带专属标记（供源行恢复时自动复原）。空表/取消/syncMissingRefunds=false 一律不执行。
  if (params.syncMissingRefunds !== false && !result.cancelled && records.length > 0) {
    const currentRecordIds = new Set(records.map((r) => r.recordId));
    const candidates = listLivePaidBySourceType(db, FEISHU_SOURCE_TYPE);
    for (const deal of candidates) {
      if (opts.isCancelled?.()) {
        result.cancelled = true;
        break;
      }
      if (!deal.sourceRef || currentRecordIds.has(deal.sourceRef)) continue;
      const baseRemark = deal.paymentRemark ?? "";
      const markedRemark = baseRemark.includes(DELETE_REFUND_MARK)
        ? baseRemark
        : `${baseRemark ? `${baseRemark}；` : ""}${DELETE_REFUND_NOTE}`;
      try {
        inTx(db, (tx) => {
          if (
            occUpdateDeal(tx, deal.id, deal.updatedAt, {
              stage: "refunded",
              paymentRemark: markedRemark,
              ...createAudit(ctx),
            }) === 0
          ) {
            throw unprocessable(`成交#${deal.id} 删行退款标记时发生并发冲突`);
          }
          recomputeCustomerIdentities(tx, [deal.customerId], ctx);
        });
        result.refundedMissing += 1;
      } catch (err) {
        result.failed += 1;
        pushFailure(result, {
          recordId: deal.sourceRef,
          nickname: null,
          orderNo: deal.orderNo,
          message: err instanceof ApiError ? err.message : String(err),
        });
      }
    }
    report();
  }

  // 取消：只推进到已处理部分；正常结束：推进到本轮见过的最大 last_modified_time
  watermark = {
    lastModifiedMs: Math.max(
      watermark.lastModifiedMs,
      result.cancelled ? maxProcessedMs : records.reduce((acc, r) => Math.max(acc, r.lastModifiedMs), 0),
    ),
  };
  saveFeishuDealSyncWatermark(db, watermark, ctx.now, ctx.userId);
  result.watermark = watermark;
  return result;
}
