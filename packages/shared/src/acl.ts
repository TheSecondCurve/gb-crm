import { z } from "zod";

import type { SystemRole } from "./enums.js";

export type { SystemRole } from "./enums.js";

export const resourceSchema = z.enum([
  "users",
  "channels",
  "products",
  "customers",
  "deals",
  "deliveries",
  "entitlements",
  "tags",
  "identities",
  "materials",
  "customerRecords",
  "dealCommissions",
  "copywriting",
  "insights",
  "system",
  "jobs",
  "jobSchedules",
  "auth",
]);
export type Resource = z.infer<typeof resourceSchema>;

export const actionSchema = z.enum([
  "list",
  "read",
  // K69：客户点查（GET /customers/lookup）——list 的子能力，给「要选人但不能批量取客户」的角色
  "lookup",
  "create",
  "update",
  "delete",
  "updateRole",
  "setPassword",
  "updateOwners",
  "updateIdentities",
  "readChannelSecrets",
  "updateChannelSecrets",
  "impersonate",
  "cancel",
  "cancelAny",
  "revoke",
]);
export type Action = z.infer<typeof actionSchema>;

// 穷举矩阵（docs/design.md §6）；缺席 = deny。
// auth.setPassword = 改自己密码（PATCH /auth/password）；users.setPassword = 管理员设他人密码。
// auth.impersonate = 扮演用户（K49，仅 admin）：切换当前 cookie session 的身份，用于测试「我的运营」。
const ALL_CHANNEL_ACTIONS: readonly Action[] = [
  "list",
  "read",
  "create",
  "update",
  "delete",
  "readChannelSecrets",
  "updateChannelSecrets",
];
const ALL_PRODUCT_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// customers：lookup 是 list 的子能力（点查：必须带 q、≤10 条、联系方式脱敏），有 list 的角色都给
const ALL_CUSTOMER_ACTIONS: readonly Action[] = [
  "list",
  "lookup",
  "read",
  "create",
  "update",
  "delete",
  "updateOwners",
  "updateIdentities",
];
const ALL_DEAL_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// K44：交付相关（类型/交付单/交付项/任务）统一归 deliveries 一个 resource
const ALL_DELIVERY_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// K71：客户权益台账（录入/核销/撤销/作废/删除/存量转化/操作记录）——admin/operator 全量，assistant 只读，intern 缺席
const ALL_ENTITLEMENT_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// K45：标签词表——admin 可维护，operator/assistant 只读（读词表用于筛选与总览页）
const ALL_TAG_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// K70：客户内部身份定义与自动规则——admin 可维护，其余角色只读（客户级人工赋予走 customers.updateIdentities）
const ALL_IDENTITY_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// K54：交付资料——admin/operator 全量，assistant 只读（同 deliveries）
const ALL_MATERIAL_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// K55：客户维护记录（时序时间线）——admin/operator 全量，assistant 只读（同 deals/deliveries/materials）
const ALL_CUSTOMER_RECORD_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// K56：成交分成（财务）——admin/operator 可查看+配置，assistant 只读（同 deals 角色边界）。
// 默认方案（commissionDefault）走 system 资源（仅 admin），admin 在此矩阵不额外区分。
const ALL_DEAL_COMMISSION_ACTIONS: readonly Action[] = ["list", "read", "update"];
// K60：文案工作台（提示词模板 + 生成/审计 + 已保存文案）——admin/operator 全量，assistant 只读。
// 提示词模板是运营内容资产，operator 可维护（不同于 tags 客户词表的 admin-only 治理）；
// generate/audit 端点挂 create 动作。
const ALL_COPYWRITING_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];
// K62：客户洞察（透视台/决策台/信号）——admin/operator 可用，assistant 默认不可见
//（含金额聚合与风险/情感等敏感信号浓缩；如需放开走 pageAccess 同源的配置评估，不进矩阵）。
const ALL_INSIGHTS_ACTIONS: readonly Action[] = ["list", "read", "create", "update"];
// K46：系统配置（LLM 打标）——仅 admin
const SYSTEM_ACTIONS: readonly Action[] = ["read", "update"];
// K51：后台任务——全角色可创建/查看/取消自己的；取消他人任务需 cancelAny（仅 admin）。
// 任务数据全角色可见（内网、参数不敏感，非行级 ACL 收紧）；业务型权限按任务类型在创建时校验。
const ALL_JOB_ACTIONS: readonly Action[] = ["list", "read", "create", "cancel", "cancelAny"];
// K52：定时任务调度定义——仅 admin（自动触发批量打标等写操作，属高权限能力）。
const ALL_JOB_SCHEDULE_ACTIONS: readonly Action[] = ["list", "read", "create", "update", "delete"];

const MATRIX: Record<SystemRole, Readonly<Partial<Record<Resource, readonly Action[]>>>> = {
  admin: {
    users: ["list", "read", "create", "update", "delete", "updateRole", "setPassword"],
    channels: ALL_CHANNEL_ACTIONS,
    products: ALL_PRODUCT_ACTIONS,
    customers: ALL_CUSTOMER_ACTIONS,
    deals: ALL_DEAL_ACTIONS,
    deliveries: ALL_DELIVERY_ACTIONS,
    entitlements: ALL_ENTITLEMENT_ACTIONS,
    tags: ALL_TAG_ACTIONS,
    identities: ALL_IDENTITY_ACTIONS,
    materials: ALL_MATERIAL_ACTIONS,
    customerRecords: ALL_CUSTOMER_RECORD_ACTIONS,
    dealCommissions: ALL_DEAL_COMMISSION_ACTIONS,
    copywriting: ALL_COPYWRITING_ACTIONS,
    insights: ALL_INSIGHTS_ACTIONS,
    system: SYSTEM_ACTIONS,
    jobs: ALL_JOB_ACTIONS,
    jobSchedules: ALL_JOB_SCHEDULE_ACTIONS,
    // K49：扮演用户（act as user）仅 admin
    // 授权管理（PAT 令牌）：admin 可查看全部/吊销任意（K35 后台治理）
    auth: ["setPassword", "impersonate", "list", "revoke"],
  },
  operator: {
    // users 全部写操作仅 admin（operator 只能 list/read）
    users: ["list", "read"],
    channels: ALL_CHANNEL_ACTIONS,
    products: ALL_PRODUCT_ACTIONS,
    customers: ALL_CUSTOMER_ACTIONS,
    deals: ALL_DEAL_ACTIONS,
    deliveries: ALL_DELIVERY_ACTIONS,
    entitlements: ALL_ENTITLEMENT_ACTIONS,
    tags: ["list", "read"],
    identities: ["list", "read"],
    materials: ALL_MATERIAL_ACTIONS,
    customerRecords: ALL_CUSTOMER_RECORD_ACTIONS,
    dealCommissions: ALL_DEAL_COMMISSION_ACTIONS,
    copywriting: ALL_COPYWRITING_ACTIONS,
    insights: ALL_INSIGHTS_ACTIONS,
    jobs: ["list", "read", "create", "cancel"],
    auth: ["setPassword"],
  },
  assistant: {
    // K31：assistant 不能 customers.updateOwners、不能 readChannelSecrets / updateChannelSecrets。
    // K69：customers.create 放开（K31 的 create 半条作废）——助手与实习生入库语料时可直接新建客户
    // K42/K44：成交与交付相关只读（list/read）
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
  // K69 实习生：语料/素材入库角色。对客户「按点操作」而不是「按条件取集合」——
  // 只给 lookup 点查、不给 list（客户列表页与全部 xlsx 导出随之 403）；
  // 素材可增改不可删；交付/成交/渠道/成员/洞察等一律缺席（= deny）。
  // SQL 端点（agent/routes）与语料同步端点（corpus/routes）另按角色整体拒绝，不走本矩阵。
  intern: {
    customers: ["lookup", "read", "create", "update"],
    customerRecords: ["list", "read", "create", "update"],
    tags: ["list", "read"],
    identities: ["list", "read"],
    materials: ["list", "read", "create", "update"],
    auth: ["setPassword"],
  },
};

/** 穷举矩阵；缺席 = deny。role===null → false（K23） */
export function can(role: SystemRole | null, resource: Resource, action: Action): boolean {
  if (role === null) return false;
  return MATRIX[role][resource]?.includes(action) ?? false;
}
