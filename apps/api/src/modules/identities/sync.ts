// K70 内部身份自动同步引擎：
// 根据 identity_rules + 成交（paid/gift）+ 交付单实时推算客户 auto 身份并落入 customer_identities。
// - source='manual' 的人工授予/特批行永不被自动同步覆盖或删除；
// - 成交退款/软删或客户移出交付单后，若无其他规则命中，自动收回 source='auto' 行；
// - 单客户重算在成交/交付同一事务内执行（<1ms），全量重算用于规则变更或历史存量回填。
import type { Db } from "../../db/client.js";
import type { AuditContext } from "../../lib/audit.js";
import {
  deleteCustomerIdentityById,
  listEnabledLiveIdentityRules,
  listExistingCustomerIdentities,
  listLiveDealsForSync,
  listLiveDeliveriesForSync,
  upsertCustomerIdentity,
  type IdentityRuleRow,
} from "./repo.js";

/** UTC 日历月加法（月末安全钳位，保留时分秒） */
export function addMonthsUtc(ts: number, months: number): number {
  const d = new Date(ts);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + months;
  const day = d.getUTCDate();
  const targetYear = year + Math.floor(month / 12);
  const targetMonth = ((month % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return Date.UTC(
    targetYear,
    targetMonth,
    Math.min(day, maxDay),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  );
}

interface ComputedBucket {
  customerId: number;
  identityTypeId: number;
  startsAt: number | null;
  /** permanent=true 表示至少一个来源永久有效（endsAt 强制 null） */
  permanent: boolean;
  endsAt: number | null;
  dealIds: Set<number>;
  deliveryIds: Set<number>;
}

function mergeSpan(
  buckets: Map<string, ComputedBucket>,
  customerId: number,
  identityTypeId: number,
  startsAt: number | null,
  endsAt: number | null,
  evidence: { dealId?: number; deliveryId?: number },
): void {
  const key = `${customerId}:${identityTypeId}`;
  let b = buckets.get(key);
  if (!b) {
    b = {
      customerId,
      identityTypeId,
      startsAt,
      permanent: endsAt === null,
      endsAt,
      dealIds: new Set(),
      deliveryIds: new Set(),
    };
    buckets.set(key, b);
  } else {
    if (startsAt !== null && (b.startsAt === null || startsAt < b.startsAt)) {
      b.startsAt = startsAt;
    }
    if (endsAt === null) {
      b.permanent = true;
      b.endsAt = null;
    } else if (!b.permanent && (b.endsAt === null || endsAt > b.endsAt)) {
      b.endsAt = endsAt;
    }
  }
  if (evidence.dealId !== undefined) b.dealIds.add(evidence.dealId);
  if (evidence.deliveryId !== undefined) b.deliveryIds.add(evidence.deliveryId);
}

export interface RecomputeSummary {
  upserted: number;
  removed: number;
  manualPreserved: number;
}

/**
 * 同步重算指定客户（或全量：customerIds = null）的 auto 内部身份。
 * 调用方可在业务事务内直接传入 tx。
 */
export function recomputeCustomerIdentities(
  db: Db,
  customerIds: readonly number[] | null,
  ctx: AuditContext,
): RecomputeSummary {
  const uniqueIds = customerIds === null ? null : [...new Set(customerIds)];
  if (uniqueIds !== null && uniqueIds.length === 0) {
    return { upserted: 0, removed: 0, manualPreserved: 0 };
  }

  const rules = listEnabledLiveIdentityRules(db);
  const productRulesByProductId = new Map<number, IdentityRuleRow[]>();
  const deliveryRulesByTypeId = new Map<number, IdentityRuleRow[]>();
  for (const r of rules) {
    if (r.targetType === "product") {
      const list = productRulesByProductId.get(r.targetId) ?? [];
      list.push(r);
      productRulesByProductId.set(r.targetId, list);
    } else if (r.targetType === "delivery_type") {
      const list = deliveryRulesByTypeId.get(r.targetId) ?? [];
      list.push(r);
      deliveryRulesByTypeId.set(r.targetId, list);
    }
  }

  const buckets = new Map<string, ComputedBucket>();

  // 1) 成交触发（paid；include_gift=1 时含 gift）
  const productIds = [...productRulesByProductId.keys()];
  if (productIds.length > 0) {
    const dealRows = listLiveDealsForSync(db, productIds, uniqueIds);
    // rolling 模式按 (customerId, identityTypeId) 汇总所有成交按时间序顺延
    const rollingGroups = new Map<
      string,
      { customerId: number; identityTypeId: number; items: { dealId: number; anchor: number; months: number }[] }
    >();

    for (const d of dealRows) {
      const matched = productRulesByProductId.get(d.productId) ?? [];
      for (const r of matched) {
        if (d.stage === "gift" && r.includeGift !== 1) continue;
        const anchor = d.deliveryDate ?? d.dealDate;
        if (r.validityMode === "fixed") {
          mergeSpan(buckets, d.customerId, r.identityTypeId, r.startsAt ?? anchor, r.endsAt, {
            dealId: d.id,
          });
        } else if (r.validityMode === "permanent") {
          mergeSpan(buckets, d.customerId, r.identityTypeId, anchor, null, { dealId: d.id });
        } else if (r.validityMode === "rolling" && r.durationMonths && r.durationMonths > 0) {
          const rk = `${d.customerId}:${r.identityTypeId}`;
          let g = rollingGroups.get(rk);
          if (!g) {
            g = { customerId: d.customerId, identityTypeId: r.identityTypeId, items: [] };
            rollingGroups.set(rk, g);
          }
          g.items.push({ dealId: d.id, anchor, months: r.durationMonths });
        }
      }
    }

    // 计算按月滚动顺延：第二笔在到期前成交则在上次到期日顺延，否则从新锚点重新起算
    for (const g of rollingGroups.values()) {
      g.items.sort((a, b) => a.anchor - b.anchor || a.dealId - b.dealId);
      let firstStart: number | null = null;
      let curEnd: number | null = null;
      for (const item of g.items) {
        if (firstStart === null) firstStart = item.anchor;
        const base = curEnd !== null && item.anchor <= curEnd ? curEnd : item.anchor;
        curEnd = addMonthsUtc(base, item.months);
        mergeSpan(buckets, g.customerId, g.identityTypeId, firstStart, curEnd, {
          dealId: item.dealId,
        });
      }
    }
  }

  // 2) 交付类型触发（delivery / fixed / rolling / permanent）
  const deliveryTypeIds = [...deliveryRulesByTypeId.keys()];
  if (deliveryTypeIds.length > 0) {
    const delivRows = listLiveDeliveriesForSync(db, deliveryTypeIds, uniqueIds);
    for (const d of delivRows) {
      const matched = deliveryRulesByTypeId.get(d.deliveryTypeId) ?? [];
      for (const r of matched) {
        const anchor = d.startsAt ?? d.createdAt;
        if (r.validityMode === "delivery") {
          mergeSpan(buckets, d.customerId, r.identityTypeId, anchor, d.endsAt, {
            deliveryId: d.deliveryId,
          });
        } else if (r.validityMode === "fixed") {
          mergeSpan(buckets, d.customerId, r.identityTypeId, r.startsAt ?? anchor, r.endsAt, {
            deliveryId: d.deliveryId,
          });
        } else if (r.validityMode === "rolling" && r.durationMonths && r.durationMonths > 0) {
          mergeSpan(
            buckets,
            d.customerId,
            r.identityTypeId,
            anchor,
            addMonthsUtc(anchor, r.durationMonths),
            { deliveryId: d.deliveryId },
          );
        } else if (r.validityMode === "permanent") {
          mergeSpan(buckets, d.customerId, r.identityTypeId, anchor, null, {
            deliveryId: d.deliveryId,
          });
        }
      }
    }
  }

  // 3) 对比现有 customer_identities：保护 manual，同步 auto，清理失效 auto
  const existing = listExistingCustomerIdentities(db, uniqueIds);
  const existingByKey = new Map(existing.map((e) => [`${e.customerId}:${e.identityTypeId}`, e]));

  let upserted = 0;
  let removed = 0;
  let manualPreserved = 0;

  for (const [key, b] of buckets) {
    const prev = existingByKey.get(key);
    if (prev && prev.source === "manual") {
      manualPreserved += 1;
      continue;
    }
    const evidenceJson = JSON.stringify({
      dealIds: [...b.dealIds].sort((x, y) => x - y),
      deliveryIds: [...b.deliveryIds].sort((x, y) => x - y),
    });
    // 无实质变化时跳过写库，减少无效写入
    if (
      prev &&
      prev.source === "auto" &&
      prev.startsAt === b.startsAt &&
      prev.endsAt === b.endsAt &&
      prev.evidenceJson === evidenceJson &&
      prev.manualStatus === null
    ) {
      continue;
    }
    upsertCustomerIdentity(db, {
      customerId: b.customerId,
      identityTypeId: b.identityTypeId,
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      source: "auto",
      manualStatus: null,
      evidenceJson,
      note: prev?.note ?? null,
      createdAt: prev?.createdAt ?? ctx.now,
      createdBy: prev?.createdBy ?? ctx.userId,
      updatedAt: ctx.now,
      updatedBy: ctx.userId,
    });
    upserted += 1;
  }

  for (const [key, prev] of existingByKey) {
    if (prev.source !== "auto") continue;
    if (!buckets.has(key)) {
      deleteCustomerIdentityById(db, prev.id);
      removed += 1;
    }
  }

  return { upserted, removed, manualPreserved };
}
