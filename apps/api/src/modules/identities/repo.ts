// K70 内部身份三表 Drizzle 查询（§3 repo 层，路由/服务不写 SQL）。
import { and, asc, count, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";

import type { IdentityTypeListQuery } from "@gb-crm/shared";

import type { Db } from "../../db/client.js";
import {
  customerIdentities,
  customers,
  deals,
  deliveries,
  deliveryCustomers,
  deliveryTypes,
  identityRules,
  identityTypes,
  products,
} from "../../db/schema.js";
import { fuzzyWhere } from "../../lib/fuzzy.js";
import { toOffset } from "../../lib/pagination.js";

export type IdentityTypeRow = typeof identityTypes.$inferSelect;
export type IdentityRuleRow = typeof identityRules.$inferSelect;
export type CustomerIdentityRow = typeof customerIdentities.$inferSelect;

const TYPE_SEARCH_COLUMNS = [
  identityTypes.code,
  identityTypes.name,
  identityTypes.groupCode,
  identityTypes.groupName,
];

function identityTypeWhere(query: IdentityTypeListQuery): SQL | undefined {
  const conditions: SQL[] = [isNull(identityTypes.deletedAt)];
  const fuzzy = fuzzyWhere(query.q ?? "", TYPE_SEARCH_COLUMNS);
  if (fuzzy) conditions.push(fuzzy);
  if (query.groupCode !== undefined) conditions.push(eq(identityTypes.groupCode, query.groupCode));
  if (query.enabled !== undefined) conditions.push(eq(identityTypes.enabled, query.enabled ? 1 : 0));
  return and(...conditions);
}

export function listIdentityTypes(
  db: Db,
  query: IdentityTypeListQuery,
): { rows: IdentityTypeRow[]; total: number } {
  const where = identityTypeWhere(query);
  const rows = db
    .select()
    .from(identityTypes)
    .where(where)
    .orderBy(asc(identityTypes.groupCode), asc(identityTypes.tier), asc(identityTypes.id))
    .limit(query.pageSize)
    .offset(toOffset(query.page, query.pageSize))
    .all();
  const total = db.select({ value: count() }).from(identityTypes).where(where).get()?.value ?? 0;
  return { rows, total };
}

export function listAllLiveIdentityTypes(db: Db): IdentityTypeRow[] {
  return db
    .select()
    .from(identityTypes)
    .where(isNull(identityTypes.deletedAt))
    .orderBy(asc(identityTypes.groupCode), asc(identityTypes.tier), asc(identityTypes.id))
    .all();
}

export function getIdentityTypeByIdAny(db: Db, id: number): IdentityTypeRow | undefined {
  return db.select().from(identityTypes).where(eq(identityTypes.id, id)).get();
}

export function getLiveIdentityTypeByCode(
  db: Db,
  code: string,
  excludeId?: number,
): IdentityTypeRow | undefined {
  return db
    .select()
    .from(identityTypes)
    .where(
      and(
        eq(identityTypes.code, code),
        isNull(identityTypes.deletedAt),
        excludeId !== undefined ? ne(identityTypes.id, excludeId) : undefined,
      ),
    )
    .get();
}

export function getLiveIdentityTypeByName(
  db: Db,
  name: string,
  excludeId?: number,
): IdentityTypeRow | undefined {
  return db
    .select()
    .from(identityTypes)
    .where(
      and(
        eq(identityTypes.name, name),
        isNull(identityTypes.deletedAt),
        excludeId !== undefined ? ne(identityTypes.id, excludeId) : undefined,
      ),
    )
    .get();
}

export function insertIdentityType(db: Db, values: typeof identityTypes.$inferInsert): number {
  return Number(db.insert(identityTypes).values(values).run().lastInsertRowid);
}

export function occUpdateIdentityType(
  db: Db,
  id: number,
  expectedUpdatedAt: number,
  set: Partial<typeof identityTypes.$inferInsert>,
): number {
  return db
    .update(identityTypes)
    .set(set)
    .where(
      and(
        eq(identityTypes.id, id),
        eq(identityTypes.updatedAt, expectedUpdatedAt),
        isNull(identityTypes.deletedAt),
      ),
    )
    .run().changes;
}

export function softDeleteIdentityType(
  db: Db,
  id: number,
  set: { deletedAt: number; updatedAt: number; updatedBy: number | null },
): number {
  return db
    .update(identityTypes)
    .set(set)
    .where(and(eq(identityTypes.id, id), isNull(identityTypes.deletedAt)))
    .run().changes;
}

// ---- identity_rules ----

export function listIdentityRules(db: Db, identityTypeId?: number): IdentityRuleRow[] {
  const cond =
    identityTypeId !== undefined
      ? and(eq(identityRules.identityTypeId, identityTypeId), isNull(identityTypes.deletedAt))
      : isNull(identityTypes.deletedAt);
  return db
    .select({ rule: identityRules })
    .from(identityRules)
    .innerJoin(identityTypes, eq(identityRules.identityTypeId, identityTypes.id))
    .where(cond)
    .orderBy(asc(identityRules.identityTypeId), asc(identityRules.id))
    .all()
    .map((r) => r.rule);
}

/** 仅返回启用中的规则且对应 identity_type 为 live + enabled */
export function listEnabledLiveIdentityRules(db: Db): IdentityRuleRow[] {
  return db
    .select({ rule: identityRules })
    .from(identityRules)
    .innerJoin(identityTypes, eq(identityRules.identityTypeId, identityTypes.id))
    .where(
      and(
        eq(identityRules.enabled, 1),
        eq(identityTypes.enabled, 1),
        isNull(identityTypes.deletedAt),
      ),
    )
    .orderBy(asc(identityRules.id))
    .all()
    .map((r) => r.rule);
}

export function getIdentityRuleById(db: Db, id: number): IdentityRuleRow | undefined {
  return db.select().from(identityRules).where(eq(identityRules.id, id)).get();
}

export function findDuplicateRule(
  db: Db,
  identityTypeId: number,
  targetType: string,
  targetId: number,
): IdentityRuleRow | undefined {
  return db
    .select()
    .from(identityRules)
    .where(
      and(
        eq(identityRules.identityTypeId, identityTypeId),
        eq(identityRules.targetType, targetType),
        eq(identityRules.targetId, targetId),
      ),
    )
    .get();
}

export function insertIdentityRule(db: Db, values: typeof identityRules.$inferInsert): number {
  return Number(db.insert(identityRules).values(values).run().lastInsertRowid);
}

export function occUpdateIdentityRule(
  db: Db,
  id: number,
  expectedUpdatedAt: number,
  set: Partial<typeof identityRules.$inferInsert>,
): number {
  return db
    .update(identityRules)
    .set(set)
    .where(and(eq(identityRules.id, id), eq(identityRules.updatedAt, expectedUpdatedAt)))
    .run().changes;
}

export function deleteIdentityRule(db: Db, id: number): number {
  return db.delete(identityRules).where(eq(identityRules.id, id)).run().changes;
}

export function findLiveProductById(db: Db, id: number): { id: number; name: string } | undefined {
  return db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(and(eq(products.id, id), isNull(products.deletedAt)))
    .get();
}

export function findLiveDeliveryTypeById(
  db: Db,
  id: number,
): { id: number; name: string } | undefined {
  return db
    .select({ id: deliveryTypes.id, name: deliveryTypes.name })
    .from(deliveryTypes)
    .where(and(eq(deliveryTypes.id, id), isNull(deliveryTypes.deletedAt)))
    .get();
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

// ---- customer_identities ----

export interface CustomerIdentityJoinedRow {
  id: number;
  customerId: number;
  identityTypeId: number;
  code: string;
  name: string;
  groupCode: string;
  groupName: string;
  tier: number;
  startsAt: number | null;
  endsAt: number | null;
  source: string;
  manualStatus: string | null;
  evidenceJson: string | null;
  note: string | null;
  updatedAt: number;
}

/** 按客户列表批量拉取内部身份（INNER JOIN live identity_types，无 N+1） */
export function listCustomerIdentityRows(
  db: Db,
  customerIds: readonly number[],
): CustomerIdentityJoinedRow[] {
  if (customerIds.length === 0) return [];
  return db
    .select({
      id: customerIdentities.id,
      customerId: customerIdentities.customerId,
      identityTypeId: customerIdentities.identityTypeId,
      code: identityTypes.code,
      name: identityTypes.name,
      groupCode: identityTypes.groupCode,
      groupName: identityTypes.groupName,
      tier: identityTypes.tier,
      startsAt: customerIdentities.startsAt,
      endsAt: customerIdentities.endsAt,
      source: customerIdentities.source,
      manualStatus: customerIdentities.manualStatus,
      evidenceJson: customerIdentities.evidenceJson,
      note: customerIdentities.note,
      updatedAt: customerIdentities.updatedAt,
    })
    .from(customerIdentities)
    .innerJoin(
      identityTypes,
      and(eq(customerIdentities.identityTypeId, identityTypes.id), isNull(identityTypes.deletedAt)),
    )
    .where(inArray(customerIdentities.customerId, [...customerIds]))
    .orderBy(desc(identityTypes.tier), asc(identityTypes.groupCode), asc(identityTypes.id))
    .all();
}

/** 全量 live 客户的 live 身份行（供汇总统计与洞察透视台复用） */
export function listAllLiveCustomerIdentityRows(db: Db): CustomerIdentityJoinedRow[] {
  return db
    .select({
      id: customerIdentities.id,
      customerId: customerIdentities.customerId,
      identityTypeId: customerIdentities.identityTypeId,
      code: identityTypes.code,
      name: identityTypes.name,
      groupCode: identityTypes.groupCode,
      groupName: identityTypes.groupName,
      tier: identityTypes.tier,
      startsAt: customerIdentities.startsAt,
      endsAt: customerIdentities.endsAt,
      source: customerIdentities.source,
      manualStatus: customerIdentities.manualStatus,
      evidenceJson: customerIdentities.evidenceJson,
      note: customerIdentities.note,
      updatedAt: customerIdentities.updatedAt,
    })
    .from(customerIdentities)
    .innerJoin(
      identityTypes,
      and(eq(customerIdentities.identityTypeId, identityTypes.id), isNull(identityTypes.deletedAt)),
    )
    .innerJoin(
      customers,
      and(eq(customerIdentities.customerId, customers.id), isNull(customers.deletedAt)),
    )
    .orderBy(desc(identityTypes.tier), asc(identityTypes.groupCode), asc(identityTypes.id))
    .all();
}

export function getCustomerIdentity(
  db: Db,
  customerId: number,
  identityTypeId: number,
): CustomerIdentityRow | undefined {
  return db
    .select()
    .from(customerIdentities)
    .where(
      and(
        eq(customerIdentities.customerId, customerId),
        eq(customerIdentities.identityTypeId, identityTypeId),
      ),
    )
    .get();
}

export function upsertCustomerIdentity(
  db: Db,
  values: typeof customerIdentities.$inferInsert,
): void {
  db.insert(customerIdentities)
    .values(values)
    .onConflictDoUpdate({
      target: [customerIdentities.customerId, customerIdentities.identityTypeId],
      set: {
        startsAt: values.startsAt ?? null,
        endsAt: values.endsAt ?? null,
        source: values.source,
        manualStatus: values.manualStatus ?? null,
        evidenceJson: values.evidenceJson ?? null,
        note: values.note ?? null,
        updatedAt: values.updatedAt,
        updatedBy: values.updatedBy ?? null,
      },
    })
    .run();
}

export function deleteCustomerIdentity(
  db: Db,
  customerId: number,
  identityTypeId: number,
): number {
  return db
    .delete(customerIdentities)
    .where(
      and(
        eq(customerIdentities.customerId, customerId),
        eq(customerIdentities.identityTypeId, identityTypeId),
      ),
    )
    .run().changes;
}

export function deleteCustomerIdentityById(db: Db, id: number): void {
  db.delete(customerIdentities).where(eq(customerIdentities.id, id)).run();
}

export function listExistingCustomerIdentities(
  db: Db,
  customerIds: readonly number[] | null,
): CustomerIdentityRow[] {
  if (customerIds !== null) {
    if (customerIds.length === 0) return [];
    return db
      .select()
      .from(customerIdentities)
      .where(inArray(customerIdentities.customerId, [...customerIds]))
      .all();
  }
  return db.select().from(customerIdentities).all();
}

export function findLiveCustomerIds(db: Db, ids: readonly number[]): Set<number> {
  if (ids.length === 0) return new Set();
  const rows = db
    .select({ id: customers.id })
    .from(customers)
    .where(and(inArray(customers.id, [...ids]), isNull(customers.deletedAt)))
    .all();
  return new Set(rows.map((r) => r.id));
}

// ---- 自动同步源数据查询 ----

export interface DealSyncRow {
  id: number;
  customerId: number;
  productId: number;
  stage: string;
  dealDate: number;
  deliveryDate: number | null;
}

export function listLiveDealsForSync(
  db: Db,
  productIds: readonly number[],
  customerIds: readonly number[] | null,
): DealSyncRow[] {
  if (productIds.length === 0) return [];
  if (customerIds !== null && customerIds.length === 0) return [];
  const conditions: SQL[] = [
    isNull(deals.deletedAt),
    inArray(deals.productId, [...productIds]),
    inArray(deals.stage, ["paid", "gift"]),
  ];
  if (customerIds !== null) {
    conditions.push(inArray(deals.customerId, [...customerIds]));
  }
  return db
    .select({
      id: deals.id,
      customerId: deals.customerId,
      productId: deals.productId,
      stage: deals.stage,
      dealDate: deals.dealDate,
      deliveryDate: deals.deliveryDate,
    })
    .from(deals)
    .innerJoin(customers, and(eq(deals.customerId, customers.id), isNull(customers.deletedAt)))
    .where(and(...conditions))
    .all() as DealSyncRow[];
}

export interface DeliverySyncRow {
  deliveryId: number;
  customerId: number;
  deliveryTypeId: number;
  startsAt: number | null;
  endsAt: number | null;
  createdAt: number;
}

export function listLiveDeliveriesForSync(
  db: Db,
  deliveryTypeIds: readonly number[],
  customerIds: readonly number[] | null,
): DeliverySyncRow[] {
  if (deliveryTypeIds.length === 0) return [];
  if (customerIds !== null && customerIds.length === 0) return [];
  const conditions: SQL[] = [
    isNull(deliveries.deletedAt),
    inArray(deliveries.deliveryTypeId, [...deliveryTypeIds]),
  ];
  if (customerIds !== null) {
    conditions.push(inArray(deliveryCustomers.customerId, [...customerIds]));
  }
  return db
    .select({
      deliveryId: deliveries.id,
      customerId: deliveryCustomers.customerId,
      deliveryTypeId: deliveries.deliveryTypeId,
      startsAt: deliveries.startsAt,
      endsAt: deliveries.endsAt,
      createdAt: deliveries.createdAt,
    })
    .from(deliveryCustomers)
    .innerJoin(deliveries, eq(deliveryCustomers.deliveryId, deliveries.id))
    .innerJoin(
      customers,
      and(eq(deliveryCustomers.customerId, customers.id), isNull(customers.deletedAt)),
    )
    .where(and(...conditions))
    .all();
}

/** 客户列表按内部身份过滤：构造与实时在期/历史口径一致的 SQL 条件 */
export function buildCustomerIdentityFilterSql(
  filter: {
    identityGroup?: string;
    identity?: string;
    identityKey?: string;
    identityStatus?: "active" | "expired" | "all";
  },
  now: number,
  customerIdCol: SQL,
): SQL | undefined {
  const { identityGroup, identity, identityKey } = filter;
  if (!identityGroup && !identity && !identityKey) return undefined;

  const status = filter.identityStatus ?? "active";
  // 判定单条 customer_identities 记录是否在期（与 v_customer_identities 视图完全一致）
  const isActiveExpr = sql`(
    ci.manual_status = 'active'
    OR (ci.manual_status IS NULL AND (ci.ends_at IS NULL OR ci.ends_at >= ${now}))
  )`;
  const isExpiredExpr = sql`(
    ci.manual_status = 'expired'
    OR (ci.manual_status IS NULL AND ci.ends_at IS NOT NULL AND ci.ends_at < ${now})
  )`;

  // 细分身份精确匹配（identity 优先于 identityGroup）
  if (identity) {
    const match = sql`ci.customer_id = ${customerIdCol} AND it.code = ${identity} AND it.deleted_at IS NULL`;
    if (status === "active") {
      return sql`EXISTS (SELECT 1 FROM customer_identities ci INNER JOIN identity_types it ON it.id = ci.identity_type_id WHERE ${match} AND ${isActiveExpr})`;
    }
    if (status === "expired") {
      return sql`EXISTS (SELECT 1 FROM customer_identities ci INNER JOIN identity_types it ON it.id = ci.identity_type_id WHERE ${match} AND ${isExpiredExpr})`;
    }
    return sql`EXISTS (SELECT 1 FROM customer_identities ci INNER JOIN identity_types it ON it.id = ci.identity_type_id WHERE ${match})`;
  }

  // 族群大类或统一 key（自动识别 group_code 或 code）
  const targetMatch = identityGroup
    ? sql`it.group_code = ${identityGroup} AND it.deleted_at IS NULL`
    : sql`(it.group_code = ${identityKey!} OR it.code = ${identityKey!}) AND it.deleted_at IS NULL`;

  if (status === "active") {
    return sql`EXISTS (
      SELECT 1 FROM customer_identities ci
      INNER JOIN identity_types it ON it.id = ci.identity_type_id
      WHERE ci.customer_id = ${customerIdCol} AND ${targetMatch} AND ${isActiveExpr}
    )`;
  }
  if (status === "expired") {
    // 大类历史口径：组内有记录，且当前无任何在期同组记录（排除已升级在期者）
    return sql`(
      EXISTS (
        SELECT 1 FROM customer_identities ci
        INNER JOIN identity_types it ON it.id = ci.identity_type_id
        WHERE ci.customer_id = ${customerIdCol} AND ${targetMatch}
      )
      AND NOT EXISTS (
        SELECT 1 FROM customer_identities ci
        INNER JOIN identity_types it ON it.id = ci.identity_type_id
        WHERE ci.customer_id = ${customerIdCol} AND ${targetMatch} AND ${isActiveExpr}
      )
    )`;
  }
  return sql`EXISTS (
    SELECT 1 FROM customer_identities ci
    INNER JOIN identity_types it ON it.id = ci.identity_type_id
    WHERE ci.customer_id = ${customerIdCol} AND ${targetMatch}
  )`;
}
