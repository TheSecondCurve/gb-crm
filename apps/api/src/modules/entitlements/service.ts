// K71 客户权益台账业务规则（§3 service 层）。
// - 每一个写动作（录入/调整/核销/撤销/作废/删除）都在同一事务内写一条 append-only 操作记录；
// - 核销/撤销/作废/删除后统一协调关联成交的 deals.delivery_date：只管理系统自动回填的值
//   （以权益行上的 delivery_date_synced_value 快照为凭据），人工填写的值永不覆盖、永不清空；
// - 核销余额校验、交付单归属校验、存量转化幂等都在这里。
import type {
  EntitlementConvert,
  EntitlementEventListQuery,
  EntitlementListQuery,
  EntitlementMatrixCellPatch,
  EntitlementMatrixQuery,
  EntitlementPatch,
  EntitlementRedeem,
  EntitlementRevoke,
  EntitlementVoid,
  EntitlementWrite,
  EntitlementStatus,
} from "@gb-crm/shared";

import type { Db } from "../../db/client.js";
import { createAudit, updateAudit, type AuditContext } from "../../lib/audit.js";
import { applyScalarPatch } from "../../lib/patch-kernel.js";
import { conflict, notFound, unprocessable } from "../../plugins/error-handler.js";
import { setDealDeliveryDate } from "../deals/repo.js";
import { listCustomers } from "../customers/repo.js";
import {
  assembleEntitlementDetail,
  assembleEntitlementMatrixColumns,
  assembleEntitlementMatrixRows,
  assembleEntitlements,
  assembleEvents,
  assembleRedemptions,
  computeEntitlementStatus,
  entitlementMatrixColumnKey,
  remainingCountOf,
  type EntitlementDetailDto,
  type EntitlementDto,
  type EntitlementEventDto,
  type EntitlementMatrixRowDto,
  type RedemptionDto,
} from "./assemble.js";
import {
  deliveryHasCustomer,
  findLiveCustomerIds,
  getEntitlementByIdAny,
  getLiveDeal,
  getLiveCustomerRow,
  getLiveDelivery,
  getLiveDeliveryTypeById,
  getLiveEntitlement,
  getLiveProductById,
  getRedemptionById,
  insertEntitlement,
  insertEvent,
  insertRedemption,
  listConvertCandidates,
  listEntitlementMatrixColumns,
  listEntitlements,
  listEntitlementsAll,
  listEntitlementsForMatrixCustomers,
  listEvents,
  listLiveEntitlementsByDeal,
  listRedemptionsByCustomer,
  listRedemptionsByEntitlementIds,
  markRedemptionRevoked,
  occUpdateEntitlement,
  softDeleteEntitlement,
  updateEntitlementById,
  type EntitlementRow,
  type EventRow,
} from "./repo.js";

function inTx<T>(db: Db, fn: (tx: Db) => T): T {
  return db.transaction((tx) => fn(tx as unknown as Db));
}

function liveEntitlementOr404(db: Db, id: number): EntitlementRow {
  const row = getLiveEntitlement(db, id);
  if (!row) throw notFound("客户权益不存在");
  return row;
}

/** 写操作记录（与业务写同事务；标题与客户 id 存快照，权益日后改名/软删不影响历史） */
function logEvent(
  db: Db,
  row: Pick<EntitlementRow, "id" | "customerId" | "title">,
  eventType: "create" | "update" | "redeem" | "revoke" | "void" | "delete",
  data: Record<string, unknown>,
  ctx: AuditContext,
): void {
  insertEvent(db, {
    entitlementId: row.id,
    customerId: row.customerId,
    entitlementTitle: row.title,
    eventType,
    dataJson: JSON.stringify(data),
    createdAt: ctx.now,
    createdBy: ctx.userId,
  });
}

/**
 * 协调关联成交的 delivery_date（在已变更权益的事务内调用）。
 * - 该成交下全部 live 且未作废权益的有效核销（未撤销）非空 → 期望值 = 最早一次 redeemed_at；
 *   成交 delivery_date 为空 → 回填；成交 delivery_date 等于某权益的自动回填快照 → 跟随更新；
 *   否则视为人工填写，不动。
 * - 有效核销为空 → 仅当成交 delivery_date 仍等于自动回填快照时回滚清空。
 * - 快照归属：持有快照的权益行记 delivery_date_synced=1 / value，其余清零。
 */
export function reconcileDealDeliveryDate(
  db: Db,
  dealId: number,
  ctx: AuditContext,
): void {
  const deal = getLiveDeal(db, dealId);
  if (!deal) return;

  const siblings = listLiveEntitlementsByDeal(db, dealId).filter((e) => e.voidedAt === null);
  const redemptions = listRedemptionsByEntitlementIds(
    db,
    siblings.map((e) => e.id),
  ).filter((r) => r.revokedAt === null);
  const valid = redemptions.filter((r) =>
    siblings.some((e) => e.id === r.entitlementId),
  );

  const owner = siblings.find((e) => e.deliveryDateSynced === 1) ?? null;
  const isAutoManaged =
    deal.deliveryDate !== null && owner !== null && owner.deliveryDateSyncedValue === deal.deliveryDate;

  if (valid.length > 0) {
    const earliest = valid.reduce((a, b) => (b.redeemedAt < a.redeemedAt ? b : a));
    const desired = earliest.redeemedAt;
    if (deal.deliveryDate === null || isAutoManaged) {
      if (deal.deliveryDate !== desired) {
        setDealDeliveryDate(db, dealId, desired, updateAudit(ctx));
      }
      for (const e of siblings) {
        const shouldOwn = e.id === earliest.entitlementId;
        if (e.deliveryDateSynced !== (shouldOwn ? 1 : 0) || (shouldOwn && e.deliveryDateSyncedValue !== desired)) {
          updateEntitlementById(db, e.id, {
            deliveryDateSynced: shouldOwn ? 1 : 0,
            deliveryDateSyncedValue: shouldOwn ? desired : null,
          });
        }
      }
    } else if (owner) {
      // 人工值在位：释放快照归属，之后不再接管
      updateEntitlementById(db, owner.id, { deliveryDateSynced: 0, deliveryDateSyncedValue: null });
    }
    return;
  }

  if (isAutoManaged) {
    setDealDeliveryDate(db, dealId, null, updateAudit(ctx));
  }
  if (owner) {
    updateEntitlementById(db, owner.id, { deliveryDateSynced: 0, deliveryDateSyncedValue: null });
  }
}

// ---- 查询 ----

export function listEntitlementsResult(
  db: Db,
  query: EntitlementListQuery,
  now: number,
): { data: EntitlementDto[]; total: number } {
  const { rows, total } = listEntitlements(db, query, now);
  return { data: assembleEntitlements(db, rows, now), total };
}

export function listCustomerEntitlementsResult(
  db: Db,
  customerId: number,
  now: number,
): EntitlementDto[] {
  return listEntitlementsResult(
    db,
    { page: 1, pageSize: 100, status: "all", customerId, q: undefined },
    now,
  ).data;
}

export function listEntitlementMatrixResult(
  db: Db,
  query: EntitlementMatrixQuery,
  now: number,
): {
  data: EntitlementMatrixRowDto[];
  columns: ReturnType<typeof assembleEntitlementMatrixColumns>;
  total: number;
} {
  const listed = listCustomers(db, query, now);
  const entitlementRows = listEntitlementsForMatrixCustomers(
    db,
    listed.rows.map((customer) => customer.id),
  );
  return {
    data: assembleEntitlementMatrixRows(db, listed.rows, entitlementRows, now),
    columns: assembleEntitlementMatrixColumns(listEntitlementMatrixColumns(db)),
    total: listed.total,
  };
}

export function getEntitlementDetailResult(db: Db, id: number, now: number): EntitlementDetailDto {
  return inTx(db, (tx) => {
    const row = liveEntitlementOr404(tx, id);
    const events = listEvents(tx, { page: 1, pageSize: 200, entitlementId: id, q: undefined });
    return assembleEntitlementDetail(tx, row, now, events.rows);
  });
}

export function listEntitlementEventsResult(
  db: Db,
  query: EntitlementEventListQuery,
): { data: EntitlementEventDto[]; total: number } {
  const { rows, total } = listEvents(db, query);
  return { data: assembleEvents(db, rows), total };
}

// ---- 录入 / 调整 / 删除 ----

export function createEntitlement(db: Db, body: EntitlementWrite, ctx: AuditContext): EntitlementDto {
  if (!findLiveCustomerIds(db, [body.customerId]).has(body.customerId)) {
    throw unprocessable("客户不存在或已删除", [{ path: "customerId", message: "无效客户 id" }]);
  }
  let productId = body.productId ?? null;
  if (body.dealId != null) {
    const deal = getLiveDeal(db, body.dealId);
    if (!deal) throw unprocessable("关联成交不存在或已删除", [{ path: "dealId", message: "无效成交 id" }]);
    if (deal.customerId !== body.customerId) {
      throw unprocessable("成交的客户与权益客户不一致", [{ path: "dealId", message: "客户不匹配" }]);
    }
    if (productId === null) productId = deal.productId;
  }
  if (productId !== null && !getLiveProductById(db, productId)) {
    throw unprocessable("关联产品不存在或已删除", [{ path: "productId", message: "无效产品 id" }]);
  }
  if (body.deliveryTypeId != null && !getLiveDeliveryTypeById(db, body.deliveryTypeId)) {
    throw unprocessable("关联交付类型不存在或已删除", [
      { path: "deliveryTypeId", message: "无效交付类型 id" },
    ]);
  }

  const id = inTx(db, (tx) => {
    const newId = insertEntitlement(tx, {
      customerId: body.customerId,
      title: body.title,
      totalCount: body.totalCount,
      usedCount: 0,
      source: body.dealId != null ? "deal" : "manual",
      dealId: body.dealId ?? null,
      productId,
      deliveryTypeId: body.deliveryTypeId ?? null,
      expiresAt: body.expiresAt ?? null,
      note: body.note ?? null,
      ...createAudit(ctx),
    });
    logEvent(
      tx,
      { id: newId, customerId: body.customerId, title: body.title },
      "create",
      {
        totalCount: body.totalCount,
        expiresAt: body.expiresAt ?? null,
        dealId: body.dealId ?? null,
        productId,
        deliveryTypeId: body.deliveryTypeId ?? null,
        note: body.note ?? null,
      },
      ctx,
    );
    return newId;
  });
  return assembleEntitlements(db, [getEntitlementByIdAny(db, id)!], ctx.now)[0]!;
}

const PATCHABLE_KEYS = new Set(["title", "totalCount", "productId", "deliveryTypeId", "expiresAt", "note"]);

export function patchEntitlement(
  db: Db,
  id: number,
  patch: EntitlementPatch,
  ctx: AuditContext,
): EntitlementDto {
  if (patch.productId != null && !getLiveProductById(db, patch.productId)) {
    throw unprocessable("关联产品不存在或已删除", [{ path: "productId", message: "无效产品 id" }]);
  }
  if (patch.deliveryTypeId != null && !getLiveDeliveryTypeById(db, patch.deliveryTypeId)) {
    throw unprocessable("关联交付类型不存在或已删除", [
      { path: "deliveryTypeId", message: "无效交付类型 id" },
    ]);
  }
  return inTx(db, (tx) => {
    const before = liveEntitlementOr404(tx, id);
    if (patch.totalCount !== undefined && patch.totalCount < before.usedCount) {
      throw unprocessable("总次数不能小于已核销次数", [
        { path: "totalCount", message: `已核销 ${before.usedCount} 次` },
      ]);
    }
    applyScalarPatch(patch, ctx, {
      scalarKeys: PATCHABLE_KEYS,
      occUpdate: (set) => occUpdateEntitlement(tx, id, patch.updatedAt, set),
      getRowAny: () => getEntitlementByIdAny(tx, id),
      isDeleted: (row) => row.deletedAt !== null,
      serialize: (row) => assembleEntitlements(tx, [row], ctx.now)[0]!,
      notFoundMessage: "客户权益不存在",
    });
    const after = getLiveEntitlement(tx, id)!;
    const changes: Record<string, [unknown, unknown]> = {};
    for (const key of PATCHABLE_KEYS) {
      const k = key as keyof typeof after;
      if (patch[key as keyof EntitlementPatch] !== undefined && before[k] !== after[k]) {
        changes[key] = [before[k], after[k]];
      }
    }
    logEvent(tx, after, "update", { changes }, ctx);
    return assembleEntitlements(tx, [after], ctx.now)[0]!;
  });
}

const MATRIX_MEMBER_TOTAL_MAX = 999;

function getMatrixRowOr404(db: Db, customerId: number, now: number): EntitlementMatrixRowDto {
  const customer = getLiveCustomerRow(db, customerId);
  if (!customer) throw notFound("客户不存在或已删除");
  const rows = listEntitlementsForMatrixCustomers(db, [customerId]);
  return assembleEntitlementMatrixRows(db, [customer], rows, now)[0]!;
}

/**
 * K73 矩阵格子直接维护 active 剩余次数。这里调整的是授予额度，不是实际交付：
 * 不新增核销流水、不改 usedCount；只有完全未使用且被减到 0 的成员行需要软删（total_count CHECK > 0）。
 */
export function patchEntitlementMatrixCell(
  db: Db,
  customerId: number,
  body: EntitlementMatrixCellPatch,
  ctx: AuditContext,
): EntitlementMatrixRowDto {
  return inTx(db, (tx) => {
    const customer = getLiveCustomerRow(tx, customerId);
    if (!customer) throw notFound("客户不存在或已删除");
    const allRows = listEntitlementsForMatrixCustomers(tx, [customerId]);
    const beforeRow = assembleEntitlementMatrixRows(tx, [customer], allRows, ctx.now)[0]!;
    if (beforeRow.version !== body.version) {
      throw conflict("该客户权益已被他人更新", beforeRow);
    }
    const beforeCell = beforeRow.cells[entitlementMatrixColumnKey(body.title)];
    const current = beforeCell?.remainingCount ?? 0;
    const target = body.remainingCount;
    if (current === target) return beforeRow;

    const rawMembers = allRows.filter((row) => row.title === body.title);
    const dtos = beforeCell?.members ?? [];
    const audit = updateAudit(ctx);
    const matrixChange = { matrixRemainingCount: [current, target] };

    if (target > current) {
      let delta = target - current;
      // active / exhausted 都未过期、未作废；优先沿用最新一行，避免无意义地制造多条 1 次权益。
      const adjustableIds = new Set(
        dtos
          .filter((e) => e.status === "active" || e.status === "exhausted")
          .map((e) => e.id),
      );
      const candidates = rawMembers
        .filter((row) => adjustableIds.has(row.id))
        .sort((a, b) => b.id - a.id);
      for (const candidate of candidates) {
        if (delta === 0) break;
        const added = Math.min(delta, MATRIX_MEMBER_TOTAL_MAX - candidate.totalCount);
        if (added <= 0) continue;
        const nextTotal = candidate.totalCount + added;
        updateEntitlementById(tx, candidate.id, { totalCount: nextTotal, ...audit });
        logEvent(
          tx,
          candidate,
          "update",
          { changes: { totalCount: [candidate.totalCount, nextTotal] }, ...matrixChange },
          ctx,
        );
        delta -= added;
      }
      // 没有可复用行，或单行 999 上限不够时才创建手工行；过期/作废行绝不复活。
      while (delta > 0) {
        const totalCount = Math.min(delta, MATRIX_MEMBER_TOTAL_MAX);
        const id = insertEntitlement(tx, {
          customerId,
          title: body.title,
          totalCount,
          usedCount: 0,
          source: "manual",
          dealId: null,
          productId: null,
          deliveryTypeId: null,
          expiresAt: null,
          note: null,
          ...createAudit(ctx),
        });
        logEvent(
          tx,
          { id, customerId, title: body.title },
          "create",
          { totalCount, source: "matrix", ...matrixChange },
          ctx,
        );
        delta -= totalCount;
      }
    } else {
      let reduction = current - target;
      const active = dtos
        .filter((e) => e.status === "active")
        .sort((a, b) => b.id - a.id);
      for (const entitlement of active) {
        if (reduction === 0) break;
        const raw = rawMembers.find((row) => row.id === entitlement.id)!;
        const removed = Math.min(reduction, entitlement.remainingCount);
        const nextTotal = raw.totalCount - removed;
        if (nextTotal === 0) {
          // 未核销行的 totalCount 不能落 0；软删保留全部历史，矩阵中回到空白格。
          softDeleteEntitlement(tx, raw.id, { deletedAt: ctx.now, ...audit });
          logEvent(
            tx,
            raw,
            "delete",
            { reason: "矩阵将未使用权益的剩余次数调整为 0", ...matrixChange },
            ctx,
          );
        } else {
          updateEntitlementById(tx, raw.id, { totalCount: nextTotal, ...audit });
          logEvent(
            tx,
            raw,
            "update",
            { changes: { totalCount: [raw.totalCount, nextTotal] }, ...matrixChange },
            ctx,
          );
        }
        reduction -= removed;
      }
    }
    return getMatrixRowOr404(tx, customerId, ctx.now);
  });
}

export function deleteEntitlement(db: Db, id: number, reason: string | undefined, ctx: AuditContext): void {
  inTx(db, (tx) => {
    const row = liveEntitlementOr404(tx, id);
    const changes = softDeleteEntitlement(tx, id, { deletedAt: ctx.now, ...updateAudit(ctx) });
    if (changes === 0) throw notFound("客户权益不存在");
    logEvent(tx, row, "delete", { reason: reason ?? null }, ctx);
    if (row.dealId !== null) reconcileDealDeliveryDate(tx, row.dealId, ctx);
  });
}

export function voidEntitlement(db: Db, id: number, body: EntitlementVoid, ctx: AuditContext): EntitlementDto {
  return inTx(db, (tx) => {
    const row = liveEntitlementOr404(tx, id);
    if (row.voidedAt !== null) throw conflict("该权益已作废");
    updateEntitlementById(tx, id, {
      voidedAt: ctx.now,
      voidReason: body.reason,
      ...updateAudit(ctx),
    });
    logEvent(tx, row, "void", { reason: body.reason, remainingCount: remainingCountOf(row) }, ctx);
    if (row.dealId !== null) reconcileDealDeliveryDate(tx, row.dealId, ctx);
    return assembleEntitlements(tx, [getLiveEntitlement(tx, id)!], ctx.now)[0]!;
  });
}

// ---- 核销 / 撤销 ----

export function redeemEntitlement(
  db: Db,
  id: number,
  body: EntitlementRedeem,
  ctx: AuditContext,
): EntitlementDto {
  if (body.deliveryId != null && !getLiveDelivery(db, body.deliveryId)) {
    throw unprocessable("关联交付单不存在或已删除", [{ path: "deliveryId", message: "无效交付单 id" }]);
  }
  return inTx(db, (tx) => {
    const row = liveEntitlementOr404(tx, id);
    const status = computeEntitlementStatus(row, ctx.now);
    if (status !== "active") {
      throw conflict(
        status === "voided" ? "该权益已作废，无法核销" : status === "expired" ? "该权益已过期，无法核销" : "该权益已用完",
      );
    }
    if (body.deliveryId != null && !deliveryHasCustomer(tx, body.deliveryId, row.customerId)) {
      throw unprocessable("该客户不在此交付单的客户名单中", [{ path: "deliveryId", message: "客户不在交付单中" }]);
    }
    const remaining = remainingCountOf(row);
    if (body.quantity > remaining) {
      throw conflict(`核销次数超过剩余次数（剩余 ${remaining} 次）`);
    }

    const redeemedAt = body.redeemedAt ?? ctx.now;
    const redemptionId = insertRedemption(tx, {
      entitlementId: row.id,
      quantity: body.quantity,
      redeemedAt,
      deliveryId: body.deliveryId ?? null,
      note: body.note ?? null,
      ...createAudit(ctx),
    });
    updateEntitlementById(tx, row.id, {
      usedCount: row.usedCount + body.quantity,
      ...updateAudit(ctx),
    });
    logEvent(
      tx,
      row,
      "redeem",
      { redemptionId, quantity: body.quantity, redeemedAt, deliveryId: body.deliveryId ?? null, note: body.note ?? null },
      ctx,
    );
    if (row.dealId !== null) reconcileDealDeliveryDate(tx, row.dealId, ctx);
    return assembleEntitlements(tx, [getLiveEntitlement(tx, id)!], ctx.now)[0]!;
  });
}

export function revokeRedemption(
  db: Db,
  redemptionId: number,
  body: EntitlementRevoke,
  ctx: AuditContext,
): EntitlementDto {
  return inTx(db, (tx) => {
    const redemption = getRedemptionById(tx, redemptionId);
    if (!redemption) throw notFound("核销记录不存在");
    if (redemption.revokedAt !== null) throw conflict("该核销已撤销");
    const row = getEntitlementByIdAny(tx, redemption.entitlementId);
    if (!row) throw notFound("客户权益不存在");
    if (row.usedCount < redemption.quantity) {
      throw conflict("余额与流水不一致，无法撤销", undefined);
    }

    markRedemptionRevoked(tx, redemptionId, {
      revokedAt: ctx.now,
      revokedBy: ctx.userId,
      revokeReason: body.reason,
    });
    updateEntitlementById(tx, row.id, {
      usedCount: row.usedCount - redemption.quantity,
      ...updateAudit(ctx),
    });
    logEvent(
      tx,
      row,
      "revoke",
      {
        redemptionId,
        quantity: redemption.quantity,
        redeemedAt: redemption.redeemedAt,
        deliveryId: redemption.deliveryId,
        reason: body.reason,
      },
      ctx,
    );
    if (row.dealId !== null) reconcileDealDeliveryDate(tx, row.dealId, ctx);
    // 重新读取：row 是扣减前读出的旧对象，直接装配会把旧的 usedCount 回显给调用方
    return assembleEntitlements(tx, [getEntitlementByIdAny(tx, row.id)!], ctx.now)[0]!;
  });
}

// ---- 存量转化 ----

export function convertPreview(db: Db) {
  return listConvertCandidates(db);
}

export function convertDeals(
  db: Db,
  body: EntitlementConvert | undefined,
  ctx: AuditContext,
): { converted: number; skipped: number } {
  return inTx(db, (tx) => {
    const candidates = listConvertCandidates(tx, body?.dealIds);
    let converted = 0;
    for (const c of candidates) {
      const title = (c.productName ?? "").trim() || "未命名权益";
      const newId = insertEntitlement(tx, {
        customerId: c.customerId,
        title,
        totalCount: 1,
        usedCount: 0,
        source: "deal",
        dealId: c.dealId,
        productId: c.productId,
        note: `由成交 #${c.dealId} 转入`,
        ...createAudit(ctx),
      });
      logEvent(
        tx,
        { id: newId, customerId: c.customerId, title },
        "create",
        { totalCount: 1, convertedFromDealId: c.dealId, stage: c.stage, dealDate: c.dealDate },
        ctx,
      );
      converted += 1;
    }
    const requested = body?.dealIds?.length ?? candidates.length;
    return { converted, skipped: Math.max(0, requested - converted) };
  });
}

// ---- 汇总统计（与列表同 WHERE）----

export interface EntitlementSummaryDto {
  /** 各状态条数与剩余次数（按当前筛选口径） */
  byStatus: Record<EntitlementStatus, { count: number; remainingCount: number }>;
  /** 快到期：N 天内到期（仅 active） */
  expiringSoon: { withinDays: number; count: number; remainingCount: number };
  byProduct: { productId: number | null; productName: string | null; count: number; remainingCount: number }[];
  byDeliveryType: { deliveryTypeId: number | null; deliveryTypeName: string | null; count: number; remainingCount: number }[];
  byOwner: { ownerId: number | null; ownerName: string | null; count: number; remainingCount: number }[];
}

export const EXPIRING_SOON_DAYS = 30;

export function getEntitlementSummary(
  db: Db,
  query: EntitlementListQuery,
  now: number,
): EntitlementSummaryDto {
  // 汇总不受 status 与快到期筛选影响（按状态全量分桶），其余筛选（客户/归属人/身份族/产品等）与列表一致
  const base: EntitlementListQuery = { ...query, page: 1, pageSize: 100, status: "all", expiringWithinDays: undefined };
  const rows = listEntitlementsAll(db, base, now);
  const dto = assembleEntitlements(db, rows, now);

  const byStatus: EntitlementSummaryDto["byStatus"] = {
    active: { count: 0, remainingCount: 0 },
    exhausted: { count: 0, remainingCount: 0 },
    expired: { count: 0, remainingCount: 0 },
    voided: { count: 0, remainingCount: 0 },
  };
  for (const e of dto) byStatus[e.status].count += 1;
  for (const e of dto) {
    if (e.status === "active") byStatus.active.remainingCount += e.remainingCount;
  }

  const expiring = dto.filter(
    (e) => e.status === "active" && e.daysUntilExpiry !== null && e.daysUntilExpiry <= EXPIRING_SOON_DAYS,
  );

  const group = <K extends string | number>(
    keyOf: (e: EntitlementDto) => K | null,
    nameOf: (e: EntitlementDto) => string | null,
  ) => {
    const map = new Map<K, { name: string | null; count: number; remainingCount: number }>();
    for (const e of dto) {
      if (e.status !== "active") continue;
      const key = keyOf(e);
      if (key === null) continue;
      const g = map.get(key) ?? { name: nameOf(e), count: 0, remainingCount: 0 };
      g.count += 1;
      g.remainingCount += e.remainingCount;
      map.set(key, g);
    }
    return [...map.entries()]
      .map(([key, g]) => ({ key, ...g }))
      .sort((a, b) => b.count - a.count);
  };

  return {
    byStatus,
    expiringSoon: {
      withinDays: EXPIRING_SOON_DAYS,
      count: expiring.length,
      remainingCount: expiring.reduce((s, e) => s + e.remainingCount, 0),
    },
    byProduct: group(
      (e) => e.productId,
      (e) => e.productName,
    ).map((g) => ({ productId: g.key as number | null, productName: g.name, count: g.count, remainingCount: g.remainingCount })),
    byDeliveryType: group(
      (e) => e.deliveryTypeId,
      (e) => e.deliveryTypeName,
    ).map((g) => ({ deliveryTypeId: g.key as number | null, deliveryTypeName: g.name, count: g.count, remainingCount: g.remainingCount })),
    byOwner: group(
      (e) => e.customer?.ownerId ?? null,
      (e) => e.customer?.ownerName ?? null,
    ).map((g) => ({ ownerId: g.key as number | null, ownerName: g.name, count: g.count, remainingCount: g.remainingCount })),
  };
}

// 供单客户快捷端点：权益 + 最近核销流水
export function listCustomerRedemptions(db: Db, customerId: number): RedemptionDto[] {
  return assembleRedemptions(db, listRedemptionsByCustomer(db, customerId));
}

export type { EventRow };
