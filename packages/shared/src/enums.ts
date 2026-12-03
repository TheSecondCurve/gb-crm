import { z } from "zod";

// 枚举与 docs/design.md Appendix A.5 一一对应（全量，禁止节选）。
// 库内存英文 code；中文 label 见 labels.ts。

export const jobTitleSchema = z.enum([
  "ip",
  "partner",
  "ops",
  "assistant",
  "content",
  "other",
  "part_time_helper",
  "intern",
]);
export type JobTitle = z.infer<typeof jobTitleSchema>;

/**
 * 系统角色（登录权限；与 job_title 岗位展示无关，K10）。
 * K69 加第四档 intern（实习生）：语料/素材入库角色——对客户「按点操作」（lookup/read/create/update），不可批量取。
 */
export const systemRoleSchema = z.enum(["admin", "operator", "assistant", "intern"]);
export type SystemRole = z.infer<typeof systemRoleSchema>;

export const employmentStatusSchema = z.enum(["employed", "handing_over", "left"]);
export type EmploymentStatus = z.infer<typeof employmentStatusSchema>;

export const accountStatusSchema = z.enum(["enabled", "disabled"]);
export type AccountStatus = z.infer<typeof accountStatusSchema>;

export const platformSchema = z.enum([
  "wechat",
  "weibo",
  "xiaohongshu",
  "douyin",
  "xiaoyuzhou",
  "other",
  "bilibili",
  "xigua",
  "wechat_channels",
]);
export type Platform = z.infer<typeof platformSchema>;

export const channelTypeSchema = z.enum([
  "private",
  "public",
  "private_assistant",
  "public_assistant",
  "fixed_wechat",
]);
export type ChannelType = z.infer<typeof channelTypeSchema>;

export const accountTypeSchema = z.enum([
  "public_account",
  "private_assistant",
  "fixed_wechat",
  "wechat_group",
  "weibo_group",
  "xhs_group",
]);
export type AccountType = z.infer<typeof accountTypeSchema>;

export const channelStatusSchema = z.enum(["operating", "paused", "pending"]);
export type ChannelStatus = z.infer<typeof channelStatusSchema>;

export const productTypeSchema = z.enum([
  "c_consulting",
  "b_consulting",
  "ad_coop",
  "content_coop",
  "knowledge",
  "circle_sub",
  "campaign",
  "team_delivery",
]);
export type ProductType = z.infer<typeof productTypeSchema>;

export const productStatusSchema = z.enum(["on_sale", "off_sale", "in_dev"]);
export type ProductStatus = z.infer<typeof productStatusSchema>;

export const customerTypeSchema = z.enum([
  "guest",
  "customer",
  "company",
  "invite",
  "partner",
]);
export type CustomerType = z.infer<typeof customerTypeSchema>;

/** 客户社交媒体平台（K41，沿用原 customers 表 6 个账号字段的类型） */
export const socialPlatformSchema = z.enum([
  "wechat_channels",
  "xiaoyuzhou",
  "xiaohongshu",
  "weibo",
  "douyin",
  "other",
]);
export type SocialPlatform = z.infer<typeof socialPlatformSchema>;

/** 成交阶段（K42，对照飞书成交表「阶段」下拉，默认 gift 赠送） */
export const dealStageSchema = z.enum(["gift", "paid", "refunded", "closed"]);
export type DealStage = z.infer<typeof dealStageSchema>;

/** 交付项维度（K44：项目维度 / 客户维度——客户维度任务按客户展开，分别打勾备注） */
export const deliverableDimensionSchema = z.enum(["project", "customer"]);
export type DeliverableDimension = z.infer<typeof deliverableDimensionSchema>;

/** 交付类型分类（K44：咨询类 / 活动类 / 圈子类 / 其他类） */
export const deliveryTypeKindSchema = z.enum(["consulting", "activity", "circle", "other"]);
export type DeliveryTypeKind = z.infer<typeof deliveryTypeKindSchema>;

/** 交付类型状态（K44：有效 / 失效） */
export const deliveryTypeStatusSchema = z.enum(["active", "inactive"]);
export type DeliveryTypeStatus = z.infer<typeof deliveryTypeStatusSchema>;

/** 标签分类（K45：身份 / 阶段 / 兴趣 / 其它） */
export const tagScopeSchema = z.enum(["identity", "stage", "interest", "other"]);
export type TagScope = z.infer<typeof tagScopeSchema>;

/** 标签词表域（K58：客户画像 vs 资料检索，live unique 按域隔离） */
export const tagDomainSchema = z.enum(["customer", "material"]);
export type TagDomain = z.infer<typeof tagDomainSchema>;

/** 资料类型（K54：录音文字稿 / 文本资料全文入库；音视频/链接只存 url + 说明；K57：file 对象存储） */
export const materialKindSchema = z.enum(["transcript", "text", "audio", "video", "link", "file"]);
export type MaterialKind = z.infer<typeof materialKindSchema>;

/** 文本类：content 入库，可空后补 */
export const MATERIAL_TEXT_KINDS: readonly MaterialKind[] = ["transcript", "text"];
/** 媒体类：url 必填 */
export const MATERIAL_MEDIA_KINDS: readonly MaterialKind[] = ["audio", "video", "link"];
/** 对象存储类：multipart 上传到 materialsS3，不走 JSON POST */
export const MATERIAL_FILE_KIND: MaterialKind = "file";

/** 对象存储资料文件大小上限（32MB） */
export const MATERIAL_FILE_MAX_BYTES = 32 * 1024 * 1024;

/**
 * AI 识别状态（K63，仅 kind=file 图片有意义）：
 * pending=已入队待识别 / ready=识别完成 / failed=识别失败可重跑 / skipped=跳过（未配置 LLM 或超尺寸阈值）；
 * NULL = 从未排队（非图片 / 旧数据未回填）。
 */
export const materialAiStatusSchema = z.enum(["pending", "ready", "failed", "skipped"]);
export type MaterialAiStatus = z.infer<typeof materialAiStatusSchema>;

/** AI 识别可送模型的最大图片字节数（base64 体积膨胀，超过则跳过识别只采静态元数据；2026-11-21 8MB→16MB，覆盖手机原图） */
export const MATERIAL_AI_ENRICH_MAX_BYTES = 16 * 1024 * 1024;

/** 客户维护记录类型（K55：跟进联系 / 状态变化 / 线索意向 / 一般备注 / 其他） */
export const maintenanceKindSchema = z.enum([
  "follow_up",
  "status_change",
  "lead",
  "note",
  "other",
]);
export type MaintenanceKind = z.infer<typeof maintenanceKindSchema>;

/** payout 结算批次状态（K59：草稿可增删明细 → 锁定快照确认 → 已发放；locked 可 unlock 回 draft） */
export const payoutBatchStatusSchema = z.enum(["draft", "locked", "paid"]);
export type PayoutBatchStatus = z.infer<typeof payoutBatchStatusSchema>;

/** 文案模板维度（K60：业务背景 / 目标客群 / 主题内容 / 预期目的 / 产出类型 / 润色要求） */
export const copyDimensionSchema = z.enum([
  "background",
  "audience",
  "topic",
  "goal",
  "outputType",
  "polish",
]);
export type CopyDimension = z.infer<typeof copyDimensionSchema>;

/** 文案审计结论（K60：通过 / 注意 / 不通过） */
export const copyAuditVerdictSchema = z.enum(["pass", "warn", "fail"]);
export type CopyAuditVerdict = z.infer<typeof copyAuditVerdictSchema>;

/** 客户信号类型（K62：LLM 从客户自由文本抽取的类型化事实，8 类） */
export const signalTypeSchema = z.enum([
  "growth",
  "risk",
  "intent",
  "interest_hint",
  "need",
  "supply",
  "lifecycle",
  "sentiment",
]);
export type SignalType = z.infer<typeof signalTypeSchema>;

/** 信号出处类型（K62）：manual = 人工补录，直生 active、置信度 1 */
export const signalSourceTypeSchema = z.enum([
  "maintenance_record",
  "origin_story",
  "note",
  "transcript",
  "manual",
]);
export type SignalSourceType = z.infer<typeof signalSourceTypeSchema>;

/** 信号词表 related 边来源（K62：LLM 建新词自带 nearest / admin 手工关联） */
export const signalTopicRelationSourceSchema = z.enum(["llm", "admin"]);
export type SignalTopicRelationSource = z.infer<typeof signalTopicRelationSourceSchema>;

/** 内部身份绑定规则目标类型（K70：产品成交 / 交付类型） */
export const identityRuleTargetTypeSchema = z.enum(["product", "delivery_type"]);
export type IdentityRuleTargetType = z.infer<typeof identityRuleTargetTypeSchema>;

/** 内部身份有效期模式（K70：固定年度区间 / 跟随交付单 / 按月滚动顺延 / 长期有效） */
export const identityValidityModeSchema = z.enum(["fixed", "delivery", "rolling", "permanent"]);
export type IdentityValidityMode = z.infer<typeof identityValidityModeSchema>;

/** 客户内部身份来源（K70：规则自动同步 / 人工授予） */
export const identitySourceSchema = z.enum(["auto", "manual"]);
export type IdentitySource = z.infer<typeof identitySourceSchema>;

/** 客户内部身份状态（K70：在期 / 历史） */
export const identityStatusSchema = z.enum(["active", "expired"]);
export type IdentityStatus = z.infer<typeof identityStatusSchema>;

/** 客户内部身份筛选状态（K70：在期 / 历史 / 全部） */
export const identityStatusFilterSchema = z.enum(["active", "expired", "all"]);
export type IdentityStatusFilter = z.infer<typeof identityStatusFilterSchema>;

/** 客户权益实时状态（K71：可用待核销 / 已用完 / 已过期 / 已作废） */
export const entitlementStatusSchema = z.enum(["active", "exhausted", "expired", "voided"]);
export type EntitlementStatus = z.infer<typeof entitlementStatusSchema>;

/** 客户权益列表筛选状态（K71） */
export const entitlementStatusFilterSchema = z.enum(["active", "exhausted", "expired", "voided", "all"]);
export type EntitlementStatusFilter = z.infer<typeof entitlementStatusFilterSchema>;

/** 客户权益来源（K71：成交生成 / 手工录入·存量补录） */
export const entitlementSourceSchema = z.enum(["deal", "manual"]);
export type EntitlementSource = z.infer<typeof entitlementSourceSchema>;

/** 客户权益操作记录类型（K71 append-only 留痕） */
export const entitlementEventTypeSchema = z.enum([
  "create",
  "update",
  "redeem",
  "revoke",
  "void",
  "delete",
]);
export type EntitlementEventType = z.infer<typeof entitlementEventTypeSchema>;
