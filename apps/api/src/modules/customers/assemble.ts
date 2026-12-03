// customers 序列化 assembler（K21：JSON 一律 camelCase；GET list 项 = GET one = PATCH 响应）。
// 按设计「列表组装（避免 N+1）」批量拉取：主行之外，社交账号/来源渠道子表各一次 IN 查询，
// live 用户 / live 渠道各一次 IN 查询，内存拼装，禁止 N+1。
// K9：软删的 owner/createdBy 不展开（owner 为 null），子表行保留。
import { and, inArray, isNull } from "drizzle-orm";

import type { Db } from "../../db/client.js";
import { channels, users } from "../../db/schema.js";
import type { DealDto } from "../deals/assemble.js";
import type { DeliveryDto } from "../deliveries/assemble.js";
import type { MaterialDto } from "../materials/assemble.js";
import type { CustomerMaintenanceRecordDto } from "../customer-records/assemble.js";
import {
  assembleIdentitiesByCustomerId,
  type CustomerIdentityDto,
} from "../identities/assemble.js";
import type { UserRef } from "../users/assemble.js";
import {
  listCustomerSocialAccountRows,
  listCustomerSourceChannelRows,
  listCustomerTagRows,
  type CustomerRow,
} from "./repo.js";

export interface ChannelRef {
  id: number;
  name: string;
}

export interface SocialAccountRef {
  platform: string;
  account: string;
}

/** K45 客户标签 ref（scope 供前端按分类上色） */
export interface TagRef {
  id: number;
  name: string;
  scope: string;
}

export interface CustomerDto {
  id: number;
  nickname: string;
  realName: string | null;
  title: string | null;
  phone: string | null;
  wechat: string | null;
  country: string | null;
  city: string | null;
  industry: string | null;
  originStory: string | null;
  notes: string | null;
  customerType: string;
  wechatOpenid: string | null;
  lastFollowedAt: number | null;
  socialAccounts: SocialAccountRef[];
  tags: TagRef[];
  /** K70：客户内部身份（会籍）列表，按在期优先 + tier 降序 */
  identities: CustomerIdentityDto[];
  owner: UserRef | null;
  sourceChannels: ChannelRef[];
  createdAt: number;
  updatedAt: number;
  createdBy: UserRef | null;
  updatedBy: UserRef | null;
}

/**
 * K69 客户点查投影（GET /customers/lookup）：只回「把人选出来」够用的字段，联系方式一律脱敏。
 * 完整字段走 GET /customers/:id（customers.read）——点查面窄、详情面按点且另有限速。
 */
export interface CustomerLookupDto {
  id: number;
  nickname: string;
  customerType: string;
  city: string | null;
  /** 留尾 4 位；长度 ≤4 全遮；无值为 null */
  phoneMasked: string | null;
  /** 首尾各 2 位；长度 ≤4 全遮；无值为 null */
  wechatMasked: string | null;
}

/** 联系方式脱敏（点查投影专用）：空白视为无值；≤4 位全遮，避免短号被整段认出 */
export function maskContact(value: string | null, keep: "tail" | "ends"): string | null {
  const s = value?.trim() ?? "";
  if (s === "") return null;
  if (s.length <= 4) return "*".repeat(s.length);
  return keep === "tail" ? `****${s.slice(-4)}` : `${s.slice(0, 2)}***${s.slice(-2)}`;
}

/** 行 → 点查投影（纯映射，不查库） */
export function assembleCustomerLookups(rows: readonly CustomerRow[]): CustomerLookupDto[] {
  return rows.map((r) => ({
    id: r.id,
    nickname: r.nickname,
    customerType: r.customerType,
    city: r.city,
    phoneMasked: maskContact(r.phone, "tail"),
    wechatMasked: maskContact(r.wechat, "ends"),
  }));
}

export function assembleCustomers(
  db: Db,
  rows: readonly CustomerRow[],
  now = Date.now(),
): CustomerDto[] {
  const customerIds = rows.map((r) => r.id);

  // 第 2 步：社交账号 / 来源渠道 / 标签 / 内部身份 子表各一次批量查
  const socialRows = listCustomerSocialAccountRows(db, customerIds);
  const sourceRows = listCustomerSourceChannelRows(db, customerIds);
  const tagRows = listCustomerTagRows(db, customerIds);
  const identitiesByCustomer = assembleIdentitiesByCustomerId(db, customerIds, now);

  // 第 3 步：live 用户（owner/createdBy/updatedBy 展开，软删不展开 → null）
  const userIds = new Set<number>();
  for (const row of rows) {
    if (row.ownerId !== null) userIds.add(row.ownerId);
    if (row.createdBy !== null) userIds.add(row.createdBy);
    if (row.updatedBy !== null) userIds.add(row.updatedBy);
  }
  const userRefs = new Map<number, UserRef>();
  if (userIds.size > 0) {
    const found = db
      .select({ id: users.id, nickname: users.nickname })
      .from(users)
      .where(and(inArray(users.id, [...userIds]), isNull(users.deletedAt)))
      .all();
    for (const u of found) userRefs.set(u.id, u);
  }

  // 第 4 步：live 渠道（sourceChannels 展开）
  const channelIds = new Set<number>();
  for (const r of sourceRows) channelIds.add(r.channelId);
  const channelRefs = new Map<number, ChannelRef>();
  if (channelIds.size > 0) {
    const found = db
      .select({ id: channels.id, name: channels.name })
      .from(channels)
      .where(and(inArray(channels.id, [...channelIds]), isNull(channels.deletedAt)))
      .all();
    for (const c of found) channelRefs.set(c.id, c);
  }

  const socialByCustomer = new Map<number, SocialAccountRef[]>();
  for (const s of socialRows) {
    const list = socialByCustomer.get(s.customerId) ?? [];
    list.push({ platform: s.platform, account: s.account });
    socialByCustomer.set(s.customerId, list);
  }

  // 标签按 sort,name 已排序（repo），直接按 customerId 分组
  const tagsByCustomer = new Map<number, TagRef[]>();
  for (const t of tagRows) {
    const list = tagsByCustomer.get(t.customerId) ?? [];
    list.push({ id: t.tagId, name: t.name, scope: t.scope });
    tagsByCustomer.set(t.customerId, list);
  }

  // join 行保留但目标已软删 → 不展开（幽灵归属人不能冒充活人，K9）
  const channelsByCustomer = (rows: readonly { customerId: number; channelId: number }[]) => {
    const map = new Map<number, ChannelRef[]>();
    for (const r of rows) {
      const ref = channelRefs.get(r.channelId);
      if (!ref) continue;
      const list = map.get(r.customerId) ?? [];
      list.push(ref);
      map.set(r.customerId, list);
    }
    return map;
  };
  const sourceByCustomer = channelsByCustomer(sourceRows);

  const userRef = (id: number | null): UserRef | null =>
    id === null ? null : (userRefs.get(id) ?? null);

  return rows.map((row) => ({
    id: row.id,
    nickname: row.nickname,
    realName: row.realName,
    title: row.title,
    phone: row.phone,
    wechat: row.wechat,
    country: row.country,
    city: row.city,
    industry: row.industry,
    originStory: row.originStory,
    notes: row.notes,
    customerType: row.customerType,
    wechatOpenid: row.wechatOpenid,
    lastFollowedAt: row.lastFollowedAt,
    socialAccounts: socialByCustomer.get(row.id) ?? [],
    tags: tagsByCustomer.get(row.id) ?? [],
    identities: identitiesByCustomer.get(row.id) ?? [],
    owner: userRef(row.ownerId),
    sourceChannels: sourceByCustomer.get(row.id) ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: userRef(row.createdBy),
    updatedBy: userRef(row.updatedBy),
  }));
}

export function assembleCustomer(db: Db, row: CustomerRow, now = Date.now()): CustomerDto {
  return assembleCustomers(db, [row], now)[0]!;
}

// K47 客户总览 DTO（customer + 统计 + 消费记录 + 当前有效圈子；K54 + 交付资料；K55 + 维护记录）
export interface CustomerStatsDto {
  dealCount: number;
  paidTotalCents: number;
  lastDealAt: number | null;
  /** K54：该客户 M2M 关联的 live 资料数 */
  materialCount: number;
  /** K55：该客户的 live 维护记录数 */
  maintenanceRecordCount: number;
}

export interface CustomerOverviewDto {
  customer: CustomerDto;
  stats: CustomerStatsDto;
  deals: DealDto[];
  circles: DeliveryDto[];
  /** K54：该客户的 live 交付资料（updatedAt desc，列表版 DTO 不含 content） */
  materials: MaterialDto[];
  /** K55：该客户 live 维护记录（happenedAt desc，最新 N 条） */
  maintenanceRecords: CustomerMaintenanceRecordDto[];
}
