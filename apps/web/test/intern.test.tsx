// K69 实习生前端：侧栏只有资料专区 / 素材库 / 客户标签词表，落地资料专区，越权路由被送回；
// 资料可增改不可删；资料表单里客户走点查（不打客户列表）、没有交付单选择、可就地新建 / 编辑客户。
import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";

import { internMe, mockFetch, renderApp } from "./helpers";
import type { CustomerDto, MaterialDto } from "../src/api/types";

interface Call {
  url: string;
  method: string;
  body?: string;
}

const material: MaterialDto = {
  id: 1,
  kind: "transcript",
  title: "下午茶咨询录音稿",
  url: null,
  contentLength: 5000,
  excerpt: "各位好……",
  originalFilename: null,
  contentType: null,
  fileSize: null,
  isImage: false,
  deliveryId: null,
  delivery: null,
  customers: [],
  tags: [],
  createdAt: 1000,
  updatedAt: 2000,
  createdBy: null,
  updatedBy: null,
};

const customer: CustomerDto = {
  id: 201,
  nickname: "新来的",
  realName: null,
  title: null,
  phone: "13900000000",
  wechat: null,
  country: null,
  city: null,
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
  createdAt: 1,
  updatedAt: 1,
  createdBy: null,
  updatedBy: null,
};

/**
 * 实习生视角的接口 mock。客户列表与交付单列表没有分支——一旦被请求就抛「unexpected fetch」，
 * 用来证明表单既不打 GET /customers?（列表）也不打交付单。
 */
function mockInternApi(): Call[] {
  const calls: Call[] = [];
  mockFetch((url, init) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body });
    if (url === "/api/v1/auth/me") return { status: 200, body: { data: internMe } };
    if (url.startsWith("/api/v1/tags")) {
      return { status: 200, body: { data: [], meta: { page: 1, pageSize: 100, total: 0 } } };
    }
    if (url === "/api/v1/material-folders") return { status: 200, body: { data: [] } };
    // 点查：只回脱敏投影
    if (url.startsWith("/api/v1/customers/lookup?")) {
      return {
        status: 200,
        body: {
          data: [
            { id: 7, nickname: "小白", customerType: "customer", city: "上海", phoneMasked: "****5678", wechatMasked: "xi***wx" },
          ],
          meta: { page: 1, pageSize: 10, total: 1 },
        },
      };
    }
    if (url === "/api/v1/customers" && method === "POST") {
      return { status: 201, body: { data: { ...customer, ...JSON.parse(String(init?.body)) } } };
    }
    if (url === "/api/v1/customers/201" && method === "GET") {
      return { status: 200, body: { data: customer } };
    }
    if (url === "/api/v1/customers/201" && method === "PATCH") {
      return { status: 200, body: { data: { ...customer, ...JSON.parse(String(init?.body)), updatedAt: 2 } } };
    }
    if (url.startsWith("/api/v1/materials?") && method === "GET") {
      return { status: 200, body: { data: [material], meta: { page: 1, pageSize: 25, total: 1 } } };
    }
    if (url === "/api/v1/materials" && method === "POST") {
      return { status: 201, body: { data: { ...material, id: 99, kind: "text", ...JSON.parse(String(init?.body)) } } };
    }
    if (url === "/api/v1/materials/99" && method === "GET") {
      // 新建后跳全文编辑页
      return { status: 200, body: { data: { ...material, id: 99, kind: "text", content: "" } } };
    }
    return undefined;
  });
  return calls;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function openMaterialForm(): Promise<HTMLElement> {
  renderApp("/materials");
  await screen.findByText("下午茶咨询录音稿");
  fireEvent.click(screen.getByRole("button", { name: "新增资料" }));
  return screen.getByRole("dialog", { name: "新增资料" });
}

describe("实习生（K69）· 菜单与路由", () => {
  it("侧栏只有资料专区 / 素材库 / 客户标签词表；落地资料专区", async () => {
    mockInternApi();
    renderApp("/");
    expect(await screen.findByText("下午茶咨询录音稿")).toBeTruthy();
    for (const name of ["资料专区", "素材库", "客户标签词表"]) {
      expect(screen.getByRole("link", { name }), name).toBeTruthy();
    }
    for (const name of [
      "我的客户",
      "我的成交",
      "客户信息",
      "渠道资产",
      "产品目录",
      "成交记录",
      "交付管理",
      "文案工作台",
      "全景透视台",
      "团队成员",
      "系统设置",
      "授权管理",
    ]) {
      expect(screen.queryByRole("link", { name }), name).toBeNull();
    }
  });

  it("直接访问 /customers（无 customers 页）被送回资料专区", async () => {
    mockInternApi();
    renderApp("/customers");
    expect(await screen.findByText("下午茶咨询录音稿")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "客户信息" })).toBeNull();
  });

  it("资料列表：有新增 / 修改 / 查看，没有删除", async () => {
    mockInternApi();
    renderApp("/materials");
    await screen.findByText("下午茶咨询录音稿");
    expect(screen.getByRole("button", { name: "新增资料" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "修改" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
  });
});

describe("实习生（K69）· 资料表单", () => {
  it("客户走点查：至少 2 字才请求、不打客户列表；候选带脱敏联系方式；没有交付单选择", async () => {
    const calls = mockInternApi();
    const dialog = await openMaterialForm();
    expect(within(dialog).queryByLabelText("关联交付单")).toBeNull();

    const input = within(dialog).getByLabelText("搜索客户");
    fireEvent.focus(input);
    expect(await within(dialog).findByText("输入至少 2 个字搜索")).toBeTruthy();

    fireEvent.change(input, { target: { value: "小" } });
    await sleep(450); // 越过 300ms 防抖
    expect(calls.filter((c) => c.url.startsWith("/api/v1/customers/lookup"))).toHaveLength(0);

    fireEvent.change(input, { target: { value: "小白" } });
    const option = await within(dialog).findByRole("option", { name: "小白 · ****5678 / xi***wx" });
    fireEvent.mouseDown(option);
    expect(await within(dialog).findByRole("button", { name: "移除 小白" })).toBeTruthy();
    expect(await within(dialog).findByRole("button", { name: "编辑 小白" })).toBeTruthy(); // 有 customers.update

    const lookup = calls.find((c) => c.url.startsWith("/api/v1/customers/lookup?"));
    expect(lookup?.url).toContain(`q=${encodeURIComponent("小白")}`);
    expect(lookup?.url).toContain("pageSize=10");
    // 全程没打过客户列表与交付单列表（mock 对这两者会抛错）
    expect(calls.some((c) => c.url.startsWith("/api/v1/customers?"))).toBe(false);
    expect(calls.some((c) => c.url.startsWith("/api/v1/deliveries"))).toBe(false);
  });

  it("就地新建客户：嵌套表单无来源渠道 / 归属人字段 → POST /customers → 自动挂上并关窗", async () => {
    const calls = mockInternApi();
    const dialog = await openMaterialForm();
    fireEvent.change(within(dialog).getByLabelText(/标题/), { target: { value: "实习生笔记" } });

    fireEvent.click(within(dialog).getByRole("button", { name: "新建客户" }));
    const inner = screen.getByRole("dialog", { name: "新建客户" });
    expect(within(inner).getByLabelText("昵称")).toBeTruthy();
    expect(within(inner).getByLabelText("手机号")).toBeTruthy();
    expect(within(inner).queryByLabelText(/来源渠道/)).toBeNull();
    expect(within(inner).queryByLabelText(/归属人/)).toBeNull();

    fireEvent.change(within(inner).getByLabelText("昵称"), { target: { value: "新来的" } });
    fireEvent.change(within(inner).getByLabelText("手机号"), { target: { value: "13900000000" } });
    fireEvent.click(within(inner).getByRole("button", { name: "创建" }));

    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.url === "/api/v1/customers");
      expect(post).toBeTruthy();
      // 新增只带填了值的键；不带 ownerId / updatedAt
      expect(JSON.parse(String(post?.body))).toEqual({ nickname: "新来的", phone: "13900000000" });
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "新建客户" })).toBeNull());
    // 外层表单还在，标题没丢，新客户已挂上
    expect(screen.getByRole("dialog", { name: "新增资料" })).toBeTruthy();
    expect((within(dialog).getByLabelText(/标题/) as HTMLInputElement).value).toBe("实习生笔记");
    expect(within(dialog).getByRole("button", { name: "移除 新来的" })).toBeTruthy();
  });

  it("就地编辑客户：chip 上的编辑 → 读详情 → PATCH 只带变更键与 updatedAt", async () => {
    const calls = mockInternApi();
    const dialog = await openMaterialForm();
    fireEvent.click(within(dialog).getByRole("button", { name: "新建客户" }));
    const inner = screen.getByRole("dialog", { name: "新建客户" });
    fireEvent.change(within(inner).getByLabelText("昵称"), { target: { value: "新来的" } });
    fireEvent.click(within(inner).getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(within(dialog).queryByRole("button", { name: "移除 新来的" })).toBeTruthy(),
    );

    fireEvent.click(within(dialog).getByRole("button", { name: "编辑 新来的" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/v1/customers/201" && c.method === "GET")).toBe(true));
    const edit = await screen.findByRole("dialog", { name: "修改客户" });
    expect((within(edit).getByLabelText("手机号") as HTMLInputElement).value).toBe("13900000000");
    fireEvent.change(within(edit).getByLabelText("微信号"), { target: { value: "xinlai_wx" } });
    fireEvent.click(within(edit).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      const patch = calls.find((c) => c.method === "PATCH" && c.url === "/api/v1/customers/201");
      expect(patch).toBeTruthy();
      expect(JSON.parse(String(patch?.body))).toEqual({ wechat: "xinlai_wx", updatedAt: 1 });
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "修改客户" })).toBeNull());
  });

  it("嵌套表单里按 Esc 只关内层，外层已填内容保留；提交资料时带上挂好的客户", async () => {
    const calls = mockInternApi();
    const dialog = await openMaterialForm();
    fireEvent.change(within(dialog).getByLabelText(/标题/), { target: { value: "实习生笔记" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "新建客户" }));
    const inner = screen.getByRole("dialog", { name: "新建客户" });
    fireEvent.change(within(inner).getByLabelText("昵称"), { target: { value: "新来的" } });
    fireEvent.click(within(inner).getByRole("button", { name: "创建" }));
    await waitFor(() =>
      expect(within(dialog).queryByRole("button", { name: "移除 新来的" })).toBeTruthy(),
    );

    // 打开编辑再 Esc：只关「修改客户」
    fireEvent.click(within(dialog).getByRole("button", { name: "编辑 新来的" }));
    await screen.findByRole("dialog", { name: "修改客户" });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "修改客户" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "新增资料" })).toBeTruthy();
    expect((within(dialog).getByLabelText(/标题/) as HTMLInputElement).value).toBe("实习生笔记");

    // 提交资料：customerIds 带上新建的客户，deliveryId 为空（没有交付单选择）
    fireEvent.change(within(dialog).getByLabelText(/内容/), { target: { value: "正文" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "创建" }));
    await waitFor(() => {
      const post = calls.find((c) => c.method === "POST" && c.url === "/api/v1/materials");
      expect(post).toBeTruthy();
      const body = JSON.parse(String(post?.body)) as Record<string, unknown>;
      expect(body.customerIds).toEqual([201]);
      expect(body.deliveryId).toBeNull();
      expect(body.title).toBe("实习生笔记");
    });
  });
});
