// K69 客户点查端点 GET /api/v1/customers/lookup：给「入库时要选人、但不能批量取客户」的角色用。
// 与列表同一模糊 WHERE，但 q 必填（≥2 字）、每页 ≤10、只回脱敏投影。
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SystemRole } from "@gb-crm/shared";

import { buildApp } from "../../src/app.js";
import { loginAs, seedUser, testEnv } from "../helpers/auth.js";
import { createTmpDb, type TmpDb } from "../helpers/tmp-db.js";

let tmp: TmpDb;
let app: FastifyInstance;

beforeEach(() => {
  tmp = createTmpDb();
  app = buildApp({ env: testEnv(), db: tmp.db, gcProbability: 0 });
});

afterEach(async () => {
  await app.close();
  tmp.cleanup();
});

async function loginAsRole(role: SystemRole, username = `u-${role}`): Promise<string> {
  await seedUser(tmp.db, { username, systemRole: role, nickname: `昵称-${role}` });
  return loginAs(app, username, "password123");
}

/** 直接插客户（不走 API）：字段按点查需要的最小集 */
function seedCustomer(row: {
  nickname: string;
  phone?: string | null;
  wechat?: string | null;
  city?: string | null;
  originStory?: string | null;
  updatedAt?: number;
  deletedAt?: number | null;
}): number {
  return Number(
    tmp.sqlite
      .prepare(
        `INSERT INTO customers (nickname, phone, wechat, city, origin_story, created_at, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        row.nickname,
        row.phone ?? null,
        row.wechat ?? null,
        row.city ?? null,
        row.originStory ?? null,
        row.updatedAt ?? 1,
        row.deletedAt ?? null,
      ).lastInsertRowid,
  );
}

const lookup = (cookie: string, queryString: string) =>
  app.inject({ method: "GET", url: `/api/v1/customers/lookup${queryString}`, headers: { cookie } });

const PROJECTION_KEYS = ["city", "customerType", "id", "nickname", "phoneMasked", "wechatMasked"];

describe("GET /api/v1/customers/lookup（K69 点查）", () => {
  it("intern：按昵称点查 → 200，只回脱敏投影，信封与列表一致", async () => {
    const cookie = await loginAsRole("intern");
    const id = seedCustomer({
      nickname: "小白",
      phone: "13812345678",
      wechat: "xiaobai_wx",
      city: "上海",
    });

    const res = await lookup(cookie, "?q=小白");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.meta).toEqual({ page: 1, pageSize: 10, total: 1 });
    expect(body.data).toHaveLength(1);
    expect(Object.keys(body.data[0]).sort()).toEqual(PROJECTION_KEYS);
    expect(body.data[0]).toEqual({
      id,
      nickname: "小白",
      customerType: "customer",
      city: "上海",
      phoneMasked: "****5678",
      wechatMasked: "xi***wx",
    });
  });

  it("联系方式脱敏规则：无值为 null；≤4 位全遮；长号留尾 4 / 首尾各 2", async () => {
    const cookie = await loginAsRole("intern");
    seedCustomer({ nickname: "甲甲", phone: "110", wechat: "abc" });
    seedCustomer({ nickname: "乙乙" });
    seedCustomer({ nickname: "丙丙", phone: "138-0000-2222", wechat: "abcdef" });

    const byNickname = async (q: string) =>
      (await lookup(cookie, `?q=${q}`)).json().data[0] as Record<string, unknown>;
    expect(await byNickname("甲甲")).toMatchObject({ phoneMasked: "***", wechatMasked: "***" });
    expect(await byNickname("乙乙")).toMatchObject({ phoneMasked: null, wechatMasked: null });
    expect(await byNickname("丙丙")).toMatchObject({ phoneMasked: "****2222", wechatMasked: "ab***ef" });
  });

  it("模糊匹配与列表同口径：电话 / 微信号 / 城市 / 来历关键词都命中；多词 AND、列间 OR", async () => {
    const cookie = await loginAsRole("intern");
    const id = seedCustomer({
      nickname: "王总",
      phone: "13900001111",
      wechat: "wangzong_888",
      city: "杭州",
      originStory: "经老李介绍参加下午茶",
    });
    seedCustomer({ nickname: "王总秘书", updatedAt: 2 });

    for (const q of ["1390000", "wangzong", "杭州", "下午茶", "王总 杭州", "老李"]) {
      const ids = (await lookup(cookie, `?q=${encodeURIComponent(q)}`)).json().data.map(
        (c: { id: number }) => c.id,
      );
      expect(ids, `q=${q}`).toContain(id);
    }
    // 两词分别命中不同行 → 不命中（AND）
    const both = (await lookup(cookie, `?q=${encodeURIComponent("王总 秘书 杭州")}`)).json().data;
    expect(both).toEqual([]);
  });

  it("单字与空白 q 不给泛条件入口：缺席 / 纯空白 / 单字 → 422 VALIDATION", async () => {
    const cookie = await loginAsRole("intern");
    for (const qs of ["", "?q=", "?q=%20%20%20", "?q=%E7%8E%8B"]) {
      const res = await lookup(cookie, qs);
      expect(res.statusCode, qs).toBe(422);
      expect(res.json().error.code, qs).toBe("VALIDATION");
    }
  });

  it("pageSize 上限 10（11 → 422）；默认 10；每页最多 10 条且可翻页、total 准确", async () => {
    const cookie = await loginAsRole("intern");
    for (let i = 0; i < 12; i += 1) seedCustomer({ nickname: `学员${i}号`, updatedAt: i });

    expect((await lookup(cookie, "?q=学员&pageSize=11")).statusCode).toBe(422);

    const page1 = (await lookup(cookie, "?q=学员")).json();
    expect(page1.meta).toEqual({ page: 1, pageSize: 10, total: 12 });
    expect(page1.data).toHaveLength(10);
    const page2 = (await lookup(cookie, "?q=学员&page=2")).json();
    expect(page2.data).toHaveLength(2);
    expect(page2.meta).toEqual({ page: 2, pageSize: 10, total: 12 });
  });

  it("排序固定 updatedAt DESC 并列 id DESC；sort / order 参数不生效", async () => {
    const cookie = await loginAsRole("intern");
    const old = seedCustomer({ nickname: "早入库", updatedAt: 10 });
    const fresh = seedCustomer({ nickname: "晚入库", updatedAt: 20 });
    const latest = seedCustomer({ nickname: "更晚入库", updatedAt: 30 });

    const order = (c: { id: number }) => c.id;
    const desc = (await lookup(cookie, "?q=入库")).json().data.map(order);
    // 降序：最近更新的排最前，较新的在较旧的之前
    expect(desc[0]).toBe(latest);
    expect(desc.indexOf(fresh)).toBeLessThan(desc.indexOf(old));
    const ascAttempt = (await lookup(cookie, "?q=入库&order=asc&sort=nickname")).json().data.map(order);
    expect(ascAttempt).toEqual(desc);
  });

  it("软删客户不出现在点查结果", async () => {
    const cookie = await loginAsRole("intern");
    seedCustomer({ nickname: "在册", updatedAt: 2 });
    seedCustomer({ nickname: "在册", updatedAt: 1, deletedAt: 99 });

    const { data, meta } = (await lookup(cookie, "?q=在册")).json();
    expect(data).toHaveLength(1);
    expect(meta.total).toBe(1);
  });

  it("lookup 是 list 的子能力：admin / operator / assistant 同样 200", async () => {
    seedCustomer({ nickname: "小白" });
    for (const role of ["admin", "operator", "assistant"] as const) {
      const cookie = await loginAsRole(role);
      expect((await lookup(cookie, "?q=小白")).statusCode, role).toBe(200);
    }
  });

  it("未登录 → 401", async () => {
    expect((await app.inject({ method: "GET", url: "/api/v1/customers/lookup?q=小白" })).statusCode).toBe(
      401,
    );
  });
});
