import { describe, expect, it } from "vitest";

import {
  actionSchema,
  can,
  resourceSchema,
  systemRoleSchema,
  type Action,
  type Resource,
  type SystemRole,
} from "../src/index";

// 期望矩阵，直接照抄 docs/design.md §6 表格（与实现分开维护，防止同步抄错）。
const EXPECTED: Record<SystemRole, Partial<Record<Resource, readonly Action[]>>> = {
  admin: {
    users: ["list", "read", "create", "update", "delete", "updateRole", "setPassword"],
    channels: [
      "list",
      "read",
      "create",
      "update",
      "delete",
      "readChannelSecrets",
      "updateChannelSecrets",
    ],
    products: ["list", "read", "create", "update", "delete"],
    customers: ["list", "lookup", "read", "create", "update", "delete", "updateOwners", "updateIdentities"],
    deals: ["list", "read", "create", "update", "delete"],
    deliveries: ["list", "read", "create", "update", "delete"],
    entitlements: ["list", "read", "create", "update", "delete"],
    tags: ["list", "read", "create", "update", "delete"],
    identities: ["list", "read", "create", "update", "delete"],
    materials: ["list", "read", "create", "update", "delete"],
    customerRecords: ["list", "read", "create", "update", "delete"],
    dealCommissions: ["list", "read", "update"],
    copywriting: ["list", "read", "create", "update", "delete"],
    insights: ["list", "read", "create", "update"],
    system: ["read", "update"],
    jobs: ["list", "read", "create", "cancel", "cancelAny"],
    jobSchedules: ["list", "read", "create", "update", "delete"],
    auth: ["setPassword", "impersonate", "list", "revoke"],
  },
  operator: {
    users: ["list", "read"],
    channels: [
      "list",
      "read",
      "create",
      "update",
      "delete",
      "readChannelSecrets",
      "updateChannelSecrets",
    ],
    products: ["list", "read", "create", "update", "delete"],
    customers: ["list", "lookup", "read", "create", "update", "delete", "updateOwners", "updateIdentities"],
    deals: ["list", "read", "create", "update", "delete"],
    deliveries: ["list", "read", "create", "update", "delete"],
    entitlements: ["list", "read", "create", "update", "delete"],
    tags: ["list", "read"],
    identities: ["list", "read"],
    materials: ["list", "read", "create", "update", "delete"],
    customerRecords: ["list", "read", "create", "update", "delete"],
    dealCommissions: ["list", "read", "update"],
    copywriting: ["list", "read", "create", "update", "delete"],
    insights: ["list", "read", "create", "update"],
    jobs: ["list", "read", "create", "cancel"],
    auth: ["setPassword"],
  },
  assistant: {
    // K69：create 放开（K31 的 create 半条作废）；updateOwners 仍锁
    customers: ["list", "lookup", "read", "create", "update"],
    channels: ["list", "read", "update"],
    products: ["list", "read"],
    deals: ["list", "read"],
    deliveries: ["list", "read"],
    entitlements: ["list", "read"],
    tags: ["list", "read"],
    identities: ["list", "read"],
    materials: ["list", "read"],
    customerRecords: ["list", "read"],
    dealCommissions: ["list", "read"],
    copywriting: ["list", "read"],
    jobs: ["list", "read", "create", "cancel"],
    auth: ["setPassword"],
  },
  // K69 实习生：语料/素材入库角色——能点查、新建、补全客户，不能批量取客户（无 list）
  intern: {
    customers: ["lookup", "read", "create", "update"],
    customerRecords: ["list", "read", "create", "update"],
    tags: ["list", "read"],
    identities: ["list", "read"],
    materials: ["list", "read", "create", "update"],
    auth: ["setPassword"],
  },
};

const ROLES: (SystemRole | null)[] = [...systemRoleSchema.options, null];

describe("can() 矩阵逐格", () => {
  it("每个 role × resource × action 与 §6 表格一致（缺席 = deny）", () => {
    for (const role of ROLES) {
      for (const resource of resourceSchema.options) {
        for (const action of actionSchema.options) {
          const expected =
            role !== null && (EXPECTED[role][resource]?.includes(action) ?? false);
          expect(
            can(role, resource, action),
            `can(${role}, ${resource}, ${action})`,
          ).toBe(expected);
        }
      }
    }
  });

  it("null role 全 false（K23）", () => {
    for (const resource of resourceSchema.options) {
      for (const action of actionSchema.options) {
        expect(can(null, resource, action)).toBe(false);
      }
    }
  });
});

// §6 必测场景对应的 can() 断言（HTTP 层 403/null 在 API PR 中验证）
describe("§6 必测场景", () => {
  it("assistant PATCH product → deny", () => {
    expect(can("assistant", "products", "update")).toBe(false);
  });

  it("assistant / intern POST customer → allow（K69：K31 的 create 半条作废）", () => {
    expect(can("assistant", "customers", "create")).toBe(true);
    expect(can("intern", "customers", "create")).toBe(true);
  });

  it("assistant PATCH customer 普通字段 → allow", () => {
    expect(can("assistant", "customers", "update")).toBe(true);
  });

  it("assistant / intern PATCH customer ownerId → deny（K31 的 updateOwners 仍锁）", () => {
    expect(can("assistant", "customers", "updateOwners")).toBe(false);
    expect(can("intern", "customers", "updateOwners")).toBe(false);
  });

  it("assistant GET channel secrets → deny（K27）", () => {
    expect(can("assistant", "channels", "readChannelSecrets")).toBe(false);
    expect(can("assistant", "channels", "updateChannelSecrets")).toBe(false);
  });

  it("null role（system_role NULL）→ 全 deny", () => {
    expect(can(null, "customers", "list")).toBe(false);
    expect(can(null, "auth", "setPassword")).toBe(false);
  });

  it("auth 改自己密码四角色都可以", () => {
    for (const role of systemRoleSchema.options) {
      expect(can(role, "auth", "setPassword")).toBe(true);
    }
  });

  it("operator users 只能 list/read，写操作仅 admin", () => {
    for (const action of ["create", "update", "delete", "updateRole", "setPassword"] as const) {
      expect(can("admin", "users", action)).toBe(true);
      expect(can("operator", "users", action)).toBe(false);
      expect(can("assistant", "users", action)).toBe(false);
    }
  });

  it("assistant deals 只读，写操作仅 admin/operator（K42）", () => {
    expect(can("assistant", "deals", "list")).toBe(true);
    expect(can("assistant", "deals", "read")).toBe(true);
    for (const action of ["create", "update", "delete"] as const) {
      expect(can("assistant", "deals", action)).toBe(false);
      expect(can("admin", "deals", action)).toBe(true);
      expect(can("operator", "deals", action)).toBe(true);
    }
  });

  it("assistant deliveries 只读（K44），类型/交付单/交付项/任务共用", () => {
    expect(can("assistant", "deliveries", "list")).toBe(true);
    expect(can("assistant", "deliveries", "read")).toBe(true);
    for (const action of ["create", "update", "delete"] as const) {
      expect(can("assistant", "deliveries", action)).toBe(false);
      expect(can("admin", "deliveries", action)).toBe(true);
      expect(can("operator", "deliveries", action)).toBe(true);
    }
  });

  it("tags 词表：admin 全量，operator/assistant 只读（K45）", () => {
    expect(can("admin", "tags", "create")).toBe(true);
    expect(can("admin", "tags", "delete")).toBe(true);
    for (const role of ["operator", "assistant"] as const) {
      expect(can(role, "tags", "list")).toBe(true);
      expect(can(role, "tags", "read")).toBe(true);
      for (const action of ["create", "update", "delete"] as const) {
        expect(can(role, "tags", action)).toBe(false);
      }
    }
  });

  it("materials 资料：admin/operator 全量，assistant 只读（K54）", () => {
    for (const role of ["admin", "operator"] as const) {
      for (const action of ["list", "read", "create", "update", "delete"] as const) {
        expect(can(role, "materials", action)).toBe(true);
      }
    }
    expect(can("assistant", "materials", "list")).toBe(true);
    expect(can("assistant", "materials", "read")).toBe(true);
    for (const action of ["create", "update", "delete"] as const) {
      expect(can("assistant", "materials", action)).toBe(false);
    }
  });

  it("jobSchedules 定时任务：仅 admin（K52）", () => {
    for (const action of ["list", "read", "create", "update", "delete"] as const) {
      expect(can("admin", "jobSchedules", action)).toBe(true);
      for (const role of ["operator", "assistant", null] as const) {
        expect(can(role, "jobSchedules", action)).toBe(false);
      }
    }
  });

  it("customerRecords 客户维护记录：admin/operator 全量，assistant 只读（K55）", () => {
    for (const role of ["admin", "operator"] as const) {
      for (const action of ["list", "read", "create", "update", "delete"] as const) {
        expect(can(role, "customerRecords", action)).toBe(true);
      }
    }
    expect(can("assistant", "customerRecords", "list")).toBe(true);
    expect(can("assistant", "customerRecords", "read")).toBe(true);
    for (const action of ["create", "update", "delete"] as const) {
      expect(can("assistant", "customerRecords", action)).toBe(false);
    }
  });

  it("dealCommissions 成交分红：admin/operator 可配置，assistant 只读（K56）", () => {
    for (const role of ["admin", "operator"] as const) {
      for (const action of ["list", "read", "update"] as const) {
        expect(can(role, "dealCommissions", action)).toBe(true);
      }
    }
    expect(can("assistant", "dealCommissions", "list")).toBe(true);
    expect(can("assistant", "dealCommissions", "read")).toBe(true);
    expect(can("assistant", "dealCommissions", "update")).toBe(false);
  });

  it("copywriting 文案工作台：admin/operator 全量（含模板维护与生成/审计），assistant 只读（K60）", () => {
    for (const role of ["admin", "operator"] as const) {
      for (const action of ["list", "read", "create", "update", "delete"] as const) {
        expect(can(role, "copywriting", action)).toBe(true);
      }
    }
    expect(can("assistant", "copywriting", "list")).toBe(true);
    expect(can("assistant", "copywriting", "read")).toBe(true);
    for (const action of ["create", "update", "delete"] as const) {
      expect(can("assistant", "copywriting", action)).toBe(false);
    }
  });

  it("system 配置：仅 admin（K46）", () => {
    expect(can("admin", "system", "read")).toBe(true);
    expect(can("admin", "system", "update")).toBe(true);
    for (const role of ["operator", "assistant", null] as const) {
      expect(can(role, "system", "read")).toBe(false);
      expect(can(role, "system", "update")).toBe(false);
    }
  });

  it("impersonate 扮演用户：仅 admin（K49）", () => {
    expect(can("admin", "auth", "impersonate")).toBe(true);
    for (const role of ["operator", "assistant", null] as const) {
      expect(can(role, "auth", "impersonate")).toBe(false);
    }
  });

  it("授权管理（PAT 令牌）：admin 可列全部/吊销任意，其余角色 deny（K35 治理）", () => {
    expect(can("admin", "auth", "list")).toBe(true);
    expect(can("admin", "auth", "revoke")).toBe(true);
    for (const role of ["operator", "assistant", "intern", null] as const) {
      expect(can(role, "auth", "list")).toBe(false);
      expect(can(role, "auth", "revoke")).toBe(false);
    }
  });
});

// K69 实习生：对客户「按点操作」，不是「按条件取集合」
describe("intern 实习生（K69）", () => {
  it("customers 无 list（列表与导出随之 403），有 lookup 点查", () => {
    expect(can("intern", "customers", "list")).toBe(false);
    expect(can("intern", "customers", "lookup")).toBe(true);
    expect(can("intern", "customers", "read")).toBe(true);
    expect(can("intern", "customers", "create")).toBe(true);
    expect(can("intern", "customers", "update")).toBe(true);
    expect(can("intern", "customers", "delete")).toBe(false);
    expect(can("intern", "customers", "updateOwners")).toBe(false);
  });

  it("lookup 是 list 的子能力：有 list 的角色都有 lookup", () => {
    for (const role of ["admin", "operator", "assistant"] as const) {
      expect(can(role, "customers", "lookup")).toBe(true);
    }
  });

  it("materials 可读可写不可删（资料专区 / 素材库 / 文件夹）", () => {
    for (const action of ["list", "read", "create", "update"] as const) {
      expect(can("intern", "materials", action)).toBe(true);
    }
    expect(can("intern", "materials", "delete")).toBe(false);
  });

  it("customerRecords 可按客户取时间线、可新增修改，不可删", () => {
    for (const action of ["list", "read", "create", "update"] as const) {
      expect(can("intern", "customerRecords", action)).toBe(true);
    }
    expect(can("intern", "customerRecords", "delete")).toBe(false);
  });

  it("tags 词表只读", () => {
    expect(can("intern", "tags", "list")).toBe(true);
    expect(can("intern", "tags", "read")).toBe(true);
    for (const action of ["create", "update", "delete"] as const) {
      expect(can("intern", "tags", action)).toBe(false);
    }
  });

  it("其余资源全 deny（交付 / 成交 / 渠道 / 产品 / 成员 / 洞察 / 文案 / 分成 / 任务 / 系统）", () => {
    const denied: Resource[] = [
      "users",
      "channels",
      "products",
      "deals",
      "deliveries",
      "dealCommissions",
      "copywriting",
      "insights",
      "system",
      "jobs",
      "jobSchedules",
    ];
    for (const resource of denied) {
      for (const action of actionSchema.options) {
        expect(can("intern", resource, action), `can(intern, ${resource}, ${action})`).toBe(false);
      }
    }
  });
});
