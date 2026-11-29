// POST /api/v1/agent/sql：Agent 单一自由 SQL 端点（K35，2026-08-21 产品拍板）。
// 仅 Bearer PAT 可用；stmt.readonly 判定读写；写 SQL 需 write scope + admin/operator。
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { loginAs, seedUser, testEnv } from "./helpers/auth.js";
import { createTmpDb, type TmpDb } from "./helpers/tmp-db.js";

let tmp: TmpDb;
let clock: { t: number };
let app: FastifyInstance;

beforeEach(() => {
  tmp = createTmpDb();
  clock = { t: 1_800_000_000_000 };
  app = buildApp({ env: testEnv(), db: tmp.db, now: () => clock.t, gcProbability: 0 });
});

afterEach(async () => {
  await app.close();
  tmp.cleanup();
});

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function mintToken(username: string, scope: "read" | "write"): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/tokens",
    payload: { username, password: "password123", scope },
  });
  expect(res.statusCode).toBe(201);
  return res.json().data.token as string;
}

const runSql = (sql: string, headers: Record<string, string>) =>
  app.inject({ method: "POST", url: "/api/v1/agent/sql", headers, payload: { sql } });

describe("POST /api/v1/agent/sql · 读", () => {
  it("read 令牌 SELECT：columns 有序、rows 为数组、rowCount 与 truncated", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");

    const res = await runSql(
      "SELECT id, username, nickname FROM users WHERE deleted_at IS NULL",
      bearer(token),
    );
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.columns).toEqual(["id", "username", "nickname"]);
    expect(data.rows).toEqual([[1, "alice", "爱丽丝"]]);
    expect(data.rowCount).toBe(1);
    expect(data.truncated).toBe(false);
  });

  it("超过 1000 行截断：rows/rowCount=1000，truncated=true", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const insert = tmp.sqlite.prepare(
      "INSERT INTO customers (nickname, created_at, updated_at) VALUES (?, ?, ?)",
    );
    const seedMany = tmp.sqlite.transaction(() => {
      for (let i = 0; i < 1001; i += 1) insert.run(`客户${i}`, clock.t, clock.t);
    });
    seedMany();

    const res = await runSql("SELECT id FROM customers ORDER BY id", bearer(token));
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.columns).toEqual(["id"]);
    expect(data.rows).toHaveLength(1000);
    expect(data.rowCount).toBe(1000);
    expect(data.truncated).toBe(true);
  });

  it("assistant + read 令牌可查渠道密钥列（查询对所有角色全量开放）", async () => {
    await seedUser(tmp.db, { username: "helper", systemRole: "assistant", nickname: "助手" });
    const token = await mintToken("helper", "read");
    tmp.sqlite
      .prepare(
        "INSERT INTO channels (name, account_id, register_phone, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run("主公众号", "gh_secret", "13800000000", clock.t, clock.t);

    const res = await runSql(
      "SELECT account_id, register_phone FROM channels",
      bearer(token),
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().data.rows).toEqual([["gh_secret", "13800000000"]]);
  });

  it("WITH...SELECT 任意令牌可执行", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");

    const withRes = await runSql("WITH x AS (SELECT 1 AS n) SELECT * FROM x", bearer(token));
    expect(withRes.statusCode).toBe(200);
    expect(withRes.json().data.rows).toEqual([[1]]);
  });
});

describe("POST /api/v1/agent/sql · 读路径加固", () => {
  it("read 令牌 PRAGMA locking_mode=EXCLUSIVE → 403，连接状态未被改变", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const res = await runSql("PRAGMA locking_mode=EXCLUSIVE", bearer(token));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatchObject({
      code: "FORBIDDEN",
      message: "只读令牌仅允许执行 SELECT / WITH / VALUES 查询",
    });
    // 连接级 PRAGMA 未生效：锁模式仍是 normal，后续查询照常可用
    expect(tmp.sqlite.pragma("locking_mode", { simple: true })).toBe("normal");
    const after = await runSql("SELECT COUNT(*) FROM users", bearer(token));
    expect(after.statusCode).toBe(200);
  });

  it("read 令牌其它连接级 PRAGMA / BEGIN 同样落入写门 → 403", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    for (const sql of ["PRAGMA busy_timeout=0", "PRAGMA foreign_keys=OFF", "BEGIN"]) {
      const res = await runSql(sql, bearer(token));
      expect(res.statusCode, sql).toBe(403);
      expect(res.json().error.code, sql).toBe("FORBIDDEN");
    }
  });

  it("read 令牌 WITH...DELETE 判为写 → 403 且未删除任何行", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const res = await runSql(
      "WITH target AS (SELECT id FROM users LIMIT 1) DELETE FROM users WHERE id IN (SELECT id FROM target)",
      bearer(token),
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toBe("仅管理员与运营可执行写 SQL");
    expect(
      tmp.sqlite.prepare("SELECT COUNT(*) AS n FROM users WHERE deleted_at IS NULL").get(),
    ).toEqual({ n: 1 });
  });

  it("read 令牌查 password_hash 列 → 403", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const res = await runSql("SELECT username, password_hash FROM users", bearer(token));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatchObject({
      code: "FORBIDDEN",
      message: "查询涉及凭据字段（password_hash / token_hash），已拒绝",
    });
  });

  it("read 令牌 SELECT * FROM users（列含 password_hash）→ 403", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const res = await runSql("SELECT * FROM users", bearer(token));
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
    // 未泄露数据
    expect(res.body).not.toContain("password123");
  });

  it("read 令牌 SELECT * FROM sessions → 403", async () => {
    await seedUser(tmp.db);
    const cookie = await loginAs(app, "alice", "password123"); // 造一条 live session
    expect(cookie).toBeTruthy();
    const token = await mintToken("alice", "read");
    const res = await runSql("SELECT * FROM sessions", bearer(token));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatchObject({ code: "FORBIDDEN" });

    // api_tokens 的 token_hash 同样被列名黑名单挡住
    const hashRes = await runSql("SELECT token_hash FROM api_tokens", bearer(token));
    expect(hashRes.statusCode).toBe(403);
    expect(hashRes.json().error.message).toContain("凭据字段");
  });
});

describe("POST /api/v1/agent/sql · 写", () => {
  it("read 令牌 INSERT → 403 仅管理员与运营可执行写 SQL", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const res = await runSql(
      `INSERT INTO customers (nickname, created_at, updated_at) VALUES ('x', ${clock.t}, ${clock.t})`,
      bearer(token),
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatchObject({
      code: "FORBIDDEN",
      message: "仅管理员与运营可执行写 SQL",
    });
  });

  it("INSERT...RETURNING 判为写：read 令牌 → 403", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const res = await runSql(
      `INSERT INTO customers (nickname, created_at, updated_at) VALUES ('x', ${clock.t}, ${clock.t}) RETURNING id`,
      bearer(token),
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  it("write 令牌但 assistant → UPDATE 403", async () => {
    await seedUser(tmp.db);
    await seedUser(tmp.db, { username: "helper", systemRole: "assistant", nickname: "助手" });
    const helperToken = await mintToken("helper", "write");
    const sql = "UPDATE users SET nickname = '改名' WHERE id = 1";

    const helper = await runSql(sql, bearer(helperToken));
    expect(helper.statusCode).toBe(403);
    expect(helper.json().error.message).toBe("仅管理员与运营可执行写 SQL");
    // 未写成
    expect(tmp.sqlite.prepare("SELECT nickname FROM users WHERE id = 1").get()).toEqual({
      nickname: "爱丽丝",
    });
  });

  it("operator + write 令牌 → UPDATE 成功（写权限放开到运营）", async () => {
    await seedUser(tmp.db);
    await seedUser(tmp.db, { username: "ops", systemRole: "operator", nickname: "运营" });
    const opsToken = await mintToken("ops", "write");
    const sql = "UPDATE users SET nickname = '运营改名' WHERE id = 1";

    const res = await runSql(sql, bearer(opsToken));
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ changes: 1 });
    expect(tmp.sqlite.prepare("SELECT nickname FROM users WHERE id = 1").get()).toEqual({
      nickname: "运营改名",
    });
  });

  it("operator + write 令牌 → INSERT 成功（非查询词形走前置写门也放行）", async () => {
    await seedUser(tmp.db);
    await seedUser(tmp.db, { username: "ops", systemRole: "operator", nickname: "运营" });
    const opsToken = await mintToken("ops", "write");
    const res = await runSql(
      `INSERT INTO customers (nickname, created_at, updated_at) VALUES ('运营新建', ${clock.t}, ${clock.t})`,
      bearer(opsToken),
    );
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ changes: 1, lastInsertRowid: 1 });
  });

  it("operator + read 令牌 → 写仍 403（scope 仍必须 write）", async () => {
    await seedUser(tmp.db);
    await seedUser(tmp.db, { username: "ops", systemRole: "operator", nickname: "运营" });
    const opsToken = await mintToken("ops", "read");
    const res = await runSql(
      `INSERT INTO customers (nickname, created_at, updated_at) VALUES ('x', ${clock.t}, ${clock.t})`,
      bearer(opsToken),
    );
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toBe("仅管理员与运营可执行写 SQL");
  });

  it("admin + write 令牌 INSERT/UPDATE 成功，返回 changes 与 lastInsertRowid", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "write");

    const ins = await runSql(
      `INSERT INTO customers (nickname, created_at, updated_at) VALUES ('写入客户', ${clock.t}, ${clock.t})`,
      bearer(token),
    );
    expect(ins.statusCode).toBe(200);
    expect(ins.json().data).toEqual({ changes: 1, lastInsertRowid: 1 });

    const upd = await runSql("UPDATE customers SET nickname = '改后' WHERE id = 1", bearer(token));
    expect(upd.statusCode).toBe(200);
    expect(upd.json().data).toMatchObject({ changes: 1 });
    expect(tmp.sqlite.prepare("SELECT nickname FROM customers WHERE id = 1").get()).toEqual({
      nickname: "改后",
    });
  });

  it("任何令牌执行 DDL（CREATE / ALTER / DROP）→ 403，且未建表", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "write");
    const res = await runSql("CREATE TABLE scratch (id INTEGER PRIMARY KEY)", bearer(token));
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toBe("SQL 端点禁止执行 DDL（CREATE / ALTER / DROP）");
    expect(
      tmp.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'scratch'").get(),
    ).toBeUndefined();
  });

  it("operator + write 执行 DDL（DROP）→ 403，表未被删（DDL 对所有人禁止）", async () => {
    await seedUser(tmp.db);
    await seedUser(tmp.db, { username: "ops", systemRole: "operator", nickname: "运营" });
    const opsToken = await mintToken("ops", "write");
    const res = await runSql("DROP TABLE customers", bearer(opsToken));
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
    expect(tmp.sqlite.prepare("SELECT COUNT(*) AS n FROM customers").get()).toEqual({ n: 0 });
  });

  it("read 令牌执行 DDL → 403（DDL 全局禁止，先于授权判定）", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const res = await runSql("ALTER TABLE users ADD COLUMN extra TEXT", bearer(token));
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toBe("SQL 端点禁止执行 DDL（CREATE / ALTER / DROP）");
  });

  it("注释前缀 / 前导分号不能绕过 DDL 拦截", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "write");
    for (const sql of [
      "/* hi */ CREATE TABLE scratch (id INTEGER PRIMARY KEY)",
      "-- 注释\nDROP TABLE scratch",
      "; DROP TABLE scratch",
    ]) {
      const res = await runSql(sql, bearer(token));
      expect(res.statusCode, sql).toBe(403);
      expect(res.json().error.code, sql).toBe("FORBIDDEN");
    }
  });

  it("VACUUM 非 DDL：read 令牌走权限门而非 DDL 拦截", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const res = await runSql("VACUUM", bearer(token));
    expect(res.statusCode).toBe(403);
    expect(res.json().error.message).toBe("仅管理员与运营可执行写 SQL");
  });

  it("写违反约束 → 422 SQL_ERROR，事务回滚不落库", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "write");
    // users_username_live_uq：live 用户 username 唯一
    const res = await runSql(
      `INSERT INTO users (username, nickname, created_at, updated_at) VALUES ('alice', '重名', ${clock.t}, ${clock.t})`,
      bearer(token),
    );
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("SQL_ERROR");
    expect(res.json().error.message).toContain("UNIQUE");
    expect(tmp.sqlite.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
  });
});

describe("POST /api/v1/agent/sql · 鉴权与校验", () => {
  it("cookie session（web 登录）调用 → 403", async () => {
    await seedUser(tmp.db);
    const cookie = await loginAs(app, "alice", "password123");
    const res = await runSql("SELECT 1", { cookie });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("FORBIDDEN");
  });

  it("未登录 → 401", async () => {
    const res = await runSql("SELECT 1", {});
    expect(res.statusCode).toBe(401);
  });

  it("多语句 → 422 SQL_ERROR", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "write");
    const res = await runSql("SELECT 1; SELECT 2", bearer(token));
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("SQL_ERROR");
    expect(res.json().error.message).toContain("more than one statement");
  });

  it("语法错误 → 422 SQL_ERROR，带 sqlite 错误信息", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    // 词形必须是查询才会进读分支；非查询词形（如 PRAGMA）在 prepare 前就被写门拦下
    const res = await runSql("SELECT * FRM users", bearer(token));
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe("SQL_ERROR");
    expect(res.json().error.message).toContain("syntax error");
  });

  it("sql 缺失或为空 → 422 VALIDATION", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    const empty = await runSql("", bearer(token));
    expect(empty.statusCode).toBe(422);
    expect(empty.json().error.code).toBe("VALIDATION");

    const missing = await app.inject({
      method: "POST",
      url: "/api/v1/agent/sql",
      headers: bearer(token),
      payload: {},
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error.code).toBe("VALIDATION");
  });

  it("read 令牌 POST /agent/sql 不被 session-auth 的只读闸门挡在路由外", async () => {
    await seedUser(tmp.db);
    const token = await mintToken("alice", "read");
    // 若例外没生效，这里会在钩子阶段 403「此令牌为只读，无法执行写操作」
    const res = await runSql("SELECT 1 AS n", bearer(token));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.rows).toEqual([[1]]);
  });
});

// K69：实习生不走自由 SQL——读路径是「任意 SELECT、1000 行/次」的全量导出口子，写路径绕过 can()。
// 整体按角色拒绝，且先于 parse / prepare（降级即时生效，PRAGMA 也不会被执行）。
describe("POST /api/v1/agent/sql · 实习生整体拒绝（K69）", () => {
  it("intern + read 令牌：SELECT → 403，提示改走 REST", async () => {
    await seedUser(tmp.db, { username: "intern", systemRole: "intern", nickname: "实习生" });
    const token = await mintToken("intern", "read");
    const res = await runSql("SELECT id, phone FROM customers", bearer(token));
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toMatchObject({ code: "FORBIDDEN" });
    expect(res.json().error.message).toContain("REST");
  });

  it("intern + write 令牌：SELECT / INSERT / PRAGMA 全部 403，语句未执行", async () => {
    await seedUser(tmp.db, { username: "intern", systemRole: "intern", nickname: "实习生" });
    const token = await mintToken("intern", "write");
    const before = tmp.sqlite.pragma("locking_mode", { simple: true });

    for (const sql of [
      "SELECT * FROM customers",
      `INSERT INTO customers (nickname, created_at, updated_at) VALUES ('x', ${clock.t}, ${clock.t})`,
      "PRAGMA locking_mode = EXCLUSIVE",
    ]) {
      const res = await runSql(sql, bearer(token));
      expect(res.statusCode, sql).toBe(403);
    }
    expect(tmp.sqlite.prepare("SELECT COUNT(*) AS c FROM customers").get()).toEqual({ c: 0 });
    expect(tmp.sqlite.pragma("locking_mode", { simple: true })).toBe(before);
  });

  it("降级即时生效：运营签发的 write 令牌，角色改为 intern 后同一令牌 403", async () => {
    await seedUser(tmp.db);
    await seedUser(tmp.db, { username: "ops", systemRole: "operator", nickname: "运营" });
    const token = await mintToken("ops", "write");
    expect((await runSql("SELECT 1 AS n", bearer(token))).statusCode).toBe(200);

    tmp.sqlite.prepare("UPDATE users SET system_role = 'intern' WHERE username = 'ops'").run();
    const res = await runSql("SELECT 1 AS n", bearer(token));
    expect(res.statusCode).toBe(403);
  });
});
