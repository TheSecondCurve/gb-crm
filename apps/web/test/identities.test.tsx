// K70 客户内部身份前端单测：
// 1. 客户页：内部身份快捷筛选条（在期私董 / 历史私董 / 细分身份）、内部身份列、批量赋予内部身份
// 2. 业务设置页：内部身份定义列表、自由新增自定义身份、一键重算存量客户
// 3. 客户总览页：内部身份卡片渲染与手工授予
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";

import type { CustomerDto, CustomerOverviewDto, IdentitiesSummaryDto, IdentityTypeDto } from "../src/api/types";
import { adminMe, mockFetch, renderApp } from "./helpers";

const identityTypes: IdentityTypeDto[] = [
  { id: 1, code: "sd_mini", name: "小私董", groupCode: "sidong", groupName: "私董", tier: 1, enabled: true, createdAt: 1, updatedAt: 1 },
  { id: 2, code: "sd_member", name: "女商私董", groupCode: "sidong", groupName: "私董", tier: 2, enabled: true, createdAt: 1, updatedAt: 1 },
  { id: 3, code: "sd_founder", name: "创始私董", groupCode: "sidong", groupName: "私董", tier: 3, enabled: true, createdAt: 1, updatedAt: 1 },
  { id: 4, code: "sd_advisor", name: "年度幕僚", groupCode: "sidong", groupName: "私董", tier: 4, enabled: true, createdAt: 1, updatedAt: 1 },
];

const summary: IdentitiesSummaryDto = {
  groups: [{ groupCode: "sidong", groupName: "私董", activeCount: 12, expiredCount: 5, totalCount: 17 }],
  identities: [
    { id: 1, code: "sd_mini", name: "小私董", groupCode: "sidong", groupName: "私董", tier: 1, enabled: true, activeCount: 0, expiredCount: 5, totalCount: 5 },
    { id: 2, code: "sd_member", name: "女商私董", groupCode: "sidong", groupName: "私董", tier: 2, enabled: true, activeCount: 8, expiredCount: 0, totalCount: 8 },
    { id: 3, code: "sd_founder", name: "创始私董", groupCode: "sidong", groupName: "私董", tier: 3, enabled: true, activeCount: 3, expiredCount: 0, totalCount: 3 },
    { id: 4, code: "sd_advisor", name: "年度幕僚", groupCode: "sidong", groupName: "私董", tier: 4, enabled: true, activeCount: 1, expiredCount: 0, totalCount: 1 },
  ],
};

const sampleCustomer: CustomerDto = {
  id: 101,
  nickname: "林私董",
  realName: "林一",
  title: null,
  phone: "13800001111",
  wechat: "lin_wx",
  country: "中国",
  city: "上海",
  industry: "消费品",
  originStory: null,
  notes: null,
  customerType: "customer",
  wechatOpenid: null,
  lastFollowedAt: null,
  socialAccounts: [],
  tags: [],
  identities: [
    {
      id: 10,
      identityTypeId: 2,
      code: "sd_member",
      name: "女商私董",
      groupCode: "sidong",
      groupName: "私董",
      tier: 2,
      status: "active",
      startsAt: Date.UTC(2026, 6, 31, 16, 0, 0),
      endsAt: Date.UTC(2027, 6, 31, 15, 59, 59, 999),
      source: "auto",
      manualStatus: null,
      evidence: { dealIds: [7], deliveryIds: [] },
      note: null,
      updatedAt: 1,
    },
  ],
  owner: null,
  sourceChannels: [],
  createdAt: 1,
  updatedAt: 1,
  createdBy: null,
  updatedBy: null,
};

describe("K70 客户内部身份前端", () => {
  it("客户页：快捷筛选条切换在期/历史私董、细分下拉，及批量赋予内部身份", async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    mockFetch((url, init) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body });
      if (url === "/api/v1/auth/me") return { status: 200, body: { data: adminMe } };
      if (url === "/api/v1/identities/summary") return { status: 200, body: { data: summary } };
      if (url.startsWith("/api/v1/identities")) {
        return { status: 200, body: { data: identityTypes, meta: { page: 1, pageSize: 100, total: 4 } } };
      }
      if (url.startsWith("/api/v1/tags")) {
        return { status: 200, body: { data: [], meta: { page: 1, pageSize: 100, total: 0 } } };
      }
      if (url.startsWith("/api/v1/users")) {
        return { status: 200, body: { data: [], meta: { page: 1, pageSize: 100, total: 0 } } };
      }
      if (url === "/api/v1/customers/identities/batch" && method === "POST") {
        return { status: 200, body: { data: { assigned: 1 } } };
      }
      if (url.startsWith("/api/v1/customers")) {
        return {
          status: 200,
          body: { data: [sampleCustomer], meta: { page: 1, pageSize: 25, total: 1 } },
        };
      }
      return { status: 200, body: { data: [] } };
    });

    renderApp("/customers");
    expect(await screen.findByText("林私董")).toBeTruthy();
    expect(await screen.findByRole("button", { name: /在期私董/ })).toBeTruthy();

    // 点击「在期私董」快捷胶囊
    fireEvent.click(screen.getByRole("button", { name: /在期私董/ }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.url.includes("identityGroup=sidong") && c.url.includes("identityStatus=active"),
        ),
      ).toBe(true),
    );

    // 切换细分身份「创始私董」
    fireEvent.change(screen.getByLabelText("细分身份筛选"), { target: { value: "sd_founder" } });
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes("identity=sd_founder"))).toBe(true),
    );

    // 勾选客户并批量赋予内部身份
    const checkboxes = screen.getAllByRole("checkbox");
    fireEvent.click(checkboxes[1]!);
    const batchSelect = await screen.findByLabelText("批量赋予内部身份");
    await waitFor(() => expect(within(batchSelect).getByText(/年度幕僚/)).toBeTruthy());
    fireEvent.change(batchSelect, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "赋予身份" }));
    await waitFor(() =>
      expect(
        calls.some((c) => c.method === "POST" && c.url === "/api/v1/customers/identities/batch"),
      ).toBe(true),
    );
  });

  it("业务设置页：展示私董身份、可自定义新增身份并触发存量重算", async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    mockFetch((url, init) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body });
      if (url === "/api/v1/auth/me") return { status: 200, body: { data: adminMe } };
      if (url === "/api/v1/identities/summary") return { status: 200, body: { data: summary } };
      if (url === "/api/v1/identities/rules") return { status: 200, body: { data: [] } };
      if (url === "/api/v1/identities/recompute" && method === "POST") {
        return { status: 200, body: { data: { upserted: 3, removed: 0, manualPreserved: 1 } } };
      }
      if (url.startsWith("/api/v1/identities")) {
        if (method === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return {
            status: 201,
            body: {
              data: { id: 9, ...body, createdAt: 1, updatedAt: 1 },
            },
          };
        }
        return { status: 200, body: { data: identityTypes, meta: { page: 1, pageSize: 100, total: 4 } } };
      }
      if (url.startsWith("/api/v1/tags")) {
        return { status: 200, body: { data: [], meta: { page: 1, pageSize: 100, total: 0 } } };
      }
      return { status: 200, body: { data: [] } };
    });

    renderApp("/business-settings");
    expect(await screen.findByRole("heading", { name: "客户内部身份（会籍）" })).toBeTruthy();
    expect(await screen.findByText("sd_member")).toBeTruthy();

    // 新增自定义身份
    fireEvent.click(screen.getByRole("button", { name: "新增身份" }));
    const dialog = screen.getByRole("dialog", { name: "新增内部身份" });
    fireEvent.change(within(dialog).getByLabelText(/查询标识 code/), { target: { value: "vip_partner" } });
    fireEvent.change(within(dialog).getByLabelText(/展示名称/), { target: { value: "联创合伙人" } });
    fireEvent.change(within(dialog).getByLabelText(/族群标识 groupCode/), { target: { value: "partner" } });
    fireEvent.change(within(dialog).getByLabelText(/族群中文名/), { target: { value: "合伙人" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url === "/api/v1/identities")).toBe(true),
    );

    // 触发重算存量客户
    fireEvent.click(screen.getByRole("button", { name: "重算存量客户" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST" && c.url === "/api/v1/identities/recompute")).toBe(true),
    );
  });

  it("客户总览页：展示内部身份卡片并支持手工授予", async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    const overview: CustomerOverviewDto = {
      customer: sampleCustomer,
      stats: { dealCount: 1, paidTotalCents: 100000, lastDealAt: null, materialCount: 0, maintenanceRecordCount: 0 },
      deals: [],
      circles: [],
      materials: [],
      maintenanceRecords: [],
    };
    mockFetch((url, init) => {
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body });
      if (url === "/api/v1/auth/me") return { status: 200, body: { data: adminMe } };
      if (url === "/api/v1/customers/101/overview") return { status: 200, body: { data: overview } };
      if (url === "/api/v1/customers/101/identities" && method === "PUT") {
        return { status: 200, body: { data: sampleCustomer.identities } };
      }
      if (url.startsWith("/api/v1/identities")) {
        return { status: 200, body: { data: identityTypes, meta: { page: 1, pageSize: 100, total: 4 } } };
      }
      if (url.startsWith("/api/v1/tags")) {
        return { status: 200, body: { data: [], meta: { page: 1, pageSize: 100, total: 0 } } };
      }
      return { status: 200, body: { data: [] } };
    });

    renderApp("/customers/101");
    expect(await screen.findByRole("heading", { name: /内部身份（在期 1 \/ 历史 0）/ })).toBeTruthy();
    expect(screen.getByText(/2026-08-01 至 2027-07-31/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "授予身份" }));
    const dialog = screen.getByRole("dialog", { name: "授予内部身份" });
    const select = within(dialog).getByLabelText(/内部身份/);
    await waitFor(() => expect(within(select).getByText(/年度幕僚/)).toBeTruthy());
    fireEvent.change(select, { target: { value: "4" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PUT" && c.url === "/api/v1/customers/101/identities")).toBe(true),
    );
  });
});
