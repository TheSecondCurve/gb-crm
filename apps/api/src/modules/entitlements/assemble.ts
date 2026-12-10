// K71 客户权益 DTO 装配（camelCase）。状态与剩余次数按 now 实时推导——与只读视图
// v_customer_entitlements 的 CASE 表达式同口径（voided > expired > exhausted > active）。
import { createHash } from "node:crypto";

import type {
  EntitlementEventType,
  EntitlementSource,
  EntitlementStatus,
} from "@gb-crm/shared";

import type { Db } from "../../db/client.js";
import type { CustomerRow } from "../customers/repo.js";
import {
  findCustomerRefs,
  findDealOrderNos,
  findLiveDeliveryNames,
  findLiveDeliveryTypeNames,
  findLiveProductNames,
  findLiveUserRefs,
  listRedemptionsByIds,
  listRedemptionsByEntitlementIds,
  type EntitlementRow,
  type EventRow,
  type RedemptionRow,
} from "./repo.js";

export interface EntitlementRefDto {
  id: number;
  nickname: string;
  ownerId: number | null;
  ownerName: string | null;
}

export interface EntitlementDto {
  id: number;
  customerId: number;
  customer: EntitlementRefDto | null;
  title: string;
  totalCount: number;
  usedCount: number;
  remainingCount: number;
  status: EntitlementStatus;
  source: EntitlementSource;
  dealId: number | null;
  dealOrderNo: string | null;
  productId: number | null;
  productName: string | null;
  deliveryTypeId: number | null;
  deliveryTypeName: string | null;
  expiresAt: number | null;
  /** 快到期提示用：距到期天数（未填截止日或已过期/作废 → null） */
  daysUntilExpiry: number | null;
  voidedAt: number | null;
  voidReason: string | null;
  note: string | null;
  createdAt: number;
  updatedAt: number;
  createdBy: { id: number; nickname: string } | null;
  updatedBy: { id: number; nickname: string } | null;
}

export interface RedemptionDto {
  id: number;
  entitlementId: number;
  quantity: number;
  redeemedAt: number;
  deliveryId: number | null;
  deliveryName: string | null;
  note: string | null;
  revokedAt: number | null;
  revokeReason: string | null;
  createdAt: number;
  createdBy: { id: number; nickname: string } | null;
}

export interface EntitlementEventDto {
  id: number;
  entitlementId: number;
  customerId: number;
  customerName: string | null;
  entitlementTitle: string;
  eventType: EntitlementEventType;
  /** 结构化详情（人话摘要由前端按 eventType 渲染） */
  data: Record<string, unknown> | null;
  /** 仅 redeem 事件：对应核销流水 id（撤销核销用）；其余为 null */
  redemptionId: number | null;
  /** 仅 redeem 事件：该笔核销是否已撤销（查流水 revoked_at 得出，口径留在服务端）；其余为 null */
  revoked: boolean | null;
  createdAt: number;
  createdBy: { id: number; nickname: string } | null;
}

export interface EntitlementDetailDto {
  entitlement: EntitlementDto;
  redemptions: RedemptionDto[];
  events: EntitlementEventDto[];
}

const DAY_MS = 86_400_000;

/** 单条权益实时状态（唯一真相逻辑；视图 CASE 表达式必须与此保持一致） */
export function computeEntitlementStatus(
  row: Pick<EntitlementRow, "voidedAt" | "expiresAt" | "usedCount" | "totalCount">,
  now: number,
): EntitlementStatus {
  if (row.voidedAt !== null) return "voided";
  if (row.expiresAt !== null && row.expiresAt < now) return "expired";
  if (row.usedCount >= row.totalCount) return "exhausted";
  return "active";
}

export function remainingCountOf(row: Pick<EntitlementRow, "totalCount" | "usedCount">): number {
  return Math.max(0, row.totalCount - row.usedCount);
}

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const obj: unknown = JSON.parse(raw);
    return typeof obj === "object" && obj !== null ? (obj as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 批量装配（列表/汇总共用；各引用一次 IN 查询，无 N+1） */
export function assembleEntitlements(db: Db, rows: readonly EntitlementRow[], now: number): EntitlementDto[] {
  const customerIds = rows.map((r) => r.customerId);
  const productIds = rows.map((r) => r.productId).filter((v): v is number => v !== null);
  const dtIds = rows.map((r) => r.deliveryTypeId).filter((v): v is number => v !== null);
  const dealIds = rows.map((r) => r.dealId).filter((v): v is number => v !== null);
  const userIds = new Set<number>();
  for (const r of rows) {
    if (r.createdBy !== null) userIds.add(r.createdBy);
    if (r.updatedBy !== null) userIds.add(r.updatedBy);
  }

  const customers = findCustomerRefs(db, customerIds);
  const ownerIds = [...customers.values()].map((c) => c.ownerId).filter((v): v is number => v !== null);
  const ownerNames = findLiveUserRefs(db, ownerIds);
  const productNames = findLiveProductNames(db, productIds);
  const dtNames = findLiveDeliveryTypeNames(db, dtIds);
  const dealOrderNos = findDealOrderNos(db, dealIds);
  const userRefs = findLiveUserRefs(db, [...userIds]);
  const userRef = (id: number | null) =>
    id === null ? null : ((userRefs.get(id) ? { id, nickname: userRefs.get(id)! } : null) ?? null);

  return rows.map((r) => {
    const c = customers.get(r.customerId);
    const status = computeEntitlementStatus(r, now);
    const daysUntilExpiry =
      r.expiresAt !== null && (status === "active" || status === "exhausted")
        ? Math.ceil((r.expiresAt - now) / DAY_MS)
        : null;
    return {
      id: r.id,
      customerId: r.customerId,
      customer:
        c === undefined
          ? null
          : {
              id: r.customerId,
              nickname: c.nickname,
              ownerId: c.ownerId,
              ownerName: c.ownerId === null ? null : (ownerNames.get(c.ownerId) ?? null),
            },
      title: r.title,
      totalCount: r.totalCount,
      usedCount: r.usedCount,
      remainingCount: remainingCountOf(r),
      status,
      source: r.source as EntitlementSource,
      dealId: r.dealId,
      dealOrderNo: r.dealId === null ? null : (dealOrderNos.get(r.dealId) ?? null),
      productId: r.productId,
      productName: r.productId === null ? null : (productNames.get(r.productId) ?? null),
      deliveryTypeId: r.deliveryTypeId,
      deliveryTypeName:
        r.deliveryTypeId === null ? null : (dtNames.get(r.deliveryTypeId) ?? null),
      expiresAt: r.expiresAt,
      daysUntilExpiry,
      voidedAt: r.voidedAt,
      voidReason: r.voidReason,
      note: r.note,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      createdBy: userRef(r.createdBy),
      updatedBy: userRef(r.updatedBy),
    };
  });
}

export interface EntitlementMatrixColumnDto {
  key: string;
  title: string;
}

export interface EntitlementMatrixCellDto {
  title: string;
  /** 可用剩余：只汇总 active；过期/作废行的算术剩余不算可用 */
  remainingCount: number;
  memberCount: number;
  totalCount: number;
  usedCount: number;
  inactiveRemainingCount: number;
  nearestExpiresAt: number | null;
  statuses: EntitlementStatus[];
  members: EntitlementDto[];
}

export interface EntitlementMatrixRowDto {
  id: number;
  /** 客户自身时间戳；DataGrid 普通行契约。矩阵 OCC 使用独立 version */
  updatedAt: number;
  version: string;
  customer: {
    id: number;
    nickname: string;
    ownerId: number | null;
    ownerName: string | null;
  };
  cells: Record<string, EntitlementMatrixCellDto>;
}

export function entitlementMatrixColumnKey(title: string): string {
  return `entitlement:${encodeURIComponent(title)}`;
}

export function assembleEntitlementMatrixColumns(titles: readonly string[]): EntitlementMatrixColumnDto[] {
  return titles.map((title) => ({ key: entitlementMatrixColumnKey(title), title }));
}

/** 聚合版本覆盖该客户全部 live 权益及值；同毫秒写也会因内容变化而换版本。 */
function matrixVersionOf(rows: readonly EntitlementRow[]): string {
  const value = rows
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((r) => [
      r.id,
      r.updatedAt,
      r.title,
      r.totalCount,
      r.usedCount,
      r.source,
      r.dealId,
      r.productId,
      r.deliveryTypeId,
      r.expiresAt,
      r.note,
      r.voidedAt,
      r.voidReason,
    ]);
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function assembleEntitlementMatrixRows(
  db: Db,
  customerRows: readonly CustomerRow[],
  entitlementRows: readonly EntitlementRow[],
  now: number,
): EntitlementMatrixRowDto[] {
  const entitlements = assembleEntitlements(db, entitlementRows, now);
  const rawByCustomer = new Map<number, EntitlementRow[]>();
  for (const row of entitlementRows) {
    const list = rawByCustomer.get(row.customerId) ?? [];
    list.push(row);
    rawByCustomer.set(row.customerId, list);
  }
  const dtoByCustomer = new Map<number, EntitlementDto[]>();
  for (const dto of entitlements) {
    const list = dtoByCustomer.get(dto.customerId) ?? [];
    list.push(dto);
    dtoByCustomer.set(dto.customerId, list);
  }
  const ownerIds = customerRows
    .map((c) => c.ownerId)
    .filter((id): id is number => id !== null);
  const ownerNames = findLiveUserRefs(db, ownerIds);
  const statusOrder: EntitlementStatus[] = ["active", "exhausted", "expired", "voided"];

  return customerRows.map((customer) => {
    const cells: Record<string, EntitlementMatrixCellDto> = {};
    const groups = new Map<string, EntitlementDto[]>();
    for (const entitlement of dtoByCustomer.get(customer.id) ?? []) {
      const group = groups.get(entitlement.title) ?? [];
      group.push(entitlement);
      groups.set(entitlement.title, group);
    }
    for (const [title, members] of groups) {
      const active = members.filter((e) => e.status === "active");
      const expiries = active
        .map((e) => e.expiresAt)
        .filter((value): value is number => value !== null);
      cells[entitlementMatrixColumnKey(title)] = {
        title,
        remainingCount: active.reduce((sum, e) => sum + e.remainingCount, 0),
        memberCount: members.length,
        totalCount: members.reduce((sum, e) => sum + e.totalCount, 0),
        usedCount: members.reduce((sum, e) => sum + e.usedCount, 0),
        inactiveRemainingCount: members
          .filter((e) => e.status !== "active")
          .reduce((sum, e) => sum + e.remainingCount, 0),
        nearestExpiresAt: expiries.length > 0 ? Math.min(...expiries) : null,
        statuses: statusOrder.filter((status) => members.some((e) => e.status === status)),
        members,
      };
    }
    return {
      id: customer.id,
      updatedAt: customer.updatedAt,
      version: matrixVersionOf(rawByCustomer.get(customer.id) ?? []),
      customer: {
        id: customer.id,
        nickname: customer.nickname,
        ownerId: customer.ownerId,
        ownerName: customer.ownerId === null ? null : (ownerNames.get(customer.ownerId) ?? null),
      },
      cells,
    };
  });
}

export function assembleRedemptions(
  db: Db,
  rows: readonly RedemptionRow[],
): RedemptionDto[] {
  const deliveryIds = rows.map((r) => r.deliveryId).filter((v): v is number => v !== null);
  const userIds = rows.map((r) => r.createdBy).filter((v): v is number => v !== null);
  const deliveryNames = findLiveDeliveryNames(db, deliveryIds);
  const userRefs = findLiveUserRefs(db, userIds);
  return rows.map((r) => ({
    id: r.id,
    entitlementId: r.entitlementId,
    quantity: r.quantity,
    redeemedAt: r.redeemedAt,
    deliveryId: r.deliveryId,
    deliveryName: r.deliveryId === null ? null : (deliveryNames.get(r.deliveryId) ?? null),
    note: r.note,
    revokedAt: r.revokedAt,
    revokeReason: r.revokeReason,
    createdAt: r.createdAt,
    createdBy:
      r.createdBy === null || !userRefs.has(r.createdBy)
        ? null
        : { id: r.createdBy, nickname: userRefs.get(r.createdBy)! },
  }));
}

export function assembleEvents(db: Db, rows: readonly EventRow[]): EntitlementEventDto[] {
  const customerIds = rows.map((r) => r.customerId);
  const userIds = rows.map((r) => r.createdBy).filter((v): v is number => v !== null);
  const customers = findCustomerRefs(db, customerIds);
  const userRefs = findLiveUserRefs(db, userIds);

  // redeem 事件 → 对应流水是否已撤销（一次 IN 查询，避免 N+1）
  const redemptionIdsOf = (r: EventRow): number | null => {
    if (r.eventType !== "redeem") return null;
    const id = parseJson(r.dataJson)?.redemptionId;
    return typeof id === "number" && Number.isInteger(id) ? id : null;
  };
  const redemptionIds = rows.map(redemptionIdsOf).filter((v): v is number => v !== null);
  const revokedById = new Map(
    listRedemptionsByIds(db, redemptionIds).map((x) => [x.id, x.revokedAt !== null]),
  );

  return rows.map((r) => {
    const redemptionId = redemptionIdsOf(r);
    return {
    id: r.id,
    entitlementId: r.entitlementId,
    customerId: r.customerId,
    customerName: customers.get(r.customerId)?.nickname ?? null,
    entitlementTitle: r.entitlementTitle,
    eventType: r.eventType as EntitlementEventType,
    data: parseJson(r.dataJson),
    redemptionId,
    revoked: redemptionId === null ? null : (revokedById.get(redemptionId) ?? false),
    createdAt: r.createdAt,
    createdBy:
      r.createdBy === null || !userRefs.has(r.createdBy)
        ? null
        : { id: r.createdBy, nickname: userRefs.get(r.createdBy)! },
    };
  });
}

export function assembleEntitlementDetail(
  db: Db,
  row: EntitlementRow,
  now: number,
  events: readonly EventRow[],
): EntitlementDetailDto {
  return {
    entitlement: assembleEntitlements(db, [row], now)[0]!,
    redemptions: assembleRedemptions(db, listRedemptionsByEntitlementIds(db, [row.id])),
    events: assembleEvents(db, events),
  };
}
