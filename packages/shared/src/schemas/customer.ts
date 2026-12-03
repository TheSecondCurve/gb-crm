import { z } from "zod";

import {
  customerTypeSchema,
  identityStatusFilterSchema,
  socialPlatformSchema,
} from "../enums.js";
import { csvIdListSchema, epochMsSchema, pageQuerySchema } from "./common.js";
import { identityCodeSchema } from "./identity.js";

const nullableText = z.string().nullable();

const idArraySchema = z.array(z.number().int().positive());

// 字段与 0000_init.sql customers 表列对应（camelCase）。
export const customerWriteSchema = z.object({
  nickname: z.string().min(1),
  realName: nullableText.optional(),
  title: nullableText.optional(),
  phone: nullableText.optional(),
  wechat: nullableText.optional(),
  country: nullableText.optional(),
  city: nullableText.optional(),
  // K48：行业（画像与 AI 打标输入）
  industry: nullableText.optional(),
  originStory: nullableText.optional(),
  notes: nullableText.optional(),
  customerType: customerTypeSchema.default("customer"),
  wechatOpenid: nullableText.optional(),
  lastFollowedAt: z.number().int().nullable().optional(),
  // 归属人单值（K39）：可空标量，缺席=不动，null=清空
  ownerId: z.number().int().positive().nullable().optional(),
  // 关系数组（K24）：缺席=不动；[]=清空；[ids]=事务内整表替换
  // 社交账号（K41）：值数组 { platform, account }，缺席=不动；[]=清空
  socialAccounts: z
    .array(z.object({ platform: socialPlatformSchema, account: z.string().min(1) }))
    .optional(),
  sourceChannelIds: idArraySchema.optional(),
  // 标签（K45）：缺席=不动；[]=清空；[ids]=事务内整表替换
  tagIds: idArraySchema.optional(),
});
export type CustomerWrite = z.infer<typeof customerWriteSchema>;

// PATCH 内核（K24）：.partial() 只表示键可缺席，实现不得把缺席键绑成 SQL NULL。
export const customerPatchSchema = customerWriteSchema
  .partial()
  .extend({ updatedAt: epochMsSchema });
export type CustomerPatch = z.infer<typeof customerPatchSchema>;

export const customerSortSchema = z.enum(["updatedAt", "createdAt", "nickname"]);

export const customerListQuerySchema = pageQuerySchema.extend({
  sort: customerSortSchema.optional(),
  customerType: customerTypeSchema.optional(),
  ownerId: z.coerce.number().int().positive().optional(),
  channelId: z.coerce.number().int().positive().optional(),
  // K45：按标签筛选（单值等值，UI 一个下拉）
  tagId: z.coerce.number().int().positive().optional(),
  // K70：多标签 AND 过滤（逗号分隔 id）
  tagIds: csvIdListSchema.optional(),
  // K70：按内部身份筛选（族群 groupCode / 细分 code / 自动识别 identityKey + 在期/历史/全部）
  identityGroup: identityCodeSchema.optional(),
  identity: identityCodeSchema.optional(),
  identityKey: identityCodeSchema.optional(),
  identityStatus: identityStatusFilterSchema.optional(),
  // K71：按未交付权益筛选（active = 存在待核销权益；all = 曾有任意权益记录）
  entitlementStatus: z.enum(["active", "all"]).optional(),
});
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;

/**
 * K69 客户点查（GET /customers/lookup，ACL `customers.lookup`）：
 * 给「入库时要选人、但不能批量取客户」的角色（intern）用。与列表同一模糊 WHERE，但
 * q 必填且去空格后 ≥2 字、pageSize ≤10、响应只回脱敏投影——不给泛条件入口。
 * 列表专属过滤（ownerId / channelId / tagId / customerType / sort）有意不收。
 */
export const customerLookupQuerySchema = pageQuerySchema.extend({
  q: z.string().trim().min(2, "请输入至少 2 个字").max(200),
  pageSize: z.coerce.number().int().min(1).max(10).default(10),
});
export type CustomerLookupQuery = z.infer<typeof customerLookupQuerySchema>;

/** K51 批量打标任务结果（存入 background_jobs.result）：逐客户串行，LLM 失败收集明细 */
export const tagFailureSchema = z.object({
  customerId: z.number().int(),
  nickname: z.string(),
  message: z.string(),
});
export type TagFailure = z.infer<typeof tagFailureSchema>;

export const bulkTagGenerateResultSchema = z.object({
  total: z.number().int(),
  succeeded: z.number().int(),
  failed: z.number().int(),
  failures: z.array(tagFailureSchema).default([]),
  /** K51：任务被取消时提前结束（isCancelled 回调触发） */
  cancelled: z.boolean().default(false),
});
export type BulkTagGenerateResult = z.infer<typeof bulkTagGenerateResultSchema>;
