import { z } from "zod";

import {
  identityRuleTargetTypeSchema,
  identityStatusSchema,
  identityValidityModeSchema,
} from "../enums.js";
import { epochMsSchema, pageQuerySchema, queryBooleanSchema } from "./common.js";

// K70 客户内部身份（会籍）体系：identity_types / identity_rules / customer_identities。
// code / groupCode 为稳定英文查询标识（小写字母开头，仅含小写字母/数字/下划线，2–40 位）；
// identity_types.code 创建后不可改，保证 API / Agent Skill / SQL 视图查询永不断裂。

export const identityCodeSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9_]{1,39}$/, "标识须以小写字母开头，仅含小写字母、数字和下划线，长度 2–40");

export const identityTypeWriteSchema = z.object({
  code: identityCodeSchema,
  name: z.string().trim().min(1, "名称必填").max(50),
  groupCode: identityCodeSchema,
  groupName: z.string().trim().min(1, "族群名称必填").max(50),
  tier: z.number().int().min(0).max(999).default(0),
  enabled: z.boolean().default(true),
});
export type IdentityTypeWrite = z.infer<typeof identityTypeWriteSchema>;

export const identityTypePatchSchema = identityTypeWriteSchema
  .omit({ code: true })
  .partial()
  .extend({ updatedAt: epochMsSchema });
export type IdentityTypePatch = z.infer<typeof identityTypePatchSchema>;

export const identityTypeListQuerySchema = pageQuerySchema.extend({
  groupCode: identityCodeSchema.optional(),
  enabled: queryBooleanSchema.optional(),
});
export type IdentityTypeListQuery = z.infer<typeof identityTypeListQuerySchema>;

export const identityRuleWriteSchema = z
  .object({
    identityTypeId: z.number().int().positive(),
    targetType: identityRuleTargetTypeSchema,
    targetId: z.number().int().positive(),
    includeGift: z.boolean().default(true),
    validityMode: identityValidityModeSchema.default("fixed"),
    startsAt: epochMsSchema.nullable().optional(),
    endsAt: epochMsSchema.nullable().optional(),
    durationMonths: z.number().int().min(1).max(120).nullable().optional(),
    enabled: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.validityMode === "delivery" && v.targetType !== "delivery_type") {
      ctx.addIssue({
        code: "custom",
        path: ["validityMode"],
        message: "「跟随交付单」仅适用于绑定交付类型的规则",
      });
    }
    if (v.validityMode === "rolling" && (v.durationMonths == null || v.durationMonths < 1)) {
      ctx.addIssue({
        code: "custom",
        path: ["durationMonths"],
        message: "「按月滚动」模式必须填写有效月数",
      });
    }
    if (v.validityMode === "fixed") {
      if (v.endsAt == null) {
        ctx.addIssue({
          code: "custom",
          path: ["endsAt"],
          message: "「固定周期」模式必须填写截止日期",
        });
      } else if (v.startsAt != null && v.endsAt < v.startsAt) {
        ctx.addIssue({
          code: "custom",
          path: ["endsAt"],
          message: "截止日期不能早于开始日期",
        });
      }
    }
  });
export type IdentityRuleWrite = z.infer<typeof identityRuleWriteSchema>;

export const identityRulePatchSchema = z
  .object({
    includeGift: z.boolean().optional(),
    validityMode: identityValidityModeSchema.optional(),
    startsAt: epochMsSchema.nullable().optional(),
    endsAt: epochMsSchema.nullable().optional(),
    durationMonths: z.number().int().min(1).max(120).nullable().optional(),
    enabled: z.boolean().optional(),
    updatedAt: epochMsSchema,
  })
  .superRefine((v, ctx) => {
    if (v.startsAt != null && v.endsAt != null && v.endsAt < v.startsAt) {
      ctx.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "截止日期不能早于开始日期",
      });
    }
  });
export type IdentityRulePatch = z.infer<typeof identityRulePatchSchema>;

export const customerIdentityUpsertSchema = z
  .object({
    identityTypeId: z.number().int().positive(),
    startsAt: epochMsSchema.nullable().optional(),
    endsAt: epochMsSchema.nullable().optional(),
    manualStatus: identityStatusSchema.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.startsAt != null && v.endsAt != null && v.endsAt < v.startsAt) {
      ctx.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "截止日期不能早于开始日期",
      });
    }
  });
export type CustomerIdentityUpsert = z.infer<typeof customerIdentityUpsertSchema>;

export const customerIdentityBatchAssignSchema = z
  .object({
    customerIds: z.array(z.number().int().positive()).min(1, "请至少选择一个客户").max(200),
    identityTypeId: z.number().int().positive(),
    startsAt: epochMsSchema.nullable().optional(),
    endsAt: epochMsSchema.nullable().optional(),
    manualStatus: identityStatusSchema.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.startsAt != null && v.endsAt != null && v.endsAt < v.startsAt) {
      ctx.addIssue({
        code: "custom",
        path: ["endsAt"],
        message: "截止日期不能早于开始日期",
      });
    }
  });
export type CustomerIdentityBatchAssign = z.infer<typeof customerIdentityBatchAssignSchema>;
