// customers 表 Drizzle 查询（§3：repo 层，路由/服务不写 SQL）。
// list 排除软删；COUNT 与列表同一 WHERE（§9）。join 表的批量读与整表替换也在本层。
// 过滤：ownerId → customers.owner_id 等值；
// channelId → 来源渠道（customer_source_channels）包含该渠道即命中。
import { and, asc, count, desc, eq, inArray, isNull, ne, sql, type SQL } from "drizzle-orm";

import type { CustomerListQuery, CustomerLookupQuery } from "@gb-crm/shared";

import type { Db } from "../../db/client.js";
import {
  channels,
  customerSocialAccounts,
  customers,
  customerSourceChannels,
  customerTags,
  tags,
  users,
} from "../../db/schema.js";
import { fuzzyWhere, likePattern, type FuzzyExtra } from "../../lib/fuzzy.js";
import { toOffset } from "../../lib/pagination.js";
import { buildCustomerIdentityFilterSql } from "../identities/repo.js";

export type CustomerRow = typeof customers.$inferSelect;

/**
 * q 搜索列（§9，SQL 列名）：nickname,real_name,phone,wechat,city,origin_story,notes；
 * K70 追加 industry,title——「教育类的私董有哪些」这类问题靠 q 沾边匹配，行业是自由文本不做标准化。
 */
const SEARCH_COLUMNS = [
  customers.nickname,
  customers.realName,
  customers.phone,
  customers.wechat,
  customers.city,
  customers.originStory,
  customers.notes,
  customers.industry,
  customers.title,
];

/** K70 追加：标签词也参与 q 搜索——客户挂了名字含关键字的标签即命中（软删标签不算，与 GET 不展开一致） */
const SEARCH_TAG_NAME: FuzzyExtra = (token) =>
  sql`EXISTS (SELECT 1 FROM ${customerTags} JOIN ${tags} ON ${tags.id} = ${customerTags.tagId} WHERE ${customerTags.customerId} = ${customers.id} AND ${tags.deletedAt} IS NULL AND ${tags.name} LIKE ${likePattern(token)} ESCAPE '\\')`;

// 每资源独立 sort enum（K21）；customers: updatedAt | createdAt | nickname
const SORT_COLUMNS = {
  updatedAt: customers.updatedAt,
  createdAt: customers.createdAt,
  nickname: customers.nickname,
} as const;

/** 列表 WHERE 的入参（点查只传 q，其余过滤缺席） */
type ListWhereInput = Pick<
  CustomerListQuery,
  | "q"
  | "customerType"
  | "ownerId"
  | "channelId"
  | "tagId"
  | "tagIds"
  | "identityGroup"
  | "identity"
  | "identityKey"
  | "identityStatus"
  | "entitlementStatus"
> & { customerId?: number };

function listWhere(query: ListWhereInput, now: number): SQL | undefined {
  const conditions: SQL[] = [isNull(customers.deletedAt)];
  if (query.customerId !== undefined) conditions.push(eq(customers.id, query.customerId));
  const fuzzy = fuzzyWhere(query.q ?? "", SEARCH_COLUMNS, [SEARCH_TAG_NAME]);
  if (fuzzy) conditions.push(fuzzy);
  if (query.customerType !== undefined) {
    conditions.push(eq(customers.customerType, query.customerType));
  }
  if (query.ownerId !== undefined) {
    conditions.push(eq(customers.ownerId, query.ownerId));
  }
  if (query.channelId !== undefined) {
    conditions.push(
      sql`${customers.id} IN (
        SELECT customer_id FROM customer_source_channels WHERE channel_id = ${query.channelId}
      )`,
    );
  }
  // K45：按标签等值过滤（customer_tags 含该标签即命中）
  if (query.tagId !== undefined) {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM customer_tags ct WHERE ct.customer_id = ${customers.id} AND ct.tag_id = ${query.tagId}
      )`,
    );
  }
  // K70：多标签 AND 过滤
  if (query.tagIds !== undefined && query.tagIds.length > 0) {
    for (const tid of new Set(query.tagIds)) {
      conditions.push(
        sql`EXISTS (
          SELECT 1 FROM customer_tags ct WHERE ct.customer_id = ${customers.id} AND ct.tag_id = ${tid}
        )`,
      );
    }
  }
  // K70：内部身份过滤（族群 / 细分 / 统一 key + 在期/历史/全部）
  const identityCond = buildCustomerIdentityFilterSql(query, now, sql`${customers.id}`);
  if (identityCond) conditions.push(identityCond);
  // K71：按权益筛选（active = 存在待核销权益；all = 曾有任意未软删权益）
  if (query.entitlementStatus === "active") {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM customer_entitlements ce
        WHERE ce.customer_id = ${customers.id} AND ce.deleted_at IS NULL AND ce.voided_at IS NULL
          AND (ce.expires_at IS NULL OR ce.expires_at >= ${now}) AND ce.used_count < ce.total_count
      )`,
    );
  } else if (query.entitlementStatus === "all") {
    conditions.push(
      sql`EXISTS (
        SELECT 1 FROM customer_entitlements ce WHERE ce.customer_id = ${customers.id} AND ce.deleted_at IS NULL
      )`,
    );
  }
  return and(...conditions);
}

export function listCustomers(
  db: Db,
  query: CustomerListQuery & { customerId?: number },
  now = Date.now(),
): { rows: CustomerRow[]; total: number } {
  const where = listWhere(query, now);
  // 默认 sort=updatedAt&order=desc，并列 id DESC（§9）
  const sortCol = SORT_COLUMNS[query.sort ?? "updatedAt"];
  const dir = query.order === "asc" ? asc : desc;

  const rows = db
    .select()
    .from(customers)
    .where(where)
    .orderBy(dir(sortCol), desc(customers.id))
    .limit(query.pageSize)
    .offset(toOffset(query.page, query.pageSize))
    .all();
  const total = db.select({ value: count() }).from(customers).where(where).get()?.value ?? 0;
  return { rows, total };
}

/** 导出用：与列表同一 WHERE（listWhere），不分页，取全部 live 行 */
export function listAllCustomers(
  db: Db,
  query: CustomerListQuery,
  now = Date.now(),
): CustomerRow[] {
  const sortCol = SORT_COLUMNS[query.sort ?? "updatedAt"];
  const dir = query.order === "asc" ? asc : desc;
  return db
    .select()
    .from(customers)
    .where(listWhere(query, now))
    .orderBy(dir(sortCol), desc(customers.id))
    .all();
}

/**
 * K69 点查：与列表同一模糊 WHERE（只收 q），排序固定 updatedAt DESC 并列 id DESC
 *（最近入库的先出现，且不接受 sort/order——点查不给「按条件取集合」的旋钮）。
 */
export function lookupCustomers(
  db: Db,
  query: CustomerLookupQuery,
): { rows: CustomerRow[]; total: number } {
  const where = listWhere({ q: query.q }, 0);
  const rows = db
    .select()
    .from(customers)
    .where(where)
    .orderBy(desc(customers.updatedAt), desc(customers.id))
    .limit(query.pageSize)
    .offset(toOffset(query.page, query.pageSize))
    .all();
  const total = db.select({ value: count() }).from(customers).where(where).get()?.value ?? 0;
  return { rows, total };
}

/** 含软删行（OCC 失败时区分 404 与 409 用） */
export function getCustomerByIdAny(db: Db, id: number): CustomerRow | undefined {
  return db.select().from(customers).where(eq(customers.id, id)).get();
}

export function insertCustomer(db: Db, values: typeof customers.$inferInsert): number {
  return Number(db.insert(customers).values(values).run().lastInsertRowid);
}

/**
 * PATCH 内核 + 行级 OCC（K24）：
 * UPDATE 仅 SET 出现的键（调用方拼好，含 updated_at/updated_by bump），
 * WHERE id=? AND updated_at=? AND deleted_at IS NULL。返回受影响行数。
 */
export function occUpdateCustomer(
  db: Db,
  id: number,
  expectedUpdatedAt: number,
  set: Partial<typeof customers.$inferInsert>,
): number {
  return db
    .update(customers)
    .set(set)
    .where(
      and(
        eq(customers.id, id),
        eq(customers.updatedAt, expectedUpdatedAt),
        isNull(customers.deletedAt),
      ),
    )
    .run().changes;
}

/** 软删：deleted_at=now；返回受影响行数（0 = 不存在或已删）。join 行不剥（K9） */
export function softDeleteCustomer(
  db: Db,
  id: number,
  set: { deletedAt: number; updatedAt: number; updatedBy: number | null },
): number {
  return db
    .update(customers)
    .set(set)
    .where(and(eq(customers.id, id), isNull(customers.deletedAt)))
    .run().changes;
}

/** 无 OCC 触碰 updated_at/updated_by（K46 AI 打标后刷新 OCC 凭证；无并发写场景） */
export function touchCustomer(
  db: Db,
  id: number,
  set: { updatedAt: number; updatedBy: number | null },
): void {
  db.update(customers).set(set).where(eq(customers.id, id)).run();
}

/** AI 打标写回行业（与 touch 同事务；自带 updated_at/updated_by bump，K48 扩展） */
export function updateCustomerIndustry(
  db: Db,
  id: number,
  industry: string,
  set: { updatedAt: number; updatedBy: number | null },
): void {
  db.update(customers).set({ industry, ...set }).where(eq(customers.id, id)).run();
}

/** live 行中 wechat_openid 已被占用则返回该行（excludeId 用于 PATCH 排除自己；K24/可空唯一） */
export function findLiveByWechatOpenid(
  db: Db,
  openid: string,
  excludeId?: number,
): CustomerRow | undefined {
  const conditions = [
    eq(customers.wechatOpenid, openid),
    isNull(customers.deletedAt),
    ...(excludeId !== undefined ? [ne(customers.id, excludeId)] : []),
  ];
  return db
    .select()
    .from(customers)
    .where(and(...conditions))
    .get();
}

/** 返回 ids 中仍然 live 的用户 id 集合（ownerId 校验：软删/不存在 → 422） */
export function findLiveUserIds(db: Db, ids: readonly number[]): Set<number> {
  if (ids.length === 0) return new Set();
  const rows = db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, [...ids]), isNull(users.deletedAt)))
    .all();
  return new Set(rows.map((r) => r.id));
}

/** 返回 ids 中仍然 live 的渠道 id 集合（sourceChannelIds 校验用） */
export function findLiveChannelIds(db: Db, ids: readonly number[]): Set<number> {
  if (ids.length === 0) return new Set();
  const rows = db
    .select({ id: channels.id })
    .from(channels)
    .where(and(inArray(channels.id, [...ids]), isNull(channels.deletedAt)))
    .all();
  return new Set(rows.map((r) => r.id));
}

// ---- join / 子表：按页批量读（避免 N+1）与整表替换 ----

export function listCustomerSocialAccountRows(db: Db, customerIds: readonly number[]) {
  if (customerIds.length === 0) return [];
  return db
    .select()
    .from(customerSocialAccounts)
    .where(inArray(customerSocialAccounts.customerId, [...customerIds]))
    .all();
}

export function listCustomerSourceChannelRows(db: Db, customerIds: readonly number[]) {
  if (customerIds.length === 0) return [];
  return db
    .select()
    .from(customerSourceChannels)
    .where(inArray(customerSourceChannels.customerId, [...customerIds]))
    .all();
}

/** 客户标签 join 行（K45：只 join live 标签，软删标签不展开；按 sort,name 稳定排序） */
export function listCustomerTagRows(
  db: Db,
  customerIds: readonly number[],
): { customerId: number; tagId: number; name: string; scope: string }[] {
  if (customerIds.length === 0) return [];
  return db
    .select({
      customerId: customerTags.customerId,
      tagId: customerTags.tagId,
      name: tags.name,
      scope: tags.scope,
    })
    .from(customerTags)
    .innerJoin(tags, eq(customerTags.tagId, tags.id))
    .where(and(inArray(customerTags.customerId, [...customerIds]), isNull(tags.deletedAt)))
    .orderBy(asc(tags.sort), asc(tags.name))
    .all();
}

/** 整表替换客户社交账号（K41 值数组；调用方负责事务与审计值注入；platform 枚举由 Zod 挡） */
export function replaceCustomerSocialAccounts(
  db: Db,
  customerId: number,
  accounts: readonly { platform: string; account: string }[],
  audit: { createdAt: number; updatedAt: number; createdBy: number | null; updatedBy: number | null },
): void {
  db.delete(customerSocialAccounts).where(eq(customerSocialAccounts.customerId, customerId)).run();
  if (accounts.length === 0) return;
  db.insert(customerSocialAccounts)
    .values(
      accounts.map((a) => ({
        customerId,
        platform: a.platform,
        account: a.account,
        ...audit,
      })),
    )
    .run();
}

/** 整表替换来源渠道 */
export function replaceCustomerSourceChannels(
  db: Db,
  customerId: number,
  channelIds: readonly number[],
): void {
  db.delete(customerSourceChannels).where(eq(customerSourceChannels.customerId, customerId)).run();
  const unique = [...new Set(channelIds)];
  if (unique.length === 0) return;
  db.insert(customerSourceChannels)
    .values(unique.map((channelId) => ({ customerId, channelId })))
    .run();
}

/** 整表替换客户标签（K45；调用方负责事务与审计值注入；tag_id 引用 live 校验在 service） */
export function replaceCustomerTags(
  db: Db,
  customerId: number,
  tagIds: readonly number[],
  audit: { createdAt: number; createdBy: number | null },
): void {
  db.delete(customerTags).where(eq(customerTags.customerId, customerId)).run();
  const unique = [...new Set(tagIds)];
  if (unique.length === 0) return;
  db.insert(customerTags)
    .values(unique.map((tagId) => ({ customerId, tagId, ...audit })))
    .run();
}
