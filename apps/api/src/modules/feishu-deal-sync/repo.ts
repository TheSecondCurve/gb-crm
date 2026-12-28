// K72 飞书成交同步的专用写入/查询（deals/repo 之外的增量）：
// 同步场景无 OCC（任务单写者，更新走读改写）、join 行只追加，故单列本文件。
// 匹配纪律：source_ref 精确（含软删，命中软删跳过不复活）→ order_no（live，无 source 才收养）。
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";

import type { Db } from "../../db/client.js";
import { channelOwners, customers, customerSourceChannels, deals } from "../../db/schema.js";
import type { DealRow } from "../deals/repo.js";
import type { CustomerRow } from "../customers/repo.js";

/** 按 source_ref 查任意成交（含软删）：软删命中 → 调用方跳过（不复活、不新建） */
export function findAnyBySourceRef(db: Db, sourceType: string, sourceRef: string): DealRow | undefined {
  return db
    .select()
    .from(deals)
    .where(and(eq(deals.sourceType, sourceType), eq(deals.sourceRef, sourceRef)))
    .get();
}

/** K75 删行退款清扫专用：列出指定来源的全部 live `stage=paid` 成交（含 `source_ref` 过滤由调用方判） */
export function listLivePaidBySourceType(db: Db, sourceType: string): DealRow[] {
  return db
    .select()
    .from(deals)
    .where(and(eq(deals.sourceType, sourceType), eq(deals.stage, "paid"), isNull(deals.deletedAt)))
    .orderBy(asc(deals.id))
    .all();
}

/** order_no 精确找 live 成交（最老优先）。返回 { deal, hasSource }：hasSource=true 表示已被其它来源引用（冲突） */
export function findLiveByOrderNo(db: Db, orderNo: string): { deal: DealRow; hasSource: boolean } | undefined {
  const rows = db
    .select()
    .from(deals)
    .where(and(eq(deals.orderNo, orderNo), isNull(deals.deletedAt)))
    .orderBy(asc(deals.id))
    .all();
  const first = rows[0];
  if (!first) return undefined;
  return { deal: first, hasSource: first.sourceType !== null || first.sourceRef !== null };
}

/** 手机号精确匹配最老的 live 客户（客户挂起判定用；飞书报单不做 openid 关联） */
export function findLiveCustomerByPhone(db: Db, phone: string): CustomerRow | undefined {
  return db
    .select()
    .from(customers)
    .where(and(eq(customers.phone, phone), isNull(customers.deletedAt)))
    .orderBy(asc(customers.id))
    .limit(1)
    .get();
}

/** 渠道的归属人集合（channel_owners 无审计列、无软删；恰 1 人才可确定归属，0/多人由调用方留空） */
export function findChannelOwnerIds(db: Db, channelId: number): number[] {
  return db
    .select({ userId: channelOwners.userId })
    .from(channelOwners)
    .where(eq(channelOwners.channelId, channelId))
    .all()
    .map((r) => r.userId);
}

/** 追加客户来源渠道（已存在则不动；join 行无审计列） */
export function ensureCustomerSourceChannel(db: Db, customerId: number, channelId: number): void {
  db.insert(customerSourceChannels)
    .values({ customerId, channelId })
    .onConflictDoNothing()
    .run();
}

// ---- K72 客户三级模糊匹配（手机号 → 精确昵称/姓名 → 子串），全部只看 live 行 ----

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => "\\" + m);
}

/** 精确：nickname 或 real_name 等值 */
export function findLiveCustomersByExactName(db: Db, name: string): CustomerRow[] {
  return db
    .select()
    .from(customers)
    .where(
      and(
        or(eq(customers.nickname, name), eq(customers.realName, name)),
        isNull(customers.deletedAt),
      ),
    )
    .orderBy(asc(customers.id))
    .all();
}

/** 子串：name 是 nickname / real_name 的子串（记录名 ⊂ 档案名），最小长度 2 由调用方把关 */
export function findLiveCustomersByNameSubstring(db: Db, name: string): CustomerRow[] {
  const pattern = `%${escapeLike(name)}%`;
  return db
    .select()
    .from(customers)
    .where(
      and(
        or(
          sql`${customers.nickname} LIKE ${pattern} ESCAPE '\\'`,
          sql`${customers.realName} LIKE ${pattern} ESCAPE '\\'`,
        ),
        isNull(customers.deletedAt),
      ),
    )
    .orderBy(asc(customers.id))
    .all();
}
