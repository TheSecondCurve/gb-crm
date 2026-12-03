import type {
  AccountStatus,
  AccountType,
  ChannelStatus,
  ChannelType,
  CopyAuditVerdict,
  CopyDimension,
  CustomerType,
  DealStage,
  DeliverableDimension,
  DeliveryTypeKind,
  DeliveryTypeStatus,
  EmploymentStatus,
  EntitlementEventType,
  EntitlementSource,
  EntitlementStatus,
  EntitlementStatusFilter,
  IdentityRuleTargetType,
  IdentitySource,
  IdentityStatus,
  IdentityStatusFilter,
  IdentityValidityMode,
  JobTitle,
  MaintenanceKind,
  MaterialAiStatus,
  MaterialKind,
  Platform,
  PayoutBatchStatus,
  ProductStatus,
  ProductType,
  SignalSourceType,
  SignalType,
  SocialPlatform,
  SystemRole,
  TagDomain,
  TagScope,
} from "./enums.js";
import type { TokenScope } from "./schemas/auth.js";

// code → 中文 label，全量对应 docs/design.md Appendix A.5（K11：禁止节选）。

export const jobTitleLabels: Record<JobTitle, string> = {
  ip: "IP",
  partner: "合伙人",
  ops: "运营",
  assistant: "助理",
  content: "内容",
  other: "其他",
  part_time_helper: "兼职小助手",
  intern: "实习生",
};

export const systemRoleLabels: Record<SystemRole, string> = {
  admin: "管理员",
  operator: "团队运营",
  assistant: "兼职助手",
  intern: "实习生",
};

export const employmentStatusLabels: Record<EmploymentStatus, string> = {
  employed: "在职",
  handing_over: "交接中",
  left: "已离职",
};

export const accountStatusLabels: Record<AccountStatus, string> = {
  enabled: "有效",
  disabled: "失效",
};

export const platformLabels: Record<Platform, string> = {
  wechat: "微信",
  weibo: "微博",
  xiaohongshu: "小红书",
  douyin: "抖音",
  xiaoyuzhou: "小宇宙",
  other: "其他",
  bilibili: "Bilibili",
  xigua: "西瓜视频",
  wechat_channels: "微信视频号",
};

export const channelTypeLabels: Record<ChannelType, string> = {
  private: "私域",
  public: "公域",
  private_assistant: "私域助手号",
  public_assistant: "公域助手号",
  fixed_wechat: "固定微信",
};

export const accountTypeLabels: Record<AccountType, string> = {
  public_account: "公域账号",
  private_assistant: "私域助手号",
  fixed_wechat: "固定微信",
  wechat_group: "微信群",
  weibo_group: "微博群",
  xhs_group: "小红书群",
};

export const channelStatusLabels: Record<ChannelStatus, string> = {
  operating: "运营中",
  paused: "暂停",
  pending: "待开通",
};

export const productTypeLabels: Record<ProductType, string> = {
  c_consulting: "C端咨询",
  b_consulting: "B端咨询",
  ad_coop: "广告合作",
  content_coop: "内容合作",
  knowledge: "知识付费",
  circle_sub: "圈子订阅",
  campaign: "运营活动",
  team_delivery: "团队交付",
};

export const productStatusLabels: Record<ProductStatus, string> = {
  on_sale: "在售",
  off_sale: "停售",
  in_dev: "开发中",
};

export const customerTypeLabels: Record<CustomerType, string> = {
  guest: "嘉宾",
  customer: "客户",
  company: "企业",
  invite: "邀请",
  partner: "合作伙伴",
};

export const socialPlatformLabels: Record<SocialPlatform, string> = {
  wechat_channels: "视频号",
  xiaoyuzhou: "小宇宙",
  xiaohongshu: "小红书",
  weibo: "微博",
  douyin: "抖音",
  other: "其他",
};

export const dealStageLabels: Record<DealStage, string> = {
  gift: "赠送",
  paid: "已付款",
  refunded: "退款",
  closed: "已关闭",
};

export const deliverableDimensionLabels: Record<DeliverableDimension, string> = {
  project: "项目",
  customer: "客户",
};

export const deliveryTypeKindLabels: Record<DeliveryTypeKind, string> = {
  consulting: "咨询类",
  activity: "活动类",
  circle: "圈子类",
  other: "其他类",
};

export const deliveryTypeStatusLabels: Record<DeliveryTypeStatus, string> = {
  active: "有效",
  inactive: "失效",
};

export const tagScopeLabels: Record<TagScope, string> = {
  identity: "身份",
  stage: "阶段",
  interest: "兴趣",
  other: "其它",
};

export const tagDomainLabels: Record<TagDomain, string> = {
  customer: "客户",
  material: "资料",
};

export const materialKindLabels: Record<MaterialKind, string> = {
  transcript: "录音文字稿",
  text: "文本资料",
  audio: "音频",
  video: "视频",
  link: "其他链接",
  file: "对象存储",
};

/** AI 识别状态（K63） */
export const materialAiStatusLabels: Record<MaterialAiStatus, string> = {
  pending: "识别中",
  ready: "已识别",
  failed: "识别失败",
  skipped: "已跳过",
};

export const maintenanceKindLabels: Record<MaintenanceKind, string> = {
  follow_up: "跟进联系",
  status_change: "状态变化",
  lead: "线索意向",
  note: "一般备注",
  other: "其他",
};

/** payout 结算批次状态（K59） */
export const payoutBatchStatusLabels: Record<PayoutBatchStatus, string> = {
  draft: "草稿",
  locked: "已锁定",
  paid: "已发放",
};

/** Agent PAT 令牌范围（K35/K68）：read = 只读；write = 走 REST，仍受 can() 约束；corpus = 语料同步专用且永不过期 */
export const tokenScopeLabels: Record<TokenScope, string> = {
  read: "只读",
  write: "读写",
  corpus: "语料同步",
};

/** 文案模板维度（K60） */
export const copyDimensionLabels: Record<CopyDimension, string> = {
  background: "业务背景",
  audience: "目标客群",
  topic: "主题内容",
  goal: "预期目的",
  outputType: "产出类型",
  polish: "润色要求",
};

/** 文案审计结论（K60） */
export const copyAuditVerdictLabels: Record<CopyAuditVerdict, string> = {
  pass: "通过",
  warn: "注意",
  fail: "不通过",
};

/** 客户信号类型（K62） */
export const signalTypeLabels: Record<SignalType, string> = {
  growth: "成长信号",
  risk: "风险信号",
  intent: "明确意向",
  interest_hint: "兴趣提示",
  need: "需求",
  supply: "供给",
  lifecycle: "人生节点",
  sentiment: "情感倾向",
};

/** 信号出处类型（K62） */
export const signalSourceTypeLabels: Record<SignalSourceType, string> = {
  maintenance_record: "维护记录",
  origin_story: "来历",
  note: "备注",
  transcript: "场次语料",
  manual: "人工补录",
};

/** 内部身份绑定规则目标类型（K70） */
export const identityRuleTargetTypeLabels: Record<IdentityRuleTargetType, string> = {
  product: "产品成交",
  delivery_type: "交付类型",
};

/** 内部身份有效期模式（K70） */
export const identityValidityModeLabels: Record<IdentityValidityMode, string> = {
  fixed: "固定周期",
  delivery: "跟随交付单",
  rolling: "按月滚动",
  permanent: "长期有效",
};

/** 客户内部身份来源（K70） */
export const identitySourceLabels: Record<IdentitySource, string> = {
  auto: "自动同步",
  manual: "人工授予",
};

/** 客户内部身份状态（K70） */
export const identityStatusLabels: Record<IdentityStatus, string> = {
  active: "在期",
  expired: "历史",
};

/** 客户内部身份筛选状态（K70） */
export const identityStatusFilterLabels: Record<IdentityStatusFilter, string> = {
  active: "在期",
  expired: "历史",
  all: "全部",
};

/** 客户权益状态（K71） */
export const entitlementStatusLabels: Record<EntitlementStatus, string> = {
  active: "待核销",
  exhausted: "已用完",
  expired: "已过期",
  voided: "已作废",
};

/** 客户权益列表筛选状态（K71） */
export const entitlementStatusFilterLabels: Record<EntitlementStatusFilter, string> = {
  active: "待核销",
  exhausted: "已用完",
  expired: "已过期",
  voided: "已作废",
  all: "全部",
};

/** 客户权益来源（K71） */
export const entitlementSourceLabels: Record<EntitlementSource, string> = {
  deal: "成交转入",
  manual: "手工录入",
};

/** 客户权益操作记录类型（K71） */
export const entitlementEventTypeLabels: Record<EntitlementEventType, string> = {
  create: "录入权益",
  update: "调整权益",
  redeem: "核销权益",
  revoke: "撤销核销",
  void: "作废权益",
  delete: "删除权益",
};
