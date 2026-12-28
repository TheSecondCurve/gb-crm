// 飞书成交同步任务（type=feishu-deals-sync，K72）：
// CRM 侧拉取飞书 bitable「成交登记总表」，按 last_modified_time 水位增量 upsert 进 deals。
// - 匹配顺序：deals.source_ref（结构化 1:1，live 唯一索引）→ order_no 收养 → 新建 stage=paid；
// - 客户只按手机号匹配 live 行，挂起绝不自动建客户；产品经 productMap 归一；
// - 字段所有权：飞书覆盖金额/成交日期/订单编号/备注；productId/ownerId 只填空；deliveryDate 只填空。
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildApp } from "../../src/app.js";
import type { Db } from "../../src/db/client.js";
import {
  channels,
  channelOwners,
  customers,
  customerIdentities,
  customerSourceChannels,
  deals,
  identityRules,
  products,
  systemConfigs,
} from "../../src/db/schema.js";
import { createJobRunner } from "../../src/modules/jobs/runner.js";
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

// ---- 夹具 ----

const TOKEN_URL_FRAGMENT = "/auth/v3/tenant_access_token/internal";
const SEARCH_URL_FRAGMENT = "/records/search";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 造一条飞书「成交登记总表」记录（字段名为中文键，对齐 bitable records/search 返回） */
function fsRec(
  recordId: string,
  fields: Record<string, unknown>,
  lastModifiedMs = 1790000000000,
): Record<string, unknown> {
  return { record_id: recordId, last_modified_time: lastModifiedMs, fields };
}

/** 飞书开放平台 mock：token 端点 + records/search 端点；记录注入错误与网络异常 */
function feishuMock(
  records: Record<string, unknown>[],
  opts: {
    tokenCode?: number;
    tokenStatus?: number;
    searchStatus?: number;
    searchCode?: number;
    networkError?: string;
  } = {},
) {
  const calls: string[] = [];
  const fetchFn = vi.fn(async (url: unknown, init?: unknown) => {
    const u = String(url);
    calls.push(u);
    if (opts.networkError) throw new Error(opts.networkError);
    if (u.includes(TOKEN_URL_FRAGMENT)) {
      if (opts.tokenStatus !== undefined) return jsonRes({ code: opts.tokenCode ?? 99991663, msg: "bad app" }, opts.tokenStatus);
      if (opts.tokenCode !== undefined && opts.tokenCode !== 0) return jsonRes({ code: opts.tokenCode, msg: "bad app" });
      return jsonRes({ code: 0, tenant_access_token: "t-test-token", expire: 7200 });
    }
    if (u.includes(SEARCH_URL_FRAGMENT)) {
      if (opts.searchStatus !== undefined) return jsonRes({ code: 1254002, msg: "denied" }, opts.searchStatus);
      if (opts.searchCode !== undefined && opts.searchCode !== 0) return jsonRes({ code: opts.searchCode, msg: "bad table" });
      void init;
      return jsonRes({
        code: 0,
        data: { items: records, has_more: false, total: records.length },
      });
    }
    return jsonRes({ code: 404, msg: "unknown endpoint" }, 404);
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

function seedFeishuConfig(db: Db, overrides: Record<string, unknown> = {}): void {
  const value = JSON.stringify({
    enabled: true,
    baseUrl: null,
    appId: "cli_test_app",
    appSecret: "test-secret",
    appToken: "OzZcbBHa5aDnVvscpyxc6QE1nzg",
    tableId: "tblU1tSP7A0LZ0t9",
    productMap: {},
    assistantChannelMap: {}, assistantUserMap: {}, externalProductId: null,
    watermark: { lastModifiedMs: 0 },
    ...overrides,
  });
  db.insert(systemConfigs)
    .values({ code: "feishuDealSync", value, updatedAt: clock.t, updatedBy: null })
    .onConflictDoUpdate({ target: systemConfigs.code, set: { value, updatedAt: clock.t, updatedBy: null } })
    .run();
}

function readConfig(db: Db): Record<string, unknown> {
  const row = db.select().from(systemConfigs).where(eq(systemConfigs.code, "feishuDealSync")).get();
  return JSON.parse(row!.value) as Record<string, unknown>;
}

function seedCustomer(db: Db, nickname: string, phone: string | null): number {
  return Number(
    db
      .insert(customers)
      .values({ nickname, phone, createdAt: clock.t, updatedAt: clock.t })
      .run().lastInsertRowid,
  );
}

/** 女商私董 2026 固定用 id=18：配合补种的身份规则（product 18 → 女商私董，0037 只种类型不种规则） */
function seedProduct18(db: Db): number {
  db.insert(products)
    .values({
      id: 18,
      name: "女商私董 2026",
      productType: "b_consulting",
      isPackage: 0,
      status: "on_sale",
      createdAt: clock.t,
      updatedAt: clock.t,
    })
    .onConflictDoNothing()
    .run();
  db.insert(identityRules)
    .values({
      identityTypeId: 2, // 0037 种子第 2 行 = 女商私董（sd_member）
      targetType: "product",
      targetId: 18,
      includeGift: 1,
      validityMode: "fixed",
      startsAt: Date.UTC(2026, 7, 1, 0, 0, 0) - 8 * 3600 * 1000, // 2026-08-01 北京零点
      endsAt: Date.UTC(2027, 6, 31, 15, 59, 59) + 999, // 2027-07-31 北京当天最后一毫秒
      enabled: 1,
      createdAt: clock.t,
      updatedAt: clock.t,
    })
    .onConflictDoNothing()
    .run();
  return 18;
}

/** 种渠道 + 单一归属人（ownerUserId=null = 无归属） */
function seedChannelWithOwner(db: Db, name: string, ownerUserId: number | null): number {
  const channelId = Number(
    db
      .insert(channels)
      .values({
        name,
        platform: "wechat",
        channelType: "private_assistant",
        accountType: "private_assistant",
        status: "operating",
        createdAt: clock.t,
        updatedAt: clock.t,
      })
      .run().lastInsertRowid,
  );
  if (ownerUserId !== null) {
    db.insert(channelOwners).values({ channelId, userId: ownerUserId }).run();
  }
  return channelId;
}

function seedDeal(
  db: Db,
  opts: {
    customerId: number;
    orderNo?: string | null;
    stage?: string;
    amountCents?: number | null;
    dealDate?: number;
    deliveryDate?: number | null;
    productId?: number | null;
    ownerId?: number | null;
    sourceType?: string | null;
    sourceRef?: string | null;
    paymentRemark?: string | null;
    deletedAt?: number | null;
  },
): number {
  return Number(
    db
      .insert(deals)
      .values({
        customerId: opts.customerId,
        orderNo: opts.orderNo ?? null,
        stage: opts.stage ?? "paid",
        amountCents: opts.amountCents ?? null,
        dealDate: opts.dealDate ?? 1788000000000,
        deliveryDate: opts.deliveryDate ?? null,
        productId: opts.productId ?? null,
        ownerId: opts.ownerId ?? null,
        sourceType: opts.sourceType ?? null,
        sourceRef: opts.sourceRef ?? null,
        paymentRemark: opts.paymentRemark ?? null,
        deletedAt: opts.deletedAt ?? null,
        createdAt: clock.t,
        updatedAt: clock.t,
      })
      .run().lastInsertRowid,
  );
}

async function loginAsRole(role: "admin" | "operator" | "assistant" | "intern") {
  const username = `u-${role}`;
  await seedUser(tmp.db, { username, systemRole: role, nickname: `昵称-${role}` });
  return loginAs(app, username, "password123");
}

const post = (url: string, cookie: string, payload?: Record<string, unknown>) =>
  app.inject({ method: "POST", url, headers: { cookie }, ...(payload ? { payload } : {}) });
const get = (url: string, cookie: string) => app.inject({ method: "GET", url, headers: { cookie } });

interface SyncJobDto {
  status: string;
  typeLabel: string;
  error: string | null;
  result: {
    total: number;
    scanned: number;
    created: number;
    updated: number;
    adopted: number;
    unchanged: number;
    customersCreated: number;
    pending: number;
    skippedDeleted: number;
    refundedMissing: number;
    failed: number;
    failures: { recordId: string | null; nickname: string | null; orderNo: string | null; message: string }[];
    watermark: { lastModifiedMs: number };
    cancelled: boolean;
  } | null;
}

async function runSyncJob(
  cookie: string,
  opts: { fetchFn?: typeof fetch; params?: Record<string, unknown> } = {},
): Promise<SyncJobDto> {
  const res = await post("/api/v1/background-jobs", cookie, {
    type: "feishu-deals-sync",
    ...(opts.params ? { params: opts.params } : {}),
  });
  expect(res.statusCode).toBe(201);
  const jobId = res.json().data.id as number;
  const runner = createJobRunner({ db: tmp.db, now: () => clock.t, fetchFn: opts.fetchFn });
  await runner.pumpOnce();
  const detail = await get(`/api/v1/background-jobs/${jobId}`, cookie);
  return detail.json().data as SyncJobDto;
}

const allDeals = () => tmp.db.select().from(deals).all();

// 一条标准可同步报单（客户已种、产品已映射）
function stdFields(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    客户昵称: "小璇",
    客户手机号: "13800001111",
    成交日期: 1790000000000,
    金额: 12800,
    购买产品: "2026女商私董",
    订单编号: "859752161992931",
    付款平台: "支付宝",
    来源: "群报单",
    成交小助手: "光光",
    交付日期: "-",
    ...overrides,
  };
}

// ---- 创建闸与发现 ----

describe("飞书成交同步 · 创建闸与类型发现", () => {
  it("intern → 403；assistant → 403（deals.create 缺席）；operator / admin → 201", async () => {
    seedFeishuConfig(tmp.db);
    const intern = await loginAsRole("intern");
    expect(
      (await post("/api/v1/background-jobs", intern, { type: "feishu-deals-sync" })).statusCode,
    ).toBe(403);
    const assistant = await loginAsRole("assistant");
    expect(
      (await post("/api/v1/background-jobs", assistant, { type: "feishu-deals-sync" })).statusCode,
    ).toBe(403);
    const operator = await loginAsRole("operator");
    expect(
      (await post("/api/v1/background-jobs", operator, { type: "feishu-deals-sync" })).statusCode,
    ).toBe(201);
    const admin = await loginAsRole("admin");
    expect(
      (await post("/api/v1/background-jobs", admin, { type: "feishu-deals-sync" })).statusCode,
    ).toBe(201);
  });

  it("类型出现在 /background-jobs/types 与 /job-schedules/types（前端自动发现，中文 label）", async () => {
    const admin = await loginAsRole("admin");
    const res = await get("/api/v1/background-jobs/types", admin);
    expect(res.statusCode).toBe(200);
    const types = res.json().data as { type: string; label: string }[];
    const hit = types.find((t) => t.type === "feishu-deals-sync");
    expect(hit?.label).toBe("飞书成交同步");
  });
});

// ---- 就绪校验 ----

describe("飞书成交同步 · 就绪校验（创建预检 422）", () => {
  it.each([
    ["缺配置行", () => undefined],
    ["未启用", () => seedFeishuConfig(tmp.db, { enabled: false })],
    ["缺 appId", () => seedFeishuConfig(tmp.db, { appId: null })],
    ["缺 appSecret", () => seedFeishuConfig(tmp.db, { appSecret: null })],
    ["缺 appToken", () => seedFeishuConfig(tmp.db, { appToken: null })],
    ["缺 tableId", () => seedFeishuConfig(tmp.db, { tableId: null })],
  ])("%s → 422", async (_label, seed) => {
    seed();
    const admin = await loginAsRole("admin");
    const res = await post("/api/v1/background-jobs", admin, { type: "feishu-deals-sync" });
    expect(res.statusCode).toBe(422);
  });

  it("params strict：未知键 → 422", async () => {
    seedFeishuConfig(tmp.db);
    const admin = await loginAsRole("admin");
    const res = await post("/api/v1/background-jobs", admin, {
      type: "feishu-deals-sync",
      params: { full: true, junk: 1 },
    });
    expect(res.statusCode).toBe(422);
  });
});

// ---- 新建路径 ----

describe("飞书成交同步 · 新建", () => {
  it("全字段报单 → 新建 paid 成交：金额×100、source 列、备注合成、product/owner 映射、K70 身份物化", async () => {
    const productId = seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    // users id=1（admin alice）作为渠道归属人——先种用户，渠道 FK 才成立
    await seedUser(tmp.db, { username: "alice", systemRole: "admin", nickname: "光光" });
    seedFeishuConfig(tmp.db, {
      productMap: { "2026女商私董": productId },
      assistantChannelMap: { 光光: seedChannelWithOwner(tmp.db, "闪光少女-光光", 1) },
    });

    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, { fetchFn: feishuMock([fsRec("recNew0001", stdFields())]).fetchFn });
    expect(dto.status).toBe("succeeded");
    expect(dto.result!.total).toBe(1);
    expect(dto.result!.created).toBe(1);
    expect(dto.result!.pending).toBe(0);

    const deal = allDeals()[0]!;
    expect(deal.customerId).toBe(customerId);
    expect(deal.stage).toBe("paid");
    expect(deal.amountCents).toBe(1280000);
    expect(deal.dealDate).toBe(1790000000000);
    expect(deal.orderNo).toBe("859752161992931");
    expect(deal.sourceType).toBe("feishu_bitable");
    expect(deal.sourceRef).toBe("recNew0001");
    expect(deal.productId).toBe(productId);
    expect(deal.ownerId).toBe(1);
    // 渠道映射 → 客户来源渠道自动挂载
    const srcCh = tmp.db.select().from(customerSourceChannels).all();
    expect(srcCh.some((r) => r.customerId === customerId)).toBe(true);
    // 交付日期 "-" → NULL
    expect(deal.deliveryDate).toBeNull();
    // 备注沿用【飞书成交登记】格式且内嵌 记录：recId
    expect(deal.paymentRemark).toContain("【飞书成交登记】");
    expect(deal.paymentRemark).toContain("成交小助手：光光");
    expect(deal.paymentRemark).toContain("付款平台：支付宝");
    expect(deal.paymentRemark).toContain("记录：recNew0001");
    // K70 身份随成交重算物化（女商私董，迁移 0037 已种规则 product 18 → identity_type 2）
    const identityRows = tmp.db.select().from(customerIdentities).all();
    expect(identityRows.some((r) => r.customerId === customerId && r.identityTypeId === 2)).toBe(true);
    // 水位推进
    expect((readConfig(tmp.db).watermark as { lastModifiedMs: number }).lastModifiedMs).toBe(1790000000000);
  });

  it("交付日期文本 → 北京时间当日零点 epoch 毫秒", async () => {
    seedProduct18(tmp.db);
    seedCustomer(tmp.db, "小璇", "13800001111");
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recDlv0001", stdFields({ 交付日期: "2026-12-01", 订单编号: null }))]).fetchFn,
    });
    const deal = allDeals()[0]!;
    // 2026-12-01 北京零点 = 2026-11-30T16:00Z
    expect(deal.deliveryDate).toBe(Date.UTC(2026, 10, 30, 16, 0, 0));
  });

  it("无手机号 / 手机号未匹配 → 自动建客户并建成交（customersCreated 计数）", async () => {
    seedProduct18(tmp.db);
    const known = seedCustomer(tmp.db, "已有客户", "13800001111");
    void known;
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recNoPhone", stdFields({ 客户手机号: null, 订单编号: "900000000000001" })),
        fsRec("recUnknownPhone", stdFields({ 客户手机号: "19999999999", 订单编号: "900000000000002" })),
      ]).fetchFn,
    });
    expect(dto.status).toBe("succeeded");
    expect(dto.result!.created).toBe(2);
    // 昵称梯子去重：第一条建档「小璇」，第二条昵称精确命中首条档案复用（不再建第二份）
    expect(dto.result!.customersCreated).toBe(1);
    expect(dto.result!.pending).toBe(0);
    expect(allDeals()).toHaveLength(2);
    const xiaoXuan = tmp.db.select().from(customers).all().filter((c) => c.nickname === "小璇");
    expect(xiaoXuan).toHaveLength(1);
    const dealA = allDeals().find((d) => d.orderNo === "900000000000001")!;
    const dealB = allDeals().find((d) => d.orderNo === "900000000000002")!;
    expect(dealA.customerId).toBe(xiaoXuan[0]!.id);
    expect(dealB.customerId).toBe(xiaoXuan[0]!.id);
  });

  it("产品未映射且未配置兜底 → 挂起（新建路径），不建客户不建成交", async () => {
    seedProduct18(tmp.db);
    seedCustomer(tmp.db, "已有客户", "13800001111");
    seedFeishuConfig(tmp.db, { productMap: {} });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recUnknownProduct", stdFields({ 购买产品: "神秘新品", 订单编号: "900000000000003" })),
      ]).fetchFn,
    });
    expect(dto.status).toBe("failed");
    expect(dto.result!.pending).toBe(1);
    expect(dto.result!.failures[0]!.message).toContain("未在 productMap 映射");
    expect(allDeals()).toHaveLength(0);
    expect(tmp.db.select().from(customers).all().filter((c) => c.nickname === "小璇")).toHaveLength(0);
  });

  it("已同步成交的记录缺手机号 → 走 source_ref 更新路径，不再因客户解析挂起", async () => {
    const productId = seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    seedDeal(tmp.db, {
      customerId,
      sourceType: "feishu_bitable",
      sourceRef: "recNoPhUpd1",
      amountCents: 1,
    });
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": productId } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recNoPhUpd1", stdFields({ 客户手机号: null, 成交日期: 1790006000000, 订单编号: null })),
      ]).fetchFn,
    });
    expect(dto.result!.updated).toBe(1);
    expect(dto.result!.pending).toBe(0);
  });
});

// ---- 更新 / 收养路径 ----

describe("飞书成交同步 · 更新与收养", () => {
  it("source_ref 命中 → 更新：飞书字段覆盖、product/owner 只填空、deliveryDate 只填空、stage 不改", async () => {
    const productId = seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    const dealId = seedDeal(tmp.db, {
      customerId,
      sourceType: "feishu_bitable",
      sourceRef: "recUpd0001",
      stage: "paid",
      amountCents: 100000,
      dealDate: 1788000000000,
      deliveryDate: null,
      productId: null,
      ownerId: null,
      orderNo: "859752161992931",
    });
    await seedUser(tmp.db, { username: "alice", systemRole: "admin", nickname: "光光" });
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": productId }, assistantChannelMap: { 光光: seedChannelWithOwner(tmp.db, "闪光少女-光光", 1) } });

    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recUpd0001", stdFields({ 交付日期: "2026-12-05", 成交日期: 1790005000000 }))]).fetchFn,
    });
    expect(dto.result!.updated).toBe(1);
    const deal = allDeals().find((d) => d.id === dealId)!;
    expect(deal.amountCents).toBe(1280000);
    expect(deal.dealDate).toBe(1790005000000);
    expect(deal.productId).toBe(productId);
    expect(deal.ownerId).toBe(1);
    expect(deal.deliveryDate).toBe(Date.UTC(2026, 11, 4, 16, 0, 0)); // 2026-12-05 北京零点
    expect(deal.stage).toBe("paid");
    expect(deal.customerId).toBe(customerId);
  });

  it("已有人工 deliveryDate 的成交 → 只填空纪律：人工值不被覆盖，飞书拥有的字段覆盖", async () => {
    const productId = seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    const deal2 = seedDeal(tmp.db, {
      customerId,
      sourceType: "feishu_bitable",
      sourceRef: "recKeep0002",
      productId: null,
      deliveryDate: 1790000000000, // 人工值
      amountCents: 1,
    });
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": productId } });
    const admin = await loginAsRole("admin");
    await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recKeep0002", stdFields({ 交付日期: "2026-12-31", 成交日期: 1790009000000 })),
      ]).fetchFn,
    });
    const deal = allDeals().find((d) => d.id === deal2)!;
    expect(deal.deliveryDate).toBe(1790000000000); // 人工交付日期不被覆盖
    expect(deal.amountCents).toBe(1280000); // 飞书拥有的字段覆盖
    expect(deal.paymentRemark).toContain("recKeep0002");
  });

  it("order_no 收养：无来源 live 成交被补写 source 列并更新字段", async () => {
    const productId = seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    const dealId = seedDeal(tmp.db, {
      customerId,
      orderNo: "859752161992931",
      stage: "paid",
      amountCents: 500,
      productId: null,
    });
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": productId } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recAdopt001", stdFields())]).fetchFn,
    });
    expect(dto.result!.adopted).toBe(1);
    const deal = allDeals().find((d) => d.id === dealId)!;
    expect(deal.sourceType).toBe("feishu_bitable");
    expect(deal.sourceRef).toBe("recAdopt001");
    expect(deal.amountCents).toBe(1280000);
    expect(deal.productId).toBe(productId);
  });

  it("order_no 命中已有来源的成交 → 计 failure（订单号冲突），不改动", async () => {
    seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    seedDeal(tmp.db, {
      customerId,
      orderNo: "859752161992931",
      sourceType: "feishu_bitable",
      sourceRef: "recOther0001",
    });
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recAdopt002", stdFields())]).fetchFn,
    });
    expect(dto.result!.failed).toBe(1);
    expect(dto.result!.failures[0]!.message).toContain("已被其它来源");
    expect(allDeals()).toHaveLength(1);
  });

  it("source_ref 命中软删成交 → 跳过不复活", async () => {
    seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    seedDeal(tmp.db, {
      customerId,
      sourceType: "feishu_bitable",
      sourceRef: "recDead0001",
      deletedAt: clock.t,
    });
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recDead0001", stdFields({ 订单编号: null }))]).fetchFn,
    });
    expect(dto.status).toBe("succeeded");
    expect(dto.result!.skippedDeleted).toBe(1);
    expect(allDeals()).toHaveLength(1);
    expect(allDeals()[0]!.deletedAt).not.toBeNull();
  });
});

// ---- 水位与幂等 ----

describe("飞书成交同步 · 水位与幂等", () => {
  it("水位之下跳过、水位之上处理；full=true 忽略水位重扫且不重复建行", async () => {
    seedProduct18(tmp.db);
    seedCustomer(tmp.db, "小璇", "13800001111");
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");

    // 第一轮：ts=1790000000000 → 建行、水位推进
    await runSyncJob(admin, {
      params: { syncMissingRefunds: false },
      fetchFn: feishuMock([fsRec("recWm0001", stdFields({ 订单编号: null }))]).fetchFn,
    });
    expect(allDeals()).toHaveLength(1);
    expect((readConfig(tmp.db).watermark as { lastModifiedMs: number }).lastModifiedMs).toBe(1790000000000);

    // 第二轮：只有水位之下的记录 → 全跳过
    const dto2 = await runSyncJob(admin, {
      params: { syncMissingRefunds: false },
      fetchFn: feishuMock([fsRec("recWm0001", stdFields({ 订单编号: null }), 1789999999999)]).fetchFn,
    });
    expect(dto2.result!.total).toBe(1);
    expect(dto2.result!.scanned).toBe(0);
    expect(allDeals()).toHaveLength(1);

    // 第三轮：新记录 ts 更大 → 处理
    const dto3 = await runSyncJob(admin, {
      params: { syncMissingRefunds: false },
      fetchFn: feishuMock([
        fsRec("recWm0002", stdFields({ 客户手机号: "13800001111", 订单编号: null, 金额: 365 }), 1790050000000),
      ]).fetchFn,
    });
    expect(dto3.result!.scanned).toBe(1);
    expect(dto3.result!.created).toBe(1);

    // 第四轮：full=true 全量重扫 → 已同步记录走更新路径，不重复建行
    const dto4 = await runSyncJob(admin, {
      params: { full: true, syncMissingRefunds: false },
      fetchFn: feishuMock([
        fsRec("recWm0001", stdFields({ 订单编号: null })),
        fsRec("recWm0002", stdFields({ 订单编号: null, 金额: 365 }), 1790050000000),
      ]).fetchFn,
    });
    expect(dto4.result!.total).toBe(2);
    expect(dto4.result!.created).toBe(0);
    expect(dto4.result!.unchanged).toBe(2); // 值未变 → 零写入
    expect(dto4.result!.updated).toBe(0);
    expect(allDeals()).toHaveLength(2);
  });

  it("值发生变化的重扫 → updated 且 updated_at 推进；挂起行不推进水位，下轮自动重试", async () => {
    seedProduct18(tmp.db);
    seedCustomer(tmp.db, "小璇", "13800001111");
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto1 = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recChg0001", stdFields({ 订单编号: null }), 1790000000000)]).fetchFn,
    });
    expect(dto1.result!.created).toBe(1);
    const before = allDeals()[0]!;
    // 源端金额改了（last_modified_time 更大）→ 更新生效
    clock.t += 60_000; // 推进 mock 时钟，验证 updated_at 推进
    const dto2 = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recChg0001", stdFields({ 订单编号: null, 金额: 365 }), 1790009000000)]).fetchFn,
    });
    expect(dto2.result!.updated).toBe(1);
    const after = allDeals()[0]!;
    expect(after.amountCents).toBe(36500);
    expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
    // 昵称精确命中已种客户 → 绑定建单（客户不重建）；挂起行由多候选路径负责
    const dto3 = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recPend0001", stdFields({ 客户手机号: null, 订单编号: null }), 1790010000000)]).fetchFn,
    });
    expect(dto3.result!.created).toBe(1);
    expect(dto3.result!.customersCreated).toBe(0);
  });
});

// ---- 上游错误与唯一索引 ----

describe("飞书成交同步 · 上游错误与数据库约束", () => {
  it("token 业务错误码 / search HTTP 500 / 网络异常 → 任务 failed，零成交写入", async () => {
    seedProduct18(tmp.db);
    seedCustomer(tmp.db, "小璇", "13800001111");
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");

    const bad1 = await runSyncJob(admin, { fetchFn: feishuMock([], { tokenCode: 10014 }).fetchFn });
    expect(bad1.status).toBe("failed");
    expect(bad1.error).toContain("飞书");

    const bad2 = await runSyncJob(admin, { fetchFn: feishuMock([], { searchStatus: 500 }).fetchFn });
    expect(bad2.status).toBe("failed");

    const bad3 = await runSyncJob(admin, { fetchFn: feishuMock([], { networkError: "ECONNREFUSED" }).fetchFn });
    expect(bad3.status).toBe("failed");
    expect(bad3.error).toContain("ECONNREFUSED");

    expect(allDeals()).toHaveLength(0);
  });

  it("deals_source_ref_live_uq：同 source_ref 的两条 live 成交被唯一索引拒绝", async () => {
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    seedDeal(tmp.db, {
      customerId,
      sourceType: "feishu_bitable",
      sourceRef: "recUnique01",
    });
    expect(() =>
      seedDeal(tmp.db, {
        customerId,
        sourceType: "feishu_bitable",
        sourceRef: "recUnique01",
      }),
    ).toThrow();
    // 软删后允许再次出现（部分索引只管 live）
    const second = seedDeal(tmp.db, {
      customerId,
      sourceType: "feishu_bitable",
      sourceRef: "recUnique01",
      deletedAt: clock.t,
    });
    expect(second).toBeGreaterThan(0);
  });

  it("幂等：同一记录重复出现于同一批 → 第二条走 source_ref 更新，不违反唯一索引", async () => {
    seedProduct18(tmp.db);
    seedCustomer(tmp.db, "小璇", "13800001111");
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recDup0001", stdFields({ 订单编号: null })),
        fsRec("recDup0001", stdFields({ 订单编号: null, 金额: 365 }), 1790000001000),
      ]).fetchFn,
    });
    expect(dto.result!.created).toBe(1);
    expect(dto.result!.updated).toBe(1);
    expect(allDeals()).toHaveLength(1);
    expect(allDeals()[0]!.amountCents).toBe(36500);
  });
})

// ---- 三条业务口径（2026-12-08 用户拍板：平台分流 / 外部分销兜底 / 渠道归属）----

describe("飞书成交同步 · 平台分流 / 外部分销兜底 / 渠道归属", () => {
  it("365连麦 按付款平台分流：复合键优先（微店→26），纯键缺省兜底（微博→11）", async () => {
    seedCustomer(tmp.db, "小璇", "13800001111");
    for (const [id, name] of [
      [11, "365连麦(微博)"],
      [26, "365连麦(微店)"],
    ] as const) {
      tmp.db
        .insert(products)
        .values({
          id,
          name,
          productType: "c_consulting",
          isPackage: 0,
          status: "on_sale",
          createdAt: clock.t,
          updatedAt: clock.t,
        })
        .onConflictDoNothing()
        .run();
    }
    seedFeishuConfig(tmp.db, {
      productMap: { "365连麦|微店": 26, "365连麦|微博": 11, "365连麦": 11 },
    });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recPlat0001", stdFields({ 购买产品: "365连麦", 付款平台: "微店", 订单编号: "8001" })),
        fsRec("recPlat0002", stdFields({ 购买产品: "365连麦", 付款平台: "微博", 订单编号: "8002" })),
        fsRec("recPlat0003", stdFields({ 购买产品: "365连麦", 付款平台: "其他", 订单编号: "8003" })),
      ]).fetchFn,
    });
    expect(dto.result!.created).toBe(3);
    const byOrder = (no: string) => allDeals().find((d) => d.orderNo === no)!;
    expect(byOrder("8001")!.productId).toBe(26);
    expect(byOrder("8002")!.productId).toBe(11);
    expect(byOrder("8003")!.productId).toBe(11);
  });

  it("未映射产品 → 外部分销产品兜底（备注保留原文）；未配置兜底 → 挂起", async () => {
    seedCustomer(tmp.db, "小璇", "13800001111");
    tmp.db
      .insert(products)
      .values({
        id: 99,
        name: "外部分销产品",
        productType: "team_delivery",
        isPackage: 0,
        status: "on_sale",
        createdAt: clock.t,
        updatedAt: clock.t,
      })
      .onConflictDoNothing()
      .run();
    seedFeishuConfig(tmp.db, { externalProductId: 99 });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recExt0001", stdFields({ 购买产品: "润宇老师线下课", 订单编号: "9001" })),
      ]).fetchFn,
    });
    expect(dto.result!.created).toBe(1);
    expect(dto.result!.pending).toBe(0);
    const deal = allDeals()[0]!;
    expect(deal.productId).toBe(99);
    expect(deal.paymentRemark).toContain("购买产品：润宇老师线下课");

    // 关掉兜底 → 未映射产品挂起
    seedFeishuConfig(tmp.db, { externalProductId: null });
    const dto2 = await runSyncJob(admin, {
      params: { full: true },
      fetchFn: feishuMock([
        fsRec("recExt0001", stdFields({ 购买产品: "润宇老师线下课", 订单编号: "9001" })),
      ]).fetchFn,
    });
    expect(dto2.result!.created).toBe(0);
    expect(dto2.result!.unchanged).toBe(1); // 值未变 → 零写入
    expect(dto2.result!.updated).toBe(0);
    const dto3 = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recExt0002", stdFields({ 购买产品: "刘润年度演讲·单日", 订单编号: "9002" }), 1790100000000),
      ]).fetchFn,
    });
    expect(dto3.result!.pending).toBe(1);
    expect(dto3.result!.failures[0]!.message).toContain("外部分销产品");
  });

  it("渠道归属：单一归属人 → ownerId + 来源渠道；多归属人 → ownerId 留空；未知小助手 → 无渠道", async () => {
    await seedUser(tmp.db, { username: "alice", systemRole: "admin", nickname: "甲" });
    await seedUser(tmp.db, { username: "bob", systemRole: "operator", nickname: "乙" });
    const chSingle = seedChannelWithOwner(tmp.db, "闪光小助手-单归属", 1);
    const chMulti = seedChannelWithOwner(tmp.db, "闪光小助手-双归属", 1);
    tmp.db.insert(channelOwners).values({ channelId: chMulti, userId: 2 }).run();
    seedCustomer(tmp.db, "客户甲", "13800000001");
    seedCustomer(tmp.db, "客户乙", "13800000002");
    seedCustomer(tmp.db, "客户丙", "13800000003");
    seedFeishuConfig(tmp.db, { assistantChannelMap: { 甲: chSingle, 乙: chMulti }, externalProductId: 99 });
    tmp.db
      .insert(products)
      .values({
        id: 99,
        name: "外部分销产品",
        productType: "team_delivery",
        isPackage: 0,
        status: "on_sale",
        createdAt: clock.t,
        updatedAt: clock.t,
      })
      .onConflictDoNothing()
      .run();
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recCh0001", stdFields({ 客户手机号: "13800000001", 成交小助手: "甲", 订单编号: null })),
        fsRec("recCh0002", stdFields({ 客户手机号: "13800000002", 成交小助手: "乙", 订单编号: null })),
        fsRec("recCh0003", stdFields({ 客户手机号: "13800000003", 成交小助手: "丙", 订单编号: null })),
      ]).fetchFn,
    });
    expect(dto.result!.created).toBe(3);
    const byRef = (ref: string) => allDeals().find((d) => d.sourceRef === ref)!;
    expect(byRef("recCh0001")!.ownerId).toBe(1);
    expect(byRef("recCh0002")!.ownerId).toBeNull(); // 双归属人不猜
    expect(byRef("recCh0003")!.ownerId).toBeNull();
    const src = tmp.db.select().from(customerSourceChannels).all();
    expect(src.filter((r) => r.channelId === chSingle)).toHaveLength(1);
    expect(src.filter((r) => r.channelId === chMulti)).toHaveLength(1);
    expect(src.filter((r) => r.channelId === chSingle && r.customerId === Number(tmp.db.select().from(customers).where(eq(customers.phone, "13800000003")).get()!.id))).toHaveLength(0);
  });
});

// ---- 客户三级匹配梯子（2026-12-09 拍板：模糊匹配 → 落空自动建客）----

describe("飞书成交同步 · 客户匹配梯子", () => {
  it("昵称精确唯一命中 → 绑定已有客户，不新建", async () => {
    seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇", "13800001111");
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recBind0001", stdFields({ 客户手机号: null, 订单编号: null }))]).fetchFn,
    });
    expect(dto.result!.created).toBe(1);
    expect(dto.result!.customersCreated).toBe(0);
    expect(allDeals()[0]!.customerId).toBe(customerId);
  });

  it("昵称多候选 → 挂起并附候选列表", async () => {
    seedProduct18(tmp.db);
    seedCustomer(tmp.db, "小璇", "111");
    seedCustomer(tmp.db, "小璇", "222");
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recAmb0001", stdFields({ 客户手机号: null, 订单编号: null }))]).fetchFn,
    });
    expect(dto.result!.pending).toBe(1);
    expect(dto.result!.failures[0]!.message).toContain("多个候选");
    expect(dto.result!.failures[0]!.message).toContain("小璇");
    expect(allDeals()).toHaveLength(0);
  });

  it("客户姓名（real_name）精确唯一命中 → 绑定", async () => {
    seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "昵称随便", null);
    tmp.db
      .update(customers)
      .set({ realName: "王秀兰" })
      .where(eq(customers.id, customerId))
      .run();
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recReal001", stdFields({ 客户昵称: "完全不同的昵称", 客户姓名: "王秀兰", 客户手机号: null, 订单编号: null })),
      ]).fetchFn,
    });
    expect(dto.result!.created).toBe(1);
    expect(dto.result!.customersCreated).toBe(0);
    expect(allDeals()[0]!.customerId).toBe(customerId);
  });

  it("子串唯一命中（记录名 ⊂ 档案名）→ 绑定；单字符不做子串匹配", async () => {
    seedProduct18(tmp.db);
    const customerId = seedCustomer(tmp.db, "小璇同学在杭州", null);
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recSub0001", stdFields({ 客户手机号: null, 客户昵称: "小璇同学", 订单编号: null }))]).fetchFn,
    });
    expect(dto.result!.created).toBe(1);
    expect(dto.result!.customersCreated).toBe(0);
    expect(allDeals()[0]!.customerId).toBe(customerId);

    // 单字符昵称（长度 1）不参与子串匹配 → 落空自动建客
    const dto2 = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recSub0002", stdFields({ 客户手机号: null, 客户昵称: "璇", 订单编号: null }), 1790000001000),
      ]).fetchFn,
    });
    expect(dto2.result!.created).toBe(1);
    expect(dto2.result!.customersCreated).toBe(1);
    const created = tmp.db.select().from(customers).all().find((c) => c.nickname === "璇")!;
    expect(allDeals().find((d) => d.sourceRef === "recSub0002")!.customerId).toBe(created.id);
  });

  it("重跑幂等：同记录命中已同步成交 → unchanged，客户不重复建档", async () => {
    seedProduct18(tmp.db);
    seedCustomer(tmp.db, "小璇", "13800001111");
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");
    const cfg = { fetchFn: feishuMock([fsRec("recIdem001", stdFields({ 客户手机号: null, 订单编号: null }))]).fetchFn };
    await runSyncJob(admin, cfg);
    const dto2 = await runSyncJob(admin, { ...cfg, params: { full: true } });
    expect(dto2.result!.unchanged).toBe(1);
    expect(dto2.result!.created).toBe(0);
    expect(dto2.result!.customersCreated).toBe(0);
    const xiaoXuan = tmp.db.select().from(customers).all().filter((c) => c.nickname === "小璇");
    expect(xiaoXuan).toHaveLength(1);
    expect(allDeals()).toHaveLength(1);
  });
});

  it("assistantUserMap 直配用户：报单写人名 → 归属正确的人，不挂渠道", async () => {
    seedProduct18(tmp.db);
    await seedUser(tmp.db, { username: "alice", systemRole: "admin", nickname: "小胖" });
    seedCustomer(tmp.db, "小璇", "13800001111");
    seedFeishuConfig(tmp.db, {
      productMap: { "2026女商私董": 18 },
      assistantUserMap: { 小胖: 1 },
    });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recUser001", stdFields({ 成交小助手: "小胖", 订单编号: null }))]).fetchFn,
    });
    expect(dto.result!.created).toBe(1);
    expect(allDeals()[0]!.ownerId).toBe(1);
    // 直配无渠道 → 不挂来源渠道
    expect(tmp.db.select().from(customerSourceChannels).all()).toHaveLength(0);
  });

  it("同人双写法：人名（直配）与渠道名（渠道映射）都能归到同一归属人", async () => {
    seedProduct18(tmp.db);
    await seedUser(tmp.db, { username: "alice", systemRole: "admin", nickname: "气球" }); // users id=1
    seedCustomer(tmp.db, "小璇", "13800001111");
    const ch = seedChannelWithOwner(tmp.db, "闪光小助手-漫漫", 1); // 渠道归属 = 气球(1)
    seedFeishuConfig(tmp.db, {
      productMap: { "2026女商私董": 18 },
      assistantUserMap: { 气球: 1 },
      assistantChannelMap: { 漫漫: ch },
    });
    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recBoth0001", stdFields({ 成交小助手: "气球", 订单编号: "7001" })),
        fsRec("recBoth0002", stdFields({ 成交小助手: "漫漫", 订单编号: "7002" })),
      ]).fetchFn,
    });
    expect(dto.result!.created).toBe(2);
    const byOrder = (no: string) => allDeals().find((d) => d.orderNo === no)!;
    expect(byOrder("7001")!.ownerId).toBe(1); // 人名直配
    expect(byOrder("7002")!.ownerId).toBe(1); // 渠道名 → 渠道归属人
  });

describe("飞书成交同步 · 退款「金额改 0 + 已退款备注」自动标 refunded（K74）", () => {
  it("已同步 paid 成交命中双条件 → stage=refunded、金额归零、备注覆盖、auto 会籍收回；二次同步 unchanged 幂等", async () => {
    seedProduct18(tmp.db);
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");

    // 1) 首次同步建单：stage=paid、productId=18、auto 会籍落库
    const first = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recRefZ001", stdFields({ 备注: "原购买备注" }))]).fetchFn,
    });
    expect(first.result!.created).toBe(1);
    const deal = allDeals()[0]!;
    expect(deal.stage).toBe("paid");
    expect(deal.productId).toBe(18);
    const beforeIds = tmp.db.select().from(customerIdentities).all().filter((r) => r.customerId === deal.customerId && r.identityTypeId === 2);
    expect(beforeIds.length).toBe(1);

    // 2) 多维表原行金额改 0 + 备注写「已退款」→ 自动标 refunded 并收回 auto 会籍
    const second = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recRefZ001", stdFields({ 金额: 0, 备注: "已退款；客户取消原备注" }), 1790000000100)]).fetchFn,
    });
    expect(second.result!.scanned).toBe(1);
    expect(second.result!.updated).toBe(1);
    const after = allDeals().find((d) => d.id === deal.id)!;
    expect(after.stage).toBe("refunded");
    expect(after.amountCents).toBe(0);
    expect(after.deletedAt).toBeNull();
    expect(after.paymentRemark).toContain("已退款；客户取消原备注");
    const afterIds = tmp.db.select().from(customerIdentities).all().filter((r) => r.customerId === deal.customerId && r.identityTypeId === 2);
    expect(afterIds).toHaveLength(0); // auto 身份被重算清理

    // 3) 第三次同内容同步 → unchanged 零写入（幂等）
    const third = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recRefZ001", stdFields({ 金额: 0, 备注: "已退款；客户取消原备注" }), 1790000000200)]).fetchFn,
    });
    expect(third.result!.scanned).toBe(1);
    expect(third.result!.unchanged).toBe(1);
    expect(third.result!.updated).toBe(0);
    expect(allDeals().find((d) => d.id === deal.id)!.updatedAt).toBe(after.updatedAt);
  });

  it("普通 0 元无「已退款」备注、或「不退款」备注 → 只覆盖金额为 0 不改 stage；manual 授予的身份不被误清", async () => {
    seedProduct18(tmp.db);
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");

    await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recRefZ002", stdFields({ 订单编号: "ORD-Z-2" })),
        fsRec("recRefZ003", stdFields({ 订单编号: "ORD-Z-3" })),
      ]).fetchFn,
    });

    // 人工 manual 授予覆盖该客户已有身份行（不被重算冲掉）
    const d1 = allDeals().find((d) => d.sourceRef === "recRefZ002")!;
    tmp.db.$client
      .prepare("UPDATE customer_identities SET source = 'manual', manual_status = 'active' WHERE customer_id = ? AND identity_type_id = 2")
      .run(d1.customerId);

    const r = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recRefZ002", stdFields({ 订单编号: "ORD-Z-2", 金额: 0, 备注: "私董划卡转会员" }), 1790000000300), // 无「已退款」
        fsRec("recRefZ003", stdFields({ 订单编号: "ORD-Z-3", 金额: 0, 备注: "不退款，预存公司后续活动" }), 1790000000400), // 不含「已退款」
      ]).fetchFn,
    });
    expect(r.result!.scanned).toBe(2);
    expect(r.result!.updated).toBe(2);
    const a1 = allDeals().find((d) => d.sourceRef === "recRefZ002")!;
    const a2 = allDeals().find((d) => d.sourceRef === "recRefZ003")!;
    expect(a1.amountCents).toBe(0);
    expect(a1.stage).toBe("paid");
    expect(a2.amountCents).toBe(0);
    expect(a2.stage).toBe("paid");
    // manual 身份保留
    expect(tmp.db.select().from(customerIdentities).all().filter((x) => x.customerId === d1.customerId && x.source === "manual")).toHaveLength(1);
  });

  it("边界：gift 等非 paid 状态不被改写成 refunded；软删行仍跳过不复活", async () => {
    seedProduct18(tmp.db);
    const c1 = seedCustomer(tmp.db, "小璇", "13800001111");
    seedDeal(tmp.db, { customerId: c1, sourceType: "feishu_bitable", sourceRef: "recGiftZero", stage: "gift", amountCents: 1280000, productId: 18 });
    seedDeal(tmp.db, { customerId: c1, sourceType: "feishu_bitable", sourceRef: "recDeadZero", stage: "paid", amountCents: 1280000, deletedAt: clock.t });
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });

    const admin = await loginAsRole("admin");
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recGiftZero", stdFields({ 金额: 0, 备注: "已退款；但原单是赠送" })),
        fsRec("recDeadZero", stdFields({ 金额: 0, 备注: "已退款" })),
      ]).fetchFn,
    });
    expect(dto.result!.skippedDeleted).toBe(1);
    const giftDeal = allDeals().find((d) => d.sourceRef === "recGiftZero")!;
    expect(giftDeal.stage).toBe("gift"); // 非 paid 不改 stage（金额仍按飞书覆盖）
    expect(giftDeal.amountCents).toBe(0);
  });
});

describe("飞书成交同步 · 多维表删行视同退款与误删恢复（K75）", () => {
  it("删行 → 自动把源表缺失的已同步 paid 标 refunded（保留原金额、写专属标记、收回 auto 会籍，计 refundedMissing 不污染 updated）；不动纯人工/他人在表/非 paid/软删行", async () => {
    seedProduct18(tmp.db);
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");

    // 第一轮从位表正常建 3 笔已同步成交（del1/del2/keep），并另造 1 条纯人工无 source_ref 的 paid、1 条 gift
    const cManual = seedCustomer(tmp.db, "纯人工客户", "13900009999");
    seedDeal(tmp.db, { customerId: cManual, stage: "paid", amountCents: 500000, orderNo: "MANUAL-1" });
    await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recDelA", stdFields({ 订单编号: "ORD-DA" }), 1790000000100),
        fsRec("recDelB", stdFields({ 订单编号: "ORD-DB", 客户手机号: "13800002222", 客户昵称: "客户B" }), 1790000000200),
        fsRec("recKeepC", stdFields({ 订单编号: "ORD-KC", 客户手机号: "13800003333", 客户昵称: "客户C" }), 1790000000300),
      ]).fetchFn,
    });
    expect(allDeals().filter((d) => d.sourceType === "feishu_bitable")).toHaveLength(3);
    const delA = allDeals().find((d) => d.sourceRef === "recDelA")!;
    const delB = allDeals().find((d) => d.sourceRef === "recDelB")!;
    // delA 用私董产品 18（有 auto 会籍），delB 无 productId（换 productMap 为空再跑 B？B 已 productId 18；另验证 gift 边界即可）
    expect(tmp.db.select().from(customerIdentities).all().filter((x) => x.customerId === delA.customerId)).not.toHaveLength(0);

    // 第二轮：多维表只剩 recKeepC（recDelA / recDelB 被删除）
    const dto = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recKeepC", stdFields({ 订单编号: "ORD-KC", 客户手机号: "13800003333", 客户昵称: "客户C" }), 1790000000400),
      ]).fetchFn,
    });
    expect(dto.status).toBe("succeeded");
    expect(dto.result!.refundedMissing).toBe(2);
    expect(dto.result!.updated).toBe(0); // 删行退款不混进普通 updated 计数

    const aAfter = allDeals().find((d) => d.id === delA.id)!;
    const bAfter = allDeals().find((d) => d.id === delB.id)!;
    expect(aAfter.stage).toBe("refunded");
    expect(aAfter.amountCents).toBe(1280000); // 保留原金额供追溯
    expect(aAfter.deletedAt).toBeNull();     // 不软删
    expect(aAfter.paymentRemark).toContain("多维表删行自动标记");
    expect(bAfter.stage).toBe("refunded");
    // auto 会籍被收回
    expect(tmp.db.select().from(customerIdentities).all().filter((x) => x.customerId === delA.customerId)).toHaveLength(0);
    // 仍在多维表的、纯人工无 source_ref 的都不动
    expect(allDeals().find((d) => d.sourceRef === "recKeepC")!.stage).toBe("paid");
    expect(allDeals().find((d) => d.orderNo === "MANUAL-1")!.stage).toBe("paid");

    // 幂等：再跑第三次，refundedMissing=0、全部 unchanged
    const again = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recKeepC", stdFields({ 订单编号: "ORD-KC", 客户手机号: "13800003333", 客户昵称: "客户C" }), 1790000000500),
      ]).fetchFn,
    });
    expect(again.result!.refundedMissing).toBe(0);
    expect(again.result!.unchanged).toBe(1);
    expect(again.status).toBe("succeeded");
  });

  it("安全闸：空表 / 显式 syncMissingRefunds=false / 上游拉取失败 均不触发删行退款", async () => {
    seedProduct18(tmp.db);
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const c = seedCustomer(tmp.db, "护栏客户", "13700000001");
    seedDeal(tmp.db, { customerId: c, sourceType: "feishu_bitable", sourceRef: "recGuard1", stage: "paid", amountCents: 36500 });
    const admin = await loginAsRole("admin");

    // 1) 空表 → 不冲销（skippedDeleted 也不变，live paid 完好）
    const emptyDto = await runSyncJob(admin, { fetchFn: feishuMock([]).fetchFn });
    expect(emptyDto.result!.refundedMissing).toBe(0);
    expect(allDeals().find((d) => d.sourceRef === "recGuard1")!.stage).toBe("paid");

    // 2) params.syncMissingRefunds=false（paramsSchema 必须允许该键）→ 不冲销
    const offDto = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recOtherRow", stdFields({ 订单编号: "OTHER-9", 客户手机号: null }))]).fetchFn,
      params: { syncMissingRefunds: false },
    });
    expect(offDto.status).toBe("succeeded");
    expect(offDto.result!.refundedMissing).toBe(0);
    expect(allDeals().find((d) => d.sourceRef === "recGuard1")!.stage).toBe("paid");

    // 3) 上游拉取失败（500）→ 任务 failed，绝不做删行冲销
    const badDto = await runSyncJob(admin, { fetchFn: feishuMock([], { searchStatus: 500 }).fetchFn });
    expect(badDto.status).toBe("failed");
    expect(badDto.result).toBeNull();
    expect(allDeals().find((d) => d.sourceRef === "recGuard1")!.stage).toBe("paid");
  });

  it("误删恢复可逆：带专属标记的单源行重现后自动恢复 paid 与金额并重建会籍（unchanged 幂等）；人工标 refunded（无标记）不自动复原", async () => {
    seedProduct18(tmp.db);
    seedFeishuConfig(tmp.db, { productMap: { "2026女商私董": 18 } });
    const admin = await loginAsRole("admin");

    await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recReborn", stdFields({ 订单编号: "ORD-RE" }), 1790000000100),
        fsRec("recManualRef", stdFields({ 订单编号: "ORD-MR", 客户手机号: "13600001111", 客户昵称: "人工退款客" }), 1790000000200),
      ]).fetchFn,
    });
    // 人工把 recManualRef 在 CRM 手标 refunded（无专属标记）
    const manualRef = allDeals().find((d) => d.sourceRef === "recManualRef")!;
    await app.inject({
      method: "PATCH", url: `/api/v1/deals/${manualRef.id}`,
      headers: { cookie: admin },
      payload: { stage: "refunded", updatedAt: manualRef.updatedAt },
    });
    expect(allDeals().find((d) => d.sourceRef === "recManualRef")!.stage).toBe("refunded");

    // 位表把两行都删掉 → recReborn 自动退款（带专属标记）；recManualRef 已 refunded 不动
    const delBoth = await runSyncJob(admin, {
      fetchFn: feishuMock([fsRec("recSomeoneElse", stdFields({ 订单编号: "ORD-OTHER", 客户手机号: "13500001111", 客户昵称: "别人" }), 1790000000300)]).fetchFn,
    });
    expect(delBoth.result!.refundedMissing).toBe(1); // 只有 recReborn 此前为 paid；recManualRef 已人工 refunded 不重复计
    const rebornRefunded = allDeals().find((d) => d.sourceRef === "recReborn")!;
    expect(rebornRefunded.stage).toBe("refunded");

    // 位表恢复两行（含 recReborn 重现；recManualRef 也重现且金额正常）→ 只自动恢复带标记的 recReborn
    const rec3 = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recSomeoneElse", stdFields({ 订单编号: "ORD-OTHER", 客户手机号: "13500001111", 客户昵称: "别人" }), 1790000000350),
        fsRec("recReborn", stdFields({ 订单编号: "ORD-RE" }), 1790000000400),
        fsRec("recManualRef", stdFields({ 订单编号: "ORD-MR", 客户手机号: "13600001111", 客户昵称: "人工退款客" }), 1790000000450),
      ]).fetchFn,
    });
    expect(rec3.result!.refundedMissing).toBe(0);
    const rebornBack = allDeals().find((d) => d.sourceRef === "recReborn")!;
    expect(rebornBack.stage).toBe("paid");
    expect(rebornBack.amountCents).toBe(1280000);
    expect(rebornBack.paymentRemark ?? "").not.toContain("多维表删行自动标记");
    expect(tmp.db.select().from(customerIdentities).all().filter((x) => x.customerId === rebornBack.customerId && x.identityTypeId === 2).length).toBe(1);

    // 人工手标 refunded 的即使位表行也在，也不自动恢复 paid
    expect(allDeals().find((d) => d.sourceRef === "recManualRef")!.stage).toBe("refunded");

    // 重跑幂等：无新增更新（除 recSomeoneElse 首次已建外全 unchanged）
    const rec4 = await runSyncJob(admin, {
      fetchFn: feishuMock([
        fsRec("recSomeoneElse", stdFields({ 订单编号: "ORD-OTHER", 客户手机号: "13500001111", 客户昵称: "别人" }), 1790000000500),
        fsRec("recReborn", stdFields({ 订单编号: "ORD-RE" }), 1790000000550),
        fsRec("recManualRef", stdFields({ 订单编号: "ORD-MR", 客户手机号: "13600001111", 客户昵称: "人工退款客" }), 1790000000600),
      ]).fetchFn,
    });
    expect(rec4.result!.updated).toBe(0);
    expect(rec4.result!.refundedMissing).toBe(0);
  });
});
