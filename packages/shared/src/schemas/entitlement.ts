import { z } from "zod";

import {
  entitlementEventTypeSchema,
  entitlementStatusFilterSchema,
} from "../enums.js";
import { csvIdListSchema, epochMsSchema, pageQuerySchema } from "./common.js";
import { identityCodeSchema } from "./identity.js";

// K71 客户权益台账（按次录入 / 调整 / 核销 / 撤销 / 作废 / 存量转化 / 操作记录）。

export const entitlementWriteSchema = z.object({
  customerId: z.number().int().positive(),
  title: z.string().trim().min(1, "权益名称必填").max(100),
  totalCount: z.number().int().min(1, "总次数至少为 1").max(999).default(1),
  dealId: z.number().int().positive().nullable().optional(),
  productId: z.number().int().positive().nullable().optional(),
  deliveryTypeId: z.number().int().positive().nullable().optional(),
  expiresAt: epochMsSchema.nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});
export type EntitlementWrite = z.infer<typeof entitlementWriteSchema>;

export const entitlementPatchSchema = z.object({
  title: z.string().trim().min(1, "权益名称必填").max(100).optional(),
  totalCount: z.number().int().min(1, "总次数至少为 1").max(999).optional(),
  productId: z.number().int().positive().nullable().optional(),
  deliveryTypeId: z.number().int().positive().nullable().optional(),
  expiresAt: epochMsSchema.nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  updatedAt: epochMsSchema,
});
export type EntitlementPatch = z.infer<typeof entitlementPatchSchema>;

export const entitlementRedeemSchema = z.object({
  quantity: z.number().int().min(1, "核销次数至少为 1").max(999).default(1),
  redeemedAt: epochMsSchema.optional(),
  deliveryId: z.number().int().positive().nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
});
export type EntitlementRedeem = z.infer<typeof entitlementRedeemSchema>;

export const entitlementRevokeSchema = z.object({
  reason: z.string().trim().min(1, "撤销原因必填").max(200),
});
export type EntitlementRevoke = z.infer<typeof entitlementRevokeSchema>;

export const entitlementVoidSchema = z.object({
  reason: z.string().trim().min(1, "作废原因必填").max(200),
});
export type EntitlementVoid = z.infer<typeof entitlementVoidSchema>;

export const entitlementConvertSchema = z.object({
  /** 缺省或空数组不传时转化全部候选；传入则只转化所选成交 id */
  dealIds: z.array(z.number().int().positive()).max(500).optional(),
});
export type EntitlementConvert = z.infer<typeof entitlementConvertSchema>;

export const entitlementListQuerySchema = pageQuerySchema.extend({
  /** 默认 active（未交付待核销） */
  status: entitlementStatusFilterSchema.default("active"),
  customerId: z.coerce.number().int().positive().optional(),
  /** 交付详情页批量查询场次内所有客户的待核销权益 */
  customerIds: csvIdListSchema.optional(),
  ownerId: z.coerce.number().int().positive().optional(),
  identityGroup: identityCodeSchema.optional(),
  productId: z.coerce.number().int().positive().optional(),
  deliveryTypeId: z.coerce.number().int().positive().optional(),
  dealId: z.coerce.number().int().positive().optional(),
  /** 快到期筛选：剩余 N 天内到期（含今天，仅未过期） */
  expiringWithinDays: z.coerce.number().int().min(1).max(365).optional(),
});
export type EntitlementListQuery = z.infer<typeof entitlementListQuerySchema>;

// K73 客户 × 权益矩阵：客户行分页，权益列全局返回；格子直接维护 active 剩余次数。
export const entitlementMatrixQuerySchema = pageQuerySchema.extend({
  customerId: z.coerce.number().int().positive().optional(),
  ownerId: z.coerce.number().int().positive().optional(),
  identityGroup: identityCodeSchema.optional(),
});
export type EntitlementMatrixQuery = z.infer<typeof entitlementMatrixQuerySchema>;

export const entitlementMatrixCellPatchSchema = z.object({
  title: z.string().trim().min(1, "权益名称必填").max(100),
  remainingCount: z.number().int().min(0, "剩余次数不能小于 0").max(999_999),
  /** 该客户全部 live 权益的聚合版本；由矩阵 GET / 上次成功响应提供 */
  version: z.string().trim().min(1).max(128),
});
export type EntitlementMatrixCellPatch = z.infer<typeof entitlementMatrixCellPatchSchema>;

export const entitlementEventListQuerySchema = pageQuerySchema.extend({
  entitlementId: z.coerce.number().int().positive().optional(),
  customerId: z.coerce.number().int().positive().optional(),
  eventType: entitlementEventTypeSchema.optional(),
  createdById: z.coerce.number().int().positive().optional(),
  startDate: z.coerce.number().int().optional(),
  endDate: z.coerce.number().int().optional(),
});
export type EntitlementEventListQuery = z.infer<typeof entitlementEventListQuerySchema>;
