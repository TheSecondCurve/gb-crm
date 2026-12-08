// Drizzle schema 与 drizzle/ 迁移最终态一一对应（camelCase 属性 ↔ snake_case 列；
// 0000_init.sql 为历史迁移，0002 起删除了客户表部分字段，本文件以最终态为准）。
// Migration 以手写 SQL 为准（设计要求）；本文件的 CHECK / partial unique 用于类型与 drizzle-kit 对齐，
// 若 drizzle-kit 生成结果与迁移 SQL 有出入，以手写 SQL 为准并人工对齐本文件。
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

export const users = sqliteTable(
  "users",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    username: text("username"),
    passwordHash: text("password_hash"),
    nickname: text("nickname").notNull(),
    realName: text("real_name"),
    phone: text("phone"),
    wechat: text("wechat"),
    jobTitle: text("job_title").notNull().default("other"),
    employmentStatus: text("employment_status").notNull().default("employed"),
    accountStatus: text("account_status").notNull().default("disabled"),
    duties: text("duties"),
    notes: text("notes"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references((): AnySQLiteColumn => users.id, {
      onDelete: "set null",
    }),
    updatedBy: integer("updated_by").references((): AnySQLiteColumn => users.id, {
      onDelete: "set null",
    }),
    deletedAt: integer("deleted_at"),
    // K69：0036 用列级替换扩 CHECK（admin/operator/assistant/intern），列随之挪到表尾
    systemRole: text("system_role"),
  },
  (t) => [
    check(
      "users_job_title_check",
      sql`"job_title" IN ('ip','partner','ops','assistant','content','other','part_time_helper','intern')`,
    ),
    check(
      "users_system_role_check",
      sql`"system_role" IN ('admin','operator','assistant','intern')`,
    ),
    check(
      "users_employment_status_check",
      sql`"employment_status" IN ('employed','handing_over','left')`,
    ),
    check("users_account_status_check", sql`"account_status" IN ('enabled','disabled')`),
    // username：live unique，软删后释放可复用
    uniqueIndex("users_username_live_uq")
      .on(t.username)
      .where(sql`"username" IS NOT NULL AND "deleted_at" IS NULL`),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // K49：扮演用户。NULL = 正常会话；扮演中 user_id 指向被扮演者、此列记录原身份（admin）。
    impersonatedBy: integer("impersonated_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    lastTouchedAt: integer("last_touched_at").notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    index("sessions_expires_at_idx").on(t.expiresAt),
  ],
);

export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    scope: text("scope").notNull(),
    name: text("name"),
    createdAt: integer("created_at").notNull(),
    /** K68：corpus 令牌永不过期（NULL）；read/write 仍固定 90 天 */
    expiresAt: integer("expires_at"),
    lastUsedAt: integer("last_used_at"),
    revokedAt: integer("revoked_at"),
    revokedBy: integer("revoked_by"),
  },
  (t) => [
    check("api_tokens_scope_check", sql`"scope" IN ('read', 'write', 'corpus')`),
    uniqueIndex("api_tokens_token_hash_uq").on(t.tokenHash),
    index("api_tokens_user_id_idx").on(t.userId),
    index("api_tokens_expires_at_idx").on(t.expiresAt),
  ],
);

export const channels = sqliteTable(
  "channels",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    description: text("description"),
    accountId: text("account_id"),
    registerPhone: text("register_phone"),
    registrant: text("registrant"),
    realNamePerson: text("real_name_person"),
    loginDevice: text("login_device"),
    notes: text("notes"),
    platform: text("platform").notNull().default("other"),
    channelType: text("channel_type").notNull().default("private"),
    accountType: text("account_type").notNull().default("public_account"),
    status: text("status").notNull().default("operating"),
    followerCount: integer("follower_count"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  () => [
    check(
      "channels_platform_check",
      sql`"platform" IN ('wechat','weibo','xiaohongshu','douyin','xiaoyuzhou','other','bilibili','xigua','wechat_channels')`,
    ),
    check(
      "channels_channel_type_check",
      sql`"channel_type" IN ('private','public','private_assistant','public_assistant','fixed_wechat')`,
    ),
    check(
      "channels_account_type_check",
      sql`"account_type" IN ('public_account','private_assistant','fixed_wechat','wechat_group','weibo_group','xhs_group')`,
    ),
    check("channels_status_check", sql`"status" IN ('operating','paused','pending')`),
  ],
);

export const channelOwners = sqliteTable(
  "channel_owners",
  {
    channelId: integer("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.userId] })],
);

export const products = sqliteTable(
  "products",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    notes: text("notes"),
    sopUrl: text("sop_url"),
    packageIncludes: text("package_includes"),
    deliveryCycle: text("delivery_cycle"),
    productType: text("product_type").notNull().default("c_consulting"),
    isPackage: integer("is_package").notNull().default(0),
    status: text("status").notNull().default("on_sale"),
    priceCents: integer("price_cents"),
    // 成交分成 v2：产品默认分红总比例（0~1，可空；成交未单独覆盖时回退）
    commissionRatio: real("commission_ratio"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  () => [
    check(
      "products_product_type_check",
      sql`"product_type" IN ('c_consulting','b_consulting','ad_coop','content_coop','knowledge','circle_sub','campaign','team_delivery')`,
    ),
    check("products_is_package_check", sql`"is_package" IN (0, 1)`),
    check("products_status_check", sql`"status" IN ('on_sale','off_sale','in_dev')`),
  ],
);

export const customers = sqliteTable(
  "customers",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    nickname: text("nickname").notNull(),
    realName: text("real_name"),
    title: text("title"),
    phone: text("phone"),
    wechat: text("wechat"),
    country: text("country"),
    city: text("city"),
    industry: text("industry"),
    originStory: text("origin_story"),
    notes: text("notes"),
    customerType: text("customer_type").notNull().default("customer"),
    wechatOpenid: text("wechat_openid"),
    lastFollowedAt: integer("last_followed_at"),
    ownerId: integer("owner_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    check(
      "customers_customer_type_check",
      sql`"customer_type" IN ('guest','customer','company','invite','partner')`,
    ),
    // wechat_openid：live unique，软删后释放
    uniqueIndex("customers_wechat_openid_live_uq")
      .on(t.wechatOpenid)
      .where(sql`"wechat_openid" IS NOT NULL AND "deleted_at" IS NULL`),
    index("customers_phone_idx").on(t.phone),
    index("customers_owner_id_idx").on(t.ownerId),
  ],
);

export const customerSocialAccounts = sqliteTable(
  "customer_social_accounts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    account: text("account").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check(
      "customer_social_accounts_platform_check",
      sql`"platform" IN ('wechat_channels','xiaoyuzhou','xiaohongshu','weibo','douyin','other')`,
    ),
    index("customer_social_accounts_customer_id_idx").on(t.customerId),
  ],
);

export const customerSourceChannels = sqliteTable(
  "customer_source_channels",
  {
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    channelId: integer("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.customerId, t.channelId] })],
);

// K45 标签词表：可维护（设置页 CRUD），软删；AI 打标只能从词表选词。
export const tags = sqliteTable(
  "tags",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    scope: text("scope").notNull().default("other"),
    sort: integer("sort").notNull().default(0),
    enabled: integer("enabled").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
    /** K58：customer 客户画像 / material 资料检索；live unique 按域隔离 */
    domain: text("domain").notNull().default("customer"),
  },
  (t) => [
    check("tags_scope_check", sql`"scope" IN ('identity','stage','interest','other')`),
    check("tags_enabled_check", sql`"enabled" IN (0, 1)`),
    check("tags_domain_check", sql`"domain" IN ('customer','material')`),
    uniqueIndex("tags_domain_name_live_uq")
      .on(t.domain, t.name)
      .where(sql`"deleted_at" IS NULL`),
  ],
);

// K45 客户 ↔ 标签 M2M（K24 关系数组语义；软删标签后 join 行保留、不展开）
export const customerTags = sqliteTable(
  "customer_tags",
  {
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    tagId: integer("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    primaryKey({ columns: [t.customerId, t.tagId] }),
    index("customer_tags_tag_id_idx").on(t.tagId),
  ],
);

// K50 统一系统配置表：code 区分（LLM 打标配置存 code='llm'，value 为 JSON 字符串）；
// 未来新配置直接加 code 行，不再新建表。apiKey 明文存库，响应只回 masked。
export const systemConfigs = sqliteTable(
  "system_configs",
  {
    code: text("code").primaryKey(),
    value: text("value").notNull(),
    updatedAt: integer("updated_at").notNull(),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
);

// K51 后台任务：手动/未来定时触发，进程内串行执行器消费 queued 队列。
// 状态机 queued → running → succeeded|partial|failed|cancelled；params/progress/result 均 JSON。
export const backgroundJobs = sqliteTable(
  "background_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    type: text("type").notNull(),
    params: text("params").notNull().default("{}"),
    status: text("status").notNull().default("queued"),
    progress: text("progress").notNull().default("{}"),
    result: text("result"),
    error: text("error"),
    trigger: text("trigger").notNull().default("manual"),
    triggerSpec: text("trigger_spec"),
    createdAt: integer("created_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
  },
  (t) => [
    check(
      "background_jobs_status_check",
      sql`"status" IN ('queued','running','succeeded','partial','failed','cancelled')`,
    ),
    check("background_jobs_trigger_check", sql`"trigger" IN ('manual','scheduled')`),
    index("background_jobs_status_idx").on(t.status),
    index("background_jobs_created_idx").on(t.createdAt),
  ],
);

// K52 定时任务：调度定义（cron 表达式 + 任务类型 + params + 启停 + last/next run）。
// 调度器把到期 next_run_at 物化成 background_jobs（trigger='scheduled'）行，执行器无感知。
export const jobSchedules = sqliteTable(
  "job_schedules",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    type: text("type").notNull(),
    params: text("params").notNull().default("{}"),
    cron: text("cron").notNull(),
    enabled: integer("enabled").notNull().default(1),
    lastRunAt: integer("last_run_at"),
    nextRunAt: integer("next_run_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check("job_schedules_enabled_check", sql`"enabled" IN (0, 1)`),
    index("job_schedules_enabled_next_idx").on(t.enabled, t.nextRunAt),
  ],
);

// K42 成交表：客户必填（创建）；意向产品/负责人单值可空；stage 枚举；deal_date 成交日期非空、delivery_date 交付日期可空（epoch ms）。
export const deals = sqliteTable(
  "deals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    productId: integer("product_id").references(() => products.id, { onDelete: "set null" }),
    ownerId: integer("owner_id").references(() => users.id, { onDelete: "set null" }),
    stage: text("stage").notNull().default("gift"),
    orderNo: text("order_no"),
    paymentRemark: text("payment_remark"),
    // K42：成交日期 deal_date 非空（新建必填），与交付日期 delivery_date 并存、语义不同
    dealDate: integer("deal_date").notNull(),
    deliveryDate: integer("delivery_date"),
    amountCents: integer("amount_cents"),
    afterTaxRatio: real("after_tax_ratio"),
    // 成交分成 v2：逐成交分红总比例（0~1，可空；未填回退产品/全局默认）
    commissionRatio: real("commission_ratio"),
    // K72：外部来源结构化引用（飞书成交同步的绝对 1:1 匹配键；live 行内唯一）
    sourceType: text("source_type"),
    sourceRef: text("source_ref"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    check("deals_stage_check", sql`"stage" IN ('gift','paid','refunded','closed')`),
    uniqueIndex("deals_source_ref_live_uq")
      .on(t.sourceType, t.sourceRef)
      .where(sql`"source_type" IS NOT NULL AND "source_ref" IS NOT NULL AND "deleted_at" IS NULL`),
    index("deals_customer_id_idx").on(t.customerId),
    index("deals_product_id_idx").on(t.productId),
    index("deals_owner_id_idx").on(t.ownerId),
    index("deals_stage_idx").on(t.stage),
  ],
);

// K56 成交分成：以「成交」为粒度一张配置表（deal_id 唯一、懒生成——只存被配置过的成交），
// 每个成交人一行明细（deal_commission_items）。分成金额 = amount_cents × after_tax_ratio × percentage。
export const dealCommissions = sqliteTable(
  "deal_commissions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    dealId: integer("deal_id").notNull().unique().references(() => deals.id),
    configuredBy: integer("configured_by").references(() => users.id, { onDelete: "set null" }),
    configuredAt: integer("configured_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
);

export const dealCommissionItems = sqliteTable(
  "deal_commission_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    dealCommissionId: integer("deal_commission_id")
      .notNull()
      .references(() => dealCommissions.id),
    userId: integer("user_id").notNull().references(() => users.id),
    // 成交分成 v2：占分红池的内部分配比例（0~1，Σ≤1）
    percentage: real("percentage").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("deal_commission_items_commission_idx").on(t.dealCommissionId)],
);

// K56 v2 payout：以「成交」为维度，最多 2 个支付期（seq 1|2），金额=round(分红池×rate)，状态 pending|paid。
export const dealPayouts = sqliteTable(
  "deal_payouts",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    dealId: integer("deal_id").notNull().references(() => deals.id),
    seq: integer("seq").notNull(),
    payoutDate: integer("payout_date").notNull(),
    rate: real("rate").notNull(),
    amountCents: integer("amount_cents").notNull(),
    status: text("status").notNull().default("pending"),
    paidAt: integer("paid_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    unique("deal_payouts_deal_seq_uq").on(t.dealId, t.seq),
    index("deal_payouts_deal_id_idx").on(t.dealId),
  ],
);

// K59 Payout 结算批次：按 payout 日期范围归集待发 payout；状态机 draft→locked→paid（locked 可 unlock 回 draft）。
export const payoutBatches = sqliteTable(
  "payout_batches",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    // 创建时筛选口径（epoch ms UTC，展示/查账用）
    rangeStart: integer("range_start").notNull(),
    rangeEnd: integer("range_end").notNull(),
    status: text("status").notNull().default("draft"),
    lockedAt: integer("locked_at"),
    paidAt: integer("paid_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  () => [check("payout_batches_status_check", sql`"status" IN ('draft','locked','paid')`)],
);

// 批次明细：按 (deal_id, seq) 引用 deal_payouts（PUT payouts 整表替换会换行 id，不引用行 id）。
// amount_cents/payout_date/rate 为锁定时的快照（draft 为 NULL，展示走实时计算）。
export const payoutBatchItems = sqliteTable(
  "payout_batch_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    batchId: integer("batch_id")
      .notNull()
      .references(() => payoutBatches.id, { onDelete: "cascade" }),
    dealId: integer("deal_id").notNull().references(() => deals.id),
    seq: integer("seq").notNull(),
    amountCents: integer("amount_cents"),
    payoutDate: integer("payout_date"),
    rate: real("rate"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    unique("payout_batch_items_batch_deal_seq_uq").on(t.batchId, t.dealId, t.seq),
    index("payout_batch_items_deal_seq_idx").on(t.dealId, t.seq),
  ],
);

// 锁定时物化的人均分摊快照（shared splitPayoutAmount 推导结果，财务查账基准；unlock 清空）。
export const payoutBatchItemShares = sqliteTable(
  "payout_batch_item_shares",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    itemId: integer("item_id")
      .notNull()
      .references(() => payoutBatchItems.id, { onDelete: "cascade" }),
    userId: integer("user_id").notNull().references(() => users.id),
    amountCents: integer("amount_cents").notNull(),
  },
  (t) => [
    unique("payout_batch_item_shares_item_user_uq").on(t.itemId, t.userId),
    index("payout_batch_item_shares_item_idx").on(t.itemId),
  ],
);

// K44 交付类型配置表：分类 kind + 状态 status + 默认动作模板（多行文本，创建交付项时预填）。
export const deliveryTypes = sqliteTable(
  "delivery_types",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("other"),
    status: text("status").notNull().default("active"),
    description: text("description"),
    defaultTasks: text("default_tasks"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  () => [
    check("delivery_types_kind_check", sql`"kind" IN ('consulting','activity','circle','other')`),
    check("delivery_types_status_check", sql`"status" IN ('active','inactive')`),
  ],
);

// K44 交付单（精简：名称（可空）+ 类型 + 客户集合 + 备注 + 起止日期；与成交弱关联）
export const deliveries = sqliteTable(
  "deliveries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    deliveryTypeId: integer("delivery_type_id")
      .notNull()
      .references(() => deliveryTypes.id),
    name: text("name"),
    startsAt: integer("starts_at"),
    endsAt: integer("ends_at"),
    remark: text("remark"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("deliveries_type_idx").on(t.deliveryTypeId)],
);

// K44 交付 × 客户 M2M（子表硬删）
export const deliveryCustomers = sqliteTable(
  "delivery_customers",
  {
    deliveryId: integer("delivery_id")
      .notNull()
      .references(() => deliveries.id, { onDelete: "cascade" }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.deliveryId, t.customerId] }),
    index("delivery_customers_customer_idx").on(t.customerId),
  ],
);

// K44 交付项：挂交付单；双维度（项目/客户）；无独立状态，打勾进度即状态；
// starts_at/ends_at 可空（项目维度甘特排期；客户维度通常不填）。
export const deliverables = sqliteTable(
  "deliverables",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    deliveryId: integer("delivery_id")
      .notNull()
      .references(() => deliveries.id, { onDelete: "cascade" }),
    content: text("content").notNull(),
    dimension: text("dimension").notNull().default("project"),
    description: text("description"),
    deliveryUrl: text("delivery_url"),
    startsAt: integer("starts_at"),
    endsAt: integer("ends_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    check("deliverables_dimension_check", sql`"dimension" IN ('project','customer')`),
    index("deliverables_delivery_idx").on(t.deliveryId),
  ],
);

// K44 动作清单：客户维度任务按 customer_id 展开（每客户分别打勾/备注）；NULL = 项目维度；
// 子表硬删；done 翻转时服务端写 done_at / done_by。
export const deliveryTasks = sqliteTable(
  "delivery_tasks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    deliverableId: integer("deliverable_id")
      .notNull()
      .references(() => deliverables.id, { onDelete: "cascade" }),
    customerId: integer("customer_id").references(() => customers.id, { onDelete: "set null" }),
    content: text("content").notNull(),
    done: integer("done").notNull().default(0),
    doneAt: integer("done_at"),
    doneBy: integer("done_by").references(() => users.id, { onDelete: "set null" }),
    remark: text("remark"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check("delivery_tasks_done_check", sql`"done" IN (0, 1)`),
    index("delivery_tasks_deliverable_idx").on(t.deliverableId),
    index("delivery_tasks_customer_idx").on(t.customerId),
  ],
);

// K63 素材文件夹：自引用树（parent_id NULL = 根），路径不落库由读取时推导；
// live 唯一 (coalesce(parent_id,0), name) 在迁移里以表达式索引实现，不入 Drizzle。
export const materialFolders = sqliteTable(
  "material_folders",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    parentId: integer("parent_id").references((): AnySQLiteColumn => materialFolders.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("material_folders_parent_idx").on(t.parentId)],
);

// K54 交付资料：delivery_id 可空（孤儿资料）；文本类全文入 content，媒体类只存 url；
// K57：kind=file 对象存储，object_key/content_type/file_size/original_filename。
// K63：description（入 FTS）/ folder_id / image_width / image_height / checksum / ai_status / enriched_at。
// content/url 声明在末尾（overflow 页惰性读）。FTS5 虚表 delivery_materials_fts 由触发器同步，
// 不入 Drizzle schema（repo 用 db.$client 原生查询，同 agent 模块先例）。
export const deliveryMaterials = sqliteTable(
  "delivery_materials",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    deliveryId: integer("delivery_id").references(() => deliveries.id, { onDelete: "set null" }),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
    objectKey: text("object_key"),
    contentType: text("content_type"),
    fileSize: integer("file_size"),
    originalFilename: text("original_filename"),
    description: text("description"),
    folderId: integer("folder_id").references(() => materialFolders.id, {
      onDelete: "set null",
    }),
    imageWidth: integer("image_width"),
    imageHeight: integer("image_height"),
    checksum: text("checksum"),
    aiStatus: text("ai_status"),
    enrichedAt: integer("enriched_at"),
    url: text("url"),
    content: text("content"),
  },
  (t) => [
    check(
      "delivery_materials_kind_check",
      sql`"kind" IN ('transcript','text','audio','video','link','file')`,
    ),
    check(
      "delivery_materials_ai_status_check",
      sql`"ai_status" IS NULL OR "ai_status" IN ('pending','ready','failed','skipped')`,
    ),
    index("delivery_materials_delivery_idx").on(t.deliveryId),
    index("delivery_materials_folder_idx").on(t.folderId),
    index("delivery_materials_checksum_idx").on(t.checksum),
  ],
);

// K54 资料 × 客户 M2M（0..N；子表硬删）
export const deliveryMaterialCustomers = sqliteTable(
  "delivery_material_customers",
  {
    materialId: integer("material_id")
      .notNull()
      .references(() => deliveryMaterials.id, { onDelete: "cascade" }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.materialId, t.customerId] }),
    index("delivery_material_customers_customer_idx").on(t.customerId),
  ],
);

// K58 资料 ↔ 标签 M2M（K24 关系数组语义；软删标签后 join 行保留、不展开）
export const deliveryMaterialTags = sqliteTable(
  "delivery_material_tags",
  {
    materialId: integer("material_id")
      .notNull()
      .references(() => deliveryMaterials.id, { onDelete: "cascade" }),
    tagId: integer("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    createdAt: integer("created_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    primaryKey({ columns: [t.materialId, t.tagId] }),
    index("delivery_material_tags_tag_id_idx").on(t.tagId),
  ],
);

// K55 客户维护记录：时序时间线，销售随手记录跟进触点（沟通/状态变化/线索/备注），
// 按时间倒序持续积累。纯时间线表达客户状态（不新增 customers.status 列）。
// happened_at 与 created_at 分离（可回填补录）。软删；无 FTS / 无 M2M / 无多态关联。
export const customerMaintenanceRecords = sqliteTable(
  "customer_maintenance_records",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    happenedAt: integer("happened_at").notNull(),
    content: text("content"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    check(
      "customer_maintenance_records_kind_check",
      sql`"kind" IN ('follow_up','status_change','lead','note','other')`,
    ),
    index("customer_maintenance_records_customer_idx").on(t.customerId),
  ],
);

// K60 文案工作台：提示词模板词表（live 唯一 (dimension, name)，软删）
export const copyTemplates = sqliteTable(
  "copy_templates",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    dimension: text("dimension").notNull(),
    name: text("name").notNull(),
    content: text("content").notNull(),
    sort: integer("sort").notNull().default(0),
    enabled: integer("enabled").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    check(
      "copy_templates_dimension_check",
      sql`"dimension" IN ('background','audience','topic','goal','outputType','polish')`,
    ),
    uniqueIndex("copy_templates_live_unique")
      .on(t.dimension, t.name)
      .where(sql`"deleted_at" IS NULL`),
  ],
);

// K60 文案工作台：已保存文案（六段维度文本快照 + 审计 JSON 快照，软删）
export const copyItems = sqliteTable(
  "copy_items",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
    background: text("background"),
    audience: text("audience"),
    topic: text("topic"),
    goal: text("goal"),
    outputType: text("output_type"),
    polish: text("polish"),
    content: text("content").notNull(),
    auditReport: text("audit_report"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [index("copy_items_updated_idx").on(t.updatedAt)],
);

// K61 工作台快照版本：gb-content 系统层的发布记录（不可变；文件体按内容寻址存 S3，
// 本表只存 manifest）。滚动保留超出的硬删（分发日志，语义同备份滚动清理，非业务记录）。
export const workbenchVersions = sqliteTable(
  "workbench_versions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    commitSha: text("commit_sha").notNull(),
    commitSubject: text("commit_subject"),
    note: text("note"),
    fileCount: integer("file_count").notNull(),
    totalBytes: integer("total_bytes").notNull(),
    manifestJson: text("manifest_json").notNull(),
    publishedBy: integer("published_by").references(() => users.id, { onDelete: "set null" }),
    publishedAt: integer("published_at").notNull(),
  },
  (t) => [index("workbench_versions_published_idx").on(t.publishedAt)],
);

// ── K62 客户全景驾驶舱：信号层三张表（0033_customer_insights.sql）──
// 状态是推导值，不落 status 列：rejected_by 非空 = 已否决；superseded_by 非空 = 已被取代；
// 有效 = 未软删 ∧ 未否决 ∧ 未取代 ∧ (expires_at 为空 或 > now)。

// 归一主题词表（种子由抽取任务运行时从兴趣标签/产品/行业预热；live 唯一 name）。
export const signalTopics = sqliteTable(
  "signal_topics",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    name: text("name").notNull(),
    enabled: integer("enabled").notNull().default(1),
    sort: integer("sort").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    uniqueIndex("signal_topics_name_live_uq")
      .on(t.name)
      .where(sql`"deleted_at" IS NULL`),
  ],
);

// 词表图谱：related 边（LLM 建新词自带 nearest；admin 手工关联）。
export const signalTopicRelations = sqliteTable(
  "signal_topic_relations",
  {
    topicId: integer("topic_id")
      .notNull()
      .references(() => signalTopics.id),
    relatedTopicId: integer("related_topic_id")
      .notNull()
      .references(() => signalTopics.id),
    source: text("source").notNull(),
    createdAt: integer("created_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    primaryKey({ columns: [t.topicId, t.relatedTopicId] }),
    check("signal_topic_relations_source_check", sql`"source" IN ('llm','admin')`),
    check("signal_topic_relations_no_self_check", sql`"topic_id" <> "related_topic_id"`),
  ],
);

// 客户信号：LLM 抽取 + 人工补录的类型化事实行。
export const customerSignals = sqliteTable(
  "customer_signals",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    type: text("type").notNull(),
    topicId: integer("topic_id").references(() => signalTopics.id),
    content: text("content").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: integer("source_id"),
    sourceAt: integer("source_at").notNull(),
    mentionCount: integer("mention_count").notNull().default(1),
    confidence: real("confidence").notNull().default(1.0),
    supersededBy: integer("superseded_by").references((): AnySQLiteColumn => customerSignals.id),
    rejectedBy: integer("rejected_by").references(() => users.id, { onDelete: "set null" }),
    rejectedAt: integer("rejected_at"),
    expiresAt: integer("expires_at"),
    promptVersion: text("prompt_version").notNull(),
    extractedAt: integer("extracted_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    check(
      "customer_signals_type_check",
      sql`"type" IN ('growth','risk','intent','interest_hint','need','supply','lifecycle','sentiment')`,
    ),
    check(
      "customer_signals_source_type_check",
      sql`"source_type" IN ('maintenance_record','origin_story','note','transcript','manual')`,
    ),
    check("customer_signals_confidence_check", sql`"confidence" >= 0 AND "confidence" <= 1`),
    index("customer_signals_customer_idx").on(t.customerId, t.type),
    index("customer_signals_topic_idx").on(t.topicId),
    index("customer_signals_source_idx").on(t.sourceType, t.sourceId),
    index("customer_signals_expires_idx").on(t.expiresAt),
  ],
);

// K70 客户内部身份（会籍）三表（与画像 tags 彻底隔离；另有只读视图 v_customer_identities 在 0037 SQL）
export const identityTypes = sqliteTable(
  "identity_types",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    groupCode: text("group_code").notNull(),
    groupName: text("group_name").notNull(),
    tier: integer("tier").notNull().default(0),
    enabled: integer("enabled").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    check("identity_types_enabled_check", sql`"enabled" IN (0, 1)`),
    uniqueIndex("identity_types_code_live_uq")
      .on(t.code)
      .where(sql`"deleted_at" IS NULL`),
    uniqueIndex("identity_types_name_live_uq")
      .on(t.name)
      .where(sql`"deleted_at" IS NULL`),
    index("identity_types_group_idx").on(t.groupCode),
  ],
);

export const identityRules = sqliteTable(
  "identity_rules",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    identityTypeId: integer("identity_type_id")
      .notNull()
      .references(() => identityTypes.id, { onDelete: "cascade" }),
    targetType: text("target_type").notNull(),
    targetId: integer("target_id").notNull(),
    includeGift: integer("include_gift").notNull().default(1),
    validityMode: text("validity_mode").notNull().default("fixed"),
    startsAt: integer("starts_at"),
    endsAt: integer("ends_at"),
    durationMonths: integer("duration_months"),
    enabled: integer("enabled").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check("identity_rules_target_type_check", sql`"target_type" IN ('product', 'delivery_type')`),
    check("identity_rules_include_gift_check", sql`"include_gift" IN (0, 1)`),
    check(
      "identity_rules_validity_mode_check",
      sql`"validity_mode" IN ('fixed', 'delivery', 'rolling', 'permanent')`,
    ),
    check("identity_rules_enabled_check", sql`"enabled" IN (0, 1)`),
    unique("identity_rules_type_target_uq").on(t.identityTypeId, t.targetType, t.targetId),
    index("identity_rules_target_idx").on(t.targetType, t.targetId),
    index("identity_rules_type_idx").on(t.identityTypeId),
  ],
);

export const customerIdentities = sqliteTable(
  "customer_identities",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    identityTypeId: integer("identity_type_id")
      .notNull()
      .references(() => identityTypes.id, { onDelete: "cascade" }),
    startsAt: integer("starts_at"),
    endsAt: integer("ends_at"),
    source: text("source").notNull().default("manual"),
    manualStatus: text("manual_status"),
    evidenceJson: text("evidence_json"),
    note: text("note"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check("customer_identities_source_check", sql`"source" IN ('auto', 'manual')`),
    check("customer_identities_manual_status_check", sql`"manual_status" IN ('active', 'expired')`),
    unique("customer_identities_customer_type_uq").on(t.customerId, t.identityTypeId),
    index("customer_identities_type_ends_idx").on(t.identityTypeId, t.endsAt, t.customerId),
    index("customer_identities_customer_idx").on(t.customerId, t.endsAt),
  ],
);

// K71 客户权益台账三表（另有只读视图 v_customer_entitlements 在 0038 SQL）
export const customerEntitlements = sqliteTable(
  "customer_entitlements",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    totalCount: integer("total_count").notNull().default(1),
    usedCount: integer("used_count").notNull().default(0),
    source: text("source").notNull().default("manual"),
    dealId: integer("deal_id").references(() => deals.id, { onDelete: "set null" }),
    productId: integer("product_id").references(() => products.id, { onDelete: "set null" }),
    deliveryTypeId: integer("delivery_type_id").references(() => deliveryTypes.id, {
      onDelete: "set null",
    }),
    expiresAt: integer("expires_at"),
    voidedAt: integer("voided_at"),
    voidReason: text("void_reason"),
    deliveryDateSynced: integer("delivery_date_synced").notNull().default(0),
    deliveryDateSyncedValue: integer("delivery_date_synced_value"),
    note: text("note"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: integer("updated_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: integer("deleted_at"),
  },
  (t) => [
    check("customer_entitlements_total_check", sql`"total_count" > 0`),
    check("customer_entitlements_used_check", sql`"used_count" >= 0 AND "used_count" <= "total_count"`),
    check("customer_entitlements_source_check", sql`"source" IN ('deal', 'manual')`),
    check("customer_entitlements_synced_check", sql`"delivery_date_synced" IN (0, 1)`),
    index("customer_entitlements_customer_idx").on(t.customerId, t.deletedAt),
    index("customer_entitlements_deal_idx").on(t.dealId),
    index("customer_entitlements_delivery_type_idx").on(t.deliveryTypeId),
    index("customer_entitlements_expires_idx").on(t.expiresAt),
  ],
);

export const entitlementRedemptions = sqliteTable(
  "entitlement_redemptions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entitlementId: integer("entitlement_id")
      .notNull()
      .references(() => customerEntitlements.id),
    quantity: integer("quantity").notNull().default(1),
    redeemedAt: integer("redeemed_at").notNull(),
    deliveryId: integer("delivery_id").references(() => deliveries.id, { onDelete: "set null" }),
    note: text("note"),
    revokedAt: integer("revoked_at"),
    revokedBy: integer("revoked_by").references(() => users.id, { onDelete: "set null" }),
    revokeReason: text("revoke_reason"),
    createdAt: integer("created_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check("entitlement_redemptions_qty_check", sql`"quantity" > 0`),
    index("entitlement_redemptions_entitlement_idx").on(t.entitlementId),
    index("entitlement_redemptions_delivery_idx").on(t.deliveryId),
  ],
);

export const entitlementEvents = sqliteTable(
  "entitlement_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    entitlementId: integer("entitlement_id")
      .notNull()
      .references(() => customerEntitlements.id),
    customerId: integer("customer_id")
      .notNull()
      .references(() => customers.id),
    entitlementTitle: text("entitlement_title").notNull(),
    eventType: text("event_type").notNull(),
    dataJson: text("data_json"),
    createdAt: integer("created_at").notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check(
      "entitlement_events_type_check",
      sql`"event_type" IN ('create', 'update', 'redeem', 'revoke', 'void', 'delete')`,
    ),
    index("entitlement_events_entitlement_idx").on(t.entitlementId, t.createdAt),
    index("entitlement_events_customer_idx").on(t.customerId, t.createdAt),
    index("entitlement_events_type_idx").on(t.eventType, t.createdAt),
  ],
);
