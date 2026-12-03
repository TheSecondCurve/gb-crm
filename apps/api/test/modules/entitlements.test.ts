// K71 客户权益台账全链路测试：
// - RBAC（admin/operator 全量；assistant 只读；intern 一律 403）
// - 录入 / 调整 / 核销 / 撤销核销 / 作废 / 软删 + 全操作留痕（entitlement_events append-only）
// - 核销后自动回填 deals.delivery_date、撤销后回滚、人工填写的值永不覆盖
// - 列表筛选 / 汇总统计 / 操作记录查询 / 存量转化（预览 + 幂等执行）
// - v_customer_entitlements 视图经 Agent SQL 直查；SQL 写路径直写权益表被拦
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { loginAs, seedUser, testEnv } from "../helpers/auth.js";
import { createTmpDb, type TmpDb } from "../helpers/tmp-db.js";

// 上海时间 2026-10-01 12:00:00
const NOW = Date.UTC(2026, 9, 1, 4, 0, 0);
const DAY = 86_400_000;
const END_2026 = Date.UTC(2027, 6, 31, 15, 59, 59, 999); // 2027-07-31 23:59:59.999+08

let tmp: TmpDb;
let clock: { t: number };
let app: FastifyInstance;

beforeEach(() => {
  tmp = createTmpDb();
  clock = { t: NOW };
  app = buildApp({ env: testEnv(), db: tmp.db, now: () => clock.t, gcProbability: 0 });
});

afterEach(async () => {
  await app.close();
  tmp.cleanup();
});

async function loginAsRole(
  role: "admin" | "operator" | "assistant" | "intern",
  username = `u-${role}`,
): Promise<{ id: number; cookie: string }> {
  const id = await seedUser(tmp.db, { username, systemRole: role, nickname: `昵称-${role}` });
  const cookie = await loginAs(app, username, "password123");
  return { id, cookie };
}

type JsonBody = Record<string, unknown>;
const get = (url: string, cookie: string) =>
  app.inject({ method: "GET", url, headers: { cookie } });
const post = (url: string, cookie: string, payload?: JsonBody) =>
  app.inject({ method: "POST", url, headers: { cookie }, ...(payload ? { payload } : {}) });
const patch = (url: string, cookie: string, payload: JsonBody) =>
  app.inject({ method: "PATCH", url, headers: { cookie }, payload });
const del = (url: string, cookie: string) =>
  app.inject({ method: "DELETE", url, headers: { cookie } });

interface EntDto {
  id: number;
  customerId: number;
  title: string;
  totalCount: number;
  usedCount: number;
  remainingCount: number;
  status: string;
  source: string;
  dealId: number | null;
  updatedAt: number;
}

async function seedCustomer(cookie: string, nickname: string, extra: JsonBody = {}) {
  const res = await post("/api/v1/customers", cookie, { nickname, ...extra });
  return res.json().data as { id: number; nickname: string };
}

async function grant(cookie: string, body: JsonBody): Promise<EntDto> {
  const res = await post("/api/v1/entitlements", cookie, body);
  expect(res.statusCode).toBe(201);
  return res.json().data;
}

describe("K71 RBAC", () => {
  it("assistant 只读；intern 一律 403；operator 可写", async () => {
    const admin = await loginAsRole("admin");
    const op = await loginAsRole("operator");
    const asst = await loginAsRole("assistant");
    const intern = await loginAsRole("intern");
    const c = await seedCustomer(admin.cookie, "甲");

    for (const u of [asst, op]) {
      expect((await get("/api/v1/entitlements", u.cookie)).statusCode).toBe(200);
      expect((await get("/api/v1/entitlements/summary", u.cookie)).statusCode).toBe(200);
      expect((await get("/api/v1/entitlements/events", u.cookie)).statusCode).toBe(200);
    }
    expect((await get("/api/v1/entitlements", intern.cookie)).statusCode).toBe(403);
    expect((await get("/api/v1/entitlements/summary", intern.cookie)).statusCode).toBe(403);
    expect((await get("/api/v1/entitlements/events", intern.cookie)).statusCode).toBe(403);

    const body = { customerId: c.id, title: "1v1 咨询" };
    expect((await post("/api/v1/entitlements", asst.cookie, body)).statusCode).toBe(403);
    expect((await post("/api/v1/entitlements", intern.cookie, body)).statusCode).toBe(403);
    const ent = await grant(op.cookie, body);
    expect(ent.source).toBe("manual");
    expect(ent.remainingCount).toBe(1);

    expect(
      (await post(`/api/v1/entitlements/${ent.id}/redeem`, asst.cookie, {})).statusCode,
    ).toBe(403);
    expect((await post(`/api/v1/entitlements/${ent.id}/redeem`, op.cookie, {})).statusCode).toBe(
      200,
    );
    expect(
      (
        await get(`/api/v1/customers/${c.id}/entitlements`, intern.cookie)
      ).statusCode,
    ).toBe(403);
  });
});

describe("K71 录入 / 核销 / 撤销 / 留痕 / 回填 deals.delivery_date", () => {
  it("全生命周期 + 操作记录可追溯 + 成交交付日期自动回填与回滚", async () => {
    const { cookie } = await loginAsRole("admin");
    const c = await seedCustomer(cookie, "林女士");
    const productId = (
      await post("/api/v1/products", cookie, { name: "咨询三次卡", productType: "c_consulting" })
    ).json().data.id;
    const deal = (
      await post("/api/v1/deals", cookie, {
        customerId: c.id,
        productId,
        stage: "paid",
        dealDate: NOW - 10 * DAY,
      })
    ).json().data;

    // 录入 3 次权益并关联成交
    const ent = await grant(cookie, {
      customerId: c.id,
      title: "1v1 商业咨询",
      totalCount: 3,
      dealId: deal.id,
      productId,
      note: "咨询三次卡",
    });
    expect(ent.source).toBe("deal");
    expect(ent.status).toBe("active");

    // 成交录入校验：成交客户与权益客户不一致 → 422
    const other = await seedCustomer(cookie, "另一个客户");
    expect(
      (
        await post("/api/v1/entitlements", cookie, {
          customerId: other.id,
          title: "错误关联",
          dealId: deal.id,
        })
      ).statusCode,
    ).toBe(422);

    // 首次核销 1 次 → 自动回填成交 delivery_date
    const redeemAt = NOW - 2 * DAY;
    const r1 = await post(`/api/v1/entitlements/${ent.id}/redeem`, cookie, {
      quantity: 1,
      redeemedAt: redeemAt,
      note: "第一次咨询",
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.json().data.usedCount).toBe(1);
    expect(r1.json().data.remainingCount).toBe(2);
    const dealAfter = (await get(`/api/v1/deals/${deal.id}`, cookie)).json().data;
    expect(dealAfter.deliveryDate).toBe(redeemAt);

    // 再核销 2 次 → 用完
    const r2 = await post(`/api/v1/entitlements/${ent.id}/redeem`, cookie, { quantity: 2 });
    expect(r2.json().data.status).toBe("exhausted");
    expect(r2.json().data.remainingCount).toBe(0);

    // 用完后继续核销 → 409
    expect((await post(`/api/v1/entitlements/${ent.id}/redeem`, cookie, {})).statusCode).toBe(409);

    // 详情：含核销流水与操作记录
    const detail = (await get(`/api/v1/entitlements/${ent.id}`, cookie)).json().data;
    // 流水按使用时间倒序：[0] 是后一笔（quantity=2），[1] 是补录的第一次（quantity=1）
    expect(detail.redemptions).toHaveLength(2);
    expect(detail.redemptions[0].quantity).toBe(2);
    expect(detail.redemptions[1].quantity).toBe(1);
    // 操作记录最新在前（同 K55 维护记录惯例）
    expect(detail.events.map((e: { eventType: string }) => e.eventType)).toEqual([
      "redeem",
      "redeem",
      "create",
    ]);

    // 撤销第二次核销（原因必填）→ 余额退回 2 次
    const second = detail.redemptions[0];
    expect(
      (
        await post(
          `/api/v1/entitlements/redemptions/${second.id}/revoke`,
          cookie,
          { reason: "" },
        )
      ).statusCode,
    ).toBe(422);
    const rv = await post(`/api/v1/entitlements/redemptions/${second.id}/revoke`, cookie, {
      reason: "误操作，重复核销",
    });
    expect(rv.statusCode).toBe(200);
    // 回归：撤销接口的响应体必须是扣减后的新值（曾回显更新前的旧余额）
    expect(rv.json().data).toMatchObject({ usedCount: 1, remainingCount: 2, status: "active" });
    // 与库里一致
    const storedAfterRevoke = (await get(`/api/v1/entitlements/${ent.id}`, cookie)).json().data.entitlement;
    expect(storedAfterRevoke).toMatchObject({ usedCount: 1, remainingCount: 2, status: "active" });
    // 重复撤销 → 409
    expect(
      (
        await post(`/api/v1/entitlements/redemptions/${second.id}/revoke`, cookie, {
          reason: "再来一次",
        })
      ).statusCode,
    ).toBe(409);

    // 撤销首次核销 → 无有效核销 → 成交 delivery_date 回滚为空
    const first = detail.redemptions[1];
    const rv2 = await post(`/api/v1/entitlements/redemptions/${first.id}/revoke`, cookie, {
      reason: "日期录错，重新核销",
    });
    expect(rv2.json().data.usedCount).toBe(0);
    const dealCleared = (await get(`/api/v1/deals/${deal.id}`, cookie)).json().data;
    expect(dealCleared.deliveryDate).toBeNull();

    // 人工填写的 delivery_date 永不被覆盖或清空
    const manualDate = NOW - 5 * DAY;
    const manualPatch = await patch(`/api/v1/deals/${deal.id}`, cookie, {
      deliveryDate: manualDate,
      updatedAt: dealCleared.updatedAt,
    });
    expect(manualPatch.statusCode).toBe(200);
    await post(`/api/v1/entitlements/${ent.id}/redeem`, cookie, { quantity: 1 });
    const dealManualKept = (await get(`/api/v1/deals/${deal.id}`, cookie)).json().data;
    expect(dealManualKept.deliveryDate).toBe(manualDate);

    // 操作记录：完整可追溯（create + 3 redeem + 2 revoke）
    const events = (
      await get(`/api/v1/entitlements/events?customerId=${c.id}&pageSize=50`, cookie)
    ).json();
    expect(events.data.map((e: { eventType: string }) => e.eventType)).toEqual([
      "redeem",
      "revoke",
      "revoke",
      "redeem",
      "redeem",
      "create",
    ]);
    const revokeEvent = events.data.find((e: { eventType: string }) => e.eventType === "revoke");
    expect(revokeEvent.data.reason).toBe("日期录错，重新核销");

    // redeem 事件带服务端判定的撤销状态：三笔核销中两笔已撤销，一笔仍有效
    const redeemEvents = (
      await get(`/api/v1/entitlements/events?customerId=${c.id}&eventType=redeem`, cookie)
    ).json().data as { redemptionId: number; revoked: boolean | null }[];
    expect(redeemEvents.map((x) => x.revoked).sort()).toEqual([false, true, true]);
    expect(redeemEvents.every((x) => typeof x.redemptionId === "number")).toBe(true);

    // 按eventType过滤
    const onlyRedeem = (
      await get(`/api/v1/entitlements/events?customerId=${c.id}&eventType=redeem`, cookie)
    ).json();
    expect(onlyRedeem.data).toHaveLength(3);

    // 调整：总次数不得小于已用次数
    const cur = (await get(`/api/v1/entitlements/${ent.id}`, cookie)).json().data.entitlement;
    expect(
      (
        await patch(`/api/v1/entitlements/${ent.id}`, cookie, {
          totalCount: 0,
          updatedAt: cur.updatedAt,
        })
      ).statusCode,
    ).toBe(422);
    clock.t += 1000;
    const adj = await patch(`/api/v1/entitlements/${ent.id}`, cookie, {
      totalCount: 5,
      expiresAt: END_2026,
      updatedAt: cur.updatedAt,
    });
    expect(adj.statusCode).toBe(200);
    expect(adj.json().data.totalCount).toBe(5);
    expect(adj.json().data.remainingCount).toBe(4);
    const updateEvent = (
      await get(`/api/v1/entitlements/events?entitlementId=${ent.id}&eventType=update`, cookie)
    ).json().data[0];
    expect(updateEvent.data.changes.totalCount).toEqual([3, 5]);

    // 作废（原因必填）→ 不可再核销
    expect((await post(`/api/v1/entitlements/${ent.id}/void`, cookie, { reason: "" })).statusCode).toBe(422);
    const voided = await post(`/api/v1/entitlements/${ent.id}/void`, cookie, { reason: "客户退款" });
    expect(voided.statusCode).toBe(200);
    expect(voided.json().data.status).toBe("voided");
    expect((await post(`/api/v1/entitlements/${ent.id}/redeem`, cookie, {})).statusCode).toBe(409);

    // 软删（留痕 delete）→ 列表默认不再出现，但操作记录仍可追溯
    expect((await del(`/api/v1/entitlements/${ent.id}?reason=录错重填`, cookie)).statusCode).toBe(204);
    expect((await get(`/api/v1/entitlements/${ent.id}`, cookie)).statusCode).toBe(404);
    const afterDelete = (
      await get(`/api/v1/entitlements/events?entitlementId=${ent.id}`, cookie)
    ).json().data;
    expect(afterDelete[0].eventType).toBe("delete");
    expect(afterDelete[0].data.reason).toBe("录错重填");
  });

  it("过期权益不可核销；核销可挂交付单且校验客户在交付单中", async () => {
    const { cookie } = await loginAsRole("admin");
    const c1 = await seedCustomer(cookie, "交付客户");
    const c2 = await seedCustomer(cookie, "场外客户");

    // 过期
    const expiredEnt = await grant(cookie, {
      customerId: c1.id,
      title: "已过期咨询",
      expiresAt: NOW - DAY,
    });
    expect(expiredEnt.status).toBe("expired");
    expect((await post(`/api/v1/entitlements/${expiredEnt.id}/redeem`, cookie, {})).statusCode).toBe(409);

    const dtId = (
      await post("/api/v1/delivery-types", cookie, { name: "商业咨询", kind: "consulting" })
    ).json().data.id;
    const delivery = (
      await post("/api/v1/deliveries", cookie, {
        deliveryTypeId: dtId,
        name: "10 月咨询",
        startsAt: NOW,
        endsAt: NOW + DAY,
        customerIds: [c1.id],
      })
    ).json().data;

    const ent = await grant(cookie, {
      customerId: c2.id,
      title: "场外客户权益",
      deliveryTypeId: dtId,
    });
    // 客户不在交付单中 → 422
    expect(
      (await post(`/api/v1/entitlements/${ent.id}/redeem`, cookie, { deliveryId: delivery.id })).statusCode,
    ).toBe(422);

    const ent1 = await grant(cookie, { customerId: c1.id, title: "交付客户权益" });
    const ok = await post(`/api/v1/entitlements/${ent1.id}/redeem`, cookie, {
      deliveryId: delivery.id,
    });
    expect(ok.statusCode).toBe(200);
    const detail = (await get(`/api/v1/entitlements/${ent1.id}`, cookie)).json().data;
    expect(detail.redemptions[0].deliveryId).toBe(delivery.id);
    expect(detail.redemptions[0].deliveryName).toBe("10 月咨询");
  });
});

describe("K71 列表筛选 / 汇总统计 / 存量转化 / 视图 / SQL 绊线", () => {
  it("列表筛选 + 汇总 + 客户列表 entitlementStatus 过滤", async () => {
    const { cookie } = await loginAsRole("admin");
    const opUserId = await seedUser(tmp.db, { username: "op-owner", systemRole: "operator", nickname: "运营A" });
    const c1 = await seedCustomer(cookie, "私董甲", { ownerId: opUserId });
    const c2 = await seedCustomer(cookie, "普通乙");
    const productId = (
      await post("/api/v1/products", cookie, { name: "下午茶", productType: "campaign" })
    ).json().data.id;
    const dtId = (await post("/api/v1/delivery-types", cookie, { name: "活动", kind: "activity" })).json().data.id;

    await grant(cookie, { customerId: c1.id, title: "下午茶名额", productId, deliveryTypeId: dtId, expiresAt: NOW + 10 * DAY });
    const usedUp = await grant(cookie, { customerId: c1.id, title: "已用完咨询", totalCount: 1 });
    expect((await post(`/api/v1/entitlements/${usedUp.id}/redeem`, cookie, {})).statusCode).toBe(200);
    await grant(cookie, { customerId: c2.id, title: "长期权益", totalCount: 5 });
    await grant(cookie, { customerId: c2.id, title: "快过期权益", expiresAt: NOW + 5 * DAY });
    await grant(cookie, { customerId: c2.id, title: "已过期权益", expiresAt: NOW - DAY });

    const list = (await get("/api/v1/entitlements?pageSize=50", cookie)).json();
    // 默认 status=active：3 条（已过期、已用完都不算待核销）
    expect(list.data.map((x: EntDto) => x.title).sort()).toEqual(["下午茶名额", "快过期权益", "长期权益"]);
    expect(list.meta.total).toBe(3);

    const exhausted = (await get("/api/v1/entitlements?status=exhausted", cookie)).json();
    expect(exhausted.data.map((x: EntDto) => x.title)).toEqual(["已用完咨询"]);

    const expired = (await get("/api/v1/entitlements?status=expired", cookie)).json();
    expect(expired.data.map((x: EntDto) => x.title)).toEqual(["已过期权益"]);

    // 默认 status=active：运营A 名下待核销仅「下午茶名额」（「已用完咨询」已核销不算）
    const byOwner = (await get(`/api/v1/entitlements?ownerId=${opUserId}`, cookie)).json();
    expect(byOwner.data.map((x: EntDto) => x.title)).toEqual(["下午茶名额"]);

    const byProduct = (await get(`/api/v1/entitlements?productId=${productId}`, cookie)).json();
    expect(byProduct.data.map((x: EntDto) => x.title)).toEqual(["下午茶名额"]);

    const byType = (await get(`/api/v1/entitlements?deliveryTypeId=${dtId}`, cookie)).json();
    expect(byType.data.map((x: EntDto) => x.title)).toEqual(["下午茶名额"]);

    const expiring = (await get("/api/v1/entitlements?expiringWithinDays=7", cookie)).json();
    expect(expiring.data.map((x: EntDto) => x.title)).toEqual(["快过期权益"]);

    const search = (await get("/api/v1/entitlements?q=长期", cookie)).json();
    expect(search.data.map((x: EntDto) => x.title)).toEqual(["长期权益"]);

    const batchCustomers = (
      await get(`/api/v1/entitlements?customerIds=${c1.id},${c2.id}&pageSize=50`, cookie)
    ).json();
    expect(batchCustomers.data).toHaveLength(3);

    // 单客户快捷端点返回该客户全部状态权益（含已用完/已过期）
    const singleCustomer = (await get(`/api/v1/customers/${c2.id}/entitlements`, cookie)).json();
    expect(singleCustomer.data).toHaveLength(3);
    const singleC1 = (await get(`/api/v1/customers/${c1.id}/entitlements`, cookie)).json();
    expect(singleC1.data).toHaveLength(2);

    // 汇总统计（与列表同 WHERE）
    const summary = (await get("/api/v1/entitlements/summary", cookie)).json().data;
    expect(summary.byStatus.active).toEqual({ count: 3, remainingCount: 7 });
    expect(summary.byStatus.exhausted.count).toBe(1);
    expect(summary.byStatus.expired.count).toBe(1);
    expect(summary.byStatus.voided.count).toBe(0);
    // 5 天后 + 10 天后到期 → 2 条
    expect(summary.expiringSoon).toEqual({ withinDays: 30, count: 2, remainingCount: 2 });
    const productRow = summary.byProduct.find((r: { productId: number | null }) => r.productId === productId);
    expect(productRow.count).toBe(1);
    // 分组聚合只计待核销：运营A 名下 active 仅「下午茶名额」
    const ownerRow = summary.byOwner.find((r: { ownerId: number | null }) => r.ownerId === opUserId);
    expect(ownerRow).toMatchObject({ ownerId: opUserId, ownerName: "运营A", count: 1, remainingCount: 1 });

    // 客户列表 entitlementStatus 过滤
    const withActive = (await get("/api/v1/customers?entitlementStatus=active&pageSize=50", cookie)).json();
    expect(withActive.data.map((x: { id: number }) => x.id).sort()).toEqual([c1.id, c2.id].sort());
  });

  it("存量转化：预览 + 幂等执行 + 仅限未交付成交", async () => {
    const { cookie } = await loginAsRole("admin");
    const c = await seedCustomer(cookie, "存量客户");
    const productId = (
      await post("/api/v1/products", cookie, { name: "历史咨询", productType: "c_consulting" })
    ).json().data.id;
    const d1 = (
      await post("/api/v1/deals", cookie, { customerId: c.id, productId, stage: "paid", dealDate: NOW - 30 * DAY })
    ).json().data;
    const d2 = (
      await post("/api/v1/deals", cookie, { customerId: c.id, productId, stage: "gift", dealDate: NOW - 20 * DAY })
    ).json().data;
    // 已填交付日期 → 不算候选
    await post("/api/v1/deals", cookie, {
      customerId: c.id,
      productId,
      stage: "paid",
      dealDate: NOW - 10 * DAY,
      deliveryDate: NOW - 5 * DAY,
    });
    // 已退款 → 不算候选
    await post("/api/v1/deals", cookie, { customerId: c.id, productId, stage: "refunded", dealDate: NOW - 8 * DAY });

    const preview = (await get("/api/v1/entitlements/convert/preview", cookie)).json().data;
    expect(preview.map((x: { dealId: number }) => x.dealId).sort()).toEqual([d1.id, d2.id].sort());

    const converted = await post("/api/v1/entitlements/convert", cookie, {});
    expect(converted.statusCode).toBe(200);
    expect(converted.json().data.converted).toBe(2);

    // 幂等：再次预览为空
    const preview2 = (await get("/api/v1/entitlements/convert/preview", cookie)).json().data;
    expect(preview2).toHaveLength(0);
    const again = await post("/api/v1/entitlements/convert", cookie, {});
    expect(again.json().data.converted).toBe(0);

    const list = (await get(`/api/v1/entitlements?customerId=${c.id}`, cookie)).json().data;
    expect(list).toHaveLength(2);
    expect(list[0].source).toBe("deal");
    expect(list[0].title).toBe("历史咨询");
    const events = (await get(`/api/v1/entitlements/events?eventType=create&customerId=${c.id}`, cookie)).json().data;
    expect(events).toHaveLength(2);
    expect(events[0].data.convertedFromDealId).toBeGreaterThan(0);

    // assistant 无权转化
    const asst = await loginAsRole("assistant");
    expect((await get("/api/v1/entitlements/convert/preview", asst.cookie)).statusCode).toBe(403);
    expect((await post("/api/v1/entitlements/convert", asst.cookie, {})).statusCode).toBe(403);
  });

  it("Agent SQL：只读视图可查；直写权益三表被拦 403", async () => {
    const { cookie } = await loginAsRole("admin");
    const c = await seedCustomer(cookie, "视图客户");
    await grant(cookie, { customerId: c.id, title: "视图权益" });
    await grant(cookie, { customerId: c.id, title: "过期权益", expiresAt: NOW - DAY });

    const tokenRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/tokens",
      payload: { username: "u-admin", password: "password123", scope: "write", name: "t" },
    });
    const bearer = `Bearer ${tokenRes.json().data.token as string}`;
    const sql = (statement: string) =>
      app.inject({
        method: "POST",
        url: "/api/v1/agent/sql",
        headers: { authorization: bearer },
        payload: { sql: statement },
      });

    const view = await sql("SELECT title, remaining_count, status FROM v_customer_entitlements ORDER BY id");
    expect(view.statusCode).toBe(200);
    const rows = view.json().data.rows as unknown[][];
    expect(rows[0]).toEqual(["视图权益", 1, "active"]);
    expect(rows[1]).toEqual(["过期权益", 1, "expired"]);

    // 写路径绊线
    // 以下写法 SQLite 均实测接受为对权益表的写（注释在表名前后、大小写、引号、schema 前缀、
    // 方括号/反引号、WITH 开头的写语句）——绊线必须全部拦下。
    // 注：表名中间插注释（customer_/**/entitlements）在 SQLite 本身是语法错误，不构成绕过。
    for (const statement of [
      "UPDATE customer_entitlements SET used_count = 0",
      "INSERT INTO entitlement_redemptions (entitlement_id, quantity, redeemed_at, created_at) VALUES (1, 1, 1, 1)",
      "DELETE FROM entitlement_events",
      "UPDATE customer_entitlements/**/ SET title = 'x'",
      "UPDATE customer_entitlements -- 行注释\nSET title = 'x'",
      "UPDATE CUSTOMER_ENTITLEMENTS SET title = 'x'",
      'UPDATE "customer_entitlements" SET title = \'x\'',
      "UPDATE main.customer_entitlements SET title = 'x'",
      "UPDATE [customer_entitlements] SET title = 'x'",
      "UPDATE `customer_entitlements` SET title = 'x'",
      "WITH x AS (SELECT 1) DELETE FROM entitlement_events",
    ]) {
      const res = await sql(statement);
      expect(res.statusCode, statement).toBe(403);
    }
    // 其它表写入不受影响；只读查权益流水表也放行
    const other = await sql("UPDATE customers SET notes = '正常可写' WHERE id = 1");
    expect(other.statusCode).toBe(200);
    const readOnly = await sql("SELECT COUNT(*) AS n FROM entitlement_events");
    expect(readOnly.statusCode).toBe(200);
  });
});
