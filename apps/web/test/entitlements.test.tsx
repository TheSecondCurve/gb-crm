// K71 客户权益前端测试：
// 1. 权益页「权益台账」tab：统计卡、默认待核销列表、按状态筛选、新增权益、核销、作废（原因必填）
// 2. 权益页「操作记录」tab：全量留痕渲染、仅未撤销的核销可撤销
// 3. 存量成交转入：预览 → 勾选 → 提交
// 4. assistant 只读：无新增/核销/作废入口
// 5. 客户总览页权益卡（预选客户新增 + 一键核销）；交付详情页「顺手核销」预填 deliveryId
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";

import type {
  CustomerOverviewDto,
  DeliverableDto,
  DeliveryDto,
  EntitlementDto,
  EntitlementEventDto,
  EntitlementMatrixRowDto,
  EntitlementSummaryDto,
} from "../src/api/types";
import { adminMe, assistantMe, emptyList, mockFetch, renderApp } from "./helpers";

const NOW = Date.UTC(2026, 9, 1, 4);

const ent = (over: Partial<EntitlementDto> = {}): EntitlementDto => ({
  id: 1,
  customerId: 101,
  customer: { id: 101, nickname: "林女士", ownerId: null, ownerName: null },
  title: "1v1 商业咨询",
  totalCount: 3,
  usedCount: 1,
  remainingCount: 2,
  status: "active",
  source: "deal",
  dealId: 7,
  dealOrderNo: "GB2026001",
  productId: null,
  productName: "咨询三次卡",
  deliveryTypeId: null,
  deliveryTypeName: null,
  expiresAt: Date.UTC(2027, 6, 31, 15, 59, 59, 999),
  daysUntilExpiry: 300,
  voidedAt: null,
  voidReason: null,
  note: null,
  createdAt: NOW,
  updatedAt: NOW,
  createdBy: null,
  updatedBy: null,
  ...over,
});

const summary: EntitlementSummaryDto = {
  byStatus: {
    active: { count: 3, remainingCount: 7 },
    exhausted: { count: 1, remainingCount: 0 },
    expired: { count: 1, remainingCount: 0 },
    voided: { count: 0, remainingCount: 0 },
  },
  expiringSoon: { withinDays: 30, count: 2, remainingCount: 2 },
  byProduct: [{ productId: 5, productName: "咨询三次卡", count: 1, remainingCount: 2 }],
  byDeliveryType: [],
  byOwner: [],
};

const events: EntitlementEventDto[] = [
  { id: 3, entitlementId: 1, customerId: 101, customerName: "林女士", entitlementTitle: "1v1 商业咨询", eventType: "redeem", data: { redemptionId: 11, quantity: 1 }, redemptionId: 11, revoked: false, createdAt: NOW, createdBy: { id: 1, nickname: "管理员" } },
  { id: 2, entitlementId: 1, customerId: 101, customerName: "林女士", entitlementTitle: "1v1 商业咨询", eventType: "redeem", data: { redemptionId: 10, quantity: 1 }, redemptionId: 10, revoked: true, createdAt: NOW - 1000, createdBy: { id: 1, nickname: "管理员" } },
  { id: 1, entitlementId: 1, customerId: 101, customerName: "林女士", entitlementTitle: "1v1 商业咨询", eventType: "create", data: { totalCount: 3, dealId: 7 }, redemptionId: null, revoked: null, createdAt: NOW - 2000, createdBy: { id: 1, nickname: "管理员" } },
];

const overview: CustomerOverviewDto = {
  customer: {
    id: 101,
    nickname: "林女士",
    realName: null,
    title: null,
    phone: null,
    wechat: null,
    country: null,
    city: "上海",
    industry: null,
    originStory: null,
    notes: null,
    customerType: "customer",
    wechatOpenid: null,
    lastFollowedAt: null,
    socialAccounts: [],
    tags: [],
    owner: null,
    sourceChannels: [],
    createdAt: 1000,
    updatedAt: 2000,
    createdBy: null,
    updatedBy: null,
  },
  stats: { dealCount: 1, paidTotalCents: 19900, lastDealAt: NOW, materialCount: 0, maintenanceRecordCount: 0 },
  deals: [],
  circles: [],
  materials: [],
  maintenanceRecords: [],
};

const delivery: DeliveryDto = {
  id: 5,
  deliveryTypeId: 11,
  deliveryType: { id: 11, name: "私董圈子", kind: "circle" },
  name: "11 月场次",
  customers: [{ id: 101, nickname: "林女士" }],
  startsAt: null,
  endsAt: null,
  remark: null,
  createdAt: 1000,
  updatedAt: 2000,
  createdBy: null,
  updatedBy: null,
};

const deliveryItems: DeliverableDto[] = [];

interface Call {
  url: string;
  method: string;
  body?: string;
}

function mockEntitlementsApi(me: typeof adminMe, opts: { rows?: EntitlementDto[]; withPending?: boolean } = {}) {
  const calls: Call[] = [];
  const rows = opts.rows ?? [ent()];
  const list = (data: unknown[]) => ({ status: 200, body: { data, meta: { page: 1, pageSize: 25, total: data.length } } });
  const consultingKey = "entitlement:1v1%20%E5%95%86%E4%B8%9A%E5%92%A8%E8%AF%A2";
  const afternoonKey = "entitlement:%E4%B8%8B%E5%8D%88%E8%8C%B6";
  const thirdKey = "entitlement:%E7%AC%AC%E4%B8%89%E6%9D%83%E7%9B%8A";
  let matrixVersion = 1;
  let matrixRow: EntitlementMatrixRowDto = {
    id: 101,
    updatedAt: NOW,
    version: "v1",
    customer: { id: 101, nickname: "林女士", ownerId: null, ownerName: null },
    cells: {
      [consultingKey]: {
        title: "1v1 商业咨询",
        remainingCount: 2,
        memberCount: 1,
        totalCount: 3,
        usedCount: 1,
        inactiveRemainingCount: 0,
        nearestExpiresAt: ent().expiresAt,
        statuses: ["active"],
        members: [ent()],
      },
    },
  };
  mockFetch((url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body });
    if (url === "/api/v1/auth/me") return { status: 200, body: { data: me } };
    if (url.startsWith("/api/v1/identities")) return { status: 200, body: { data: [], meta: { page: 1, pageSize: 100, total: 0 } } };
    if (url.startsWith("/api/v1/entitlements/summary")) return { status: 200, body: { data: summary } };
    if (/^\/api\/v1\/entitlements\/matrix\/\d+$/.test(url) && method === "PATCH") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { title: string; remainingCount: number; version: string };
      const key = body.title === "下午茶" ? afternoonKey : body.title === "第三权益" ? thirdKey : consultingKey;
      const current = matrixRow.cells[key];
      matrixVersion += 1;
      matrixRow = {
        ...matrixRow,
        version: `v${matrixVersion}`,
        cells: {
          ...matrixRow.cells,
          [key]: {
            ...(current ?? {
              title: body.title,
              memberCount: 1,
              totalCount: body.remainingCount,
              usedCount: 0,
              inactiveRemainingCount: 0,
              nearestExpiresAt: null,
              statuses: ["active"],
              members: [],
            }),
            title: body.title,
            remainingCount: body.remainingCount,
          },
        },
      };
      return { status: 200, body: { data: matrixRow } };
    }
    if (url.startsWith("/api/v1/entitlements/matrix")) {
      return {
        status: 200,
        body: {
          data: [matrixRow],
          columns: [
            { key: consultingKey, title: "1v1 商业咨询" },
            { key: afternoonKey, title: "下午茶" },
            { key: thirdKey, title: "第三权益" },
          ],
          meta: { page: 1, pageSize: 25, total: 1 },
        },
      };
    }
    if (url.startsWith("/api/v1/entitlements/convert/preview")) {
      return {
        status: 200,
        body: {
          data: [
            { dealId: 7, customerId: 101, customerNickname: "林女士", productId: 5, productName: "咨询三次卡", stage: "paid", dealDate: NOW, orderNo: "GB2026001" },
            { dealId: 8, customerId: 102, customerNickname: "赵总", productId: null, productName: null, stage: "gift", dealDate: NOW, orderNo: null },
          ],
        },
      };
    }
    if (url === "/api/v1/entitlements/convert" && method === "POST") {
      return { status: 200, body: { data: { converted: 1, skipped: 0 } } };
    }
    if (url.startsWith("/api/v1/entitlements/events")) return list(events);
    if (/^\/api\/v1\/entitlements\/redemptions\/\d+\/revoke$/.test(url) && method === "POST") {
      return { status: 200, body: { data: ent({ usedCount: 0, remainingCount: 3 }) } };
    }
    if (/^\/api\/v1\/entitlements\/\d+\/redeem$/.test(url) && method === "POST") {
      return { status: 200, body: { data: ent({ usedCount: 2, remainingCount: 1 }) } };
    }
    if (/^\/api\/v1\/entitlements\/\d+\/void$/.test(url) && method === "POST") {
      return { status: 200, body: { data: ent({ status: "voided", voidReason: "客户退款" }) } };
    }
    if (/^\/api\/v1\/entitlements\/\d+$/.test(url) && method === "GET") {
      return { status: 200, body: { data: { entitlement: ent(), redemptions: [], events } } };
    }
    if (url === "/api/v1/entitlements" && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return { status: 201, body: { data: ent({ id: 9, title: String(body.title), totalCount: Number(body.totalCount), source: "manual" }) } };
    }
    if (url.startsWith("/api/v1/entitlements?")) {
      const status = url.includes("status=active") ? "active" : url.includes("status=expired") ? "expired" : undefined;
      const data = status === undefined ? rows : rows.filter((r) => r.status === status);
      return list(data);
    }
    if (url.startsWith("/api/v1/tags") || url.startsWith("/api/v1/users") || url.startsWith("/api/v1/channels")) {
      return emptyList();
    }
    if (url === "/api/v1/customers/101/overview") return { status: 200, body: { data: overview } };
    if (url === "/api/v1/customers/101/entitlements") {
      return { status: 200, body: { data: opts.withPending ? [ent()] : [], redemptions: [] } };
    }
    if (url === "/api/v1/deliveries/5") return { status: 200, body: { data: delivery } };
    if (url === "/api/v1/deliveries/5/items") return { status: 200, body: { data: deliveryItems } };
    return { status: 200, body: { data: [] } };
  });
  return calls;
}

describe("K71 客户权益页", () => {
  it("权益矩阵：默认客户×权益视图，数字校验、三格快速连改与聚合版本续接", async () => {
    const calls = mockEntitlementsApi(adminMe);
    renderApp("/entitlements");

    expect(await screen.findByRole("heading", { name: "客户权益" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "权益矩阵" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("columnheader", { name: "1v1 商业咨询" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "下午茶" })).toBeTruthy();
    const count = await screen.findByText("2", { selector: ".entitlement-matrix-count" });

    fireEvent.doubleClick(count);
    let editor = screen.getByDisplayValue("2");
    fireEvent.change(editor, { target: { value: "-1" } });
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(await screen.findByText("剩余次数须为 0 到 999999 的整数")).toBeTruthy();
    expect(calls.some((c) => c.method === "PATCH" && c.url.includes("/matrix/"))).toBe(false);

    fireEvent.doubleClick(screen.getByText("2", { selector: ".entitlement-matrix-count" }));
    editor = screen.getByDisplayValue("2");
    fireEvent.change(editor, { target: { value: "5" } });
    fireEvent.keyDown(editor, { key: "Tab" });

    // A 请求在途时连续提交 B、C：队列会合并 pending，适配层必须逐个发送而不能只取第一键。
    const nextEditor = document.activeElement as HTMLInputElement;
    expect(nextEditor.tagName).toBe("INPUT");
    expect(nextEditor.value).toBe("");
    fireEvent.change(nextEditor, { target: { value: "2" } });
    fireEvent.keyDown(nextEditor, { key: "Enter" });
    const thirdCell = document.querySelector(`[data-cell="101:entitlement:${encodeURIComponent("第三权益")}"]`) as HTMLElement;
    fireEvent.doubleClick(thirdCell);
    const thirdEditor = within(thirdCell).getByRole("textbox");
    fireEvent.change(thirdEditor, { target: { value: "3" } });
    fireEvent.keyDown(thirdEditor, { key: "Enter" });
    await waitFor(() => {
      const patches = calls.filter((c) => c.method === "PATCH" && c.url.includes("/matrix/101"));
      expect(patches).toHaveLength(3);
      const first = JSON.parse(String(patches[0]!.body)) as Record<string, unknown>;
      const second = JSON.parse(String(patches[1]!.body)) as Record<string, unknown>;
      const third = JSON.parse(String(patches[2]!.body)) as Record<string, unknown>;
      expect(first).toEqual({ title: "1v1 商业咨询", remainingCount: 5, version: "v1" });
      expect(second).toEqual({ title: "下午茶", remainingCount: 2, version: "v2" });
      expect(third).toEqual({ title: "第三权益", remainingCount: 3, version: "v3" });
      expect(first).not.toHaveProperty("updatedAt");
    });

    fireEvent.click(screen.getByRole("button", { name: "台账明细" }));
    expect(await screen.findByRole("button", { name: "核销" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "权益台账" }).getAttribute("aria-selected")).toBe("true");
  });

  it("权益矩阵：assistant 可看合计但不能编辑或新增", async () => {
    mockEntitlementsApi(assistantMe);
    renderApp("/entitlements");
    const count = await screen.findByText("2", { selector: ".entitlement-matrix-count" });
    expect(screen.queryByRole("button", { name: "新增权益" })).toBeNull();
    expect(screen.queryByRole("button", { name: "存量成交转入" })).toBeNull();
    fireEvent.doubleClick(count);
    expect(screen.queryByDisplayValue("2")).toBeNull();
    expect(screen.getByRole("button", { name: "台账明细" })).toBeTruthy();
  });

  it("权益台账：统计卡 + 默认待核销列表 + 按状态筛选 + 新增权益（客户必填）+ 核销 + 作废（原因必填）", async () => {
    const calls = mockEntitlementsApi(adminMe);
    renderApp("/entitlements?tab=ledger");

    expect(await screen.findByRole("heading", { name: "客户权益" })).toBeTruthy();
    // 默认 status=active，统计卡来自 summary
    expect(await screen.findByText("1v1 商业咨询")).toBeTruthy();
    expect(calls.some((c) => c.url.includes("/api/v1/entitlements?") && c.url.includes("status=active"))).toBe(true);
    expect(await screen.findByText("待核销（共 7 次）")).toBeTruthy();

    // 切到「已过期」：请求带 status=expired，空列表提示
    fireEvent.change(screen.getByLabelText("权益状态"), { target: { value: "expired" } });
    await waitFor(() => expect(calls.some((c) => c.url.includes("status=expired"))).toBe(true));
    expect(await screen.findByText("当前筛选下暂无权益")).toBeTruthy();

    // 新增权益：未选客户时前端拦截，不发请求
    fireEvent.click(screen.getByRole("button", { name: "新增权益" }));
    const createDialog = screen.getByRole("dialog", { name: "新增权益" });
    fireEvent.change(within(createDialog).getByLabelText(/权益名称/), { target: { value: "下午茶名额" } });
    fireEvent.change(within(createDialog).getByLabelText(/总次数/), { target: { value: "2" } });
    fireEvent.click(within(createDialog).getByRole("button", { name: "保存" }));
    expect(await within(createDialog).findByText("请选择客户")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && c.url === "/api/v1/entitlements")).toBe(false);
    fireEvent.click(within(createDialog).getByRole("button", { name: "取消" }));

    // 切回待核销 → 核销 1 次
    fireEvent.change(screen.getByLabelText("权益状态"), { target: { value: "active" } });
    const redeemButton = await screen.findByRole("button", { name: "核销" });
    fireEvent.click(redeemButton);
    const redeemDialog = await screen.findByRole("dialog", { name: "核销：1v1 商业咨询" });
    fireEvent.click(within(redeemDialog).getByRole("button", { name: "确认核销" }));
    await waitFor(() => {
      const call = calls.find((c) => c.method === "POST" && c.url === "/api/v1/entitlements/1/redeem");
      expect(call).toBeTruthy();
      const body = JSON.parse(String(call!.body)) as Record<string, unknown>;
      expect(body.quantity).toBe(1);
      expect(body.deliveryId).toBeNull();
      expect(typeof body.redeemedAt).toBe("number");
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "核销：1v1 商业咨询" })).toBeNull());

    // 作废：原因为空被拦，填写后提交
    fireEvent.click(screen.getByRole("button", { name: "作废" }));
    const voidDialog = await screen.findByRole("dialog", { name: "作废权益" });
    fireEvent.click(within(voidDialog).getByRole("button", { name: "作废" }));
    expect(await within(voidDialog).findByText(/请填写原因/)).toBeTruthy();
    expect(calls.some((c) => c.url === "/api/v1/entitlements/1/void")).toBe(false);
    fireEvent.change(within(voidDialog).getByLabelText(/原因/), { target: { value: "客户退款" } });
    fireEvent.click(within(voidDialog).getByRole("button", { name: "作废" }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.method === "POST" && c.url === "/api/v1/entitlements/1/void" && String(c.body).includes("客户退款"),
        ),
      ).toBe(true),
    );
  });

  it("操作记录 tab：渲染全量留痕，仅未撤销的核销可撤销", async () => {
    const calls = mockEntitlementsApi(adminMe);
    renderApp("/entitlements?tab=ledger");
    await screen.findByText("1v1 商业咨询");

    fireEvent.click(screen.getByRole("tab", { name: "操作记录" }));
    await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/v1/entitlements/events"))).toBe(true));
    // 两笔核销 + 一笔录入（录入带成交关联摘要）
    expect(await screen.findAllByText("核销 1 次")).toHaveLength(2);
    expect(screen.getByText("3 次，关联成交 #7")).toBeTruthy();
    expect(screen.getAllByText("核销权益")).toHaveLength(3); // 2 条记录徽章 + 1 个筛选项
    expect(screen.getAllByText("录入权益")).toHaveLength(2); // 1 条记录徽章 + 1 个筛选项
    // 只有一笔核销未撤销 → 只有一个「撤销核销」按钮
    expect(screen.getAllByRole("button", { name: "撤销核销" })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "撤销核销" }));
    const revokeDialog = await screen.findByRole("dialog", { name: "撤销核销" });
    fireEvent.change(within(revokeDialog).getByLabelText(/撤销原因/), { target: { value: "误操作" } });
    fireEvent.click(within(revokeDialog).getByRole("button", { name: "撤销核销" }));
    await waitFor(() => {
      const call = calls.find((c) => c.method === "POST" && c.url === "/api/v1/entitlements/redemptions/11/revoke");
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call!.body))).toEqual({ reason: "误操作" });
    });
  });

  it("存量成交转入：预览候选（默认全选）→ 取消勾选一笔 → 只提交所选", async () => {
    const calls = mockEntitlementsApi(adminMe);
    renderApp("/entitlements?tab=ledger");
    await screen.findByText("1v1 商业咨询");

    fireEvent.click(screen.getByRole("button", { name: "存量成交转入" }));
    const dialog = await screen.findByRole("dialog", { name: "存量成交转入" });
    expect(await within(dialog).findByText("赵总")).toBeTruthy();
    const confirm = within(dialog).getByRole("button", { name: /转入所选/ }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    expect(confirm.textContent).toContain("（2）");
    fireEvent.click(within(dialog).getByLabelText("转入成交 8"));
    expect(confirm.textContent).toContain("（1）");
    fireEvent.click(confirm);
    await waitFor(() => {
      const call = calls.find((c) => c.method === "POST" && c.url === "/api/v1/entitlements/convert");
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call!.body))).toEqual({ dealIds: [7] });
    });
  });

  it("assistant 只读：可看台账与记录，但无新增 / 核销 / 作废 / 撤销入口", async () => {
    mockEntitlementsApi(assistantMe);
    renderApp("/entitlements?tab=ledger");
    expect(await screen.findByText("1v1 商业咨询")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "新增权益" })).toBeNull();
    expect(screen.queryByRole("button", { name: "核销" })).toBeNull();
    expect(screen.queryByRole("button", { name: "作废" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
    expect(screen.queryByRole("button", { name: "存量成交转入" })).toBeNull();
    // 只读角色仍可看详情
    expect(screen.getByRole("button", { name: "详情" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "操作记录" }));
    await screen.findAllByText("核销 1 次");
    expect(screen.queryByRole("button", { name: "撤销核销" })).toBeNull();
  });
});

describe("K71 客户总览与交付详情页的权益卡", () => {
  it("客户总览页：展示权益卡，支持一键核销与预选客户新增", async () => {
    const calls = mockEntitlementsApi(adminMe, { withPending: true });
    renderApp("/customers/101");
    expect(await screen.findByRole("heading", { name: /客户权益（待核销 1）/ })).toBeTruthy();
    expect(screen.getByText("已用 1 / 3，剩余 2 次")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "核销" }));
    const dialog = await screen.findByRole("dialog", { name: "核销：1v1 商业咨询" });
    fireEvent.change(within(dialog).getByLabelText(/本次核销次数/), { target: { value: "2" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "确认核销" }));
    await waitFor(() => {
      const call = calls.find((c) => c.method === "POST" && c.url === "/api/v1/entitlements/1/redeem");
      expect(call).toBeTruthy();
      expect((JSON.parse(String(call!.body)) as { quantity: number }).quantity).toBe(2);
    });

    // 新增权益：客户由卡片预选，无需再选；「有效期至」含当天 → 写当天最后一毫秒
    fireEvent.click(screen.getByRole("button", { name: "新增权益" }));
    const createDialog = await screen.findByRole("dialog", { name: "新增权益" });
    fireEvent.change(within(createDialog).getByLabelText(/权益名称/), { target: { value: "下午茶名额" } });
    fireEvent.change(within(createDialog).getByLabelText(/有效期至/), { target: { value: "2027-07-31" } });
    fireEvent.click(within(createDialog).getByRole("button", { name: "保存" }));
    await waitFor(() => {
      const call = calls.find((c) => c.method === "POST" && c.url === "/api/v1/entitlements");
      expect(call).toBeTruthy();
      const body = JSON.parse(String(call!.body)) as Record<string, unknown>;
      expect(body).toMatchObject({
        customerId: 101,
        title: "下午茶名额",
        totalCount: 1,
        dealId: null,
        expiresAt: new Date(2027, 6, 31, 23, 59, 59, 999).getTime(),
      });
      expect(body).not.toHaveProperty("updatedAt");
      expect(body).not.toHaveProperty("source");
    });
  });

  it("客户总览页：无权益时显示空态", async () => {
    mockEntitlementsApi(adminMe, { withPending: false });
    renderApp("/customers/101");
    expect(await screen.findByText("暂无权益记录")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "客户权益" })).toBeTruthy();
  });

  it("交付详情页：有待核销权益时显示顺手核销卡，并预填当前交付单", async () => {
    const calls = mockEntitlementsApi(adminMe, { withPending: true });
    renderApp("/deliveries/5");
    expect(await screen.findByRole("heading", { name: "待核销权益（1）" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "顺手核销" }));
    const dialog = await screen.findByRole("dialog", { name: "核销：1v1 商业咨询" });
    fireEvent.click(within(dialog).getByRole("button", { name: "确认核销" }));
    await waitFor(() => {
      const call = calls.find((c) => c.method === "POST" && c.url === "/api/v1/entitlements/1/redeem");
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call!.body))).toMatchObject({ quantity: 1, deliveryId: 5 });
    });
  });

  it("交付详情页：无待核销权益时不渲染权益卡", async () => {
    mockEntitlementsApi(adminMe, { rows: [] });
    renderApp("/deliveries/5");
    await screen.findAllByText("11 月场次"); // 页头 + 信息卡
    expect(screen.queryByRole("heading", { name: /待核销权益/ })).toBeNull();
  });
});
