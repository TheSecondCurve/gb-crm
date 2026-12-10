// K73 客户 × 权益矩阵：客户分页、全局动态列、active 剩余聚合与事务型单元格调整。
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { loginAs, seedUser, testEnv } from "../helpers/auth.js";
import { createTmpDb, type TmpDb } from "../helpers/tmp-db.js";

const NOW = Date.UTC(2026, 9, 1, 4, 0, 0);
const DAY = 86_400_000;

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

type JsonBody = Record<string, unknown>;
const get = (url: string, cookie: string) => app.inject({ method: "GET", url, headers: { cookie } });
const post = (url: string, cookie: string, payload?: JsonBody) =>
  app.inject({ method: "POST", url, headers: { cookie }, ...(payload ? { payload } : {}) });
const patch = (url: string, cookie: string, payload: JsonBody) =>
  app.inject({ method: "PATCH", url, headers: { cookie }, payload });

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
}

interface MatrixCell {
  title: string;
  remainingCount: number;
  memberCount: number;
  members: EntDto[];
}

interface MatrixRow {
  id: number;
  updatedAt: number;
  version: string;
  customer: { id: number; nickname: string };
  cells: Record<string, MatrixCell>;
}

async function loginAsRole(role: "admin" | "operator" | "assistant" | "intern") {
  const username = `matrix-${role}`;
  const id = await seedUser(tmp.db, { username, systemRole: role, nickname: `矩阵-${role}` });
  const cookie = await loginAs(app, username, "password123");
  return { id, cookie };
}

async function seedCustomer(cookie: string, nickname: string) {
  const res = await post("/api/v1/customers", cookie, { nickname });
  expect(res.statusCode).toBe(201);
  return res.json().data as { id: number; nickname: string; updatedAt: number };
}

async function grant(cookie: string, body: JsonBody): Promise<EntDto> {
  const res = await post("/api/v1/entitlements", cookie, body);
  expect(res.statusCode).toBe(201);
  return res.json().data;
}

async function matrixRow(cookie: string, customerId: number): Promise<{ row: MatrixRow; columns: { key: string; title: string }[] }> {
  const res = await get(`/api/v1/entitlements/matrix?customerId=${customerId}&pageSize=100`, cookie);
  expect(res.statusCode).toBe(200);
  const body = res.json();
  expect(body.data).toHaveLength(1);
  return { row: body.data[0], columns: body.columns };
}

describe("K73 客户权益矩阵", () => {
  it("包含无权益客户；全局列不受客户分页影响；同名权益只汇总 active 剩余", async () => {
    const { cookie } = await loginAsRole("admin");
    const c1 = await seedCustomer(cookie, "矩阵客户甲");
    const c2 = await seedCustomer(cookie, "无权益客户乙");
    const a = await grant(cookie, { customerId: c1.id, title: "1v1 咨询", totalCount: 3 });
    await grant(cookie, { customerId: c1.id, title: "1v1 咨询", totalCount: 2 });
    await grant(cookie, {
      customerId: c1.id,
      title: "1v1 咨询",
      totalCount: 4,
      expiresAt: NOW - DAY,
    });
    const exhausted = await grant(cookie, { customerId: c1.id, title: "下午茶", totalCount: 1 });
    expect((await post(`/api/v1/entitlements/${exhausted.id}/redeem`, cookie, {})).statusCode).toBe(200);
    const voided = await grant(cookie, { customerId: c1.id, title: "已作废权益", totalCount: 2 });
    expect(
      (await post(`/api/v1/entitlements/${voided.id}/void`, cookie, { reason: "录错" })).statusCode,
    ).toBe(200);

    const page1 = (await get("/api/v1/entitlements/matrix?page=1&pageSize=1", cookie)).json();
    const page2 = (await get("/api/v1/entitlements/matrix?page=2&pageSize=1", cookie)).json();
    expect(page1.meta).toMatchObject({ page: 1, pageSize: 1, total: 2 });
    expect(page2.data).toHaveLength(1);
    const ids = [page1.data[0].customer.id, page2.data[0].customer.id].sort();
    expect(ids).toEqual([c1.id, c2.id].sort());
    for (const body of [page1, page2]) {
      expect(body.columns.map((c: { title: string }) => c.title)).toEqual([
        "1v1 咨询",
        "下午茶",
        "已作废权益",
      ]);
    }

    const { row, columns } = await matrixRow(cookie, c1.id);
    const consultingKey = columns.find((c) => c.title === "1v1 咨询")!.key;
    const cell = row.cells[consultingKey]!;
    expect(cell.remainingCount).toBe(5);
    expect(cell.memberCount).toBe(3);
    expect(cell.members.filter((e) => e.status === "active")).toHaveLength(2);
    expect(cell.members.find((e) => e.status === "expired")?.remainingCount).toBe(4);
    expect(cell.members.some((e) => e.id === a.id)).toBe(true);
    expect(row.version).toEqual(expect.any(String));
    expect(row.updatedAt).toEqual(expect.any(Number));

    const empty = await matrixRow(cookie, c2.id);
    expect(empty.row.cells).toEqual({});
    const searched = (await get("/api/v1/entitlements/matrix?q=矩阵客户甲", cookie)).json();
    expect(searched.data.map((r: MatrixRow) => r.customer.id)).toEqual([c1.id]);
    const combinedFilters = (
      await get(`/api/v1/entitlements/matrix?customerId=${c1.id}&q=不存在的客户`, cookie)
    ).json();
    expect(combinedFilters.data).toEqual([]);
    expect(combinedFilters.meta.total).toBe(0);
  });

  it("空格创建、单格增加、跨行减少与减到零均留痕，且不伪造核销", async () => {
    const { cookie } = await loginAsRole("admin");
    const c = await seedCustomer(cookie, "调整客户");
    let { row } = await matrixRow(cookie, c.id);

    const created = await patch(`/api/v1/entitlements/matrix/${c.id}`, cookie, {
      title: "商业咨询",
      remainingCount: 3,
      version: row.version,
    });
    expect(created.statusCode).toBe(200);
    row = created.json().data;
    let cell = Object.values(row.cells)[0]!;
    expect(cell).toMatchObject({ title: "商业咨询", remainingCount: 3, memberCount: 1 });
    expect(cell.members[0]).toMatchObject({ totalCount: 3, usedCount: 0, source: "manual" });
    const originalId = cell.members[0]!.id;

    clock.t += 1000;
    const increased = await patch(`/api/v1/entitlements/matrix/${c.id}`, cookie, {
      title: "商业咨询",
      remainingCount: 5,
      version: row.version,
    });
    expect(increased.statusCode).toBe(200);
    row = increased.json().data;
    cell = Object.values(row.cells)[0]!;
    expect(cell.remainingCount).toBe(5);
    expect(cell.members).toHaveLength(1);
    expect(cell.members[0]).toMatchObject({ id: originalId, totalCount: 5 });

    clock.t += 1000;
    await grant(cookie, { customerId: c.id, title: "商业咨询", totalCount: 2 });
    ({ row } = await matrixRow(cookie, c.id));
    expect(Object.values(row.cells)[0]!.remainingCount).toBe(7);
    clock.t += 1000;
    const reduced = await patch(`/api/v1/entitlements/matrix/${c.id}`, cookie, {
      title: "商业咨询",
      remainingCount: 4,
      version: row.version,
    });
    expect(reduced.statusCode).toBe(200);
    row = reduced.json().data;
    cell = Object.values(row.cells)[0]!;
    expect(cell.remainingCount).toBe(4);
    expect(cell.members).toHaveLength(1);
    expect(cell.members[0]).toMatchObject({ id: originalId, totalCount: 4, usedCount: 0 });

    const detail = (await get(`/api/v1/entitlements/${originalId}`, cookie)).json().data;
    expect(detail.redemptions).toHaveLength(0);
    expect(detail.events.map((e: { eventType: string }) => e.eventType)).toEqual([
      "update",
      "update",
      "create",
    ]);
    expect(detail.events[0].data.matrixRemainingCount).toEqual([7, 4]);

    clock.t += 1000;
    const zero = await patch(`/api/v1/entitlements/matrix/${c.id}`, cookie, {
      title: "商业咨询",
      remainingCount: 0,
      version: row.version,
    });
    expect(zero.statusCode).toBe(200);
    expect(zero.json().data.cells).toEqual({});
    expect((await get(`/api/v1/entitlements/${originalId}`, cookie)).statusCode).toBe(404);
    const events = (
      await get(`/api/v1/entitlements/events?customerId=${c.id}&pageSize=50`, cookie)
    ).json().data;
    expect(events[0]).toMatchObject({ eventType: "delete" });
    expect(events[0].data.reason).toContain("矩阵");
  });

  it("过期或作废行不会被增加余额复活；调整已核销权益不改成交交付日期", async () => {
    const { cookie } = await loginAsRole("admin");
    const c = await seedCustomer(cookie, "状态客户");
    const expired = await grant(cookie, {
      customerId: c.id,
      title: "过期咨询",
      totalCount: 2,
      expiresAt: NOW - DAY,
    });
    let { row } = await matrixRow(cookie, c.id);
    const renewed = await patch(`/api/v1/entitlements/matrix/${c.id}`, cookie, {
      title: "过期咨询",
      remainingCount: 2,
      version: row.version,
    });
    expect(renewed.statusCode).toBe(200);
    const renewedCell = Object.values(renewed.json().data.cells)[0] as MatrixCell;
    expect(renewedCell.remainingCount).toBe(2);
    expect(renewedCell.members).toHaveLength(2);
    expect(renewedCell.members.find((e) => e.id === expired.id)).toMatchObject({
      status: "expired",
      totalCount: 2,
    });
    expect(renewedCell.members.find((e) => e.id !== expired.id)).toMatchObject({
      status: "active",
      source: "manual",
      totalCount: 2,
    });

    const deal = (
      await post("/api/v1/deals", cookie, {
        customerId: c.id,
        stage: "paid",
        dealDate: NOW - 10 * DAY,
      })
    ).json().data;
    const entitled = await grant(cookie, {
      customerId: c.id,
      title: "成交咨询",
      totalCount: 3,
      dealId: deal.id,
    });
    const redeemedAt = NOW - 2 * DAY;
    expect(
      (await post(`/api/v1/entitlements/${entitled.id}/redeem`, cookie, { redeemedAt })).statusCode,
    ).toBe(200);
    ({ row } = await matrixRow(cookie, c.id));
    clock.t += 1000;
    const adjusted = await patch(`/api/v1/entitlements/matrix/${c.id}`, cookie, {
      title: "成交咨询",
      remainingCount: 1,
      version: row.version,
    });
    expect(adjusted.statusCode).toBe(200);
    const dealAfter = (await get(`/api/v1/deals/${deal.id}`, cookie)).json().data;
    expect(dealAfter.deliveryDate).toBe(redeemedAt);
    const entAfter = (await get(`/api/v1/entitlements/${entitled.id}`, cookie)).json().data.entitlement;
    expect(entAfter).toMatchObject({ totalCount: 2, usedCount: 1, remainingCount: 1 });
  });

  it("矩阵把未使用权益减到零不会重新回填已人工清空的成交交付日期", async () => {
    const { cookie } = await loginAsRole("admin");
    const c = await seedCustomer(cookie, "零余额客户");
    const deal = (
      await post("/api/v1/deals", cookie, {
        customerId: c.id,
        stage: "paid",
        dealDate: NOW - 10 * DAY,
      })
    ).json().data;
    await grant(cookie, { customerId: c.id, title: "未使用权益", totalCount: 1, dealId: deal.id });
    const used = await grant(cookie, { customerId: c.id, title: "已核销权益", totalCount: 1, dealId: deal.id });
    const redeemedAt = NOW - DAY;
    expect(
      (await post(`/api/v1/entitlements/${used.id}/redeem`, cookie, { redeemedAt })).statusCode,
    ).toBe(200);
    const dealBefore = (await get(`/api/v1/deals/${deal.id}`, cookie)).json().data;
    expect(dealBefore.deliveryDate).toBe(redeemedAt);
    const cleared = await patch(`/api/v1/deals/${deal.id}`, cookie, {
      deliveryDate: null,
      updatedAt: dealBefore.updatedAt,
    });
    expect(cleared.statusCode).toBe(200);

    const { row } = await matrixRow(cookie, c.id);
    clock.t += 1000;
    const zero = await patch(`/api/v1/entitlements/matrix/${c.id}`, cookie, {
      title: "未使用权益",
      remainingCount: 0,
      version: row.version,
    });
    expect(zero.statusCode).toBe(200);
    const dealAfter = (await get(`/api/v1/deals/${deal.id}`, cookie)).json().data;
    expect(dealAfter.deliveryDate).toBeNull();
  });

  it("聚合版本冲突返回最新行；operator 可写、assistant 只读、intern 403", async () => {
    const admin = await loginAsRole("admin");
    const op = await loginAsRole("operator");
    const asst = await loginAsRole("assistant");
    const intern = await loginAsRole("intern");
    const c = await seedCustomer(admin.cookie, "并发客户");
    await grant(admin.cookie, { customerId: c.id, title: "咨询", totalCount: 2 });
    const { row: stale } = await matrixRow(admin.cookie, c.id);
    clock.t += 1000;
    await grant(admin.cookie, { customerId: c.id, title: "另一权益", totalCount: 1 });

    const conflict = await patch(`/api/v1/entitlements/matrix/${c.id}`, admin.cookie, {
      title: "咨询",
      remainingCount: 5,
      version: stale.version,
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().data.version).not.toBe(stale.version);
    expect(Object.keys(conflict.json().data.cells)).toHaveLength(2);

    const current = conflict.json().data as MatrixRow;
    expect((await get("/api/v1/entitlements/matrix", asst.cookie)).statusCode).toBe(200);
    expect((await get("/api/v1/entitlements/matrix", intern.cookie)).statusCode).toBe(403);
    expect(
      (
        await patch(`/api/v1/entitlements/matrix/${c.id}`, asst.cookie, {
          title: "咨询",
          remainingCount: 3,
          version: current.version,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await patch(`/api/v1/entitlements/matrix/${c.id}`, intern.cookie, {
          title: "咨询",
          remainingCount: 3,
          version: current.version,
        })
      ).statusCode,
    ).toBe(403);
    const ok = await patch(`/api/v1/entitlements/matrix/${c.id}`, op.cookie, {
      title: "咨询",
      remainingCount: 3,
      version: current.version,
    });
    expect(ok.statusCode).toBe(200);
  });
});
