// K69 实习生读接口限速：按用户计数的固定窗口（进程内）。只管 intern 的 GET / HEAD；
// 三档互不影响（客户点查 / 客户详情 / 其它），/materials/:id/file 缩略图不计；超限 429 + warn 日志。
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import type { ReadThrottleLimits } from "../src/plugins/read-throttle.js";
import { loginAs, seedUser, testEnv } from "./helpers/auth.js";
import { createTmpDb, type TmpDb } from "./helpers/tmp-db.js";

let tmp: TmpDb;
let clock: { t: number };
let app: FastifyInstance;

/** 测试用小阈值；结构、顺序与默认三档一致 */
const TINY: ReadThrottleLimits = [
  { name: "customerLookup", match: /^\/api\/v1\/customers\/lookup/, perMinute: 3, perHour: 1000 },
  { name: "customerDetail", match: /^\/api\/v1\/customers\//, perMinute: 2, perHour: 1000 },
  { name: "other", match: /^\/api\/v1\/(?!materials\/\d+\/file)/, perMinute: 5, perHour: 1000 },
];

function build(limits: ReadThrottleLimits = TINY): FastifyInstance {
  return buildApp({
    env: testEnv(),
    db: tmp.db,
    now: () => clock.t,
    gcProbability: 0,
    readThrottleLimits: limits,
  });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** 整分钟、整小时的起点，窗口推进可预测 */
const T0 = 1_800_000_000_000;

async function seedCustomers(n: number): Promise<void> {
  const ins = tmp.sqlite.prepare(
    "INSERT INTO customers (nickname, created_at, updated_at) VALUES (?, 1, 1)",
  );
  for (let i = 0; i < n; i += 1) ins.run(`客户${i}号`);
}

async function loginAsRole(role: "admin" | "intern" | "assistant", username = `u-${role}`): Promise<string> {
  await seedUser(tmp.db, { username, systemRole: role, nickname: `昵称-${role}` });
  return loginAs(app, username, "password123");
}

const get = (url: string, cookie: string) => app.inject({ method: "GET", url, headers: { cookie } });

const LOOKUP = `/api/v1/customers/lookup?q=${encodeURIComponent("客户")}`;

beforeEach(() => {
  tmp = createTmpDb();
  clock = { t: T0 };
  app = build();
});

afterEach(async () => {
  await app.close();
  tmp.cleanup();
});

describe("intern 读接口限速（K69）", () => {
  it("客户点查：窗口内超过每分钟上限 → 429 RATE_LIMITED（中文 message + 命中档位）；下一分钟恢复", async () => {
    await seedCustomers(1);
    const cookie = await loginAsRole("intern");

    for (let i = 0; i < 3; i += 1) expect((await get(LOOKUP, cookie)).statusCode).toBe(200);
    const blocked = await get(LOOKUP, cookie);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.code).toBe("RATE_LIMITED");
    expect(blocked.json().error.message).toBe("请求过于频繁，请稍后再试");
    expect(blocked.json().error.details).toEqual({ bucket: "customerLookup", window: "minute" });

    // 同一分钟内继续请求仍然 429
    expect((await get(LOOKUP, cookie)).statusCode).toBe(429);
    clock.t += MINUTE;
    expect((await get(LOOKUP, cookie)).statusCode).toBe(200);
  });

  it("每小时上限跨分钟累计：撞线后换分钟也不放行，换小时才恢复", async () => {
    await seedCustomers(1);
    await app.close();
    app = build([
      { name: "customerLookup", match: /^\/api\/v1\/customers\/lookup/, perMinute: 1000, perHour: 4 },
      ...TINY.slice(1),
    ]);
    const cookie = await loginAsRole("intern");

    for (let i = 0; i < 4; i += 1) {
      clock.t += 1; // 同一分钟内连续四次
      expect((await get(LOOKUP, cookie)).statusCode).toBe(200);
    }
    const blocked = await get(LOOKUP, cookie);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error.details).toEqual({ bucket: "customerLookup", window: "hour" });

    clock.t += 2 * MINUTE; // 新分钟，同一小时
    expect((await get(LOOKUP, cookie)).statusCode).toBe(429);
    clock.t += HOUR;
    expect((await get(LOOKUP, cookie)).statusCode).toBe(200);
  });

  it("客户详情单独一档：/customers/:id 与其维护记录共用；点查用尽不影响详情，反之亦然", async () => {
    await seedCustomers(2);
    const cookie = await loginAsRole("intern");

    for (let i = 0; i < 3; i += 1) expect((await get(LOOKUP, cookie)).statusCode).toBe(200);
    expect((await get(LOOKUP, cookie)).statusCode).toBe(429); // 点查档用尽

    expect((await get("/api/v1/customers/1", cookie)).statusCode).toBe(200);
    expect((await get("/api/v1/customers/2/records", cookie)).statusCode).toBe(200);
    const third = await get("/api/v1/customers/1/overview", cookie);
    expect(third.statusCode).toBe(429);
    expect(third.json().error.details).toEqual({ bucket: "customerDetail", window: "minute" });
  });

  it("其它读接口一档；/materials/:id/file（相册缩略图流量）不计", async () => {
    const cookie = await loginAsRole("intern");

    for (let i = 0; i < 12; i += 1) {
      const res = await get(`/api/v1/materials/${i + 1}/file?download=1`, cookie);
      expect(res.statusCode).not.toBe(429); // 资料不存在 → 404，但不计入
    }
    for (let i = 0; i < 5; i += 1) expect((await get("/api/v1/tags", cookie)).statusCode).toBe(200);
    const sixth = await get("/api/v1/materials", cookie);
    expect(sixth.statusCode).toBe(429);
    expect(sixth.json().error.details).toEqual({ bucket: "other", window: "minute" });
  });

  it("写请求不计；HEAD 计；query string 不影响路径匹配", async () => {
    const cookie = await loginAsRole("intern");
    for (let i = 0; i < 7; i += 1) {
      const res = await app.inject({
        method: "POST",
        url: "/api/v1/materials",
        headers: { cookie },
        payload: { kind: "text", title: `笔记 ${i}`, content: "正文" },
      });
      expect(res.statusCode).toBe(201);
    }
    // 7 次写没占「其它」档的额度
    for (let i = 0; i < 5; i += 1) expect((await get(`/api/v1/tags?page=1&ts=${i}`, cookie)).statusCode).toBe(200);
    expect((await get("/api/v1/tags?x=1", cookie)).statusCode).toBe(429);
    expect(
      (await app.inject({ method: "HEAD", url: "/api/v1/tags", headers: { cookie } })).statusCode,
    ).toBe(429);
  });

  it("只管 intern：assistant 同样的读请求不受限；未登录请求不计数直接 401", async () => {
    await seedCustomers(1);
    const cookie = await loginAsRole("assistant");
    for (let i = 0; i < 10; i += 1) expect((await get(LOOKUP, cookie)).statusCode).toBe(200);

    expect((await app.inject({ method: "GET", url: LOOKUP })).statusCode).toBe(401);
  });

  it("按用户分别计数：两个实习生互不影响；同一用户多个 session 合并计数", async () => {
    await seedCustomers(1);
    const a1 = await loginAsRole("intern", "intern-a");
    const a2 = await loginAs(app, "intern-a", "password123"); // 同一用户第二个 session
    const b = await loginAsRole("intern", "intern-b");

    expect((await get(LOOKUP, a1)).statusCode).toBe(200);
    expect((await get(LOOKUP, a2)).statusCode).toBe(200);
    expect((await get(LOOKUP, a1)).statusCode).toBe(200);
    expect((await get(LOOKUP, a2)).statusCode).toBe(429); // 同一用户：第 4 次
    expect((await get(LOOKUP, b)).statusCode).toBe(200); // 另一个实习生不受影响
  });

  it("按请求时的角色判：运营被降级为 intern 后，同一 cookie 立即受限", async () => {
    await seedCustomers(1);
    const cookie = await loginAsRole("admin", "soon-intern");
    tmp.sqlite.prepare("UPDATE users SET system_role = 'intern' WHERE username = 'soon-intern'").run();

    for (let i = 0; i < 3; i += 1) expect((await get(LOOKUP, cookie)).statusCode).toBe(200);
    expect((await get(LOOKUP, cookie)).statusCode).toBe(429);
  });
});

describe("默认阈值", () => {
  it("三档：点查 120/分·1000/时，客户详情 30/分·300/时，其它 300/分·3000/时；顺序点查 → 客户 → 其它", async () => {
    const { DEFAULT_READ_THROTTLE } = await import("../src/plugins/read-throttle.js");
    expect(DEFAULT_READ_THROTTLE.map((b) => [b.name, b.perMinute, b.perHour])).toEqual([
      ["customerLookup", 120, 1000],
      ["customerDetail", 30, 300],
      ["other", 300, 3000],
    ]);
    const lookup = DEFAULT_READ_THROTTLE[0]!;
    const detail = DEFAULT_READ_THROTTLE[1]!;
    const other = DEFAULT_READ_THROTTLE[2]!;
    expect(lookup.match.test("/api/v1/customers/lookup")).toBe(true);
    expect(detail.match.test("/api/v1/customers/lookup")).toBe(true); // 也匹配，但点查档排在前
    expect(detail.match.test("/api/v1/customers/42/overview")).toBe(true);
    expect(detail.match.test("/api/v1/customers/export.xlsx")).toBe(true);
    expect(other.match.test("/api/v1/materials/9/file")).toBe(false);
    expect(other.match.test("/api/v1/materials/9")).toBe(true);
    expect(other.match.test("/api/v1/customers")).toBe(true);
  });
});
