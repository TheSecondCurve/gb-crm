// API DTO 类型（与 apps/api/src/modules/*/assemble.ts 的输出一一对应；K21 camelCase）。
// GET list 项 = GET one = PATCH/POST 响应（含 expansions）；passwordHash / deletedAt 永不出现在 JSON。

export interface UserRefDto {
  id: number;
  nickname: string;
}

export interface ChannelRefDto {
  id: number;
  name: string;
}

export interface CustomerDto {
  id: number;
  nickname: string;
  realName: string | null;
  title: string | null;
  phone: string | null;
  wechat: string | null;
  country: string | null;
  city: string | null;
  /** K48：行业 */
  industry: string | null;
  originStory: string | null;
  notes: string | null;
  customerType: string;
  wechatOpenid: string | null;
  lastFollowedAt: number | null;
  socialAccounts: { platform: string; account: string }[];
  /** K45：标签展开（按 sort,name 排序） */
  tags: TagRefDto[];
  /** K70：客户内部身份（在期优先 + tier 降序） */
  identities?: CustomerIdentityDto[];
  owner: UserRefDto | null;
  sourceChannels: ChannelRefDto[];
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K69 客户点查投影（GET /customers/lookup）：只够「把人选出来」，联系方式脱敏 */
export interface CustomerLookupDto {
  id: number;
  nickname: string;
  customerType: string;
  city: string | null;
  phoneMasked: string | null;
  wechatMasked: string | null;
}

/** K45 客户标签 ref */
export interface TagRefDto {
  id: number;
  name: string;
  scope: string;
}

/** K45 标签词表项（设置页 CRUD）；K58：`domain` 分域（customer/material） */
export interface TagDto extends TagRefDto {
  domain: string;
  sort: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K70 客户内部身份定义 */
export interface IdentityTypeDto {
  id: number;
  code: string;
  name: string;
  groupCode: string;
  groupName: string;
  tier: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** K70 内部身份自动绑定规则 */
export interface IdentityRuleDto {
  id: number;
  identityTypeId: number;
  identityCode: string | null;
  identityName: string | null;
  targetType: "product" | "delivery_type";
  targetId: number;
  targetName: string | null;
  includeGift: boolean;
  validityMode: "fixed" | "delivery" | "rolling" | "permanent";
  startsAt: number | null;
  endsAt: number | null;
  durationMonths: number | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

/** K70 客户持有的内部身份（带实时推导的在期/历史状态） */
export interface CustomerIdentityDto {
  id: number;
  identityTypeId: number;
  code: string;
  name: string;
  groupCode: string;
  groupName: string;
  tier: number;
  status: "active" | "expired";
  startsAt: number | null;
  endsAt: number | null;
  source: "auto" | "manual";
  manualStatus: "active" | "expired" | null;
  evidence: { dealIds: number[]; deliveryIds: number[] } | null;
  note: string | null;
  updatedAt: number;
}

export interface IdentityGroupSummaryDto {
  groupCode: string;
  groupName: string;
  activeCount: number;
  expiredCount: number;
  totalCount: number;
}

export interface IdentityTypeSummaryDto {
  id: number;
  code: string;
  name: string;
  groupCode: string;
  groupName: string;
  tier: number;
  enabled: boolean;
  activeCount: number;
  expiredCount: number;
  totalCount: number;
}

export interface IdentitiesSummaryDto {
  groups: IdentityGroupSummaryDto[];
  identities: IdentityTypeSummaryDto[];
}

/** K46 LLM 打标配置（apiKey 只回掩码） */
export interface AiConfigDto {
  provider: string | null;
  baseUrl: string | null;
  model: string | null;
  apiKeySet: boolean;
  apiKeyMasked: string | null;
}

/** K60+ 文案工作台 system prompt（未配置回退内置默认，customized=false 表示全默认） */
export interface CopywritingPromptsDto {
  generateSystemPrompt: string;
  auditSystemPrompt: string;
  reviewSystemPrompt: string;
  customized: boolean;
  updatedAt: number | null;
  updatedBy: number | null;
}

/** K60++ 文案专用 LLM（apiKey 只回掩码；dedicatedReady=false 时文案三端点回退系统 LLM） */
export interface CopywritingLlmDto {
  provider: string | null;
  baseUrl: string | null;
  model: string | null;
  apiKeySet: boolean;
  apiKeyMasked: string | null;
  dedicatedReady: boolean;
  updatedAt: number | null;
  updatedBy: number | null;
}

/** K53 S3 兼容对象存储远程备份配置（secretAccessKey 只回掩码） */
export interface S3ConfigDto {
  enabled: boolean;
  endpoint: string | null;
  region: string | null;
  bucket: string | null;
  prefix: string | null;
  accessKeyId: string | null;
  secretKeySet: boolean;
  secretKeyMasked: string | null;
  keep: number;
}

/** K57 资料存储（无 keep） */
export interface MaterialsS3ConfigDto {
  enabled: boolean;
  endpoint: string | null;
  region: string | null;
  bucket: string | null;
  prefix: string | null;
  accessKeyId: string | null;
  secretKeySet: boolean;
  secretKeyMasked: string | null;
}

/** K61 工作台分发（无 keep） */
export interface WorkbenchS3ConfigDto {
  enabled: boolean;
  endpoint: string | null;
  region: string | null;
  bucket: string | null;
  prefix: string | null;
  accessKeyId: string | null;
  secretKeySet: boolean;
  secretKeyMasked: string | null;
}

/** K50 批量生成标签结果（逐客户串行，LLM 失败跳过计数） */
export interface BulkTagGenerateResultDto {
  total: number;
  succeeded: number;
  failed: number;
}

/** K51 后台任务进度 */
export interface JobProgressDto {
  processed: number;
  total: number;
  succeeded: number;
  failed: number;
}

/** K51 后台任务失败明细（批量打标 = 单个客户 LLM 失败） */
export interface JobFailureDto {
  customerId: number;
  nickname: string;
  message: string;
}

/** K51 后台任务（manual/scheduled 触发，queued→running→succeeded|partial|failed|cancelled） */
export interface BackgroundJobDto {
  id: number;
  type: string;
  typeLabel: string | null;
  params: Record<string, unknown>;
  status: string;
  progress: JobProgressDto;
  result: Record<string, unknown> | null;
  error: string | null;
  trigger: string;
  triggerSpec: string | null;
  createdBy: UserRefDto | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

/** K52 定时任务：调度定义（cron 表达式 + 任务类型 + params + 启停 + last/next run）。仅 admin。 */
export interface JobScheduleDto {
  id: number;
  type: string;
  typeLabel: string | null;
  params: Record<string, unknown>;
  cron: string;
  enabled: boolean;
  lastRunAt: number | null;
  nextRunAt: number | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K52 可被调度的任务类型选项（GET /job-schedules/types） */
export interface JobScheduleTypeOptionDto {
  type: string;
  label: string;
}

/** K47 客户总览 */
export interface CustomerStatsDto {
  dealCount: number;
  paidTotalCents: number;
  lastDealAt: number | null;
  /** K54：关联资料数 */
  materialCount: number;
  /** K55：该客户维护记录数 */
  maintenanceRecordCount: number;
}

export interface CustomerOverviewDto {
  customer: CustomerDto;
  stats: CustomerStatsDto;
  deals: DealDto[];
  circles: DeliveryDto[];
  /** K54：关联资料 */
  materials: MaterialDto[];
  /** K55：该客户维护记录（happenedAt desc，最新在前） */
  maintenanceRecords: CustomerMaintenanceRecordDto[];
}

/** K55 客户维护记录（时序时间线） */
export interface CustomerMaintenanceRecordDto {
  id: number;
  customerId: number;
  kind: string;
  /** epoch ms UTC；记录对应的时间点（可回补） */
  happenedAt: number;
  content: string | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K56 成交分红：单个成交人的分成项（金额单位为分） */
export interface CommissionItemDto {
  userId: number;
  nickname: string | null;
  /** 占分红池的内部分配比例（0~1） */
  percentage: number;
  /** 该成交人分成金额（分）：round(分红池 × percentage)；分红池不可算 → null */
  amountCents: number | null;
}

/** v2 payout：一笔成交的一个支付期 */
export interface DealPayoutDto {
  seq: number;
  /** 支付期（epoch ms UTC） */
  payoutDate: number;
  /** 占分红池比例（0~1） */
  rate: number;
  /** 支付金额（分）：round(分红池 × rate) */
  amountCents: number;
  status: "pending" | "paid";
  paidAt: number | null;
}

/** K56 v2 成交分红：一笔成交的最终分成（未配置=套默认方案） */
export interface DealCommissionDto {
  dealId: number;
  customer: DealCustomerRefDto | null;
  /** 客户归属人（软删 → null） */
  customerOwner: UserRefDto | null;
  /** 成交产品（软删/无产品 → null） */
  product: { id: number; name: string } | null;
  owner: UserRefDto | null;
  stage: string;
  orderNo: string | null;
  /** 支付信息备注（同 deals） */
  paymentRemark: string | null;
  dealDate: number;
  /** 交付日期（可空） */
  deliveryDate: number | null;
  /** 金额，整数分（K13）；null = 未填 */
  amountCents: number | null;
  /** 税后金额比例 0~1；null = 未填 */
  afterTaxRatio: number | null;
  /** 有效总比例（成交覆盖 → 产品默认 → 全局默认） */
  totalRatio: number;
  /** 成交单独覆盖的总比例（可空） */
  dealCommissionRatio: number | null;
  /** 产品默认总比例（可空） */
  productCommissionRatio: number | null;
  /** 税后基数（分）：round(amountCents × afterTaxRatio)；缺一 → null */
  baseAmountCents: number | null;
  /** 分红池（分）：round(税后基数 × totalRatio)；基数不可算 → null */
  poolAmountCents: number | null;
  /** 是否已被特殊配置（false = 套默认方案） */
  isCustomized: boolean;
  items: CommissionItemDto[];
  /** Σ items.percentage */
  totalPercentage: number;
  /** Σ items.amountCents；分红池不可算 → null */
  totalAmountCents: number | null;
  /** v2 payout：最多 2 个支付期 */
  payouts: DealPayoutDto[];
}

/** K56 全局默认方案规则（source=user 时 userId 必填） */
export interface CommissionDefaultRuleDto {
  source: "owner" | "dealOwner" | "user";
  percentage: number;
  userId?: number;
}

export interface CommissionDefaultDto {
  /** v2：全局默认分红总比例（0~1） */
  totalRatio: number;
  rules: CommissionDefaultRuleDto[];
}

/** K59 payout 结算批次：列表行（金额整数分，时间 epoch ms） */
export interface PayoutBatchRowDto {
  id: number;
  name: string;
  rangeStart: number;
  rangeEnd: number;
  status: "draft" | "locked" | "paid";
  itemCount: number;
  totalAmountCents: number;
  lockedAt: number | null;
  paidAt: number | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
}

/** K59 批次明细的人均分摊（locked/paid 为快照） */
export interface PayoutBatchShareDto {
  userId: number;
  nickname: string | null;
  amountCents: number;
}

/** K59 批次明细行：按 (dealId, seq) 引用 deal_payouts */
export interface PayoutBatchItemDto {
  id: number;
  dealId: number;
  seq: number;
  customer: { id: number; nickname: string } | null;
  product: { id: number; name: string } | null;
  owner: UserRefDto | null;
  customerOwner: UserRefDto | null;
  dealDate: number;
  /** 成交月份（上海时区 YYYY-MM） */
  dealMonth: string;
  dealAmountCents: number | null;
  payoutDate: number;
  /** 占分红池比例（0~1） */
  rate: number;
  /** 期金额（分） */
  payoutAmountCents: number;
  /** 底层 payout 状态：missing = 被 PUT 冲掉 */
  payoutStatus: "pending" | "paid" | "missing";
  /** 底层 payout 已变化（行被冲掉或已 paid），draft 展示实时值时为 true */
  stale: boolean;
  shares: PayoutBatchShareDto[];
}

/** K59 批次人员汇总：按参与人聚合（按 totalAmountCents 降序） */
export interface PayoutBatchSummaryEntryDto {
  userId: number;
  nickname: string | null;
  totalAmountCents: number;
  byMonth: { month: string; amountCents: number }[];
  byProduct: { productId: number | null; productName: string | null; amountCents: number }[];
}

/** K59 批次详情 */
export interface PayoutBatchDetailDto {
  batch: PayoutBatchRowDto;
  items: PayoutBatchItemDto[];
  summary: PayoutBatchSummaryEntryDto[];
}

/** K59 待发 payout 候选（Item 字段 + 活跃批次占用标注；无批次明细 id） */
export type PayoutBatchCandidateDto = Omit<PayoutBatchItemDto, "id"> & {
  activeBatchId: number | null;
  activeBatchName: string | null;
};

/** K54 交付资料上的交付单 ref（软删交付 → null） */
export interface MaterialDeliveryRefDto {
  id: number;
  /** 交付名，可空；展示回退类型名 */
  name: string | null;
  deliveryType: { id: number; name: string; kind: string } | null;
  startsAt: number | null;
  endsAt: number | null;
}

/** K54 交付资料（列表版不含 content，带 contentLength / excerpt） */
export interface MaterialDto {
  id: number;
  kind: string;
  title: string;
  url: string | null;
  contentLength: number;
  /** 内容前 100 字符；无内容 → null */
  excerpt: string | null;
  /** K57 对象存储元数据（非 file → null / false） */
  originalFilename: string | null;
  contentType: string | null;
  fileSize: number | null;
  isImage: boolean;
  /** K63 素材库（可选字段：旧 mock/测试数据可缺席） */
  description?: string | null;
  folderId?: number | null;
  folder?: { id: number; name: string; path: string } | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
  checksum?: string | null;
  aiStatus?: string | null;
  enrichedAt?: number | null;
  deliveryId: number | null;
  delivery: MaterialDeliveryRefDto | null;
  customers: { id: number; nickname: string }[];
  /** K58：资料标签（仅 live，按 sort,name 排序） */
  tags: { id: number; name: string }[];
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K54 交付资料详情 = 列表版 + 完整 content（GET /materials/:id） */
export interface MaterialDetailDto extends MaterialDto {
  content: string | null;
}

/** K63 素材文件夹（GET /material-folders；path 根到本级） */
export interface MaterialFolderDto {
  id: number;
  name: string;
  parentId: number | null;
  path: string;
  /** 直接挂的 live 资料数（不含子文件夹） */
  materialCount: number;
  createdAt: number;
  updatedAt: number;
}

/** K63 素材识别 LLM 配置（GET /system/assets-llm-config；掩码形态） */
export interface AssetsLlmDto {
  provider: string | null;
  baseUrl: string | null;
  model: string | null;
  apiKeySet: boolean;
  apiKeyMasked: string | null;
  dedicatedReady: boolean;
  updatedAt: number | null;
  updatedBy: number | null;
}

export interface ChannelDto {
  id: number;
  name: string;
  description: string | null;
  /** 以下五个为密钥字段（K27）：assistant GET 时为 null，前端展示「—」 */
  accountId: string | null;
  registerPhone: string | null;
  registrant: string | null;
  realNamePerson: string | null;
  loginDevice: string | null;
  notes: string | null;
  platform: string;
  channelType: string;
  accountType: string;
  status: string;
  followerCount: number | null;
  owners: UserRefDto[];
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

export interface ProductDto {
  id: number;
  name: string;
  notes: string | null;
  sopUrl: string | null;
  packageIncludes: string | null;
  deliveryCycle: string | null;
  productType: string;
  isPackage: boolean;
  status: string;
  /** K13：integer 分；null = 未定价。UI 展示/编辑元 */
  priceCents: number | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** deals 客户 ref（K42：带 city 供「客户城市」只读列；v2：带归属人） */
export interface DealCustomerRefDto {
  id: number;
  nickname: string;
  city: string | null;
  /** 客户归属人（软删 → null） */
  owner: UserRefDto | null;
}

export interface DealProductRefDto {
  id: number;
  name: string;
}

export interface DealDto {
  id: number;
  customerId: number;
  productId: number | null;
  ownerId: number | null;
  stage: string;
  orderNo: string | null;
  paymentRemark: string | null;
  /** 成交日期（epoch ms UTC），UI 展示/编辑 YYYY-MM-DD */
  dealDate: number;
  /** 交付日期（epoch ms UTC；null = 未填）。UI 展示/编辑 YYYY-MM-DD */
  deliveryDate: number | null;
  /** 金额，整数分（K13，同 priceCents）；null = 未填。UI 展示/编辑元 */
  amountCents: number | null;
  /** 税后金额比例 0~1（如 0.9306）；null = 未填 */
  afterTaxRatio: number | null;
  /** v2：分红总比例 0~1；null = 回退产品/全局默认 */
  commissionRatio: number | null;
  customer: DealCustomerRefDto | null;
  product: DealProductRefDto | null;
  owner: UserRefDto | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** 交付类型配置（K44） */
export interface DeliveryTypeDto {
  id: number;
  name: string;
  /** 分类：咨询类/活动类/圈子类/其他类 */
  kind: string;
  /** 状态：有效/失效 */
  status: string;
  description: string | null;
  /** 多行文本，每行一个默认动作；创建交付项时预填模板 */
  defaultTasks: string | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** 交付单（K44：名称（可空）+ 类型 + 客户集合 + 备注 + 起止日期） */
export interface DeliveryDto {
  id: number;
  deliveryTypeId: number;
  /** kind 供圈子工作台入口判断 */
  deliveryType: { id: number; name: string; kind: string } | null;
  /** 交付名，可空；展示回退 deliveryType.name */
  name: string | null;
  customers: { id: number; nickname: string }[];
  /** epoch ms（本地时区当天零点），可空 */
  startsAt: number | null;
  endsAt: number | null;
  remark: string | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** 动作打勾清单项（K44：客户维度任务携带 customer） */
export interface DeliveryTaskDto {
  id: number;
  customer: { id: number; nickname: string } | null;
  content: string;
  done: boolean;
  doneAt: number | null;
  doneBy: UserRefDto | null;
  remark: string | null;
  updatedAt: number;
}

/** 交付项（K44：项目维度 / 客户维度；无独立状态，打勾进度即状态；起止时间可空） */
export interface DeliverableDto {
  id: number;
  deliveryId: number;
  content: string;
  dimension: string;
  description: string | null;
  deliveryUrl: string | null;
  startsAt: number | null;
  endsAt: number | null;
  tasks: DeliveryTaskDto[];
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K60 文案提示词模板词表项 */
export interface CopyTemplateDto {
  id: number;
  dimension: string;
  name: string;
  content: string;
  sort: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K60 已保存文案（auditReport = CopyAuditReport 的 JSON 序列化快照，未审计 → null） */
export interface CopyItemDto {
  id: number;
  title: string;
  background: string | null;
  audience: string | null;
  topic: string | null;
  goal: string | null;
  outputType: string | null;
  polish: string | null;
  content: string;
  auditReport: string | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

export interface UserDto {
  id: number;
  username: string | null;
  nickname: string;
  realName: string | null;
  phone: string | null;
  wechat: string | null;
  jobTitle: string;
  systemRole: string | null;
  employmentStatus: string;
  accountStatus: string;
  duties: string | null;
  notes: string | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K35 后台「授权管理」：Agent PAT 令牌（admin 可见全部；不含 tokenHash/明文）
 * status 为派生视图：active（未吊销且未过期）/ revoked / expired */
export interface ApiTokenAdminDto {
  id: number;
  prefix: string;
  name: string | null;
  scope: "read" | "write" | "corpus";
  status: "active" | "revoked" | "expired";
  user: { id: number; nickname: string };
  createdAt: number;
  /** null = 永不过期（K68 corpus 令牌） */
  expiresAt: number | null;
  lastUsedAt: number | null;
  revokedAt: number | null;
  revokedBy: { id: number; nickname: string } | null;
}

/** K71 客户权益（状态与剩余次数实时推导） */
export interface EntitlementDto {
  id: number;
  customerId: number;
  customer: { id: number; nickname: string; ownerId: number | null; ownerName: string | null } | null;
  title: string;
  totalCount: number;
  usedCount: number;
  remainingCount: number;
  status: "active" | "exhausted" | "expired" | "voided";
  source: "deal" | "manual";
  dealId: number | null;
  dealOrderNo: string | null;
  productId: number | null;
  productName: string | null;
  deliveryTypeId: number | null;
  deliveryTypeName: string | null;
  expiresAt: number | null;
  daysUntilExpiry: number | null;
  voidedAt: number | null;
  voidReason: string | null;
  note: string | null;
  createdAt: number;
  updatedAt: number;
  createdBy: UserRefDto | null;
  updatedBy: UserRefDto | null;
}

/** K73 客户 × 权益矩阵；row.version 是该客户全部 live 权益的聚合 OCC 版本。 */
export interface EntitlementMatrixColumnDto {
  key: string;
  title: string;
}

export interface EntitlementMatrixCellDto {
  title: string;
  remainingCount: number;
  memberCount: number;
  totalCount: number;
  usedCount: number;
  inactiveRemainingCount: number;
  nearestExpiresAt: number | null;
  statuses: EntitlementDto["status"][];
  members: EntitlementDto[];
}

export interface EntitlementMatrixRowDto {
  id: number;
  updatedAt: number;
  version: string;
  customer: { id: number; nickname: string; ownerId: number | null; ownerName: string | null };
  cells: Record<string, EntitlementMatrixCellDto>;
}

/** K71 核销流水（撤销仅标记，不删行） */
export interface EntitlementRedemptionDto {
  id: number;
  entitlementId: number;
  quantity: number;
  redeemedAt: number;
  deliveryId: number | null;
  deliveryName: string | null;
  note: string | null;
  revokedAt: number | null;
  revokeReason: string | null;
  createdAt: number;
  createdBy: UserRefDto | null;
}

/** K71 权益操作记录（append-only） */
export interface EntitlementEventDto {
  id: number;
  entitlementId: number;
  customerId: number;
  customerName: string | null;
  entitlementTitle: string;
  eventType: "create" | "update" | "redeem" | "revoke" | "void" | "delete";
  data: Record<string, unknown> | null;
  /** 仅 redeem 事件：对应核销流水的 id（撤销核销用） */
  redemptionId: number | null;
  /** 仅 redeem 事件：该笔核销是否已被撤销（服务端判定，口径不下放前端） */
  revoked: boolean | null;
  createdAt: number;
  createdBy: UserRefDto | null;
}

export interface EntitlementDetailDto {
  entitlement: EntitlementDto;
  redemptions: EntitlementRedemptionDto[];
  events: EntitlementEventDto[];
}

export interface ConvertCandidateDto {
  dealId: number;
  customerId: number;
  customerNickname: string;
  productId: number | null;
  productName: string | null;
  stage: string;
  dealDate: number;
  orderNo: string | null;
}

export interface EntitlementSummaryDto {
  byStatus: Record<"active" | "exhausted" | "expired" | "voided", { count: number; remainingCount: number }>;
  expiringSoon: { withinDays: number; count: number; remainingCount: number };
  byProduct: { productId: number | null; productName: string | null; count: number; remainingCount: number }[];
  byDeliveryType: { deliveryTypeId: number | null; deliveryTypeName: string | null; count: number; remainingCount: number }[];
  byOwner: { ownerId: number | null; ownerName: string | null; count: number; remainingCount: number }[];
}
