// K70 客户内部身份（会籍）体系全链路测试：
// - 迁移预置 4 档私董身份（sd_mini / sd_member / sd_founder / sd_advisor）
// - 身份定义 & 规则 CRUD + RBAC（admin / operator / assistant / intern）
// - 成交（paid + gift）与交付单事务内实时同步、退款/软删自动收回、rolling 顺延、manual 不被冲掉、recompute 重算
// - 在期/历史口径（大类 expired 排除已升级在期者）、identityGroup/identity/identityKey/tagIds 筛选
// - 汇总、批量赋予、导出 Excel、洞察透视台新轴、Agent SQL 查 v_customer_identities 视图
import ExcelJS from "exceljs";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../../src/app.js";
import { loginAs, seedUser, testEnv } from "../helpers/auth.js";
import { createTmpDb, type TmpDb } from "../helpers/tmp-db.js";

// 上海时间 2026-10-01 12:00:00（处于 2026-08-01 ~ 2027-07-31 年度周期内）
const NOW_2026_10 = Date.UTC(2026, 9, 1, 4, 0, 0);
const START_2025 = Date.UTC(2025, 6, 31, 16, 0, 0); // 2025-08-01 00:00:00+08
const END_2025 = Date.UTC(2026, 6, 31, 15, 59, 59, 999); // 2026-07-31 23:59:59.999+08
const START_2026 = Date.UTC(2026, 6, 31, 16, 0, 0); // 2026-08-01 00:00:00+08
const END_2026 = Date.UTC(2027, 6, 31, 15, 59, 59, 999); // 2027-07-31 23:59:59.999+08

let tmp: TmpDb;
let clock: { t: number };
let app: FastifyInstance;

beforeEach(() => {
  tmp = createTmpDb();
  clock = { t: NOW_2026_10 };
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
const put = (url: string, cookie: string, payload: JsonBody) =>
  app.inject({ method: "PUT", url, headers: { cookie }, payload });
const patch = (url: string, cookie: string, payload: JsonBody) =>
  app.inject({ method: "PATCH", url, headers: { cookie }, payload });
const del = (url: string, cookie: string) =>
  app.inject({ method: "DELETE", url, headers: { cookie } });

describe("K70 身份定义词表 + RBAC", () => {
  it("迁移预置 4 档私董身份，且支持自定义新增新族群与身份、修改、软删释放 code", async () => {
    const { cookie } = await loginAsRole("admin");
    const listRes = await get("/api/v1/identities?pageSize=50", cookie);
    expect(listRes.statusCode).toBe(200);
    const items = listRes.json().data as { id: number; code: string; name: string; groupCode: string }[];
    expect(items.map((x) => x.code)).toEqual(["sd_mini", "sd_member", "sd_founder", "sd_advisor"]);
    expect(items.every((x) => x.groupCode === "sidong")).toBe(true);

    // 自由添加自定义身份与新族群
    const created = await post("/api/v1/identities", cookie, {
      code: "academy_vip",
      name: "商学院年度学员",
      groupCode: "academy",
      groupName: "商学院",
      tier: 1,
    });
    expect(created.statusCode).toBe(201);
    const createdItem = created.json().data;
    expect(createdItem.code).toBe("academy_vip");

    // 重复 code 409
    const dup = await post("/api/v1/identities", cookie, {
      code: "academy_vip",
      name: "另一个名字",
      groupCode: "academy",
      groupName: "商学院",
    });
    expect(dup.statusCode).toBe(409);

    // OCC 修改名称
    clock.t += 1000;
    const updated = await patch(`/api/v1/identities/${createdItem.id}`, cookie, {
      name: "商学院核心学员",
      updatedAt: createdItem.updatedAt,
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.name).toBe("商学院核心学员");

    // 旧 updatedAt → 409
    const stale = await patch(`/api/v1/identities/${createdItem.id}`, cookie, {
      name: "冲突名",
      updatedAt: createdItem.updatedAt,
    });
    expect(stale.statusCode).toBe(409);

    // 软删后 code 释放可复用
    expect((await del(`/api/v1/identities/${createdItem.id}`, cookie)).statusCode).toBe(204);
    const recreated = await post("/api/v1/identities", cookie, {
      code: "academy_vip",
      name: "商学院年度学员",
      groupCode: "academy",
      groupName: "商学院",
    });
    expect(recreated.statusCode).toBe(201);
  });

  it("RBAC：定义/规则仅 admin 可写；客户手工赋予仅 admin/operator；summary 实习生 403", async () => {
    const admin = await loginAsRole("admin");
    const op = await loginAsRole("operator");
    const asst = await loginAsRole("assistant");
    const intern = await loginAsRole("intern");

    const custId = (await post("/api/v1/customers", admin.cookie, { nickname: "测试客户" })).json().data.id;
    const identityId = (await get("/api/v1/identities", admin.cookie)).json().data[0].id;

    // 词表读全角色 200；写仅 admin
    for (const u of [op, asst, intern]) {
      expect((await get("/api/v1/identities", u.cookie)).statusCode).toBe(200);
      expect(
        (
          await post("/api/v1/identities", u.cookie, {
            code: "custom_x",
            name: "自定义",
            groupCode: "custom",
            groupName: "自定义",
          })
        ).statusCode,
      ).toBe(403);
    }

    // summary 走 customers.list：admin/op/asst 200，intern 403
    expect((await get("/api/v1/identities/summary", admin.cookie)).statusCode).toBe(200);
    expect((await get("/api/v1/identities/summary", op.cookie)).statusCode).toBe(200);
    expect((await get("/api/v1/identities/summary", asst.cookie)).statusCode).toBe(200);
    expect((await get("/api/v1/identities/summary", intern.cookie)).statusCode).toBe(403);

    // 客户级手工赋予 & recompute：operator 200，assistant/intern 403
    expect(
      (await put(`/api/v1/customers/${custId}/identities`, asst.cookie, { identityTypeId: identityId })).statusCode,
    ).toBe(403);
    expect(
      (await put(`/api/v1/customers/${custId}/identities`, intern.cookie, { identityTypeId: identityId })).statusCode,
    ).toBe(403);
    expect((await post("/api/v1/identities/recompute", asst.cookie)).statusCode).toBe(403);

    expect(
      (
        await put(`/api/v1/customers/${custId}/identities`, op.cookie, {
          identityTypeId: identityId,
          endsAt: END_2026,
          note: "运营手工补录",
        })
      ).statusCode,
    ).toBe(200);
    expect((await post("/api/v1/identities/recompute", op.cookie)).statusCode).toBe(200);
  });
});

describe("K70 自动同步（成交 paid/gift + 交付 + 退款收回 + 人工保护）与在期/历史口径", () => {
  it("统一年度有效期（2026-08-01~2027-07-31）、赠单触发、退款收回、大类历史排除已升级在期者", async () => {
    const { cookie } = await loginAsRole("admin");
    const idList = (await get("/api/v1/identities", cookie)).json().data as { id: number; code: string }[];
    const byCode = Object.fromEntries(idList.map((x) => [x.code, x.id]));

    // 建产品：2025 小私董 / 2026 女商私董 / 2026 创始私董
    const p2025 = (
      await post("/api/v1/products", cookie, { name: "2025 小私董", productType: "circle_sub" })
    ).json().data.id;
    const p2026Member = (
      await post("/api/v1/products", cookie, { name: "2026 女商私董", productType: "circle_sub" })
    ).json().data.id;
    const p2026Founder = (
      await post("/api/v1/products", cookie, { name: "2026 创始私董", productType: "circle_sub" })
    ).json().data.id;

    // 建客户 A/B/C/D
    const cA = (await post("/api/v1/customers", cookie, { nickname: "A-仅2025小私董", city: "上海" })).json().data.id;
    const cB = (await post("/api/v1/customers", cookie, { nickname: "B-升级2026女商私董", city: "上海" })).json().data.id;
    const cC = (await post("/api/v1/customers", cookie, { nickname: "C-赠单创始私董", city: "北京" })).json().data.id;
    const cD = (await post("/api/v1/customers", cookie, { nickname: "D-普通客户", city: "深圳" })).json().data.id;

    // 先录 A 的历史成交（测试后配规则 + recompute）
    await post("/api/v1/deals", cookie, {
      customerId: cA,
      productId: p2025,
      stage: "paid",
      dealDate: START_2025,
    });

    // 配三条统一年度固定周期规则（includeGift 默认 true）
    const r1 = await post("/api/v1/identities/rules", cookie, {
      identityTypeId: byCode.sd_mini,
      targetType: "product",
      targetId: p2025,
      validityMode: "fixed",
      startsAt: START_2025,
      endsAt: END_2025,
    });
    expect(r1.statusCode).toBe(201);
    const r2 = await post("/api/v1/identities/rules", cookie, {
      identityTypeId: byCode.sd_member,
      targetType: "product",
      targetId: p2026Member,
      validityMode: "fixed",
      startsAt: START_2026,
      endsAt: END_2026,
    });
    expect(r2.statusCode).toBe(201);
    const r3 = await post("/api/v1/identities/rules", cookie, {
      identityTypeId: byCode.sd_founder,
      targetType: "product",
      targetId: p2026Founder,
      validityMode: "fixed",
      startsAt: START_2026,
      endsAt: END_2026,
    });
    expect(r3.statusCode).toBe(201);

    // 历史存量一键重算 → A 拿到历史小私董
    const rec = await post("/api/v1/identities/recompute", cookie);
    expect(rec.statusCode).toBe(200);
    expect(rec.json().data.upserted).toBeGreaterThanOrEqual(1);

    // 实时同步：B 买 2025 小私董 + 2026 女商私董；C 拿到 2026 创始私董赠单（gift）
    await post("/api/v1/deals", cookie, {
      customerId: cB,
      productId: p2025,
      stage: "paid",
      dealDate: START_2025,
    });
    const dealB2026 = (
      await post("/api/v1/deals", cookie, {
        customerId: cB,
        productId: p2026Member,
        stage: "paid",
        dealDate: START_2026,
      })
    ).json().data;
    const dealCGift = (
      await post("/api/v1/deals", cookie, {
        customerId: cC,
        productId: p2026Founder,
        stage: "gift",
        dealDate: START_2026,
      })
    ).json().data;
    expect(dealCGift.stage).toBe("gift");

    // 1) 在期私董：B, C（A 仅 2025 过期，D 无身份）
    const activeSidong = (
      await get("/api/v1/customers?identityGroup=sidong&identityStatus=active", cookie)
    ).json();
    expect(activeSidong.data.map((x: { id: number }) => x.id).sort()).toEqual([cB, cC].sort());

    // 2) 历史私董（大类召回池）：只含 A，排除已升级为 2026 在期女商私董的 B！
    const expiredSidong = (
      await get("/api/v1/customers?identityGroup=sidong&identityStatus=expired", cookie)
    ).json();
    expect(expiredSidong.data.map((x: { id: number }) => x.id)).toEqual([cA]);

    // 3) 全部私董（含历史）：A, B, C
    const allSidong = (
      await get("/api/v1/customers?identityGroup=sidong&identityStatus=all", cookie)
    ).json();
    expect(allSidong.data.map((x: { id: number }) => x.id).sort()).toEqual([cA, cB, cC].sort());

    // 4) 细分身份查历史小私董：A, B 都命中
    const expiredMini = (
      await get("/api/v1/customers?identity=sd_mini&identityStatus=expired", cookie)
    ).json();
    expect(expiredMini.data.map((x: { id: number }) => x.id).sort()).toEqual([cA, cB].sort());

    // 5) 统一标识 identityKey（Skill 用）：同时支持族群与子 code
    const keyGroup = (await get("/api/v1/customers?identityKey=sidong", cookie)).json();
    expect(keyGroup.data.map((x: { id: number }) => x.id).sort()).toEqual([cB, cC].sort());
    const keySub = (await get("/api/v1/customers?identityKey=sd_founder", cookie)).json();
    expect(keySub.data.map((x: { id: number }) => x.id)).toEqual([cC]);

    // 6) 汇总统计口径
    const summary = (await get("/api/v1/identities/summary", cookie)).json().data;
    const sidongGroup = summary.groups.find((g: { groupCode: string }) => g.groupCode === "sidong");
    expect(sidongGroup.activeCount).toBe(2);
    expect(sidongGroup.expiredCount).toBe(1);
    const miniStat = summary.identities.find((x: { code: string }) => x.code === "sd_mini");
    expect(miniStat.activeCount).toBe(0);
    expect(miniStat.expiredCount).toBe(2);

    // 7) 导出 Excel 跟随筛选且含「内部身份」列
    const xlsxRes = await get("/api/v1/customers/export.xlsx?identityGroup=sidong&identityStatus=active", cookie);
    expect(xlsxRes.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxRes.rawPayload as unknown as ExcelJS.Buffer);
    const sheet = wb.getWorksheet("客户")!;
    const headers = (sheet.getRow(1).values as string[]).filter(Boolean);
    expect(headers).toContain("内部身份");
    expect(sheet.rowCount).toBe(3); // 1 header + 2 rows (B, C)

    // 8) 洞察透视台新轴 identityGroup / identity
    const pivotRes = await get("/api/v1/insights/pivot?x=identityGroup&y=city&window=90", cookie);
    expect(pivotRes.statusCode).toBe(200);
    const pivotCols = (pivotRes.json().data.columns as { x: string }[]).map((c) => c.x);
    expect(pivotCols).toContain("私董（在期）");
    expect(pivotCols).toContain("私董（历史）");

    const pivotSubRes = await get("/api/v1/insights/pivot?x=identity&y=city&window=90", cookie);
    expect(pivotSubRes.statusCode).toBe(200);
    const pivotSubCols = (pivotSubRes.json().data.columns as { x: string }[]).map((c) => c.x);
    expect(pivotSubCols).toContain("女商私董（在期）");
    expect(pivotSubCols).toContain("小私董（历史）");

    // 9) 退款自动收回：B 的 2026 女商私董退款 → B 自动跌回「历史私董」
    clock.t += 1000;
    const refundRes = await patch(`/api/v1/deals/${dealB2026.id}`, cookie, {
      stage: "refunded",
      updatedAt: dealB2026.updatedAt,
    });
    expect(refundRes.statusCode).toBe(200);
    const activeAfterRefund = (
      await get("/api/v1/customers?identityGroup=sidong&identityStatus=active", cookie)
    ).json();
    expect(activeAfterRefund.data.map((x: { id: number }) => x.id)).toEqual([cC]);
    const expiredAfterRefund = (
      await get("/api/v1/customers?identityGroup=sidong&identityStatus=expired", cookie)
    ).json();
    expect(expiredAfterRefund.data.map((x: { id: number }) => x.id).sort()).toEqual([cA, cB].sort());

    // 10) 人工赋予不被重算冲掉；批量赋予生效
    await post("/api/v1/customers/identities/batch", cookie, {
      customerIds: [cD],
      identityTypeId: byCode.sd_advisor,
      startsAt: START_2026,
      endsAt: END_2026,
      note: "年度幕僚特批",
    });
    await post("/api/v1/identities/recompute", cookie);
    const dOverview = (await get(`/api/v1/customers/${cD}/overview`, cookie)).json().data;
    expect(dOverview.customer.identities).toHaveLength(1);
    expect(dOverview.customer.identities[0].code).toBe("sd_advisor");
    expect(dOverview.customer.identities[0].source).toBe("manual");
    expect(dOverview.customer.identities[0].status).toBe("active");

    // 11) Agent SQL 直查 v_customer_identities 视图（零多表 JOIN）
    const tokenRes = await app.inject({
      method: "POST",
      url: "/api/v1/auth/tokens",
      payload: { username: "u-admin", password: "password123", scope: "read", name: "test-read" },
    });
    expect(tokenRes.statusCode).toBe(201);
    const bearer = `Bearer ${tokenRes.json().data.token as string}`;
    const sqlRes = await app.inject({
      method: "POST",
      url: "/api/v1/agent/sql",
      headers: { authorization: bearer },
      payload: {
        sql: "SELECT customer_id, identity_code, group_code, status FROM v_customer_identities WHERE group_code = 'sidong' ORDER BY customer_id, identity_code",
      },
    });
    expect(sqlRes.statusCode).toBe(200);
    const rows = sqlRes.json().data.rows as unknown[][];
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows.some((r) => r[0] === cC && r[1] === "sd_founder" && r[3] === "active")).toBe(true);
    expect(rows.some((r) => r[0] === cD && r[1] === "sd_advisor" && r[3] === "active")).toBe(true);
  });

  it("交付类型绑定（delivery 模式）与按月滚动（rolling 顺延）实时同步", async () => {
    const { cookie } = await loginAsRole("admin");
    const idList = (await get("/api/v1/identities", cookie)).json().data as { id: number; code: string }[];
    const byCode = Object.fromEntries(idList.map((x) => [x.code, x.id]));

    const c1 = (await post("/api/v1/customers", cookie, { nickname: "交付同步客户" })).json().data.id;
    const c2 = (await post("/api/v1/customers", cookie, { nickname: "滚动续费客户" })).json().data.id;

    // 交付类型 + delivery 模式规则
    const dtId = (
      await post("/api/v1/delivery-types", cookie, { name: "女商私董圈", kind: "circle" })
    ).json().data.id;
    expect(
      (
        await post("/api/v1/identities/rules", cookie, {
          identityTypeId: byCode.sd_member,
          targetType: "delivery_type",
          targetId: dtId,
          validityMode: "delivery",
        })
      ).statusCode,
    ).toBe(201);

    // 建交付单并拉入 c1 → 自动拿到在期 sd_member
    const deliv = (
      await post("/api/v1/deliveries", cookie, {
        deliveryTypeId: dtId,
        name: "2026女商私董",
        startsAt: START_2026,
        endsAt: END_2026,
        customerIds: [c1],
      })
    ).json().data;
    const c1AfterAdd = (await get(`/api/v1/customers/${c1}`, cookie)).json().data;
    expect(c1AfterAdd.identities[0].code).toBe("sd_member");
    expect(c1AfterAdd.identities[0].endsAt).toBe(END_2026);

    // 从交付单移除 c1 → 自动收回
    clock.t += 1000;
    await patch(`/api/v1/deliveries/${deliv.id}`, cookie, {
      customerIds: [],
      updatedAt: deliv.updatedAt,
    });
    const c1AfterRemove = (await get(`/api/v1/customers/${c1}`, cookie)).json().data;
    expect(c1AfterRemove.identities).toEqual([]);

    // rolling 模式：连续买两次 6 个月，第二笔自动顺延
    const pRoll = (
      await post("/api/v1/products", cookie, { name: "半年幕僚", productType: "c_consulting" })
    ).json().data.id;
    expect(
      (
        await post("/api/v1/identities/rules", cookie, {
          identityTypeId: byCode.sd_advisor,
          targetType: "product",
          targetId: pRoll,
          validityMode: "rolling",
          durationMonths: 6,
        })
      ).statusCode,
    ).toBe(201);

    const t1 = Date.UTC(2026, 7, 1, 0, 0, 0);
    await post("/api/v1/deals", cookie, { customerId: c2, productId: pRoll, stage: "paid", dealDate: t1 });
    const firstEnds = (await get(`/api/v1/customers/${c2}`, cookie)).json().data.identities[0].endsAt;
    await post("/api/v1/deals", cookie, {
      customerId: c2,
      productId: pRoll,
      stage: "paid",
      dealDate: Date.UTC(2026, 9, 1, 0, 0, 0),
    });
    const secondEnds = (await get(`/api/v1/customers/${c2}`, cookie)).json().data.identities[0].endsAt;
    expect(secondEnds).toBeGreaterThan(firstEnds);
  });

  it("多标签 tagIds AND 筛选", async () => {
    const { cookie } = await loginAsRole("admin");
    const tags = (await get("/api/v1/tags?pageSize=50", cookie)).json().data as { id: number }[];
    const t1 = tags[0]!.id;
    const t2 = tags[1]!.id;
    const c1 = (await post("/api/v1/customers", cookie, { nickname: "双标", tagIds: [t1, t2] })).json().data.id;
    await post("/api/v1/customers", cookie, { nickname: "单标", tagIds: [t1] });

    const res = (await get(`/api/v1/customers?tagIds=${t1},${t2}`, cookie)).json();
    expect(res.data.map((x: { id: number }) => x.id)).toEqual([c1]);
  });

  it("规则更新/删除、includeGift=false、permanent、manualStatus 覆写与移除客户身份", async () => {
    const { cookie } = await loginAsRole("admin");
    const idList = (await get("/api/v1/identities", cookie)).json().data as { id: number; code: string }[];
    const byCode = Object.fromEntries(idList.map((x) => [x.code, x.id]));

    const prodId = (
      await post("/api/v1/products", cookie, { name: "荣誉私董", productType: "circle_sub" })
    ).json().data.id;
    const custId = (await post("/api/v1/customers", cookie, { nickname: "荣誉客户" })).json().data.id;

    // 创建 permanent 规则且 includeGift=false
    const rule = (
      await post("/api/v1/identities/rules", cookie, {
        identityTypeId: byCode.sd_founder,
        targetType: "product",
        targetId: prodId,
        includeGift: false,
        validityMode: "permanent",
      })
    ).json().data;

    // 重复创建同规则 → 409
    expect(
      (
        await post("/api/v1/identities/rules", cookie, {
          identityTypeId: byCode.sd_founder,
          targetType: "product",
          targetId: prodId,
          validityMode: "permanent",
        })
      ).statusCode,
    ).toBe(409);

    // 赠单不触发（includeGift=false）
    await post("/api/v1/deals", cookie, {
      customerId: custId,
      productId: prodId,
      stage: "gift",
      dealDate: START_2026,
    });
    expect((await get(`/api/v1/customers/${custId}`, cookie)).json().data.identities).toEqual([]);

    // PATCH 规则打开 includeGift=true 并重算 → 触发永久在期
    clock.t += 1000;
    const patchedRule = await patch(`/api/v1/identities/rules/${rule.id}`, cookie, {
      includeGift: true,
      updatedAt: rule.updatedAt,
    });
    expect(patchedRule.statusCode).toBe(200);
    await post("/api/v1/identities/recompute", cookie);
    const afterGift = (await get(`/api/v1/customers/${custId}`, cookie)).json().data.identities;
    expect(afterGift).toHaveLength(1);
    expect(afterGift[0].endsAt).toBeNull();
    expect(afterGift[0].status).toBe("active");

    // 列出规则 & 删除规则
    expect((await get(`/api/v1/identities/rules?identityTypeId=${byCode.sd_founder}`, cookie)).json().data).toHaveLength(1);
    expect((await del(`/api/v1/identities/rules/${rule.id}`, cookie)).statusCode).toBe(204);

    // 人工覆写 manualStatus='expired' 与移除
    const manualRes = await put(`/api/v1/customers/${custId}/identities`, cookie, {
      identityTypeId: byCode.sd_founder,
      manualStatus: "expired",
      note: "人工置历史",
    });
    expect(manualRes.statusCode).toBe(200);
    expect(manualRes.json().data[0].status).toBe("expired");
    expect((await del(`/api/v1/customers/${custId}/identities/${byCode.sd_founder}`, cookie)).statusCode).toBe(204);
    expect((await get(`/api/v1/customers/${custId}`, cookie)).json().data.identities).toEqual([]);
  });
});
