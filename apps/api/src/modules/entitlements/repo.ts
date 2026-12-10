// K71 客户权益台账 Drizzle 查询（§3 repo 层，路由/服务不写 SQL）。
// 状态（active/exhausted/expired/voided）与剩余次数不落库：REST 侧由 assemble 按 now 实时推导，
// 与只读视图 v_customer_entitlements 的 CASE 表达式同口径（voided > expired > exhausted > active）。
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql, type SQL } from "drizzle-orm";

import type { EntitlementEventListQuery, EntitlementListQuery } from "@gb-crm/shared";

import type { Db } from "../../db/client.js";
import {
  customerEntitlements,
  customers,
  deals,
  deliveryCustomers,
  deliveries,
  deliveryTypes,
  entitlementEvents,
  entitlementRedemptions,
  products,
  users,
} from "../../db/schema.js";
import { fuzzyWhere } from "../../lib/fuzzy.js";
import { toOffset } from "../../lib/pagination.js";
import { buildCustomerIdentityFilterSql } from "../identities/repo.js";

export type EntitlementRow = typeof customerEntitlements.$inferSelect;
export type RedemptionRow = typeof entitlementRedemptions.$inferSelect;
export type EventRow = typeof entitlementEvents.$inferSelect;

const DAY_MS = 86_400_000;

// ---- 权益单行 ----

export function getEntitlementByIdAny(db: Db, id: number): EntitlementRow | undefined {
  return db.select().from(customerEntitlements).where(eq(customerEntitlements.id, id)).get();
}

export function getLiveEntitlement(db: Db, id: number): EntitlementRow | undefined {
  return db
    .select()
    .from(customerEntitlements)
    .where(and(eq(customerEntitlements.id, id), isNull(customerEntitlements.deletedAt)))
    .get();
}

export function insertEntitlement(db: Db, values: typeof customerEntitlements.$inferInsert): number {
  return Number(db.insert(customerEntitlements).values(values).run().lastInsertRowid);
}

/** PATCH 内核 + 行级 OCC（K24）；调用方拼好 set（含 updated_at/updated_by） */
export function occUpdateEntitlement(
  db: Db,
  id: number,
  expectedUpdatedAt: number,
  set: Partial<typeof customerEntitlements.$inferInsert>,
): number {
  return db
    .update(customerEntitlements)
    .set(set)
    .where(
      and(
        eq(customerEntitlements.id, id),
        eq(customerEntitlements.updatedAt, expectedUpdatedAt),
        isNull(customerEntitlements.deletedAt),
      ),
    )
    .run().changes;
}

/** 无 OCC 更新：核销/撤销/作废等在 service 已校验 live 的事务内使用（set 自带 updated_at/updated_by） */
export function updateEntitlementById(
  db: Db,
  id: number,
  set: Partial<typeof customerEntitlements.$inferInsert>,
): void {
  db.update(customerEntitlements).set(set).where(eq(customerEntitlements.id, id)).run();
}

export function softDeleteEntitlement(
  db: Db,
  id: number,
  set: Partial<typeof customerEntitlements.$inferInsert>,
): number {
  return db
    .update(customerEntitlements)
    .set(set)
    .where(and(eq(customerEntitlements.id, id), isNull(customerEntitlements.deletedAt)))
    .run().changes;
}

// ---- 引用校验 ----

export function findLiveCustomerIds(db: Db, ids: readonly number[]): Set<number> {
  if (ids.length === 0) return new Set();
  const rows = db
    .select({ id: customers.id })
    .from(customers)
    .where(and(inArray(customers.id, [...ids]), isNull(customers.deletedAt)))
    .all();
  return new Set(rows.map((r) => r.id));
}

export function getLiveCustomerRow(db: Db, id: number): typeof customers.$inferSelect | undefined {
  return db
    .select()
    .from(customers)
    .where(and(eq(customers.id, id), isNull(customers.deletedAt)))
    .get();
}

/** K73 矩阵全局列：不受客户分页/搜索影响；只取 live 客户上的 live 权益。 */
export function listEntitlementMatrixColumns(db: Db): string[] {
  return db
    .selectDistinct({ title: customerEntitlements.title })
    .from(customerEntitlements)
    .where(
      and(
        isNull(customerEntitlements.deletedAt),
        sql`EXISTS (SELECT 1 FROM customers matrix_c WHERE matrix_c.id = ${customerEntitlements.customerId} AND matrix_c.deleted_at IS NULL)`,
      ),
    )
    .orderBy(asc(customerEntitlements.title))
    .all()
    .map((r) => r.title);
}

/** K73 当前客户页的全部 live 权益（含用完/过期/作废），一次 IN 查询避免 N+1。 */
export function listEntitlementsForMatrixCustomers(
  db: Db,
  customerIds: readonly number[],
): EntitlementRow[] {
  if (customerIds.length === 0) return [];
  return db
    .select()
    .from(customerEntitlements)
    .where(
      and(
        inArray(customerEntitlements.customerId, [...customerIds]),
        isNull(customerEntitlements.deletedAt),
      ),
    )
    .orderBy(asc(customerEntitlements.title), asc(customerEntitlements.id))
    .all();
}

export function getLiveDeal(db: Db, id: number) {
  return db
    .select({
      id: deals.id,
      customerId: deals.customerId,
      productId: deals.productId,
      orderNo: deals.orderNo,
      deliveryDate: deals.deliveryDate,
    })
    .from(deals)
    .where(and(eq(deals.id, id), isNull(deals.deletedAt)))
    .get();
}

export function getLiveProductById(db: Db, id: number) {
  return db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.id, id), isNull(products.deletedAt)))
    .get();
}

export function getLiveDeliveryTypeById(db: Db, id: number) {
  return db
    .select({ id: deliveryTypes.id })
    .from(deliveryTypes)
    .where(and(eq(deliveryTypes.id, id), isNull(deliveryTypes.deletedAt)))
    .get();
}

export function getLiveDelivery(db: Db, id: number) {
  return db
    .select({ id: deliveries.id, name: deliveries.name })
    .from(deliveries)
    .where(and(eq(deliveries.id, id), isNull(deliveries.deletedAt)))
    .get();
}

/** 客户是否在交付单的客户集合中（核销挂交付单的归属校验） */
export function deliveryHasCustomer(db: Db, deliveryId: number, customerId: number): boolean {
  return (
    db
      .select({ id: deliveryCustomers.deliveryId })
      .from(deliveryCustomers)
      .where(
        and(
          eq(deliveryCustomers.deliveryId, deliveryId),
          eq(deliveryCustomers.customerId, customerId),
        ),
      )
      .get() !== undefined
  );
}

// ---- 存量转化 ----

/** 这些成交中已存在未软删权益的 deal id（幂等判定：含已作废/已用完，避免重复发券） */
export function listLiveEntitlementDealIds(db: Db, dealIds: readonly number[]): Set<number> {
  if (dealIds.length === 0) return new Set();
  const rows = db
    .select({ dealId: customerEntitlements.dealId })
    .from(customerEntitlements)
    .where(
      and(
        inArray(customerEntitlements.dealId, [...dealIds]),
        isNull(customerEntitlements.deletedAt),
      ),
    )
    .all();
  return new Set(rows.map((r) => r.dealId as number));
}

export interface ConvertCandidateRow {
  dealId: number;
  customerId: number;
  customerNickname: string;
  productId: number | null;
  productName: string | null;
  stage: string;
  dealDate: number;
  orderNo: string | null;
}

/** 存量转化候选：live、paid/gift、delivery_date IS NULL、客户 live、尚无 live 权益的成交 */
export function listConvertCandidates(
  db: Db,
  onlyDealIds?: readonly number[],
): ConvertCandidateRow[] {
  const conditions: SQL[] = [
    isNull(deals.deletedAt),
    inArray(deals.stage, ["paid", "gift"]),
    isNull(deals.deliveryDate),
  ];
  if (onlyDealIds !== undefined) {
    if (onlyDealIds.length === 0) return [];
    conditions.push(inArray(deals.id, [...onlyDealIds]));
  }
  const rows = db
    .select({
      dealId: deals.id,
      customerId: deals.customerId,
      customerNickname: customers.nickname,
      productId: deals.productId,
      productName: products.name,
      stage: deals.stage,
      dealDate: deals.dealDate,
      orderNo: deals.orderNo,
    })
    .from(deals)
    .innerJoin(customers, and(eq(deals.customerId, customers.id), isNull(customers.deletedAt)))
    .leftJoin(products, eq(deals.productId, products.id))
    .where(and(...conditions))
    .orderBy(asc(deals.dealDate), asc(deals.id))
    .all();
  const existing = listLiveEntitlementDealIds(
    db,
    rows.map((r) => r.dealId),
  );
  return rows.filter((r) => !existing.has(r.dealId));
}

/** 同一成交下的全部 live（未软删）权益——协调 delivery_date 回填用 */
export function listLiveEntitlementsByDeal(db: Db, dealId: number): EntitlementRow[] {
  return db
    .select()
    .from(customerEntitlements)
    .where(and(eq(customerEntitlements.dealId, dealId), isNull(customerEntitlements.deletedAt)))
    .all();
}

// ---- 列表 WHERE ----

function listWhere(query: EntitlementListQuery, now: number): SQL | undefined {
  const ce = customerEntitlements;
  const conditions: SQL[] = [
    isNull(ce.deletedAt),
    // K9 类比：已软删客户的权益不在列表/统计中出现
    sql`EXISTS (SELECT 1 FROM customers live_c WHERE live_c.id = ${ce.customerId} AND live_c.deleted_at IS NULL)`,
  ];

  // 状态口径与 v_customer_entitlements 的 CASE 优先级一致
  const isVoided = isNotNull(ce.voidedAt);
  const notVoided = sql`${ce.voidedAt} IS NULL`;
  const isExpired = sql`(${ce.expiresAt} IS NOT NULL AND ${ce.expiresAt} < ${now})`;
  const notExpired = sql`(${ce.expiresAt} IS NULL OR ${ce.expiresAt} >= ${now})`;
  const isExhausted = sql`${ce.usedCount} >= ${ce.totalCount}`;
  switch (query.status) {
    case "active":
      conditions.push(and(notVoided, notExpired, sql`NOT ${isExhausted}`)!);
      break;
    case "exhausted":
      conditions.push(and(notVoided, notExpired, isExhausted)!);
      break;
    case "expired":
      conditions.push(and(notVoided, isExpired)!);
      break;
    case "voided":
      conditions.push(isVoided);
      break;
    case "all":
      break;
  }

  if (query.customerId !== undefined) conditions.push(eq(ce.customerId, query.customerId));
  if (query.customerIds !== undefined && query.customerIds.length > 0) {
    conditions.push(inArray(ce.customerId, query.customerIds));
  }
  if (query.productId !== undefined) conditions.push(eq(ce.productId, query.productId));
  if (query.deliveryTypeId !== undefined) conditions.push(eq(ce.deliveryTypeId, query.deliveryTypeId));
  if (query.dealId !== undefined) conditions.push(eq(ce.dealId, query.dealId));
  if (query.expiringWithinDays !== undefined) {
    conditions.push(
      and(
        isNull(ce.voidedAt),
        isNotNull(ce.expiresAt),
        gte(ce.expiresAt, now),
        lte(ce.expiresAt, now + query.expiringWithinDays * DAY_MS),
      )!,
    );
  }

  // 客户维度过滤：归属人 / 内部身份族（EXISTS 复用 K70 片段）；客户别名固定 c
  const customerConds: SQL[] = [];
  if (query.ownerId !== undefined) customerConds.push(sql`c.owner_id = ${query.ownerId}`);
  if (query.identityGroup !== undefined) {
    const identityCond = buildCustomerIdentityFilterSql(
      { identityGroup: query.identityGroup, identityStatus: "active" },
      now,
      sql`c.id`,
    );
    if (identityCond) customerConds.push(identityCond);
  }
  if (customerConds.length > 0) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM customers c WHERE c.id = ${ce.customerId} AND c.deleted_at IS NULL AND ${and(...customerConds)})`,
    );
  }

  // q：权益名 OR 客户昵称（保持 OR 语义；LIKE 转义同 lib/fuzzy.ts）
  if (query.q) {
    const pattern = `%${query.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    conditions.push(
      or(
        sql`${ce.title} LIKE ${pattern} ESCAPE '\\'`,
        sql`EXISTS (SELECT 1 FROM customers q_c WHERE q_c.id = ${ce.customerId} AND q_c.deleted_at IS NULL AND q_c.nickname LIKE ${pattern} ESCAPE '\\')`,
      )!,
    );
  }
  return and(...conditions);
}

/** 排序：快到期优先，长期有效（NULL）最后；并列 id 倒序 */
const ORDER_BY = sql`CASE WHEN ${customerEntitlements.expiresAt} IS NULL THEN 1 ELSE 0 END, ${customerEntitlements.expiresAt} ASC, ${customerEntitlements.id} DESC`;

export function listEntitlements(
  db: Db,
  query: EntitlementListQuery,
  now: number,
): { rows: EntitlementRow[]; total: number } {
  const where = listWhere(query, now);
  const rows = db
    .select()
    .from(customerEntitlements)
    .where(where)
    .orderBy(ORDER_BY)
    .limit(query.pageSize)
    .offset(toOffset(query.page, query.pageSize))
    .all();
  const total =
    db.select({ value: count() }).from(customerEntitlements).where(where).get()?.value ?? 0;
  return { rows, total };
}

/** 汇总用：忽略分页取与列表同 WHERE 的全部行 */
export function listEntitlementsAll(
  db: Db,
  query: EntitlementListQuery,
  now: number,
): EntitlementRow[] {
  return db
    .select()
    .from(customerEntitlements)
    .where(listWhere({ ...query, page: 1, pageSize: 100 }, now))
    .all();
}

// ---- 展开引用（批量 IN，避免 N+1）----

export function findLiveUserRefs(db: Db, ids: readonly number[]): Map<number, string> {
  if (ids.length === 0) return new Map();
  const rows = db
    .select({ id: users.id, nickname: users.nickname })
    .from(users)
    .where(and(inArray(users.id, [...ids]), isNull(users.deletedAt)))
    .all();
  return new Map(rows.map((r) => [r.id, r.nickname]));
}

export function findLiveProductNames(db: Db, ids: readonly number[]): Map<number, string> {
  if (ids.length === 0) return new Map();
  const rows = db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(and(inArray(products.id, [...ids]), isNull(products.deletedAt)))
    .all();
  return new Map(rows.map((r) => [r.id, r.name]));
}

export function findLiveDeliveryTypeNames(db: Db, ids: readonly number[]): Map<number, string> {
  if (ids.length === 0) return new Map();
  const rows = db
    .select({ id: deliveryTypes.id, name: deliveryTypes.name })
    .from(deliveryTypes)
    .where(and(inArray(deliveryTypes.id, [...ids]), isNull(deliveryTypes.deletedAt)))
    .all();
  return new Map(rows.map((r) => [r.id, r.name]));
}

export function findLiveDeliveryNames(db: Db, ids: readonly number[]): Map<number, string> {
  if (ids.length === 0) return new Map();
  const rows = db
    .select({ id: deliveries.id, name: deliveries.name })
    .from(deliveries)
    .where(and(inArray(deliveries.id, [...ids]), isNull(deliveries.deletedAt)))
    .all();
  return new Map(rows.map((r) => [r.id, r.name ?? `交付单 #${r.id}`]));
}

export function findDealOrderNos(db: Db, ids: readonly number[]): Map<number, string> {
  if (ids.length === 0) return new Map();
  const rows = db
    .select({ id: deals.id, orderNo: deals.orderNo })
    .from(deals)
    .where(inArray(deals.id, [...ids]))
    .all();
  return new Map(rows.map((r) => [r.id, r.orderNo ?? `成交 #${r.id}`]));
}

export function findCustomerRefs(
  db: Db,
  ids: readonly number[],
): Map<number, { nickname: string; ownerId: number | null }> {
  if (ids.length === 0) return new Map();
  const rows = db
    .select({ id: customers.id, nickname: customers.nickname, ownerId: customers.ownerId })
    .from(customers)
    .where(and(inArray(customers.id, [...ids]), isNull(customers.deletedAt)))
    .all();
  return new Map(rows.map((r) => [r.id, { nickname: r.nickname, ownerId: r.ownerId }]));
}

// ---- 核销流水 ----

export function listRedemptionsByEntitlementIds(
  db: Db,
  entitlementIds: readonly number[],
): RedemptionRow[] {
  if (entitlementIds.length === 0) return [];
  return db
    .select()
    .from(entitlementRedemptions)
    .where(inArray(entitlementRedemptions.entitlementId, [...entitlementIds]))
    .orderBy(desc(entitlementRedemptions.redeemedAt), desc(entitlementRedemptions.id))
    .all();
}

export function listRedemptionsByCustomer(db: Db, customerId: number): RedemptionRow[] {
  return db
    .select({ redemption: entitlementRedemptions })
    .from(entitlementRedemptions)
    .innerJoin(
      customerEntitlements,
      eq(entitlementRedemptions.entitlementId, customerEntitlements.id),
    )
    .where(
      and(
        eq(customerEntitlements.customerId, customerId),
        isNull(customerEntitlements.deletedAt),
      ),
    )
    .orderBy(desc(entitlementRedemptions.redeemedAt), desc(entitlementRedemptions.id))
    .all()
    .map((r) => r.redemption);
}

/** 按流水 id 批量取（操作记录装配时判定 redeem 事件是否已撤销） */
export function listRedemptionsByIds(db: Db, ids: readonly number[]): RedemptionRow[] {
  if (ids.length === 0) return [];
  return db.select().from(entitlementRedemptions).where(inArray(entitlementRedemptions.id, [...ids])).all();
}

export function getRedemptionById(db: Db, id: number): RedemptionRow | undefined {
  return db.select().from(entitlementRedemptions).where(eq(entitlementRedemptions.id, id)).get();
}

export function insertRedemption(
  db: Db,
  values: typeof entitlementRedemptions.$inferInsert,
): number {
  return Number(db.insert(entitlementRedemptions).values(values).run().lastInsertRowid);
}

export function markRedemptionRevoked(
  db: Db,
  id: number,
  set: Pick<
    typeof entitlementRedemptions.$inferInsert,
    "revokedAt" | "revokedBy" | "revokeReason"
  >,
): void {
  db.update(entitlementRedemptions).set(set).where(eq(entitlementRedemptions.id, id)).run();
}

// ---- 操作记录（append-only）----

export function insertEvent(db: Db, values: typeof entitlementEvents.$inferInsert): void {
  db.insert(entitlementEvents).values(values).run();
}

function eventWhere(query: EntitlementEventListQuery): SQL | undefined {
  const conditions: SQL[] = [];
  if (query.entitlementId !== undefined) {
    conditions.push(eq(entitlementEvents.entitlementId, query.entitlementId));
  }
  if (query.customerId !== undefined) conditions.push(eq(entitlementEvents.customerId, query.customerId));
  if (query.eventType !== undefined) conditions.push(eq(entitlementEvents.eventType, query.eventType));
  if (query.createdById !== undefined) conditions.push(eq(entitlementEvents.createdBy, query.createdById));
  if (query.startDate !== undefined) conditions.push(gte(entitlementEvents.createdAt, query.startDate));
  if (query.endDate !== undefined) conditions.push(lte(entitlementEvents.createdAt, query.endDate));
  const fuzzy = fuzzyWhere(query.q ?? "", [entitlementEvents.entitlementTitle]);
  if (fuzzy) conditions.push(fuzzy);
  return and(...conditions);
}

export function listEvents(
  db: Db,
  query: EntitlementEventListQuery,
): { rows: EventRow[]; total: number } {
  const where = eventWhere(query);
  const rows = db
    .select()
    .from(entitlementEvents)
    .where(where)
    .orderBy(desc(entitlementEvents.createdAt), desc(entitlementEvents.id))
    .limit(query.pageSize)
    .offset(toOffset(query.page, query.pageSize))
    .all();
  const total =
    db.select({ value: count() }).from(entitlementEvents).where(where).get()?.value ?? 0;
  return { rows, total };
}
