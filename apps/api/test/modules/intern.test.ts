// K69 实习生权益（HTTP 层逐条走矩阵）：
// 能登录、页面集只有资料专区/素材库/客户标签词表；客户「按点操作」（点查 / 读 / 建 / 改）；
// 素材与文件夹可增改不可删；维护记录可增改不可删。
// 批量出口——客户列表、xlsx 导出、SQL 端点、语料流——全部 403（SQL / 语料见 agent-sql / corpus 用例）。
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { canAllowedPageKeys } from "@gb-crm/shared";

import { buildApp } from "../../src/app.js";
import { loginAs, seedUser, testEnv } from "../helpers/auth.js";
import { createTmpDb, type TmpDb } from "../helpers/tmp-db.js";

let tmp: TmpDb;
let clock: { t: number };
let app: FastifyInstance;

beforeEach(() => {
  tmp = createTmpDb();
  clock = { t: Date.now() };
  app = buildApp({ env: testEnv(), db: tmp.db, now: () => clock.t, gcProbability: 0 });
});

afterEach(async () => {
  await app.close();
  tmp.cleanup();
});

type JsonBody = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Material = any;

async function loginAsRole(role: "admin" | "intern", username = `u-${role}`): Promise<string> {
  await seedUser(tmp.db, { username, systemRole: role, nickname: `昵称-${role}` });
  return loginAs(app, username, "password123");
}

const get = (url: string, cookie: string) =>
  app.inject({ method: "GET", url, headers: { cookie } });
const post = (url: string, cookie: string, payload?: JsonBody) =>
  app.inject({ method: "POST", url, headers: { cookie }, ...(payload ? { payload } : {}) });
const patch = (url: string, cookie: string, payload: JsonBody) =>
  app.inject({ method: "PATCH", url, headers: { cookie }, payload });
const del = (url: string, cookie: string) =>
  app.inject({ method: "DELETE", url, headers: { cookie } });

/** admin 造一条文本资料（给实习生的读 / 改用） */
async function seedMaterial(): Promise<Material> {
  const admin = await loginAsRole("admin");
  const res = await post("/api/v1/materials", admin, {
    kind: "transcript",
    title: "下午茶咨询录音稿",
    content: "全文内容。",
  });
  expect(res.statusCode).toBe(201);
  return res.json().data;
}

const TEXT = { kind: "text", title: "实习生整理的笔记", content: "正文。" };

describe("intern 登录与页面集（K69）", () => {
  it("可登录；/auth/me：systemRole=intern，pages = 资料专区 / 素材库 / 客户标签词表", async () => {
    const cookie = await loginAsRole("intern");
    const me = await get("/api/v1/auth/me", cookie);
    expect(me.statusCode).toBe(200);
    expect(me.json().data.systemRole).toBe("intern");
    expect(me.json().data.pages).toEqual(canAllowedPageKeys("intern"));
    expect(me.json().data.pages).toEqual(["materials", "library", "business-settings"]);
  });

  it("改自己的密码 → 204（auth.setPassword）", async () => {
    const cookie = await loginAsRole("intern");
    const res = await patch("/api/v1/auth/password", cookie, {
      currentPassword: "password123",
      newPassword: "newpassword1",
    });
    expect(res.statusCode).toBe(204);
  });
});

describe("intern 对客户按点操作（K69：有 lookup / read / create / update，无 list / delete / updateOwners）", () => {
  it("批量出口关闭：客户列表 403、xlsx 导出 403", async () => {
    const cookie = await loginAsRole("intern");
    const list = await get("/api/v1/customers", cookie);
    expect(list.statusCode).toBe(403);
    expect(list.json().error.code).toBe("FORBIDDEN");
    const xlsx = await get("/api/v1/customers/export.xlsx", cookie);
    expect(xlsx.statusCode).toBe(403);
    // 带筛选 / 翻页参数也一样
    expect((await get("/api/v1/customers?q=%E5%B0%8F%E7%99%BD&pageSize=100&page=3", cookie)).statusCode).toBe(403);
  });

  it("点查 → 读详情 → 新建 → 改 → 归属人与删除被拒", async () => {
    const cookie = await loginAsRole("intern");
    const created = await post("/api/v1/customers", cookie, { nickname: "小新" });
    expect(created.statusCode).toBe(201);
    const c = created.json().data;
    expect(c.owner).toBeNull();

    const found = await get(`/api/v1/customers/lookup?q=${encodeURIComponent("小新")}`, cookie);
    expect(found.statusCode).toBe(200);
    expect(found.json().data.map((x: { id: number }) => x.id)).toEqual([c.id]);

    expect((await get(`/api/v1/customers/${c.id}`, cookie)).statusCode).toBe(200);
    expect((await get(`/api/v1/customers/${c.id}/overview`, cookie)).statusCode).toBe(200);

    clock.t += 1000;
    const patched = await patch(`/api/v1/customers/${c.id}`, cookie, {
      phone: "13800000000",
      updatedAt: c.updatedAt,
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().data.phone).toBe("13800000000");

    // 关系键随 update 放行（tagIds 整表替换）；归属人键单独上锁
    const me = (await get("/api/v1/auth/me", cookie)).json().data;
    const owner = await patch(`/api/v1/customers/${c.id}`, cookie, {
      ownerId: me.id,
      updatedAt: patched.json().data.updatedAt,
    });
    expect(owner.statusCode).toBe(403);
    expect((await del(`/api/v1/customers/${c.id}`, cookie)).statusCode).toBe(403);
  });
});

describe("intern 维护记录（K55 时间线，挂在单个客户下）", () => {
  it("list / create / update 200·201；delete 403；新建 lead 顺带 bump lastFollowedAt", async () => {
    const admin = await loginAsRole("admin");
    const cid = (
      await post("/api/v1/customers", admin, { nickname: "客户A" })
    ).json().data.id as number;
    const cookie = await loginAsRole("intern");

    expect((await get(`/api/v1/customers/${cid}/records`, cookie)).statusCode).toBe(200);
    clock.t += 1000;
    const created = await post(`/api/v1/customers/${cid}/records`, cookie, {
      kind: "lead",
      happenedAt: clock.t,
      content: "咨询了商业下午茶的排期",
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.kind).toBe("lead");

    clock.t += 1000;
    const r = created.json().data;
    const updated = await patch(`/api/v1/customers/${cid}/records/${r.id}`, cookie, {
      content: "咨询了商业下午茶的排期与价格",
      updatedAt: r.updatedAt,
    });
    expect(updated.statusCode).toBe(200);
    expect((await del(`/api/v1/customers/${cid}/records/${r.id}`, cookie)).statusCode).toBe(403);
    expect(
      (tmp.sqlite.prepare("SELECT last_followed_at FROM customers WHERE id = ?").get(cid) as {
        last_followed_at: number;
      }).last_followed_at,
    ).toBe(r.createdAt);
  });
});

describe("intern 素材（K54 / K63：可增改不可删）", () => {
  it("资料：list / read 200、create 201、update 200、delete 403", async () => {
    const m = await seedMaterial();
    const cookie = await loginAsRole("intern");

    expect((await get("/api/v1/materials", cookie)).statusCode).toBe(200);
    expect((await get(`/api/v1/materials/${m.id}`, cookie)).statusCode).toBe(200);

    const created = await post("/api/v1/materials", cookie, {
      ...TEXT,
      newTagNames: ["实习生整理"],
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().data.tags.map((t: { name: string }) => t.name)).toContain("实习生整理");

    clock.t += 1000;
    const renamed = await patch(`/api/v1/materials/${m.id}`, cookie, {
      title: "实习生改过的标题",
      updatedAt: m.updatedAt,
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json().data.title).toBe("实习生改过的标题");

    expect((await del(`/api/v1/materials/${m.id}`, cookie)).statusCode).toBe(403);
  });

  it("上传：权限放行（未配置资料存储 → 422，而不是 403）", async () => {
    const cookie = await loginAsRole("intern");
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/materials/upload",
      headers: { cookie, "content-type": "multipart/form-data; boundary=----GbCrmTestBoundary" },
      payload: Buffer.from(
        '------GbCrmTestBoundary\r\nContent-Disposition: form-data; name="title"\r\n\r\n截图\r\n' +
          '------GbCrmTestBoundary\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n' +
          "Content-Type: image/png\r\n\r\n\u0089PNG\r\n" +
          "------GbCrmTestBoundary--\r\n",
      ),
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("VALIDATION");
  });

  it("文件夹：GET 200、POST 201、PATCH 200、DELETE 403", async () => {
    const cookie = await loginAsRole("intern");
    expect((await get("/api/v1/material-folders", cookie)).statusCode).toBe(200);

    const created = await post("/api/v1/material-folders", cookie, { name: "实习生归档" });
    expect(created.statusCode).toBe(201);
    const f = created.json().data;

    clock.t += 1000;
    const renamed = await patch(`/api/v1/material-folders/${f.id}`, cookie, {
      name: "实习生归档-改",
      updatedAt: f.updatedAt,
    });
    expect(renamed.statusCode).toBe(200);
    expect((await del(`/api/v1/material-folders/${f.id}`, cookie)).statusCode).toBe(403);
  });
});

describe("intern 其余资源一律 403", () => {
  it("词表只读；未授权资源的读写端点全部 403", async () => {
    const cookie = await loginAsRole("intern");

    // tags：list 200，写 403
    expect((await get("/api/v1/tags", cookie)).statusCode).toBe(200);
    expect((await post("/api/v1/tags", cookie, { name: "新词", domain: "material" })).statusCode).toBe(403);

    const denied: [string, string, JsonBody?][] = [
      ["GET", "/api/v1/users"],
      ["GET", "/api/v1/channels"],
      ["GET", "/api/v1/products"],
      ["GET", "/api/v1/deals"],
      ["GET", "/api/v1/deliveries"],
      ["GET", "/api/v1/delivery-types"],
      ["GET", "/api/v1/deals/commissions"],
      ["GET", "/api/v1/payout-batches"],
      ["GET", "/api/v1/copywriting/items"],
      ["GET", "/api/v1/insights/topics"],
      ["GET", "/api/v1/system/ai-config"],
      ["GET", "/api/v1/background-jobs"],
      ["GET", "/api/v1/job-schedules"],
      ["GET", "/api/v1/auth/tokens/admin"],
      ["POST", "/api/v1/deals", { customerId: 1, dealDate: clock.t }],
      ["POST", "/api/v1/deliveries", { deliveryTypeId: 1 }],
      ["POST", "/api/v1/background-jobs", { type: "material-ai-enrich", params: {} }],
      ["POST", "/api/v1/insights/signals", { type: "need", topic: "x", content: "y" }],
      ["PATCH", "/api/v1/system/ai-config", { model: "x" }],
      ["POST", "/api/v1/auth/impersonate/1"],
    ];
    for (const [method, url, payload] of denied) {
      const res = await app.inject({ method: method as "GET", url, headers: { cookie }, ...(payload ? { payload } : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
      expect(res.json().error.code, `${method} ${url}`).toBe("FORBIDDEN");
    }
  });
});

describe("intern 的 Agent 令牌（K69：签发流程不变，写操作全部落在受 can() 约束的 REST 上）", () => {
  async function mint(scope: "read" | "write"): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/tokens",
      payload: { username: "u-intern", password: "password123", scope },
    });
    expect(res.statusCode).toBe(201);
    return res.json().data.token as string;
  }

  it("read / write 令牌都能签发；write 令牌只能做矩阵内的事", async () => {
    await loginAsRole("intern"); // 顺带 seed
    const read = (await mint("read")).startsWith("gbcrm_ro_");
    const write = await mint("write");
    expect(read).toBe(true);
    expect(write.startsWith("gbcrm_rw_")).toBe(true);
    const bearer = { authorization: `Bearer ${write}` };

    // 资料入库、客户新建：走 REST，放行
    const me = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: bearer });
    expect(me.json().data.systemRole).toBe("intern");
    const material = await app.inject({
      method: "POST",
      url: "/api/v1/materials",
      headers: bearer,
      payload: TEXT,
    });
    expect(material.statusCode).toBe(201);
    const created = await app.inject({
      method: "POST",
      url: "/api/v1/customers",
      headers: bearer,
      payload: { nickname: "agent 建的客户" },
    });
    expect(created.statusCode).toBe(201);

    // 矩阵外的事，write 令牌也不行
    expect(
      (await app.inject({ method: "GET", url: "/api/v1/customers", headers: bearer })).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/customers",
          headers: bearer,
          payload: { nickname: "x", ownerId: 1 },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: "DELETE", url: `/api/v1/materials/${material.json().data.id}`, headers: bearer }))
        .statusCode,
    ).toBe(403);
  });
});
