import fs from "node:fs";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { migrateDb } from "../src/db/migrate.js";
import { users } from "../src/db/schema.js";
import { createTmpDb, type TmpDb } from "./helpers/tmp-db.js";

let tmp: TmpDb;

beforeEach(() => {
  tmp = createTmpDb();
});

afterEach(() => {
  tmp.cleanup();
});

describe("migration", () => {
  it("is idempotent: running twice does not error and applies nothing the second time", () => {
    const second = migrateDb(tmp.sqlite);
    expect(second).toEqual([]);

    const tables = tmp.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual([
      "__migrations",
      "api_tokens",
      "background_jobs",
      "channel_owners",
      "channels",
      "copy_items",
      "copy_templates",
      "customer_entitlements",
      "customer_identities",
      "customer_maintenance_records",
      "customer_signals",
      "customer_social_accounts",
      "customer_source_channels",
      "customer_tags",
      "customers",
      "deal_commission_items",
      "deal_commissions",
      "deal_payouts",
      "deals",
      "deliverables",
      "deliveries",
      "delivery_customers",
      "delivery_material_customers",
      "delivery_material_tags",
      "delivery_materials",
      "delivery_materials_fts",
      "delivery_materials_fts_config",
      "delivery_materials_fts_content",
      "delivery_materials_fts_data",
      "delivery_materials_fts_docsize",
      "delivery_materials_fts_idx",
      "delivery_tasks",
      "delivery_types",
      "entitlement_events",
      "entitlement_redemptions",
      "identity_rules",
      "identity_types",
      "job_schedules",
      "material_folders",
      "payout_batch_item_shares",
      "payout_batch_items",
      "payout_batches",
      "products",
      "sessions",
      "signal_topic_relations",
      "signal_topics",
      "sqlite_sequence",
      "system_configs",
      "tags",
      "users",
      "workbench_versions",
    ]);
  });
});

describe("copy_templates 种子模板（0031）", () => {
  it("迁移后种入 21 条 live 模板、六个维度齐全、名字唯一；重复迁移不重复种", () => {
    const rows = tmp.sqlite
      .prepare("SELECT dimension, name FROM copy_templates WHERE deleted_at IS NULL")
      .all() as { dimension: string; name: string }[];
    expect(rows).toHaveLength(21);
    expect([...new Set(rows.map((r) => r.dimension))].sort()).toEqual([
      "audience",
      "background",
      "goal",
      "outputType",
      "polish",
      "topic",
    ]);
    expect(new Set(rows.map((r) => `${r.dimension}:${r.name}`)).size).toBe(21);

    expect(migrateDb(tmp.sqlite)).toEqual([]); // 已应用，重跑不报错也不重种
    const count = tmp.sqlite
      .prepare("SELECT COUNT(*) AS c FROM copy_templates WHERE deleted_at IS NULL")
      .get() as { c: number };
    expect(count.c).toBe(21);
  });
});

describe("connection", () => {
  it("applies PRAGMA journal_mode=WAL and foreign_keys=ON", () => {
    const journal = tmp.sqlite.pragma("journal_mode", { simple: true });
    expect(String(journal).toLowerCase()).toBe("wal");
    expect(tmp.sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
    expect(tmp.sqlite.pragma("busy_timeout", { simple: true })).toBe(5000);
    expect(String(tmp.sqlite.pragma("synchronous", { simple: true }))).toBe("1"); // NORMAL
  });

  it("chmod 600 on the sqlite file", () => {
    const mode = fs.statSync(tmp.dbPath).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});

describe("CHECK constraints", () => {
  it("rejects an invalid system_role", () => {
    expect(() =>
      tmp.sqlite
        .prepare(
          "INSERT INTO users (nickname, system_role, created_at, updated_at) VALUES (?, ?, 1, 1)",
        )
        .run("x", "superadmin"),
    ).toThrowError(/CHECK/i);
  });

  it("accepts system_role=intern（K69）", () => {
    expect(() =>
      tmp.sqlite
        .prepare(
          "INSERT INTO users (nickname, system_role, created_at, updated_at) VALUES (?, ?, 1, 1)",
        )
        .run("实习生", "intern"),
    ).not.toThrow();
  });

  it("rejects an invalid customer_type", () => {
    expect(() =>
      tmp.sqlite
        .prepare(
          "INSERT INTO customers (nickname, customer_type, created_at, updated_at) VALUES (?, ?, 1, 1)",
        )
        .run("x", "vip_customer"),
    ).toThrowError(/CHECK/i);
  });

  it("rejects an invalid api_tokens.scope", () => {
    tmp.sqlite
      .prepare("INSERT INTO users (nickname, created_at, updated_at) VALUES (?, 1, 1)")
      .run("u");
    expect(() =>
      tmp.sqlite
        .prepare(
          "INSERT INTO api_tokens (user_id, token_hash, token_prefix, scope, created_at, expires_at) VALUES (1, 'h', 'gbcrm_ro_abcd1234', 'admin', 1, 2)",
        )
        .run(),
    ).toThrowError(/CHECK/i);
  });

  it("accepts delivery_materials.kind=file and rejects unknown kind", () => {
    tmp.sqlite
      .prepare(
        "INSERT INTO delivery_materials (kind, title, created_at, updated_at) VALUES ('file', 'x', 1, 1)",
      )
      .run();
    expect(() =>
      tmp.sqlite
        .prepare(
          "INSERT INTO delivery_materials (kind, title, created_at, updated_at) VALUES ('blob', 'x', 1, 1)",
        )
        .run(),
    ).toThrowError(/CHECK/i);
  });

  it("rejects an invalid customer_social_accounts.platform", () => {
    tmp.sqlite
      .prepare("INSERT INTO customers (nickname, created_at, updated_at) VALUES (?, 1, 1)")
      .run("c");
    expect(() =>
      tmp.sqlite
        .prepare(
          "INSERT INTO customer_social_accounts (customer_id, platform, account, created_at, updated_at) VALUES (1, 'bilibili', 'x', 1, 1)",
        )
        .run(),
    ).toThrowError(/CHECK/i);
  });
});

describe("foreign keys", () => {
  it("rejects customers.owner_id referencing a non-existent user", () => {
    tmp.sqlite
      .prepare("INSERT INTO customers (nickname, created_at, updated_at) VALUES (?, 1, 1)")
      .run("c");
    expect(() =>
      tmp.sqlite.prepare("UPDATE customers SET owner_id = 999 WHERE id = 1").run(),
    ).toThrowError(/FOREIGN KEY/i);
  });
});

// K69：users.system_role 的 CHECK 加 intern。SQLite 改不了 CHECK，而 users 被数十处外键引用，
// 0035 那种「重建表」写法在 foreign_keys=ON 下会先隐式 DELETE，把子表的 SET NULL 列清空。
// 0036 改用列级替换（stash → DROP COLUMN → ADD COLUMN → 回填）；本用例在带数据的库上重跑这段 SQL，
// 钉死三件事：角色逐行保留、指向 users 的外键列一个不动、无残留表。
describe("system_role CHECK 扩列（0036，K69）", () => {
  it("列级替换后角色保留、子表外键与审计列不动、无残留暂存表", () => {
    const insertUser = tmp.sqlite.prepare(
      "INSERT INTO users (id, nickname, username, system_role, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1)",
    );
    insertUser.run(1, "管理员", "a", "admin");
    insertUser.run(2, "运营", "o", "operator");
    insertUser.run(3, "助手", "s", "assistant");
    insertUser.run(4, "无登录成员", null, null);
    tmp.sqlite
      .prepare(
        "INSERT INTO customers (nickname, owner_id, created_by, updated_by, created_at, updated_at) VALUES ('c', 2, 1, 3, 1, 1)",
      )
      .run();
    tmp.sqlite
      .prepare(
        "INSERT INTO sessions (id, user_id, created_at, expires_at, last_touched_at) VALUES ('sid', 3, 1, 999, 1)",
      )
      .run();
    const rolesOf = () =>
      tmp.sqlite.prepare("SELECT id, system_role FROM users ORDER BY id").all();
    const before = rolesOf();
    expect(before).toEqual([
      { id: 1, system_role: "admin" },
      { id: 2, system_role: "operator" },
      { id: 3, system_role: "assistant" },
      { id: 4, system_role: null },
    ]);

    // 与 migrate.ts 同形：整段 SQL 包在一个事务里执行
    const sql = fs.readFileSync(
      new URL("../drizzle/0036_system_role_intern.sql", import.meta.url),
      "utf8",
    );
    expect(() => tmp.sqlite.transaction(() => tmp.sqlite.exec(sql))()).not.toThrow();

    expect(rolesOf()).toEqual(before);
    // SET NULL 外键列与审计列原样（重建表写法会把这些变成 NULL）
    expect(
      tmp.sqlite.prepare("SELECT owner_id, created_by, updated_by FROM customers").get(),
    ).toEqual({ owner_id: 2, created_by: 1, updated_by: 3 });
    // CASCADE 子表行还在
    expect(tmp.sqlite.prepare("SELECT user_id FROM sessions WHERE id = 'sid'").get()).toEqual({
      user_id: 3,
    });
    expect(tmp.sqlite.pragma("foreign_key_check")).toEqual([]);
    // 部分唯一索引随列保留
    expect(() => insertUser.run(5, "重名", "a", "intern")).toThrowError(/UNIQUE/i);

    // 新档可写、非法值仍被拒
    expect(() => insertUser.run(6, "实习生", "i", "intern")).not.toThrow();
    expect(() => insertUser.run(7, "x", "x", "superadmin")).toThrowError(/CHECK/i);

    // 无残留暂存表
    const leftovers = tmp.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE name LIKE '%stash%'")
      .all();
    expect(leftovers).toEqual([]);
  });
});

describe("drizzle schema mapping", () => {
  it("inserts and selects through drizzle with camelCase properties", () => {
    tmp.db
      .insert(users)
      .values({ nickname: "n", username: "u1", createdAt: 1, updatedAt: 1 })
      .run();
    const row = tmp.db.select().from(users).all()[0];
    expect(row).toMatchObject({
      nickname: "n",
      username: "u1",
      jobTitle: "other",
      accountStatus: "disabled",
      employmentStatus: "employed",
    });
    // snake_case 列名落库
    const raw = tmp.sqlite.prepare("SELECT * FROM users").get() as Record<string, unknown>;
    expect(raw["created_at"]).toBe(1);
    expect(raw["job_title"]).toBe("other");
  });
});

describe("partial unique indexes", () => {
  const insertUser = (username: string | null) =>
    tmp.sqlite
      .prepare(
        "INSERT INTO users (nickname, username, created_at, updated_at) VALUES (?, ?, 1, 1)",
      )
      .run("u", username);

  it("username: live unique is released after soft delete (reuse allowed)", () => {
    insertUser("alice");
    // live 期间冲突
    expect(() => insertUser("alice")).toThrowError(/UNIQUE/i);
    // 软删后释放
    tmp.sqlite.prepare("UPDATE users SET deleted_at = 2 WHERE username = 'alice'").run();
    expect(() => insertUser("alice")).not.toThrow();
  });

  it("wechat_openid: live unique released after soft delete", () => {
    tmp.sqlite
      .prepare(
        "INSERT INTO customers (nickname, wechat_openid, created_at, updated_at) VALUES (?, ?, 1, 1)",
      )
      .run("c1", "openid_1");
    expect(() =>
      tmp.sqlite
        .prepare(
          "INSERT INTO customers (nickname, wechat_openid, created_at, updated_at) VALUES (?, ?, 1, 1)",
        )
        .run("c2", "openid_1"),
    ).toThrowError(/UNIQUE/i);
    tmp.sqlite.prepare("UPDATE customers SET deleted_at = 2 WHERE wechat_openid = 'openid_1'").run();
    expect(() =>
      tmp.sqlite
        .prepare(
          "INSERT INTO customers (nickname, wechat_openid, created_at, updated_at) VALUES (?, ?, 1, 1)",
        )
        .run("c2", "openid_1"),
    ).not.toThrow();
  });
});
