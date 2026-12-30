# gb-crm v1 工程架构与实现设计

| 字段 | 值 |
| --- | --- |
| 文档标题 | 闪光团队客户信息管理系统（gb-crm）v1 架构设计 |
| 作者 | Engineering（待署名） |
| 日期 | 2026-08-21 |
| 状态 | Accepted |
| 仓库 | https://github.com/TheSecondCurve/gb-crm |
| 受众 | 闪光团队工程师 / 后续实现 PR 作者 |

---

## Overview

闪光团队目前用飞书多维表格「团队核心数据库」维护客户、渠道、产品和成员信息。该 Base 已有约 393 条客户、64 条渠道、24 条产品、16 名成员，但缺少真正的登录权限、审计字段、Excel 式就地编辑，以及后续运营流程（成交 / 跟进 / 权益）的落地点。`docs/core.md` 要求建立「客户信息管理系统和运营流程系统」；本设计把 **v1 收窄为四张主数据的权限化 CRUD + 成交表（K42）**，其余运营流程表（跟进 / 权益 / 活动交付等）明确放到 Phase 2。

本仓库目前几乎是空的。2026-08-21 实测：`HEAD -> main`，`main` / `origin/main` / `dev` / `origin/dev` 同停在 `df6b542 docs: initial project documentation`。**不要创建 `dev`**，它已在。该 commit 里 `docs/core.md` 与 `docs/style.md` 是 0 字节空 blob（`e69de29`）；真实需求与 `docs/dev.md`、`example/example_page.html.mhtml` 只存在于工作区、尚未进 git。v1 以 **npm workspaces + TypeScript monorepo** 从零搭建：`apps/web`（Vite + React）复用女商运营管理端已验证的视觉系统；`apps/api`（Fastify + Drizzle + SQLite）提供 REST；`packages/shared` 共享 Zod / ACL / label。认证用 **签名** httpOnly session cookie；表格用 TanStack Table **双击** 单元格编辑 + **行内 PATCH 队列**。规模按飞书摘录实数设计（数百行、十余人），单进程同步 SQLite 足够，不做微服务、Redis 或云厂商绑定。

---

## Background & Motivation

### 当前状态

| 来源 | 现状 |
| --- | --- |
| 飞书 Base「团队核心数据库」 | wiki 私有，本环境未复核。table id / 记录数 / base token 来自父对话摘录，**不是已提交仓库里的契约**。`docs/core.md`（工作区）只在 URL query 里出现渠道 `tblx3PGzNONP3Ugk`、产品 `tblljYU2iuLOOb5F`、客户 `tblvKLGIHObVQ3dV` 三张表。成员表 id 与 base token **不在 git 对象中**。 |
| 仓库 `/Users/xiaowenz/Development/gb-crm` | `git ls-tree HEAD` = 空的 `docs/core.md` + `docs/style.md`（0 字节）。工作区：core/style 有内容（未 staged）、`docs/dev.md` 与 `example/` 未跟踪。 |
| Git | `HEAD -> main`（不是 `dev`）。`origin/dev` **已存在** 且与 `main` 同 SHA `df6b542`。不要再 `git branch dev`。 |
| 女商 · 运营管理端 | `https://gb-dev.localhosts.vip/admin/wechat-users`，布局与 CSS token 已在未跟踪的 `example/example_page.html.mhtml` 固化；业务是微信用户 / 积分 / 会员，**不是本 CRM**。快照是 **行点击** 三列表，不是单元格编辑器。 |

飞书 v1 表与记录数（父对话 2026-08-21 查询摘录；成交表字段已 2026-08-22 对 live Base 复核，见 A.6）：

| 飞书表 | table_id | 记录数 | 本系统实体 |
| --- | --- | --- | --- |
| 团队成员 | `tbl7HlE2tDnNCbwC` | 16 | `users` |
| 渠道资产 | `tblx3PGzNONP3Ugk` | 64 | `channels` |
| 产品目录 | `tblljYU2iuLOOb5F` | 24 | `products` |
| 客户名单 | `tblvKLGIHObVQ3dV` | 393 | `customers` |
| 成交表 | `tblU9xWQEC9vt5yb` | 176 | `deals`（K42） |
| 用户权益明细表 | `tbl5PQgyV5vfKia0` | 526 | `deliverables`（K43） |

Phase 2 表（本设计不建表、不导入）：活动交付 12、内容资产 56、客户跟进 0、团队调休流水 48。（成交表 176 由 K42 提前入 v1；用户权益明细 526 由 K43 以交付项形态入 v1。）

### 痛点

1. **权限与审计缺失**：飞书表对全员可见可改，无法区分「管理员 / 团队运营 / 兼职助手」，也无法留下创建人 / 最后修改人。
2. **登录身份与业务身份混在一起**：`docs/core.md` 要的是系统角色（管理员 / 团队运营 / 兼职助手）和账户状态（有效 / 失效）；飞书要的是岗位（IP / 运营 / 助理…）和雇佣状态（在职 / 交接中 / 已离职）。不能二选一，必须拆字段。
3. **编辑体验**：主数据维护应当「像 Excel 一样直接改」，而不是每行进表单。飞书接近这个体验，自建系统若退回「点开 Modal 再保存」，迁移动力不足。
4. **后续系统耦合**：客户要预留 `wechat_openid` 以接小程序；渠道 / 客户 / 成员的多对多关系要先落对，Phase 2 的成交与跟进才接得上。

### 产品冲突（必须显式处理，不可静默选择）

`docs/core.md` 的「团队成员 / 本项目用户」与飞书「团队成员」字段不一致：

| 维度 | docs/core.md | 飞书「团队成员」 | v1 建议 |
| --- | --- | --- | --- |
| 角色 | 管理员 / 团队运营 / 兼职助手 | IP / 合伙人 / 运营 / 助理 / 内容 / 其他 / 兼职小助手 / 实习生 | **拆成两个字段** |
| 状态 | 失效 / 有效 | 在职 / 交接中 / 已离职 | **拆成两个字段** |
| 账户 | 账户名 + 密码 | 无（只有飞书用户） | 登录字段可空；无用户名则不能登录 |
| 其它 | 备注 | 职责描述、其他备注、调休余额、飞书用户、若干 link | 调休余额忽略；职责描述保留；link 见数据模型 |

推荐映射：

- `job_title`：飞书业务角色（运营身份，展示用）
- `system_role`：`admin` / `operator` / `assistant` / `intern`（登录权限；**列可空**，但登录要求非空。`intern` 见 K69）
- `employment_status`：`employed` / `handing_over` / `left`（不单独拦截登录）
- `account_status`：`enabled` / `disabled`（登录闸门之一）
- 无登录需求的成员（IP、暂不开账号的实习生）**仍写入 `users`**，`username` / `password_hash` / `system_role` 为 NULL，`account_status=disabled`，否则渠道负责人与客户归属人无法 FK。注意岗位 `job_title=intern`（展示）与系统角色 `system_role=intern`（权限，K69）是两回事。
- 导入时 `employment_status=left` 的行同时把 `account_status` 置 `disabled`；之后两字段独立，在职停用账号被允许。

---

## Goals & Non-Goals

### Goals（v1）

- 独立部署的管理端，中文 UI，视觉语言与女商运营管理端一致（冷灰底 + 玄黑侧栏 + 冷漆红点睛）。
- 登录会话、bootstrap 管理员、按 `system_role` 的 RBAC。
- 四张主数据的分页列表、模糊搜索、单元格就地编辑、软删除。
- 每张业务表具备 `created_at` / `updated_at` / `created_by` / `updated_by`。
- 飞书字段已由 K36–K38 移除（v1 不做飞书导入）。
- 客户表预留可空唯一 `wechat_openid`。
- 工程：npm workspaces monorepo、TypeScript strict、TDD。`apps/api` 覆盖率门禁覆盖 `src/modules/**`、`src/plugins/**`、`src/lib/**`、`src/db/**`，合计 ≥ 80%。Playwright 不挡功能合并（相对 `docs/dev.md` 的有意弱化，见 K28）。
- Git：从 **已存在的** `dev` 拉 `feat/*` `fix/*`，PR 合入 `dev`，再定期 `dev` → `main`。

### Non-Goals（v1 明确不做）

- 活动交付记录、内容资产、调休流水（Phase 2）。（成交表 K42、交付单/交付项 K44 已提前入 v1。）
- 飞书双向同步、飞书 OAuth、飞书机器人。
- 微信小程序、微信支付、OpenID 换票（只留列）。
- GraphQL、微服务、Kafka、Redis、对象存储。
- 移动 App、i18n、暗色主题。
- AG Grid Enterprise / Handsontable 完整电子表格。
- 行级「只看我的客户」隔离（默认 Phase 2）。
- 生产级多实例、负载均衡、托管云数据库。
- 与女商运营管理端同仓同应用（K1：独立）。
- 磁盘加密 at-rest（非目标；PII 依赖 OS / 文件权限 600）。
- 行级 OCC 之外的列级锁；AG Grid 级粘贴整列。
- 飞书导入 / 实时同步 / CSV 回退。
- 公网暴露 / 公网级威胁加固（K32：内网 Docker）。
- 硬删除、回收站（K33）。

---

## Key Decisions

| # | 决策 | 理由 |
| --- | --- | --- |
| K1 | **独立应用**，只复用女商的 CSS token / 布局骨架，不嵌入其 `/admin` | 女商管微信用户 / 积分 / 会员；gb-crm 管飞书主数据。合仓会把两个权限模型和发布节奏绑死。 |
| K2 | **npm workspaces monorepo**：`apps/web`、`apps/api`、`packages/shared`；v1 **不抽 `packages/ui`** | 两端共享 Zod；视觉 token 直接放 `apps/web/src/styles/tokens.css`，避免过早设计系统化。 |
| K3 | 后端选 **Fastify**，不用 Express / Hono | `app.inject()` 适合 TDD 且不绑端口；插件封装匹配模块化；session / cookie / helmet 生态成熟。Hono 偏 edge，本系统是单 Node + SQLite。 |
| K4 | ORM 选 **Drizzle + better-sqlite3**，不用 Prisma | SQL 一等公民、migration 是真实 SQL、无 client generate 守护进程；单连接同步 API 与 Fastify 事件循环兼容。Prisma 对临时库 TDD 更重。 |
| K5 | 认证：**服务端 session + 签名 httpOnly cookie**，密码 **argon2id**；不做 JWT、不做飞书登录。Session **最多每 30 分钟 touch 一次**（或距上次 touch 超 1h 的回访时）。 | 第一方可作废 session。禁止每个 GET 都 UPDATE `sessions`。`SESSION_SECRET` 用于 cookie 签名，不是摆设。 |
| K6 | Bootstrap：**仅当需要创建或 reset 时才要求 `ADMIN_PASSWORD`**。已有 live admin 时密码可省略，进程仍启动。默认不覆盖已有密码。 | 避免 systemd 永远挂一份用不到的密码，又与「拒绝无密码启动」死锁。reset flag 缺密码则 **拒绝启动**。 |
| K7 | API：**REST `/api/v1`**，信封 `{ data, meta }`，校验两端共用 Zod | 资源少、表格编辑是 PATCH；GraphQL 无收益。 |
| K8 | 表格：TanStack Table；**双击进入编辑**（单击只选中）；**单格 PATCH** + 行级 `updatedAt` OCC；**每行一条 PATCH 队列**；文本 debounce 300ms；Tab/Enter **先 flush 再导航** | 单击即编会在 20+ 列 PII 表上误提交。无队列时 Tab 两格会用同一个 `updatedAt` 打出 409 并丢掉第二格。 |
| K9 | 删除：软删除 `deleted_at`。**不**在软删时剥 join 行。GET 展开 **只 INNER 未删除** 的用户/渠道。产品锁死见 K33 | CASCADE/SET NULL 在 v1 不会触发。幽灵归属人不能 500，也不能冒充活人。 |
| K10 | 成员字段拆分：`job_title` × `system_role` × `employment_status` × `account_status`。无登录成员仍进 `users`。离职不自动改闸门 | 同时满足岗位与 core.md 登录权限。 |
| K11 | 枚举：SQLite CHECK + shared Zod；库内存英文 code；**完整** label 表（Appendix A），禁止「节选」 | 关闭集合不需要枚举表。 |
| K12 | 主键 INTEGER AUTOINCREMENT | 内部工具、行数少。飞书 record id 另存已由 K37 移除 |
| K13 | 金额 **`priceCents` integer 贯穿 DB 与 JSON**。UI 展示元。禁止 JS `yuan * 100` 不 round 就写入 | SQLite 无 DECIMAL；JSON number 元会把 K13 的意义打掉。 |
| K14 | SQLite WAL + `busy_timeout=5000` + `foreign_keys=ON`，**全部在 `db/client.ts` 每条连接上执行**，不写进 migration。单进程。**handler 是同步 SQLite，会堵住 Fastify 事件循环**；v1 不上 worker pool | `foreign_keys`/`busy_timeout` 非文件持久化。393 行可接受阻塞。不要假装并发服务器。 |
| K15 | M2M 同前。~~`parent_id`：始终拒绝自指、环、深度 > 2，UI 一列父客户~~ **已由 K36 撤销（v1 移除父记录）** | 2026-08-22 产品决策撤销 |
| K16 | v1 **不做**飞书 / CSV 导入。主数据在管理端维护 | 导入脚本与飞书 app 不是运行时依赖。 |
| K17 | Git：使用 **已存在的 `origin/dev`**（与 `main` 同 SHA `df6b542`）。从 `dev` 拉功能分支。禁止创建 `dev` | 远程已在。 |
| K18 | 无行级 ACL。权限是 `can(role, resource, action)` 一张表，放 `packages/shared`，单一 preHandler | 避免路由抄 `requireRole`、service 再漏 assistant 细项。 |
| K19 | 规模按摘录：客户 ~400、渠道 ~64、产品 ~24、用户 ~16。不上 Postgres | 超范围。 |
| K20 | 生产：同一 Fastify 托管 `/api` + `dist/`，**非 `/api/*` 且非静态文件的 GET 回 `index.html`（SPA fallback）**。进程默认 `HOST=127.0.0.1`。`HOST` 非 loopback 且 `COOKIE_SECURE!==true` 时启动 **warn**，不拒启。部署拓扑见 K32 | 否则生产刷新 `/customers` 404，而 Vite 开发正常。 |
| K21 | 对外 JSON **一律 camelCase**（含 `sort=updatedAt`）。每资源独立 sort enum。GET list 项 = GET one = PATCH 响应（含展开） | 禁止 snake_case query 混 camelCase body。 |
| K22 | `@gb-crm/shared`：`exports` 指向 `src/index.ts`；API 用 `tsx` + **NodeNext**；web 用 Vite alias。根 tsconfig **不**设 `moduleResolution: bundler` | bundler resolution 是 Node/Fastify 工作区的常见翻车点。 |
| K23 | 登录还要求 `system_role ∈ {admin,operator,assistant}`（K69 起加 `intern`）。`null` 角色 `can()` = false | 否则 enabled+密码但无角色的用户能登录，RBAC 无定义。 |
| K24 | PATCH **内核**：JSON 键存在 → SET（`null` 清空）；键缺席 → 不动。关系数组同理：缺席不动，`[]` 清空。客户端按行串行，每次带上一次 200 的 `updatedAt` | 否则 `partial()` 绑定全列会把未编辑列写成 NULL；Tab 两格自 409。 |
| K25 | v1 **页面**：`q` + pageSize `<select>` 25/50/100 + 一个类型/状态下拉。API 上的 `ownerId`/`tag`/`channelId` 过滤实现并测，**UI 不做** | core.md 要求可改每页条数；mhtml 分页没有 pageSize，要补。 |
| K26 | 前端：`react-router-dom` + `QueryClientProvider`。生产 SPA fallback 见 K20 | 目录里曾经漏了这两样。 |
| K27 | 渠道 `accountId` / `registerPhone` / `registrant` / `realNamePerson` / `loginDevice` 视为 **密钥字段**。assistant GET 置 null，不可 PATCH 这些键 | 助手能改渠道普通字段，但不能碰登录资产。 |
| K28 | 覆盖率含 plugins/lib；e2e 不挡合并 = 对 `docs/dev.md` 的显式弱化，不是疏忽 | 401/403 路径必须被 80% 门禁罩住。 |
| K29 | sqlite 文件创建后 `chmod 600`。备份 **只** 用 SQLite `.backup`（或 better-sqlite3 `backup()`）。过期 session 在 login 以及 1% 请求时 GC | 禁止 `cp` 正在 WAL 的库当发布步骤。 |
| K30 | 单元格编辑深度 = 双击 + 键盘提交，不是完整 spreadsheet | 已关闭的原 Q6。 |
| K31 | ~~**兼职助手不能** `customers.create`~~（**已由 K69 作废：助手与实习生都可新建客户；新建 body 带 `ownerId` 键仍走下面的归属人闸**），**不能** `customers.updateOwners`（归属人）。仍可 PATCH 客户其它标量。`can()` 的 updateOwners 格锁定，不是待改默认 | 2026-08-21 产品拍板（原 Q5）。PR 7 测试：assistant POST 403（**K69 起为 201**）、PATCH ownerIds 403。 |
| K32 | **内网 + Docker**。提供 `Dockerfile` 与 `docker-compose.yml`（PR 14 **必做**）。SQLite **volume 挂载**，不进镜像。可 `HOST=0.0.0.0` 跟在内网 Caddy 后；推荐 `COOKIE_SECURE=true` + HTTPS + `TRUST_PROXY=true`。非 loopback 且未 Secure 仍启动 warn。**不**暴露公网，不追加公网威胁加固 | 2026-08-21 产品/运维拍板（原 Q7）。 |
| K33 | UI「删除」= 软删。v1 **无**回收站、**无**管理员硬删。`ON DELETE CASCADE`/`SET NULL` 仅 schema 预留，v1 路径永不触发 | 2026-08-21 产品拍板（原 Q9）。 |
| K34 | 侧栏与登录标题品牌文案锁定为 **「女商 私域运营管理端」** | 2026-08-21 产品拍板（原 Q13）。2026-08-23 品牌改文案；PR 8 曾用「闪光 · 客户运营」。 |
| K35 | Agent 访问：**PAT 与 cookie session 并行**，不做 JWT。已部署 CRM 托管 `GET /agent/login.sh`（macOS/Linux `curl \| sh` 签发）与 `GET /agent/login.ps1`（`irm \| iex`）；明文 token 只返回一次，本机 `~/.gb-crm/credentials.json`（目录 700 / 文件 600）。范围 `read`/`write`（REST 资源路由仍 **∩** `can()`）。Skill 包在仓库 `skills/gb-crm/` 备用（脚本发 Bearer，skill 不含密钥）。Agent 数据访问收敛为单一端点 **`POST /api/v1/agent/sql`**（自由 SQL，仅 Bearer PAT，cookie 403）：用 better-sqlite3 `stmt.readonly` 判读写——只读语句任意 scope / 角色放行（含渠道密钥列，产品接受）；写语句必须 `write` scope + admin。读上限 1000 行截断；单语句。REST 资源路由保留给 web 管理端 | Agent 用不了 HttpOnly cookie；JWT 难作废（K5）。**2026-08-21 产品拍板推翻旧决定「不开放任意 SQL」**：换 token 节省与取数灵活性；写 SQL 绕过 PATCH 内核 / OCC / 软删 / RBAC 的风险由「仅 admin+write 可写」与 SKILL.md 工作守则兜底 |
| K36 | 客户表删除 父记录 / 档案页 / 所在社群 / 升单人 / 飞书记录（`parent_id` / `profile_url` / `feishu_record_id` 列 + `customer_upsell_owners` / `customer_community_channels` join 表） | 2026-08-22 产品决策。`0002_drop_customer_fields.sql` 迁移删除 |
| K37 | users / channels / products 删除 飞书记录（`feishu_record_id` 列 + 各表 partial unique 索引） | 2026-08-22 产品决策。`0003_drop_feishu_record_ids.sql` 迁移删除 |
| K38 | 清理最后三个飞书历史列：users.feishu_user_id / products.feishu_created_date / customers.feishu_created_date | 2026-08-22 产品决策。`0004_drop_feishu_remnants.sql` 迁移删除 |
| K39 | 客户归属人 **M2M → 单值**：删 `customer_owners` join 表，`customers.owner_id` 可空 FK 单值。缺席=不动、`null`=清空、新值=覆盖。多归属人存量迁移保留最小 `user_id`。**渠道 `channel_owners` 保持 M2M**。K31 不变：PATCH 含 `ownerId` 键仍需 `customers.updateOwners`（assistant ✗） | 2026-08-22 产品决策撤销 K15 的客户归属人 M2M。`0005_single_customer_owner.sql` 迁移 |
| K40 | **删除客户标签**：`customer_tags` 表、`tagCodes` 字段、API `tag` 过滤、UI 标签徽章列、导出 Excel 标签列全部移除 | 2026-08-22 产品决策：客户画像未来单独做。`0006_drop_customer_tags.sql` 迁移。**K45 已以词表形态回归（tags + customer_tags M2M，scope 枚举）** |
| K41 | **客户社交媒体信息表** `customer_social_accounts`（`customer × platform × account` 三元组 + 审计列）。platform 枚举沿用原 customers 表 6 类（wechat_channels/xiaoyuzhou/xiaohongshu/weibo/douyin/other），**同平台允许多账号**（不设唯一约束）。customers 表 6 个账号字段迁移进新表后删除。列表页/导出 **不展示**（仅数据层 + API，UI 等画像/详情页） | 2026-08-22 产品决策。`0007_customer_social_accounts.sql` 迁移 |
| K42 | **成交表 v1 化**：`deals` 表（对照飞书「团队核心数据库 → 成交表」176 条）。字段裁剪：客户 / 意向产品 / 负责人均为 **单值 FK**（`customer_id` 创建必填；`product_id` / `owner_id` 可空，缺席不动 / null 清空）；`stage` 枚举 gift/paid/refunded/closed（默认 gift 赠送）+ `order_no` / `payment_remark` / `deal_date`（成交日期，epoch ms，非空新建必填）/ `delivery_date`（交付日期，epoch ms，可空、与成交日期并存语义不同）。**不做**：成交人、财务类（税后系数 / 提现基数 / 奖金系数 / 金额 / 成交人比例 / 各类奖金 / 奖金核算记录）、是否进群 / 是否发货、线索标题 formula、Excel 导出。客户 ref 展开带 `city`（「客户城市」只读列）。**assistant 只读**（list/read），admin/operator 全 CRUD。列表过滤：stage（UI）+ customerId/productId/ownerId（API） | 2026-08-22 产品决策（参考飞书成交表现字段，逐项裁剪）。`0008_deals.sql` 迁移。侧栏新增「运营流程 → 成交记录」 |
| K43 | **交付项 + 动作打勾清单**：`deliverables`（交付项，对照飞书「用户权益明细表」526 条）+ `delivery_tasks`（动作清单子表，硬删）。交付项挂成交（`deal_id` NOT NULL，一个成交可拆多条，客户从成交继承）；`status` 枚举 pending/delivering/delivered/cancelled + 计划/实际交付日期、有效期、交付说明、交付物链接。**动作模板**：`products.default_tasks` 多行文本（每行一个默认动作），**新建交付项时服务端复制为初始清单**，之后完全独立（模板不实时同步、允许单独增删改）。打勾子端点：POST/PATCH/DELETE `/deliverables/:id/tasks`，PATCH `done` 翻转时服务端记 `done_at`/`done_by`（任务行级 OCC）。**assistant 只读**。列表过滤：status（UI）+ dealId/productId/customerId、q 搜客户昵称（API） | 2026-08-22 产品决策。`0009_deliverables.sql` 迁移。侧栏新增「运营流程 → 交付管理」。**K44 已重构本模型：交付项改挂交付单（弱关联成交），status/日期/产品模板移除** |
| K44 | **交付重构（弱关联交付单 + 交付类型配置表 + 客户维度打勾）**：`delivery_types`（配置表：name/kind（咨询/活动/圈子/其他）/status（有效/失效）/description/`default_tasks` 模板）+ `deliveries`（精简字段：类型 + 客户集合 M2M `delivery_customers` + 起止日期（epoch ms 可空，日历输入）+ 备注，**不挂成交**，**客户可不选（空交付单）**）+ 重建 `deliverables`（挂 `delivery_id`，`dimension` project/customer，无独立状态——打勾进度即状态）+ `delivery_tasks`（**`customer_id` 可空：NULL=项目维度单组；非 NULL=每客户一组，分别打勾/备注**）。**客户来源**：创建交付单时手动多选（单选/部分/全选）∪「按意向产品从成交 merge」（deals 列表加 `productId` 过滤，前端取成交客户去重合并）。**模板预填**：新建交付项按交付类型 default_tasks 为每个目标客户生成任务（客户维度省略 customerIds = 全部客户）。**产品 `default_tasks` 移除**（模板统一归交付类型）。权限统一为 `deliveries` resource（类型/交付单/交付项/任务共用，assistant 只读）。**不做**：交付单状态/负责人、交付项状态与日期、活动交付记录 | 2026-08-22 产品决策（用户拍板：客户维度=交付项×客户展开；交付单精简字段；类型带默认动作）。`0010_deliverables_v2.sql` 迁移（旧 K43 表无数据直接重建）。侧栏「运营流程 → 交付管理 / 交付类型」。**2026-08-22 追加**：交付单补 `starts_at`/`ends_at`（`0012_delivery_dates.sql`）；交付类型补 `kind`/`status`（`0013_delivery_type_kind_status.sql`）；客户来源改按**意向产品**（productId）过滤。**2026-08-22 再追加**：交付项补 `starts_at`/`ends_at`（`0014_deliverable_dates.sql`，可空，甘特排期用）；新增两个前端透视页——项目维度**甘特图** `/deliveries/:id/gantt`（天粒度时间轴条块 + 行内改起止日期/新增/删除，两端齐全才入时间轴，缺一端列「未排期」区）与客户维度**状态矩阵** `/deliveries/:id/matrix`（行=交付客户，列=客户维度交付项，格=该客户该交付项任务：未完成/完成/备注 hover 气泡；单击打勾、双击内联备注，均走 task PATCH OCC；**无任务记录=未完成，不建记录**——后加入交付单的客户自动出现且全未完成）。矩阵/甘特复用 `GET /deliveries/:id` 与 `/items`，零新增查询端点。**2026-09-05 追加**：交付单补 `name`（交付名，TEXT 可空，展示回退类型名；`0028_delivery_name.sql`）；deliveries 列表 q 命中交付名，materials 列表 q 每个 token 额外 OR 关联交付名（live 交付） |
| K45 | **标签词表 + 客户标签**：`tags`（可维护词表：name（live-unique，软删释放）+ scope（identity/stage/interest/other 枚举）+ sort + enabled + 审计列，软删）与 `customer_tags` M2M（K24 关系数组语义：`tagIds` 缺席不动、[] 清空、[ids] 事务内整表替换；软删标签 join 行保留、不展开，K9 类比）。迁移预置 13 个核心标签（身份：创业者/职场人/自由职业者/企业主；阶段：线索/已联系/咨询中/已成交/沉睡；兴趣：商学院/知识付费/商业咨询/圈子社群）。客户列表 `GET /customers?tagId=` 等值过滤 + UI 一个标签下拉（useResourceList 扩展 secondaryFilterKey，仅客户页用）；列表新增只读「标签」徽章列。权限：`tags` resource——admin 全量，operator/assistant 只读。**不做**：导出含标签、多标签 AND 筛选、标签自定义颜色（按 scope 固定配色） | 2026-08-22 产品决策（K40 删标签时的「画像单独做」落地；词表化替代固定枚举）。`0015_customer_tags_ai.sql` 迁移。词表维护在「业务设置」页（K50） |
| K46 | **AI 打标**：配置存 `system_configs` 通用表 `code='llm'`（K50；OpenAI 兼容接口：provider/baseUrl/apiKey/model 的 JSON；apiKey 明文存库——库文件 chmod 600 + 内网，at-rest 依赖 OS 权限；API 只回 `apiKeySet`+`apiKeyMasked`，永不全量返回）。`POST /api/v1/customers/:id/tags/generate`（`customers.update` 权限）：读客户基本信息 + enabled 词表 → prompt → `${baseUrl}/chat/completions`（`lib/llm.ts`，零新依赖、原生 fetch、30s 超时、温度 0、不强制 response_format 保兼容、宽松 JSON 解析）→ 名称→tag id 映射（词表命中直接用；未命中按预算少量自建入词表——单条 ≤2、同名 live 复用、enabled=1/sort=max+1，见 K52 用户追加）→ **与原标签取并集合并写入**（不覆盖手动标签）+ 行业非空同时覆盖写回（缺失/空串不动）+ touch `updated_at`（刷新 OCC 凭证）。**一键直接保存、无人工确认步骤**（用户拍板）。失败（未配置 422 / 网络/超时/不可解析 502 `LLM_ERROR`）。fetch 可注入（`buildApp({ llmFetch })`，测试 mock）。**不做**：定时自动打标、队列异步任务（K50 提供手动批量同步打标） | 2026-08-22 产品决策。`0015_customer_tags_ai.sql` 建 ai_config、`0017_system_configs.sql` 迁入 system_configs。设置页 LLM 配置表单。**K52 用户追加：AI 自建新标签（免审批）+ 行业输出** |
| K47 | **客户总览页 + 端点**：`GET /api/v1/customers/:id/overview`（`customers.read`）→ `{ customer(含 tags), stats: { dealCount, paidTotalCents(仅 stage=paid 合计), lastDealAt(MAX(deal_date)) }, deals(该客户 live 成交，最新在前，上限 100，复用 deals assemble), circles(交付单中 kind=circle 且未软删、未结束（ends_at 为空或 >= now）、客户在其中，复用 deliveries assemble) }`。前端 `/customers/:id`：基本信息卡 + AI 打标卡（生成按钮 + 手动 chips 添加/移除，走 PATCH tagIds OCC）+ 统计卡 + 消费记录表 + 当前交付圈子卡（入口 `/deliveries/:id/circle`）。客户列表行操作新增「总览」 | 2026-08-22 产品决策。K41 社交账号的「等画像/详情页」落地 |
| K48 | **customers.industry**：客户表新增 `industry`（行业）一列（可空文本，PATCH 标量内核）；同时作为 AI 打标输入与输出——AI 推断非空即**总是覆盖**写回（LLM 缺失/空串不动，防清空人工值；上限 100 字符）。**不做**：公司/职位/预算等更多画像列（保持「稍微扩展」） | 2026-08-22 产品决策。`0015_customer_tags_ai.sql` 迁移。**K52 用户追加：行业改为 AI 输出（总是覆盖）** |
| K49 | **admin「扮演用户」（act as user）**：admin 把当前 cookie session 的身份切到任一可加载用户，用于测试「我的运营」等按人过滤的页面。机制：`sessions` 表加可空列 `impersonated_by`（原身份 admin）；扮演 = `UPDATE sessions SET user_id=目标, impersonated_by=admin`（cookie 不变），退出 = 恢复 `user_id=impersonated_by` 并清空。**单层不可嵌套**（已扮演再 start → 409，service 兜底；弱角色下被 requireCan 403 拦截同样安全）。目标闸门与 loadAuthUser 一致（未软删 / enabled / systemRole 非空 / username 非空），**禁止扮演自己**（409）。端点：`GET /auth/impersonate/targets`、`POST /auth/impersonate/:id`、`POST /auth/impersonate/stop`——均 **仅 cookie session**（Bearer PAT 403）；targets/start 挂 `auth.impersonate`（矩阵仅 admin），**stop 不查角色**（以「当前会话正处于扮演中」为唯一准入，否则扮成 operator/assistant 后无法自行退出）。`GET /auth/me` 增 `impersonatedBy: {id,nickname} | null`。审计留痕：`sessions.impersonated_by` 即「谁扮演了谁」，不引入事件表。前端：右上角用户菜单「切换身份（扮演用户）」弹窗选目标；扮演中显示「扮演中：昵称（角色）」徽标 + 退出扮演按钮，侧栏/权限按被扮演者实时生效 | 2026-08-22 产品决策（测试「我的运营」等按人过滤功能）。`0016_session_impersonation.sql` 迁移 |
| K50 | **系统配置表 + 业务设置页 + 批量打标**：① `ai_config` 单行表 → 通用 `system_configs`（`code` PK + `value` JSON + 审计），LLM 配置存 `code='llm'`，未来新配置直接加 code 行不再建表（`0017_system_configs.sql` 迁移并 drop ai_config；`GET/PATCH /system/ai-config` 路由不变，掩码/OCC 语义不变）。② 词表**保留关系型 `tags` 表**（业务配置表；不进 KV——`customer_tags` M2M 外键引用 `tags.id`，需每行审计/软删/live-unique，JSON blob 做不到）；菜单拆分：新增「业务设置」页 `/business-settings`（`can(tags, read)` 可见，admin 写），tab「客户标签词表」承载原设置页词表 CRUD；「系统设置」只留 LLM 配置。③ 批量打标：`POST /api/v1/customers/tags/generate-all`（`customers.update`；query 复用列表 WHERE q/customerType/tagId/ownerId，不分页）——assertAiReady 前置（未配置/词表空 422）→ 逐客户串行复用单条打标核心 → 单个客户 502 `LLM_ERROR` 跳过并计数 → 返回 `{ total, succeeded, failed }`。前端：客户信息页工具栏「全量生成标签」（跟随当前筛选，ConfirmDialog 确认）；我的客户页工具栏「全量生成标签」（固定 ownerId=当前用户）+ 行操作「AI 生成标签」（单条端点，生成中禁用）。**不做**：词表进 KV 配置表、后台队列/进度轮询/断点续跑、客户列表行级 AI 按钮（客户页经总览页已有） | 2026-08-22 产品决策。`0017_system_configs.sql` 迁移。K45 词表维护入口、K46 配置存储迁移至此。**批量打标在 K51 已改为后台任务，本节 ③ 的同步端点废弃** |
| K51 | **后台任务系统**：手动触发批量打标改后台任务，为未来定时任务预留。① 表 `background_jobs`（`0018_background_jobs.sql`）：type + params(JSON) + status（`queued→running→succeeded|partial|failed|cancelled`）+ progress(JSON `{processed,total,succeeded,failed}`) + result(JSON) + error + trigger（`manual/scheduled`，未来定时器只插 scheduled 行）+ trigger_spec + 审计/起止时间；进程重启 runner `recover()` 把残留 `running`→`failed`（error 注明重启中断）。② 执行器 `modules/jobs/runner.ts`：进程内**串行**消费 queued（CAS 领取防并发；`pumpOnce()` 供测试，生产 `index.ts` `start()` 循环）；handler 驱动终态（`ctx.finish`），取消感知 = 每迭代查 DB status（running 中被取消则下一客户前停止，当前 ≤30s LLM 调用跑完）。③ 资源 API：`POST /background-jobs`（`jobs.create`，type 注册表 `modules/jobs/registry.ts` 驱动：未知 422、业务权限如批量打标→`customers.update`、预检 LLM 就绪 422）、`GET /background-jobs`（list）、`GET /background-jobs/:id`、`POST /background-jobs/:id/cancel`（仅 queued/running 可取消 409；非本人需 `jobs.cancelAny` 仅 admin）。④ 前端：系统设置页新增 tab「后台任务」（`?tab=jobs`；列表 + 详情弹窗（进度条/成功失败/失败明细/错误/耗时）+ 取消；有 queued/running 时 3s 轮询）；客户信息页/我的客户页「全量生成标签」改为创建任务并跳转。⑤ 任务类型：`customer-tags-generate-all`（复用列表 WHERE，失败收集 `failures:[{customerId,nickname,message}]`，status 按成败计数定 succeeded/partial/failed；K52：自建新标签走**批量全局预算 ≤20**，跨客户累计，超预算丢弃）。**不做**：任务并发、重试/断点续跑、失败明细分页（定时调度器已完成，见 K52） | 2026-08-22 产品决策。`0018_background_jobs.sql` 迁移。K50 同步批量端点废弃，语义由任务取代。**K51 修订：后台任务 tab 由业务设置页移至系统设置页（全角色可见，LLM 打标配置仍 admin），业务设置页只留客户标签词表**。**K52 用户追加：批量任务新标签全局预算** |
| K52 | **定时任务（cron 调度）**：K51 之后补全「调度」能力，让新注册任务类型自动可被定时触发（复用注册表校验）。① 调度定义存表 `job_schedules`（`0019_job_schedules.sql`）：type + params(JSON) + cron（5 字段表达式）+ enabled + last_run_at/next_run_at + 审计——不塞 system_configs KV（调度是可增删改启停的实体列表，需每人审计/启停/自动推进，关系型表更贴合，同 K50 保留 tags 关系表）。② 调度器 `modules/jobs/scheduler.ts`：进程内把到期（enabled=1 且 next_run_at ≤ now）的调度用 CAS（WHERE next_run_at=fireAt）推进 next_run_at 并插 `background_jobs` 行（trigger='scheduled', trigger_spec=cron, created_by=NULL），执行器照常从 queued 串行消费、无感知；漏跑补偿=推进用 now() 求下一触发（停机错过只补跑一次，不连追，CAS 防并发重复插行）。③ cron 求值 `lib/cron.ts`（零依赖自研）：5 字段 `minute hour dom month dow`，支持 `* , - /` 与数字，dow 7→0，dom/dow 标准 OR 语义，`cronNext(cron, fromMs)` 5 年窗口内不可达返回 null（创建/更新校验非法 cron 422）；**按进程本地时区求值**（getters），生产容器应设 `TZ=Asia/Shanghai`。④ 资源 API（仅 admin，新 ACL 资源 `jobSchedules`：list/read/create/update/delete）：`GET/POST /job-schedules`、`GET/PATCH/DELETE /job-schedules/:id`、`POST /job-schedules/:id/run`（立即执行一次，不推进 next_run_at）、`GET /job-schedules/types`（可调度类型选项）；创建/更新复用 jobs 注册表（未知 type 422、按任务类型业务权限、params 双侧校验 M11、预检 LLM 就绪 422）。⑤ 前端：系统设置页新增 tab「定时任务」（仅 admin）；JobsTab 详情显示 cron（triggerSpec）。**不做**：任务并发、重试/断点续跑、失败明细分页、`CRON_TZ` 配置、重复调度策略 | 2026-08-26 产品决策（K51「不做：定时调度器」至此完成）。`0019_job_schedules.sql` 迁移 |
| K53 | **S3 兼容对象存储远程备份**：db-backup 任务本地备份成功后可选上传远端。① 配置存 **system_configs `code='s3'`**（K50 表直接加 code 行，无新表/迁移）：value JSON `{ enabled, endpoint, region, bucket, prefix, accessKeyId, secretAccessKey }`；secretAccessKey 明文存库同 LLM apiKey（chmod 600 + 内网），API 只回 `secretKeySet`+掩码；PATCH 同 placeholder 语义（secret 空/缺席保留旧值），prefix 服务端归一化（去首尾/重复斜杠 → "" 或 "xxx/"）；**enabled=true 时四要素必须齐备**（endpoint/bucket/accessKeyId/secretAccessKey，PATCH 422 校验，防「启用但残缺」静默不上传）。② API（仅 admin，复用 system.read/update）：`GET/PATCH /system/s3-config` + `POST /system/s3-config/test`（连通性探测：写固定探针对象 `{prefix}.gb-crm-probe.txt` 再尽力删除；未保存完整配置 422 / 上游失败 502 `S3_ERROR`）。③ S3 客户端 `lib/s3.ts`（零新依赖：node:crypto SigV4 签名 + 原生 fetch）：path-style 寻址（endpoint[/base]/bucket/key），兼容 AWS/MinIO/OSS/COS/R2；PutObject/DeleteObject/探针；PUT 全量 buffer + sha256（备份体量小）；库默认 60s/10s 超时，**备份 PUT 单独放宽到 20 分钟**（`modules/jobs/backup.ts` `BACKUP_PUT_TIMEOUT_MS`；2026-12-30 补：生产机上行仅 8Mbps ≈ 1MB/s，113MB 一次 PUT 实测 ≈125s，60s 必超时曾致远端上传自 2026-11-07 起连续 54 天静默 partial；LIST/DELETE 仍用库默认）；签名核心独立导出并以 AWS 官方已知答案向量对拍单测。fetch 可注入（`buildApp({ s3Fetch })` / runner `fetchFn` 复用）。④ 备份集成（registry db-backup handler）：本地 gzip+滚动保留完成后调 `uploadBackupToS3`——启用且四要素齐备才执行，上传到**固定覆盖对象 `{prefix}gb-crm-latest.sqlite.gz`**（远端永远只有一份最新备份）；上传失败 → 任务 partial + result.remote.error（本地备份不受影响不回滚）；未启用/残缺 → result.remote=null 静默跳过。⑤ 前端：系统设置页新增 tab「远程备份」（仅 admin）：启用开关 + endpoint/region/bucket/prefix/accessKeyId 表单 + secret 密码框（留空不改）+ 「测试连接」（调 test 端点）。**不做**：分片上传/断点续传、多副本轮转（远端固定单对象）、定时从远端恢复、非 S3 协议 | 2026-08-26 产品决策。无新表（K50 system_configs code='s3' 行按需创建） |
| K54 | **交付资料（咨询语料库）+ 资料专区**：历史咨询服务的资料管理与全文搜索。① 建模：**每一场咨询 = 一条 `deliveries`**（无父子记录；三类服务 = 三条 `delivery_types` 数据——微博365连麦/线下1v1咨询 kind=consulting、商业下午茶 kind=activity，多人场次走 delivery_customers M2M，纯数据无 schema 变更）。② 新表 `delivery_materials`（`0020_delivery_materials.sql`）：`delivery_id` **可空**（孤儿资料允许——整理旧资料时先导入后补关联）+ `kind`（transcript 录音文字稿/text 文本资料/audio/video/link）+ `title` + 审计/软删；**文本类全文入 `content`（放表末列，overflow 页惰性读；可空——创建后于全文编辑页补写），媒体类只存 `url`+说明**（Zod superRefine 组合校验：仅媒体类 url 必填，PATCH 合并后重跑）。③ 客户关联为 **M2M `delivery_material_customers`**（0..N——一份资料可属多人，如下午茶共同录音稿；PATCH 关系数组语义同 K24：缺席不动、`[]` 清空）。④ **FTS5 全文搜索**（全库首个 FTS）：虚表 `delivery_materials_fts`（title+content，`tokenize='trigram'` 中文子串友好）由迁移内触发器同步（INSERT/UPDATE，软删自动移出索引）；repo 搜索混合策略——q 按空白切 token AND 组合，**≥3 字符走 FTS MATCH**（双引号包裹防注入，`db.$client` 原生查询，同 K35 agent 模块先例），**<3 字符回退 LIKE**（trigram 实测不命中短词）。FTS 虚表不入 Drizzle schema。⑤ API（新 ACL 资源 `materials`：admin/operator 全量，assistant 只读）：`GET/POST /materials`、`GET/PATCH/DELETE /materials/:id`；**列表项不含 content**（带 `contentLength` + `excerpt` 前 100 字符），全文走 `GET /:id`；过滤 kind/deliveryId/customerId/`orphan=1`（无交付单或无客户）。⑥ 前端：新菜单页「资料专区」`/materials`（运营流程组；普通 table 非 DataGrid——长文本不做行内编辑；搜索 + kind 下拉 + 「仅看未关联」checkbox；`MaterialFormModal` kind 切换 content/url 字段（content 降级为可选初稿；关联选择统一 `EntityPicker` chips+搜索组件），`MaterialViewModal` 只读全文 markdown 渲染）；文本类全文维护走独立编辑页 `/materials/:id/edit`（编辑/分屏/预览三态，Ctrl/Cmd+S 保存，行级 OCC）；交付单详情页加「资料」card（`fixedDeliveryId` 预填）；客户总览页加「资料」card + 统计 `materialCount`（overview DTO 扩展 `materials`）。**不做**：历史数据批量导入功能（走 Agent SQL 端点 admin 批量 INSERT）、语料喂 LLM 打标（content 已入库，结构就绪）、资料导出 Excel、圈子工作台资料区块 | 2026-08-28 产品决策（用户拍板：场次即交付单无父子；资料多人共享 M2M；允许孤儿资料后补关联；FTS5 必要）。`0020_delivery_materials.sql` 迁移 |
| K55 | **客户维护记录（时序时间线）**：销售为每个客户随手记录跟进触点，补足「结构化业务事件（成交/交付/资料）」之外的客户侧自由日志。① 新表 `customer_maintenance_records`（`0021_customer_maintenance_records.sql`）：`customer_id`（FK，必填）+ `kind`（follow_up 跟进联系/status_change 状态变化/lead 线索意向/note 一般备注/other 其他）+ `happened_at`（**记录对应时间点，可与 created_at 分离**——销售常补录昨天沟通）+ `content`（自由文本）+ 审计/软删；无 FTS / 无 M2M / 无多态关联。② **纯时间线表达客户状态，不新增 `customers.status` 列**（避免与 `customer_type` 语义打架 + 少一套枚举/label；状态变化用 `status_change` 记录 + `content` 表达）。③ API（新 ACL 资源 `customerRecords`：admin/operator 全量，assistant 只读——同 deals/deliveries/materials）：嵌套子路由 `GET/POST /api/v1/customers/:customerId/records`、`GET/PATCH/DELETE /records/:id`；行级 OCC（updatedAt，K24）；单条记录归属校验（防跨客户读单条，404）；customer 软删/不存在 404；body 不含 customerId（取自路径）。④ 前端：客户总览页 `/customers/:id` 新增「维护记录」card（时间倒序；badge 上 kind 类型；`MaintenanceRecordFormModal` kind 下拉 + 记录日期 + 内容；assistant 只读无新增/编辑/删除）；overview DTO 扩展 `maintenanceRecords` + stats `maintenanceRecordCount`。⑤ 联动加分项：新建 `follow_up`/`lead` 记录顺带 bump `customers.last_followed_at`（取 MAX 防倒序回退）。**不做**：记录→成交/交付/资料多态关联、全局「最近维护动态」跨客户 feed、FTS、kind 用户自定义、`customers.status` 列、导入（历史补录走 Agent SQL 端点） | 2026-08-29 产品决策（用户拍板：纯时间线不新增 customers.status；assistant 只读；并入客户总览页时间线）。`0021_customer_maintenance_records.sql` 迁移 |
| K56 | **成交分成 + payout（v2 三级分红）**：销售团队财务，以「成交」为粒度。① 表：`deal_commissions`（deal_id 唯一、**懒生成**——只有被配置过的成交才有行，未配置经 LEFT JOIN NULL 判定并在读取时动态套全局默认方案）+ 明细 `deal_commission_items`（一成交一行、一人一行，`percentage` = **占分红池的内部分配**，Σ≤1）+ `deal_payouts`（每成交 ≤2 期）。② **三级模型**：税后基数 → 总比例 → 内部分配。总比例回退 `deals.commission_ratio` → `products.commission_ratio` → `commissionDefault.totalRatio`；分红池 = `round(round(amount×after_tax_ratio)×totalRatio)`，每人 = `round(分红池×percentage)`（v1 单级 amount×after_tax×percentage 被 v2 取代，0027 清旧自定义配置）。③ 默认方案 `system_configs code='commissionDefault'` 存 `{totalRatio, rules}`（rule source ∈ owner=客户归属人/dealOwner=成交负责人/user=指定人；**默认方案总含成交负责人+客户归属人**、规则缺席 0 占位；`GET/PATCH /system/commission-default` 仅 admin）。④ API（新 ACL 资源 `dealCommissions`：admin/operator 配置、assistant 只读；payout 同权限）：`GET/PUT /deals/:id/commissions`（PUT items=[] 还原默认）+ `GET /deals/commissions` 管理页列表——`sort`（dealDate/deliveryDate/amountCents/updatedAt，缺省 updatedAt）+`order`、`startDate/endDate`（按 deal_date）、交付日期范围/空否、`stage`、`minAmountCents`、`status=default|custom`、`payoutStatus=pending|paid`、q、分页 + `filters` 动态条件组（JSON 字符串 `{combinator: and|or, rules[]}`：dealDate 范围 / deliveryDate 范围+empty|notEmpty / productId in 多选，与 flat 参数恒 AND 叠加，非法 JSON/规则 422）+ 导出 xlsx 同口径。⑤ payout：`GET/PUT /deals/:id/payouts`（`{payouts:[{seq:1|2,payoutDate,rate}]}` 整表替换，金额服务端 = round(分红池×rate)，池不可算 422，`[]` 清空，不要求交付日期）+ `PATCH payouts/:seq`（`status:pending|paid`，paid 记 paid_at）+ `POST payouts/refresh`（待发期按当前分红池重算金额、已发期保留历史不动，日期/比例/状态不变；无待发期 200 no-op；池不可算 422）。⑥ 每人每期金额**不物化**，由 shared `splitPayoutAmount` 推导（期金额 × 分配比例逐人 round、尾差兜底最大份额人、Σ每人 = round(期金额 × Σ比例)）；导出 xlsx 含「Payout 明细」（成交×期×参与方长表）+「统计」（按期×参与人小计 待发/已发/合计），payout 编辑器内嵌同一推导的每人每期预览。⑦ 前端菜单页「成交分成」`/deals/commissions`（默认方案编辑器仅 admin，明细/payout 编辑器 admin/operator；`CommissionFilterBuilder` 条件列表 + 全局 AND/OR，交付日期空否与成交口径（默认 stage=paid&minAmountCents=1 可切全部）为常驻外部条件下拉、常驻「日期比较」控件映射 flat 日期参数，均与条件组恒 AND 叠加，导出同口径）；成交页与分成页同时展示成交负责人与客户归属人。**不做**：分成/ payout 金额快照（K59 批次才快照）、跨成交批量配置、多级审批 | 2026-08 产品决策（v1），2026-09-02 v2 产品决策（用户拍板三级：税后基数→总比例→内部分配；percentage 改 pool-relative 并清旧配置）。`0023_deal_commissions.sql`（v1）、`0027_deal_commission_v2.sql`（v2：新增 deals.commission_ratio + deal_payouts）迁移 |
| K57 | **资料存储 + 对象存储资料类型**：独立于 K53 备份的第二套 S3 兼容配置。① `system_configs code='materialsS3'`（无新表）：value JSON `{ enabled, endpoint, region, bucket, prefix, accessKeyId, secretAccessKey }`（无 keep）；API `GET/PATCH /system/materials-s3-config` + `POST /system/materials-s3-config/test`，仅 admin，掩码/placeholder/四要素完整性同 K53，与备份配置互相独立。② 资料 `kind` 增 `file`（对象存储）：`0025_material_files.sql` 重建 CHECK + 列 `object_key/content_type/file_size/original_filename`；JSON POST kind=file 422，创建走 `POST /materials/upload` multipart（title/deliveryId/customerIds + file，上限 32MB），替换 `POST /materials/:id/file`（OCC updatedAt），读取 `GET /materials/:id/file`（图片 inline 预览，`?download=1` 或非图片 attachment），软删尽力 DELETE 远端对象。③ 前端：系统设置 tab「资料存储」；资料表单 kind=对象存储时改文件选择；查看弹窗图片 `<img>` 同源预览，列表/详情提供下载。**不做**：分片上传、公开桶直链、SVG 预览（XSS）、资料走备份桶 | 2026-09-04 产品决策。`0025_material_files.sql` |
| K58 | **资料标签（tags 分域 + 资料 M2M）**：咨询资料需要独立的标签体系做检索分类，不与客户词表混用。① `tags` 加 `domain`（`customer` 客户 / `material` 资料，`NOT NULL DEFAULT 'customer'`，老行默认 customer）：live-unique 从 `name` 改 `(domain, name) WHERE deleted_at IS NULL`，同域同名 live 冲突 409、跨域同名允许；`GET /tags` 新增 `domain` 查询参数（**缺省 customer**，客户页/业务设置不混入资料词）、创建 body 可带 `domain`（缺省 customer）、PATCH 不可改域；TagDto 带 domain；词表写仍 admin only。② 新 M2M `delivery_material_tags`（`(material_id, tag_id)` 复合 PK，FK 均 `ON DELETE CASCADE` + `tag_id` 索引；`created_at`/`created_by`；**硬删**同 customer_tags）。③ 资料写字段 `tagIds`（K24 关系数组语义：缺席不动 / `[]` 清空 / [ids] 整表替换；id 必须是 domain=material 的 live 词否则 422）+ `newTagNames`（≤10 个，trim 1..50 字；同名 live 资料词直接复用，否则**免审批自动建** domain=material/scope=other/enabled=1 的词——词表写 admin only，这是运营在资料表单随手建词的唯一通道，AI 自建词先例见 K46）；JSON 与 multipart 上传均支持（tagIds/newTagNames 为 JSON 数组字符串字段）；MaterialDto 增 `tags: {id,name}[]`（只展开 live，软删标签 join 行保留不展开，K9 类比）。④ 列表 `GET /materials?tagId=` 等值过滤；q 模糊搜索每个 token 额外 OR 资料标签名命中（≥3 字符 FTS 分支与 <3 字符 LIKE 分支都并入）。⑤ 客户 AI 打标（K46/K50）**固定 domain=customer**，不受资料词污染（`listEnabledLiveTags`/`ensureAiTag` 按域取词）。⑥ 前端：资料专区列表加「标签」列 + 标签单选下拉筛选（fixedQuery 拼 tagId）；`MaterialFormModal` chips 选词 + 随手建新词；查看弹窗显示标签；业务设置页 `/business-settings` 同页两卡片分域管理（客户标签词表 / 资料标签词表，资料域不显示分类列）。**不做**：资料 AI 打标、多标签 AND 筛选、标签跨域迁移 | 2026-09-04 产品决策。`0026_material_tags.sql` 迁移 |
| K59 | **Payout 结算批次（分成发放）**：在 K56 payout（每成交 ≤2 期）之上新增按日期范围批量结算能力。① 三张新表（`0029_payout_batches.sql`）：`payout_batches`（name + range_start/range_end 筛选口径 + status `draft|locked|paid` + locked_at/paid_at + 审计四列）；`payout_batch_items`（batch_id CASCADE + deal_id + seq，`UNIQUE(batch_id, deal_id, seq)`——**按 `(deal_id, seq)` 引用 `deal_payouts` 而非 payout 行 id**，因 `PUT /deals/:id/payouts` 是整表 delete+insert 行 id 会变；锁定时快照 `amount_cents/payout_date/rate`，draft 为 NULL 走实时计算）；`payout_batch_item_shares`（item_id CASCADE + user_id + amount_cents，`UNIQUE(item_id, user_id)`——**锁定时按 shared `splitPayoutAmount` 物化人均分摊快照**，作为财务查账基准；unlock 直接清空快照+shares，不留历史）。② 状态机 `draft→locked→paid` + `locked→draft`（unlock）：draft 可增删明细；lock 校验全部明细底层 payout 仍存在且 pending（stale 明细 422 带清单），事务内快照金额 + 按当前分成解析（含默认方案回退，复用 deal-commissions 解析逻辑提炼共用 helper）跑 splitPayoutAmount 物化 shares；mark-paid 仅 locked，事务逐条把底层 payout（存在且 pending）置 paid/paid_at=now，批次置 paid/paid_at，返回 `meta:{marked,skipped}`；非法迁移一律 409。③ **原子性防重付**：同一 payout 只能进一个 draft/locked 批次——创建时事务自动纳入范围内 `status='pending'` 且未被任何活跃批次占用的 payout；手动添加已在其它活跃批次的 409（带批次信息）。④ API（新模块 `modules/payout-batches` 三层 + export.ts，ACL **复用 `dealCommissions` 不新增资源**，admin/operator 写、assistant 只读）：`GET/POST /payout-batches`（列表带 itemCount/totalAmountCents，draft 实时 sum、locked/paid sum 快照）、`GET /payout-batches/candidates`（待发候选 + shares 预览 + activeBatchId 标注）、`GET/PATCH/DELETE /payout-batches/:id`（详情含 items + 按参与人聚合 summary（byMonth 成交月份 Asia/Shanghai YYYY-MM / byProduct）；PATCH 仅 draft 改 name；DELETE 仅 draft 硬删 CASCADE）、`POST/DELETE :id/items`（仅 draft）、`POST :id/lock|unlock|mark-paid`、`GET :id/export.xlsx`。⑤ xlsx 导出两 sheet：「发放汇总」（每参与人合计 + 参与人×成交月份 pivot + 总计行）、「发放明细」（明细×参与人长表：成交日期/月、产品、客户、成交负责人、期次、payout 日期、比例、期金额、分摊金额）；draft 用实时值、locked/paid 用快照；日期走 `excelDate`。⑥ 前端：新菜单页「分成发放」`/deals/payout-batches`（批次列表 + 新建 modal + status 筛选，行操作按状态 + `can(role,"dealCommissions","update")` 显隐）+ 详情页 `/deals/payout-batches/:id`（人员汇总 card + 发放明细 DataGrid + stale 行高亮 + 添加明细 modal 走 candidates 多选），PAGE_REGISTRY 注册、assistant 全只读。**不做**：unlock 历史保留（快照直接清空）、批次范围改后自动重筛（仅改名）、部分标记已发（批次级整批）、后台任务化（同步事务即可）、新 ACL 资源、软删/回收站 | 2026-09-09 产品决策。`0029_payout_batches.sql` 迁移 |
| K60 | **文案工作台（私域运营分组）**：新侧栏分组「私域运营」+ 菜单页「文案工作台」`/copywriting`，按私域内容方法论用 LLM 生成与审计文案。① 两张新表（`0030_copywriting.sql` + `0031_copy_templates_seed.sql` 种子）：`copy_templates` 提示词模板词表（`dimension` 六值 background 业务背景/audience 目标客群/topic 主题内容/goal 预期目的/outputType 产出类型/polish 润色要求 + name + content + sort/enabled + 审计四列 + 软删；live 唯一 `(dimension,name) WHERE deleted_at IS NULL`，同域同名 409，仿 tags K45；**0031 种子 21 条六维度模板**——源自 docs/reference 私董运营文案手册（260911），数字一律不写死/没把握标「待核」、固化各渠道口吻与风格红线，仅当词表无 live 行时插入、不覆盖 UI 维护）；`copy_items` 已保存文案（title 必填 + **六段维度文本快照** + content + `audit_report` 审计 JSON 快照 + 审计四列 + 软删）。② **模板与文本解耦**：「选模板」= 前端把模板 content 填入输入框可再编辑（本次自定义），generate/review/audit 只收最终文本快照、不解析模板 id——历史文案不受模板改动影响。③ API（新模块 `modules/copywriting` 三层，新 ACL 资源 `copywriting`：admin/operator 全量、assistant 只读；模板维护 operator 可写——提示词模板是运营内容资产，不同于 tags 词表 admin-only；generate/review/audit 挂 create 动作）：`GET/POST /copywriting/templates`、`PATCH/DELETE :id`（OCC）；`POST /copywriting/generate`（topic 必填，其余五段可空；prompt 六段按中文标签拼接空段省略，temperature 0.7，输出 `{"title","content"}`——**LLM 产出标题**，title 缺失回退正文首行截断）→ `{data:{title,content}}`；`POST /copywriting/review` **逆向检查**（生成后第二轮 LLM，temperature 0.3：检查文本并**执行一轮修改**，修订稿才是产出；输出 `{"title","content"}`，修订稿标题缺省沿用输入标题）；`POST /copywriting/audit`（用户视角审计：是否达到预期目的/是否有不适表达/是否有不清晰信息提高理解成本，temperature 0，输出 `{verdict: pass|warn|fail, summary, issues:[{aspect,detail,suggestion}]}`，宽松解析逐字段兜底 verdict 非法→warn）；**三者 system prompt 统一经 `system_configs` code='copywritingPrompts' 管理**：内置默认 = `modules/copywriting/prompts.ts` 女商红线版（不可修改；generate 含 title 输出契约，含 review 逆向检查终审编辑默认），GET 返回生效值、PATCH null/空串恢复默认（admin，非密钥不掩码、无意 OCC），请求体 `systemPrompt`/`reviewPrompt` 可单次覆盖；`GET/POST /copywriting/items`、`GET/PATCH/DELETE :id`（q LIKE title/content + OCC + 软删）。④ LLM 选取优先级：`system_configs` code='copywritingLlm'（文案专用，K60++，`GET/PATCH /system/copywriting-llm` + `POST .../test` 连通性探测——test 接受可选 body 现值覆盖在已保存配置上，三要素不齐 422、上游失败 502 `LLM_ERROR`；GET 掩码 apiKey、PATCH 空串/缺席保留旧值、传 null 显式清除、回 `dedicatedReady`）完整时 generate/review/audit 优先走专用连接，否则回退系统级 code='llm'（`getAiConfig`），两者都未配置 422，失败 502 `LLM_ERROR`，测试 `llmFetch` 注入 mock（同 K46）。⑤ 前端 `/copywriting` 四 tab：生成与审计（六维度 = 模板下拉 + 可编辑 textarea（纵向整行平铺、resize 仅纵向，防长内容与横向拉伸错位）；「生成后自动逆向检查」开关默认开：一次点击顺序跑 generate → review，修订稿进可编辑结果区——标题输入框（LLM 预填、保存必填）+ 正文编辑框，原始稿折叠留档对比；行内操作：逆向检查修订（编辑后可重跑）/AI 审计（报告卡片）/复制/保存文案（**不再弹窗**，标题为空 toast 拒绝），保存带六段快照与审计快照）、已保存文案（q + 分页 + 查看/编辑/删除，assistant 只读）、模板管理（六维度卡片词表 CRUD，无写权限只读）；system prompt 与文案专用 LLM 维护在本页「提示词配置」tab（admin：generate/review/audit 三个覆盖值 + 一键还原默认 + 专用 LLM 四字段含测试连接按钮；已从系统设置迁入）。**不做**：模板版本历史、文案与客户/交付关联、FTS（q LIKE 即可）、后台任务化（同步请求）、流式输出 | 2026-09-11 产品决策（用户拍板：六维度方法论 + 模板可选可自定义 + 用户视角审计 + 保存备查；同日迭代拍板：system prompt 内置默认（女商红线）+ copywritingPrompts 可管理覆盖 + 逆向检查二轮审修 + 结果标题 LLM 产出 + 生成页布局重排）。`0030_copywriting.sql` + `0031_copy_templates_seed.sql` 迁移 |
| K61 | **工作台快照分发（gb-content 系统层 → 成员机）**：不懂 git 的团队成员经 HTTP 快照同步拿到 gb-content 工作台，授权复用 K35 PAT（同一 `~/.gb-crm/credentials.json`），git 私库退为维护者个人备份镜像。① 新表 `workbench_versions`（`0032_workbench_versions.sql`）：**不可变发布记录**（commit_sha/commit_subject/note + file_count/total_bytes + `manifest_json` + published_by/published_at；无审计四列/软删——版本是分发日志而非业务记录，滚动保留 `WORKBENCH_VERSIONS_KEEP=10` 份，超出**硬删**并 GC 其独占对象，语义同备份滚动清理）。② 存储：`system_configs` code=`workbenchS3`（第三套 S3 配置，形态同 materialsS3 无 keep；`GET/PATCH /system/workbench-s3-config` + `/test`，仅 admin、secret 掩码、enabled 四要素校验，与备份/资料互相独立）；对象 key `{prefix}workbench/objects/<sha256>`——**内容寻址**（同内容多路径/跨版本去重，先 ListObjects 去重后只 PUT 新对象）；文件体不入库。③ 发布 `POST /api/v1/workbench/versions`（multipart：bundle=tar.gz（`git archive --format=tar.gz` 产物，≤32MB 走全局 multipart 上限）+ commitSha(7~40 hex)/subject/note）：**仅 admin**（cookie 或 write PAT；read PAT 被 session-auth「read 仅 GET/HEAD」拦下——发布即质量门，只属于维护者）；tar 解析为零依赖手写读取器 `modules/workbench/tar.ts`（house style 同 lib/s3.ts：ustar + pax path/size 记录、目录条目跳过、符号/硬链接与特殊类型显式拒绝、逐条目路径校验拒 zip-slip/绝对路径/`..`/反斜杠/控制字符与制表符（制表符会破坏 TSV 清单）、头部 checksum（无符号/有符号任一）、条目数 5 万/解压总量 512MB/路径 1KB 三重上限防炸弹；mode 规范化为 0o755/0o644 两档）；解包→逐文件 sha256→manifest 按 path 排序→去重上传→INSERT 版本→滚动硬删超龄版本→孤儿对象 GC（保留版本引用并集之外尽力删除，失败不阻断发布，语义同 K53 远端修剪）；S3 故障 502 `S3_ERROR`。④ 读取（任意已认证身份，read PAT 即可）：`GET /workbench/versions`（分页）、`/versions/latest`、`/versions/:id`（含 manifest 数组）；`GET /workbench/manifest.tsv`（`?version=` 缺省最新；元数据行 `#key\tvalue` + 数据行 `sha\tsize\tmode\tpath`——**脚本友好 TSV**，成员机 bash/awk 零 JSON 依赖）；`GET /workbench/objects/:sha`（**CRM 代理 S3 回包**，成员机只要求可达 CRM 不要求可达 S3；sha 先 ListObjects 精确前缀确认存在以区分 404 与上游故障；ETag=sha256；内容不可变）。⑤ 安装器 `GET /agent/workbench/install.sh` + `GET /agent/workbench/install.ps1`（Windows PowerShell 版，公开同信任面；注入 baseUrl 同 login.sh/login.ps1——ps1 模板纯 ASCII（PS 5.1 无 BOM 按 ANSI 读、BOM 炸 `irm|iex`，中文默认目录名以码点书写），HttpClient 直连绕系统代理 + 显式 UTF-8 解 manifest（中文路径）+ SHA256 字节哈希校验，不依赖 curl/shasum；凭证复用/现签逻辑同 skill 安装器 SKIP/FORCE 语义，登录沿 /agent/login.ps1；目标 `~/闪光团队工作台` 可用 `GB_WORKBENCH_DIR`/首参覆盖；拒绝装进 .git 工作副本；逐文件下载 sha 校验落盘——sh 版按 mode chmod，Windows 无执行位忽略 mode；写 `.gb-workbench/{manifest.tsv,version}`（BOM-less UTF-8 + LF，跨平台 awk 可读）。装机命令——macOS/Linux 一条命令 `curl -fsSL …/install.sh | sh`、Windows `irm … | iex`、组策略禁远程脚本时的两步变体（`irm -OutFile` 后 `-ExecutionPolicy Bypass -File`）——统一记在 docs/dev.md「工作台安装」，skill 安装同款变体记在 dev.md「Skill 远程安装」）。⑥ 客户端脚本在 gb-content 仓库：`sync.sh` **双模式**（仓库根有 `.git` → git pull --rebase + 重建范例索引 + 有未推送提交提醒跑 publish.sh；否则 HTTP 增量：GET manifest.tsv→版本一致即退出→与本地 manifest awk diff→待下载/待删除→**staging 全量下载并逐个 sha 校验通过才落盘**（中断安全幂等）→覆盖/删除前对「本地实际 hash ≠ 本地清单记录」的漂移文件备份到 `.gb-workbench/backup/v<版本>/`（不静默丢）→最后更新本地状态→人话汇报）；`publish.sh`（工作树必须干净 + 范例索引必须新鲜（不新鲜拦截要求先 commit）→`git archive HEAD`→write PAT POST）；`bootstrap.sh` 自检（模式/全局 skill/凭证）。成员机**不需要 python3/git/jq**（manifest 为 TSV，凭证用 sed 按固定格式提取，登录沿 login.sh）。（2026-09-19 补：`sync.ps1` Windows 成员机版入 gb-content 同目录——PowerShell 原生、纯 ASCII（同 install.ps1 约束），语义同 sync.sh 成员分支：manifest diff → staging 全量校验后才落盘 → 漂移备份 → 最后写状态；遇 `.git` 拒跑让位 git/sync.sh；install.ps1 收尾提示同步指向 sync.ps1，成员机 Windows 不再需要 Git Bash/WSL。）⑦ 前端：系统设置新 tab「工作台分发」（admin，表单同资料存储）。**不做**：服务端 git/服务器拉 git、增量 patch 协议（manifest diff 已按文件增量）、成员上传收件箱（贡献走飞书发维护者代办，二期再议）、分片上传（包 ≤32MB；超大素材期再演进发布端两段式 per-file 上传）、版本回滚端点（旧版本 manifest/对象仍在保留期内，重装即回滚） | 2026-09-13 产品决策（用户拍板：HTTP 快照分发；S3 对象存储；按文件内容寻址增量同步；授权复用 gb-crm PAT）。`0032_workbench_versions.sql` 迁移 |

| K62 | **客户全景驾驶舱（客户洞察分组，四期交付）**：从「客户分层统计」重构为「经营决策台」——页面回答生意里的真实决策问题（在哪办活动/谁该升级/谁在等回访），一切像素落到带名字的客户。核心原则**口径即 API**：全部统计口径只活在服务端，Web 与 agent（gb-crm skill 通用 HTTP）消费同一组 `GET /insights/*` 端点，响应带 `meta.calibre` 自描述（温度权重表/TTL/撮合加成），skill 0.14.0 声明「禁手写 SQL 重算温度」防口径漂移；口径常量代码真相源 = `packages/shared/src/insights.ts`。① **温度模型**：事件注入热量、时间指数衰减——raw=Σ 权重×2^(−距今天数/21)，T=clamp(round(raw×10),0,100)；权重 lead 4/follow_up 2/status_change 1/note·other 0.5/成交 gift 3·paid 8·refunded −6/场次资料 2/进行中交付每周 +1 封顶 3（当下事件不衰减）；标定：一周内 paid≈61、lead3d+follow_up10d≈51、90 天前跟进≈1。② **三张新表**（`0033_customer_insights.sql`，customers 零改动）：`signal_topics` 归一主题词表（live 唯一名；种子运行时预热：兴趣域标签+产品名+高频行业）；`signal_topic_relations` 词表图谱（related 边，source llm/admin——**LLM 建新词必须带 nearest 现有词**，撮合两级召回第二级）；`customer_signals` 客户信号（type 八类 growth/risk/intent/interest_hint/need/supply/lifecycle/sentiment + topic + content + 出处可溯源 source_type/source_id/source_at + mention_count + confidence + **无独立 status 列**——状态是推导值：rejected_by 非空=已否决、superseded_by 非空=已被取代、有效=未软删∧未否决∧未取代∧(expires_at 为空或>now)；TTL：intent/need 90 天、risk/sentiment/interest_hint 180、supply 365、growth/lifecycle 不过期只被同主题新事实取代）。③ **信号生命周期无人工确认**（生效即用）：保质靠置信度过滤（响应带 confidence，决策名单阈值可配）+ 出处透明（点回原文）+ TTL/取代自净 + 看到错的随手否决（rejected 样本不作流程门禁）。④ **抽取任务** `insights-signal-extract`（K51 注册）：params customerId 单抽/all 全量回填/缺省扫尾（有记录比该客户最近 extracted_at 新——兜住 agent SQL 直写路径）；打包客户文本 bundle（来历+备注+live 记录最新 50 条、单条 2000 字封顶）→ LLM（复用 code='llm' 配置，prompt v1 内置）→ **幂等 ingest 三语义**：同源同事实（type+topic+content 全等）跳过 / 同源同 type+topic 异内容取代（同记录其他事实共存）/ 跨源同 type+topic 且 source_at 相差≤90 天合并 mention_count+1；来源记录软删 → 其信号软删清理；LLM 未配置 validate 422，单客户失败 partial 继续。⑤ **增量双通道**：维护记录 REST 建改删后 enqueue 单客户抽取（LLM 未配置静默跳过绝不影响落库）+ 夜间定时扫尾（管理员在定时任务配 cron，params 留空）。⑥ **API**（`modules/insights` 三层，新 ACL 资源 `insights`：admin/operator，assistant 拒绝——含金额聚合与风险/情感浓缩，如需放开走 pageAccess 评估不进矩阵；全 GET 只读 + signals/topics 写入口）：`GET /insights/pivot?x&y&window&ownerId`（**经纬透视**：12 轴任意两轴组合——stageTag/identityTag/interestTag/city/region(城市前缀派生不落库)/customerType/channel/owner/temperatureBand(冰点<25·温和25-60·活跃≥60)/valueBand(已付款 0/<1万/1-5万/≥5万)/ladder(行为推导：产品类型∪交付分类→未成交/活动知识/咨询/圈子，≥2 类=多类复购)/signal(活跃信号类型)；桶带中文名，格点开=客户清单+样本名，band 类轴固定序其余按客户数降序）、`GET /insights/customers/:id/depth`（深潜：温度+180 天 13 点走势+已付款+阶梯+信号时间线）、`GET /insights/signals`（list，active 谓词过滤）、`POST /insights/signals`（人工补录直生 active、confidence 1、建词免审批对齐 K58 资料词模式）、`POST /insights/signals/:id/reject`、`GET /insights/topics`（词表+健康度统计：信号数/需求数/供给数/related 名）、`POST /insights/topics/:id/merge`（同义合并：历史信号 topic_id 全改指含已取代行、related 边迁移防自环、本词软删）。⑦ **前端**：新侧栏组「客户洞察」，一期页 `/insights` 全景透视台（经纬下拉+时间机器 30/90/180/365+只看我的+四个预置决策切片；结论先行人话行；玄黑浓度热度矩阵；格子弹客户清单；点人名开**深潜抽屉**：温度大字+色阶语义类+手绘 SVG sparkline+信号时间线 active 实线历史淡化+直达总览页）；tokens.css 驾驶舱 token 组（温度色阶灰蓝→燧石灰→琥珀→琥珀后段，漆红不参与温度渐变仍只给行动项；热度浓度上下限；抽屉缓动）——零新依赖（手绘 SVG，无图表库）。⑧ **二期起**：选址台/阶梯台/意图台/守护台（决策台，消费一期数据）、**三期**缘分清单（need×supply 确定性 join：exact 满分 + 1-hop related ×0.7 两级召回，加成同城 2/同交付 2/同场次 1/反复提及 1，risk 未过期者不进名单、只建议不自动牵线、v1 不存边——真引荐记维护记录）+ 词表健康度管理页、**四期**场次语料纳入抽取 + AI 结论行（复用 LLM 通道）。**不做**：人工确认队列（无 pending 状态）、signals 物化汇总表、`customers.status`/referred_by 等新列（能推导不存储）、行级权限、ECharts 等图表依赖 | 2026-09-23 产品决策（用户拍板：决策台而非统计报表；信号无人工确认靠 TTL/取代/置信度自净；need×supply 撮合走词表图谱两级召回；口径即 API 供 agent 复用；四期全做）。`0033_customer_insights.sql` 迁移。skill 0.14.0 客户洞察节。2026-09-23 追记：增量触发补盲三处（新客户来历/备注、PATCH 来历/备注、文本类语料建改删对关联客户入队，扫尾扩为客户行∪关联语料变动，transcript 源判活=资料 live 且仍挂该客户）+ skill 0.15.0「复杂资料整理入库」主工作流（endpoint 侧协议：复杂资料通读盘点→客户/交付/交付类别/资料/跟进记录按序落库，全走 REST 禁 SQL 直写业务表——组合校验/审计/抽取触发链只在 REST 完整；signals 由触发链自动生成不手工造，agent 只核对或按明确事实人工补录） |

---

## Proposed Design

### 1. 系统上下文

```mermaid
flowchart LR
  subgraph operators [闪光团队成员]
    Admin[管理员]
    Ops[团队运营]
    Asst[兼职助手]
    Agent[本机 Agent / Skill]
  end

  subgraph gbCrm [gb-crm 单进程]
    Web["apps/web\nVite React"]
    Api["apps/api\nFastify"]
    Sqlite[("SQLite WAL\ngb-crm.sqlite")]
    Web -->|cookie /api/v1| Api
    Agent -->|Bearer PAT /api/v1| Api
    Api --> Sqlite
  end

  Admin --> Web
  Ops --> Web
  Asst --> Web
  Admin --> Agent
  Ops --> Agent
  Asst --> Agent
```

浏览器只打本系统。v1 **不做飞书导入**；主数据在管理端维护。微信小程序不接入，只在 `customers.wechat_openid` 留空列。Agent 不走 cookie，走 K35 PAT（见 §5 Agent 令牌）。

### 2. 仓库目录

```
gb-crm/
  package.json                 # name: gb-crm, private, workspaces: apps/*, packages/*
  package-lock.json
  tsconfig.base.json           # strict, noUncheckedIndexedAccess；不含 bundler
  eslint.config.js             # PR 1 起
  vitest.workspace.ts
  .nvmrc                       # 24
  .gitignore                   # node_modules, dist, coverage, *.sqlite*, .env, data/
  .github/workflows/ci.yml     # PR → dev: npm test + typecheck + lint
  Dockerfile                   # PR 14 必做；sqlite 不 COPY 进镜像
  docker-compose.yml           # 内网一键：volume + 反代建议见 README
  docs/                        # core.md / design.md / dev.md / style.md
  skills/gb-crm/               # Agent skill 备用包（K35）；不自动进 Grok 扫描
    SKILL.md
    scripts/gb-crm.py
  example/example_page.html.mhtml
  apps/
    api/
      package.json             # @gb-crm/api
      tsconfig.json
      vitest.config.ts
      drizzle.config.ts
      drizzle/0000_init.sql
      drizzle/0001_api_tokens.sql   # K35 PAT
      src/
        index.ts               # listen
        app.ts                 # buildApp() 供 inject
        env.ts                 # Zod 解析 process.env
        db/client.ts           # better-sqlite3 + drizzle + PRAGMA
        db/schema.ts
        db/migrate.ts
        db/bootstrap-admin.ts
        plugins/cookie.ts          # 签名 cookie，secret=SESSION_SECRET
        plugins/session-auth.ts    # cookie 或 Bearer；touch 节流；1% GC
        plugins/rbac.ts            # requireCan(resource, action) 读 shared.can
        plugins/error-handler.ts
        plugins/static-spa.ts      # 生产：非 /api、非文件 → index.html
        modules/auth/{routes,service,session-repo,token-repo,token-service,login-script}.ts
        modules/auth/login.sh      # GET /agent/login.sh 模板
        modules/auth/login.ps1     # GET /agent/login.ps1 模板（Windows）
        modules/users/{routes,service,repo}.ts
        modules/channels/{routes,service,repo}.ts
        modules/products/{routes,service,repo}.ts
        modules/customers/{routes,service,repo}.ts
        modules/agent/{routes,skill-install}.ts   # K35：POST /api/v1/agent/sql + /agent/skill/gb-crm/* 下发
        modules/agent/install.sh   # /agent/skill/gb-crm/install.sh 模板
        modules/agent/install.ps1  # /agent/skill/gb-crm/install.ps1 模板（Windows）
        lib/{pagination,fuzzy,audit,errors,patch-kernel,assemble}.ts
      test/
        helpers/{tmp-db,build-test-app,auth}.ts
        modules/...
    web/
      package.json             # @gb-crm/web
      vite.config.ts           # proxy /api → :3001, alias @gb-crm/shared → packages/shared/src/index.ts
      vitest.config.ts
      tsconfig.json            # moduleResolution bundler（仅 web）
      index.html
      src/
        main.tsx               # BrowserRouter + QueryClientProvider
        App.tsx                # Route: /login /customers /channels /products /users
        styles/tokens.css      # 快照 :root 原值（小写 hex）；可加 --on-ink
        styles/base.css        # **几乎原文**拷贝 mhtml CSS（含 collapse / empty / disabled / sticky / badge）
        api/client.ts
        auth/AuthProvider.tsx
        layout/{AppLayout,Sidebar,Header}.tsx
        pages/{Login,Customers,Channels,Products,Users}Page.tsx
        components/DataGrid/{DataGrid,EditableCell,Pagination,ColumnPicker,rowPatchQueue}.ts
        components/{SearchBar,Modal,ConfirmDialog,Toast}.tsx
        columns/{customers,channels,products,users}.ts
      test/...
  packages/
    shared/
      package.json             # type:module, exports: { ".": "./src/index.ts" }
      src/
        index.ts
        enums.ts
        labels.ts              # 全量，禁止节选
        acl.ts                 # can(role, resource, action)
        schemas/{auth,user,channel,product,customer,common}.ts
```

根 `package.json` 的 `workspaces`：`apps/*`、`packages/*`。

根 `package.json` 脚本：

```json
{
  "scripts": {
    "dev": "concurrently -n api,web \"npm run dev -w @gb-crm/api\" \"npm run dev -w @gb-crm/web\"",
    "test": "npm run test --workspaces",
    "typecheck": "npm run typecheck --workspaces",
    "lint": "npm run lint --workspaces",
    "db:migrate": "npm run db:migrate -w @gb-crm/api"
  }
}
```

`apps/api/tsconfig.json`：`module`/`moduleResolution` = **NodeNext**。`apps/web` 才用 bundler。API 跑 `tsx src/index.ts`，直接解析 `@gb-crm/shared` 的 `exports` 到源码，不做 tsup。

开发时 Vite `:5173`，API `:3001`，Vite `server.proxy."/api"` 转发。localhost 不同端口仍 same-site。这是 **开发专用** 双端口（Alternative I）；生产只暴露 Fastify 一个端口 + SPA fallback。

macOS 贡献者编译 `better-sqlite3` 需要 Xcode CLT 与 Python 3；README 写明 `xcode-select --install`。CI 用官方 Node 24 image。

### 3. 运行时架构（API 模块）

每个资源三层，禁止路由里写 SQL：

```
routes（Zod、requireCan、HTTP 映射）
  → service（事务、patch kernel、OCC、默认值）
    → repo（Drizzle）
```

权限细项 **不** 再藏在各 service 里复制。`requireCan('customers','updateOwners')` 在路由上完成。`buildApp()` 不 `listen`，测试用 `app.inject()`。SQLite **进程内单例、同步调用**；一次 `better-sqlite3` 写会卡住整个事件循环（含并行的 `/auth/me`）。v1 接受该限制。

```mermaid
flowchart TB
  subgraph http [Fastify]
    Cookie["@fastify/cookie"]
    Helmet["@fastify/helmet"]
    Rate["@fastify/rate-limit\n仅 login"]
    Auth["session-auth decorate request.user"]
    Rbac["preHandler requireCan"]
    Routes[modules/*/routes]
    Cookie --> Auth --> Rbac --> Routes
  end
  Routes --> Services
  Services --> Repos
  Repos --> Drizzle
  Drizzle --> BetterSqlite["better-sqlite3 WAL"]
```

### 4. 视觉与信息架构

**结论：独立 Admin，设计语言 1:1 复用女商。** 侧栏与登录标题锁定 **「女商 私域运营管理端」**（K34）。

PR 8 **几乎原文**拷贝 mhtml 里的 CSS（layout / sidebar-toggle / `.sidebar-hidden` / sticky header / card / table / `.empty` / `.row-disabled` / `.badge*` / login-card / modal / pagination / tabs）。不要重写一套。token 与快照一致（小写 hex）。`--on-ink: #dcd7ce` 可加（style.md 有、mhtml `:root` 无）。

从快照固化的 token：

```css
:root {
  --bg: #f1f1ef;          /* 冷灰底 paper — 主底，永不改成暖象牙 */
  --ink: #141210;         /* 玄黑 — 侧栏 / 主按钮 / 主文字；禁整页铺黑 */
  --cream: #edeae3;       /* 奶白 — 玄黑底上的字；不用纯白 */
  --accent: #ce1432;      /* 冷漆红 — 面积 ≤5%，永不铺底 */
  --text-2: #5a544c;
  --text-3: #9a948c;
  --hairline: #d8d6d1;
  --note: #a39d93;        /* 玄黑底注释 */
  --line-dark: #3a3530;
  --on-ink: #dcd7ce;      /* 玄黑底亮字（style.md 辅助） */
}
```

已验证的布局模式（必须遵守，不要重新发明）：

| 区域 | 规格 |
| --- | --- |
| 侧栏 | 宽 220px，`position: sticky; height: 100vh`，背景 `--ink`，字 `--cream` |
| 品牌点 | `.brand-mark` 10×10px `--accent`，圆角 2px |
| 当前导航 | 左 3px `--accent` 边，字改 cream |
| 顶栏 | 高 52px，白底，发丝线，breadcrumb + 用户名 + 退出 |
| 主区 | padding 28×32，底 `--bg` |
| 页头 | 标题 + 搜索条；主按钮 ink 底 + cream 字 |
| 卡片 | 白底、6px 圆角、发丝边；表在 `card-body-flush`，分页在 `card-footer` |
| 登录卡 | 白底、顶 3px `--ink` |
| Modal | 白底、顶 3px `--accent`；危险操作 `btn-danger` 红描边，不铺红底 |
| 字体 | `-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`，14px |
| 输入焦点 | `outline: 1px solid var(--ink)`，不用蓝色浏览器默认 |
| 侧栏折叠 | `.sidebar-toggle` + `.sidebar-hidden { margin-left: -220px }`，v1 要做 |
| 空态 | `.empty` 居中 `--text-3` |
| 失效行 | `.row-disabled` 字 `--text-3`、底 `--bg`（账户 disabled / 渠道暂停） |
| Badge | `.badge` / `.badge-accent` / `.badge-muted` 用于枚举 |
| sticky header | `.app-header { position: sticky; top: 0; z-index: 10 }` |

v1 导航（管理员）：

```
女商 私域运营管理端
  主数据
    客户信息      /customers
    渠道资产      /channels
    产品目录      /products
  系统
    团队成员      /users      （assistant 不可见）
```

兼职助手侧栏隐藏「团队成员」；产品目录只读可保留菜单。不要拷女商的内容/积分/会员分组。

登录页：冷灰全屏居中 340px 卡，顶 3px `--ink`，标题用侧栏同文案。mhtml 的表格是行点击；本系统 DataGrid **覆盖** `tbody tr { cursor: pointer }`：单击选中，**双击**才进入单元格编辑。

### 5. 认证与会话

```mermaid
sequenceDiagram
  actor U as 浏览器
  participant W as apps/web
  participant A as Fastify
  participant D as SQLite

  U->>W: GET /login
  U->>W: 提交用户名密码
  W->>A: POST /api/v1/auth/login
  A->>A: 登录限流 10/min/IP
  A->>D: SELECT users WHERE username=? AND deleted_at IS NULL
  alt 无用户 / account_status!=enabled / system_role IS NULL / argon2 失败
    A-->>W: 401 { error.code: INVALID_CREDENTIALS }
  else 成功
    A->>D: INSERT sessions (id, created_at, expires_at, last_touched_at)
    A-->>W: 204 + Set-Cookie gb_crm_sid（签名）
    W->>A: GET /api/v1/auth/me
    A-->>W: 200 { data: { id, username, nickname, systemRole } }
    W-->>U: 跳转 /customers
  end
```

登录 **全部** 必须成立，否则统一 401 `INVALID_CREDENTIALS`（不暴露哪一项失败）：

1. 行存在且 `deleted_at IS NULL`
2. `username`、`password_hash` 非空，argon2id 通过
3. `account_status === 'enabled'`
4. `system_role ∈ {'admin','operator','assistant'}`（**非 null**）

`employment_status` 不参与闸门。

#### Cookie 与 TTL

- 名 `gb_crm_sid`。值为 **`@fastify/cookie` 签名**后的 `sessions.id`（32 字节 CSPRNG hex）。`SESSION_SECRET` 是 HMAC 密钥；启动时 < 32 字符拒绝启动。未签名的 raw id 一律 401。
- 属性：`HttpOnly; Path=/; SameSite=Lax; Secure` 由 `COOKIE_SECURE` 控制。`maxAge` = **1 年**（与 idle TTL 对齐；2026-10-26 产品要求浏览器保留 cookie ≥1 年）。浏览器过期与服务器过期以服务器 `expires_at` 为准；cookie 先丢只是提前登出。
- 表字段：`created_at`（登录时刻，绝对上限锚点）、`expires_at`（idle 截止）、`last_touched_at`。
- **判定**（每次认证）：`now < created_at + 10y AND now < expires_at`，且用户仍 enabled、未删、`system_role` 非空。
- **Touch**（避免每个 GET 都写库）：仅当 `now - last_touched_at >= 30min` **或** `expires_at - now < 1y - 1h`（即距上次 touch 超 1h 的回访）时才 `UPDATE expires_at = min(now+1y, created_at+10y), last_touched_at = now`，并刷新 cookie `maxAge` 为剩余 idle。列表轮询不触发写。
- 登出：删当前 session + 清 cookie。禁用账户 / 软删用户：删该用户全部 session **并撤销**其 PAT。改自己密码：删 session，**不**撤销 PAT（Agent 不因改密掉线）。
- **GC**：login 时 `DELETE FROM sessions WHERE expires_at < now OR created_at < now - 10y`；其它带 cookie 的请求以 1% 概率做同样删除。

#### Agent 个人令牌（K35）

浏览器 session 对 CLI / Agent 不可用（HttpOnly cookie、idle 1 年滑动）。并行一条 **PAT**，不替换 cookie，不做 JWT。

**签发（无项目代码、只要能访问已部署 CRM）**：

```bash
curl -fsSL http://<crm-host>/agent/login.sh | sh
```

本地开发把 host 换成 `127.0.0.1:3001`。脚本从 `/dev/tty` 问用户名、密码、范围（默认 `read`）；非交互：

```bash
GB_CRM_USERNAME=alice GB_CRM_PASSWORD='***' GB_CRM_SCOPE=read \
  curl -fsSL http://<crm-host>/agent/login.sh | sh
```

脚本内部 `POST /api/v1/auth/tokens`（与 login 同档 10/min/IP），把结果写入：

```json
{ "baseUrl": "http://<crm-host>", "token": "gbcrm_ro_…", "scope": "read", "username": "alice" }
```

路径 `~/.gb-crm/credentials.json`（目录 `0700`，文件 `0600`）。stdout **不打印**明文 token。覆盖地址用 `GB_CRM_BASE_URL`。`Host` 写入脚本前须匹配 `host[:port]`，否则回退 `http://127.0.0.1:3001`（防注入）。

**令牌形态**

| | |
| --- | --- |
| 明文 | `gbcrm_ro_` / `gbcrm_rw_` + 32 字节 hex；**只在 201 响应出现一次** |
| 库内 | `api_tokens.token_hash` = SHA-256(明文) hex；另存 `token_prefix`（前 17 字符）供列表/撤销 |
| 范围 | `read` = GET/HEAD + `POST /api/v1/agent/sql`，外加撤销自己的 `DELETE /api/v1/auth/tokens/:id`；`write` = 现有 REST 写路径 + agent/sql |
| 有效权限 | REST 资源路由：**token.scope ∩ `can(role, resource, action)`**。助手的 write 令牌仍不能建客户、改归属人、看渠道密钥。`POST /api/v1/agent/sql` 例外：只读语句任意 scope / 角色放行，写语句仅 admin + write scope |
| TTL | 默认 90 天；过期或 `revoked_at` 非空 → 401 |
| 请求 | `Authorization: Bearer <token>`。有 Bearer 时**不回落** cookie |
| 闸门 | 与 session 相同：用户 enabled、未软删、`system_role` 非空 |

**Agent SQL 端点**（2026-08-21 产品拍板，推翻旧决定「不开放任意 SQL」）：`POST /api/v1/agent/sql`，body `{ "sql": string }`，仅 Bearer PAT（cookie session → 403）。用 better-sqlite3 `stmt.readonly` 判读写：只读语句（SELECT / WITH / PRAGMA）任意 scope、任意角色放行（**含渠道密钥列**，产品接受）；写语句（INSERT/UPDATE/DELETE/DDL，含 `INSERT ... RETURNING`）必须 `write` scope + `system_role='admin'`，否则 403「仅管理员可执行写 SQL」。单语句（多语句 / 语法错误 → 422 `SQL_ERROR`）。读返回 `{ columns, rows, rowCount, truncated }`（rows 为数组，上限 1000 行截断）；写包事务执行，返回 `{ changes, lastInsertRowid }`。写 SQL 绕过 PATCH 内核 / OCC / 审计列，SKILL.md 要求写时手动维护 `updated_at` / `updated_by` 且只做 CRUD。REST 资源路由（customers/channels/products/users）**保留不动**，继续服务 web 管理端。

Skill 包：仓库 `skills/gb-crm/`（`SKILL.md` + `scripts/gb-crm.py`）备用。Grok 默认扫 `.grok/skills/` / `~/.grok/skills/`，要用时拷过去。脚本读凭证并发请求；skill **不含**密钥。Agent **不要** Read `credentials.json`、不要代收密码。

#### 反代与限流

`TRUST_PROXY=true`（或文档约定生产在 Caddy 后必须设）时 `app.set('trustProxy', true)`，登录限流 10/min 键用 `X-Forwarded-For` 第一跳。未开 trustProxy 时用 socket IP。**禁止**在未信任代理时读 `X-Forwarded-For`（可被伪造）。`HOST=0.0.0.0` 且 `COOKIE_SECURE!==true`：pino **warn**「non-loopback bind without COOKIE_SECURE; put TLS in front」，**不**拒启（内网 HTTP 可能有意）。签发令牌 `POST /api/v1/auth/tokens` 与 login **同一限流档**。

`request.user` 由 session-auth decorate。未登录访问 `/api/v1/**`（除 `POST /auth/login`、`POST /auth/tokens`、`GET /health`）→ 401。`GET /agent/login.sh` 不在 `/api/v1` 下，钩子不拦；生产 SPA fallback **不得**把它吃成 `index.html`。

#### Bootstrap（migrate 之后、listen 之前）

定义 **live admin** = `system_role='admin' AND account_status='enabled' AND deleted_at IS NULL`。

1. `ADMIN_BOOTSTRAP_RESET_PASSWORD=true` 且 `ADMIN_PASSWORD` 空 → **拒绝启动**。日志：不要把 reset 长期留在 unit 文件。
2. 存在至少一名 live admin：
   - 无 reset → **不要求** `ADMIN_PASSWORD`，跳过（测试：有 admin 行、env 无密码 → 仍 listen）。
   - 有 reset 且密码在 → 按 `ADMIN_USERNAME` 找到用户改 hash、删其 session；找不到则拒绝启动（reset 必须有明确对象）。
3. **零** live admin：
   - `ADMIN_USERNAME`+`ADMIN_PASSWORD` 都在 → upsert 该用户名为 admin（INSERT 或把已有行拉回 enabled admin），这是自锁恢复。
   - 缺任一 → **拒绝启动**，提示设置 env。
4. INSERT 默认：`systemRole=admin`，`accountStatus=enabled`，`employmentStatus=employed`，`jobTitle=other`，`nickname=管理员`，`createdBy=null`。
5. 启动日志只写 `bootstrap=created|skipped|reset|refused`，不写密码。

### 6. 权限（`can(role, resource, action)`）

策略是 **数据**，不是散落的 `requireRole` + service 里漏掉的 if。`packages/shared/src/acl.ts`：

```ts
export type SystemRole = "admin" | "operator" | "assistant" | "intern"; // intern 见 K69
export type Resource = "users" | "channels" | "products" | "customers" | "deals" | "deliveries" | "tags" | "system" | "auth";
export type Action =
  | "list" | "read" | "create" | "update" | "delete"
  | "updateRole" | "setPassword" | "updateOwners"
  | "readChannelSecrets" | "updateChannelSecrets"
  | "impersonate"; // K49 admin 扮演用户

/** 穷举矩阵；缺席 = deny。role===null → false */
export function can(role: SystemRole | null, resource: Resource, action: Action): boolean;
```

| action | admin | operator | assistant | 备注 |
| --- | --- | --- | --- | --- |
| customers lookup（点查） | ✓ | ✓ | ✓ | K69：list 的子能力——`q` 必填 ≥2 字、≤10 条、联系方式脱敏 |
| customers list/read/update | ✓ | ✓ | ✓ | 助手可改普通字段 |
| customers create | ✓ | ✓ | ✓ | K31 曾锁定，**K69 放开**；body 含 `ownerId` 键仍需 updateOwners |
| customers delete | ✓ | ✓ | ✗ | K33 软删 |
| customers updateOwners | ✓ | ✓ | **✗** | K31 锁定：不可改归属人 |
| channels list/read/update | ✓ | ✓ | ✓ | 密钥字段另算 |
| channels create/delete | ✓ | ✓ | ✗ | |
| channels readChannelSecrets / updateChannelSecrets | ✓ | ✓ | ✗ | GET 对助手返回 null |
| products list/read | ✓ | ✓ | ✓ | |
| products create/update/delete | ✓ | ✓ | ✗ | |
| deals list/read | ✓ | ✓ | ✓ | K42 成交表 |
| deals create/update/delete | ✓ | ✓ | ✗ | K42：assistant 只读 |
| deliveries list/read | ✓ | ✓ | ✓ | K44 交付（类型/交付单/交付项/任务共用） |
| deliveries create/update/delete | ✓ | ✓ | ✗ | K44：assistant 只读 |
| users list/read | ✓ | ✓ | ✗ | 永不返回 `passwordHash` |
| users create/update/delete/updateRole/setPassword | ✓ | ✗ | ✗ | |
| tags list/read | ✓ | ✓ | ✓ | K45 标签词表（筛选/总览页读词表） |
| tags create/update/delete | ✓ | ✗ | ✗ | K45：词表仅 admin 可维护 |
| materials list/read | ✓ | ✓ | ✓ | K54 交付资料 |
| materials create/update/delete | ✓ | ✓ | ✗ | K54：assistant 只读 |
| customerRecords list/read | ✓ | ✓ | ✓ | K55 客户维护记录 |
| customerRecords create/update/delete | ✓ | ✓ | ✗ | K55：assistant 只读 |
| copywriting list/read | ✓ | ✓ | ✓ | K60 文案工作台（模板/已保存文案只读） |
| copywriting create/update/delete | ✓ | ✓ | ✗ | K60：admin/operator 全量（含模板维护与生成/审计，generate/audit 挂 create）；assistant 只读 |
| system read/update | ✓ | ✗ | ✗ | K46：LLM 打标配置，仅 admin |
| auth 改自己密码 | ✓ | ✓ | ✓ | `PATCH /auth/password` |
| auth impersonate | ✓ | ✗ | ✗ | K49：扮演用户。stop 例外——不查角色，以会话处于扮演中为唯一准入（否则弱角色无法自行退出） |
| auth list/revoke | ✓ | ✗ | ✗ | K35 后台治理「授权管理」：admin 列全部 Agent PAT 令牌、吊销任意令牌（系统菜单 `/tokens`）。吊销记 `revoked_at`+`revoked_by`（`0022` 迁移） |

实习生（`intern`，K69）单列一张表——对客户「按点操作」，不是「按条件取集合」：

| action | intern | 备注 |
| --- | --- | --- |
| customers lookup / read / create / update | ✓ | 无 list（客户列表与全部 xlsx 导出随 403）、无 delete、无 updateOwners |
| customerRecords list / read / create / update | ✓ | 嵌套在 `/customers/:customerId/records` 下；无 delete |
| materials list / read / create / update | ✓ | 资料专区 / 素材库 / 文件夹；**不可删** |
| tags list / read | ✓ | 入库选词；`newTagNames` 走 `materials.create` 免审批 |
| auth 改自己密码 | ✓ | |
| 其余资源 | ✗ | 缺席 = deny |
| `POST /agent/sql`（读或写） | ✗ | 整体 403，按请求时角色判（K69 ④） |
| `/corpus/**` | ✗ | 整体 403，先于 corpus 令牌放行（K69 ④） |

路由：`preHandler: requireCan('customers', 'update')`。POST / PATCH customers 若 body **含** `ownerId`，再加 `requireCan('customers','updateOwners')`。PATCH channels 若含密钥键，再加 `updateChannelSecrets`。测试必须锁住矩阵每一格，至少包括：

- assistant PATCH product → 403
- assistant POST customer → 201（K69 放开）；assistant POST customer 带 `ownerId` → 403
- intern GET customers（列表）/ export.xlsx → 403；intern GET customers/lookup（带 q）→ 200，无 q / 单字 → 422
- intern POST /agent/sql（read 或 write 令牌）→ 403；intern GET corpus（cookie / 任意令牌档）→ 403
- assistant PATCH customer `{ nickname, updatedAt }` → 200
- assistant PATCH customer `{ ownerId, updatedAt }` → 403（K31，null 也算）
- assistant PATCH deal → 403（K42）
- assistant GET channel → `accountId` 等为 `null`
- `system_role` null 即使用户 enabled 也不能 login

前端按 `can(me.systemRole, …)` 藏按钮，**403 为准**。PR 7 按上表写死测试，不再等产品改口。`passwordHash` 永不出现在 JSON。

### 7. Excel 式表格

v1 不引入 AG Grid / Handsontable。mhtml 是行点击只读表，**不能**当 Excel UX 的验证。列清单见 Appendix B。

1. **单击**选中单元格/行，不进入编辑。**双击**（或选中后按 Enter）进入编辑。
2. 编辑中：`Enter` flush 并下移，`Tab` flush 并右移，`Shift+Tab` 左移，`Esc` 取消且不入队。
3. 文本：`input`；长文本：textarea/popover。枚举：select。多选：checkbox 下拉。关系：可搜索多选（选项 `GET` 轻量列表）。
4. 文本 **300ms debounce** 后入队；select/关系立即入队。Tab/Enter **必须先取消 debounce 并 enqueue**，禁止对同一行并行 PATCH。
5. 乐观更新 TanStack Query cache。
6. **每行队列**（`rowPatchQueue.ts`）：
   - 状态：`{ inflight, pending, updatedAt }`。
   - `enqueue(id, patch)`：`pending = mergeKernel(pending, patch)`（同键后者赢）；若无 inflight 则 `drain`。
   - `drain`：取出 pending，`PATCH { ...pending, updatedAt }`。200 → `updatedAt = data.updatedAt`，合并 cache；若仍有 pending 继续 drain。409 → 用响应 `data` 整行替换 cache 与 `updatedAt`，**丢弃 pending**，Toast「该行已被他人更新」。
   - 路由卸载 / 翻页：**立即 flush** 当前 debounce 并 await 该行队列排空。
7. 新增：「新增」弹出字段表单 Modal（复用列定义的可编 text/textarea/select 列，按列顺序 Tab 切换；Enter 提交、Esc 取消），只提交填了值的键（缺席 = 服务端默认），确认后才 `POST`，成功刷新并 focus 首个可编辑格。
8. 删除：行尾按钮 → 确认 Modal → `DELETE` 软删。密码 **不是** 表格单元格；管理员在用户页用单独「设置密码」Modal（PR 11）。
9. 宽表：**全部列默认展示**（无默认隐藏列），内容过宽时底部横向滚动；冻结列见 Appendix B；列选择器可隐藏列并写入 `localStorage`。
10. Pagination：`共 N 条` + 上一页/下一页 + **`<select>` 25/50/100**（core.md 要求可改每页条数；快照没有这个控件，要加）。
11. 过滤 UI：搜索框 `q` + 每资源一个类型/状态下拉（customers `customerType`，channels `status`，products `status`，users `accountStatus`）。`ownerId`/`channelId` 等 API 过滤 v1 **不做 UI**。

不在 v1 做：多格框选、公式、撤销栈、粘贴整列、离线编辑。

### 8. 列表 + 搜索 + 就地 PATCH 时序

```mermaid
sequenceDiagram
  actor U as 用户
  participant G as DataGrid
  participant Q as TanStack Query
  participant A as API
  participant D as SQLite

  U->>G: 输入 q、改 pageSize
  G->>Q: GET /customers?page=1&pageSize=25&q=
  Q->>A: 带 cookie
  A->>D: WHERE deleted_at IS NULL AND fuzzy(q) LIMIT 25
  D-->>A: rows + COUNT
  A-->>Q: { data, meta: { page, pageSize, total } }

  U->>G: 双击昵称，停 300ms
  G->>G: enqueue 该行（带 cache 里的 updatedAt）
  G->>Q: 乐观改 cache
  Q->>A: PATCH /customers/:id { nickname, updatedAt }
  A->>A: patch kernel：只 SET 出现的键
  A->>D: UPDATE nickname, updated_at, updated_by WHERE id AND updated_at AND deleted_at IS NULL
  A-->>Q: 200 { data: 完整行含 expansions }
  G->>G: rebase 该行 updatedAt

  U->>G: 未等 200 就 Tab 到电话
  G->>G: flush debounce，pending 合并进队列，不并行发出
  Note over G,A: 第二格等第一格 200 后用新 updatedAt 再 PATCH
```

DataGrid 测试：**Tab 连续改两格不得出现 409**，网络层看到两次 PATCH 串行且第二次 `updatedAt` 等于第一次响应。

### 9. 模糊搜索与分页

- Query 一律 camelCase：`page`（1-based，默认 1）、`pageSize`（默认 25，最大 100）、`q`、`sort`、`order`。
- 每资源 sort enum（禁止共用一个含 `nickname`+`name` 的枚举）：
  - users：`updatedAt | createdAt | nickname | username`
  - channels：`updatedAt | createdAt | name`
  - products：`updatedAt | createdAt | name | priceCents`
  - customers：`updatedAt | createdAt | nickname`
- 默认 `sort=updatedAt&order=desc`，并列 `id DESC`（deals 资源默认 `sort=dealDate&order=desc`，成交日期倒序）。
- `q` 按空白切 token，token AND，字段 OR。`LIKE` 转义 `\` `%` `_`。
- 搜索列（SQL 列名）：users `username,nickname,real_name,phone,wechat`；channels `name,account_id,register_phone,notes`；products `name,notes`；customers `nickname,real_name,phone,wechat,city,origin_story,notes,industry,title` + 标签词（`EXISTS(customer_tags ⋈ tags)` 上 `tags.name LIKE`，软删标签不计）。K70 追加后三样：行业是自由文本、**不做标准化**，「教育类的私董有哪些」靠 `q=教育` 沾边匹配（行业 / 职位 / 标签词任一命中即可）。
- `COUNT(*)` 与列表同一 WHERE，排除软删。

### 10. 测试策略

```mermaid
flowchart TB
  subgraph pyramid [测试金字塔]
    E2E["Playwright 冒烟 — 独立 PR，不挡 v1 功能合并"]
    Web["web: Testing Library\nDataGrid 键盘、搜索、分页、登录跳转"]
    ApiRt["api: inject 路由\n鉴权 / RBAC / 409 / 校验"]
    Dom["api: service/repo 单测\n临时 SQLite 文件"]
    Zod["shared: Zod 枚举与 schema"]
  end
  Zod --> Dom --> ApiRt --> Web --> E2E
```

约定：

- **先写失败测试再写实现**。实现与测试同一 PR。
- API：Vitest + 临时 sqlite 文件 + `inject()`。
- **覆盖率门禁**（c8/v8）：`apps/api/src/{modules,plugins,lib,db}/**` 合计 ≥ 80%。这才罩住 session-auth / rbac / error-handler。不追 React CSS 100%。
- Playwright **不挡** 功能 PR 合入 —— 这是相对 `docs/dev.md`「严格和完善」的 **有意弱化**（K28），不是漏写金字塔。
- Web：Testing Library；DataGrid 必须覆盖 Tab 两格无 409、unmount flush、pageSize 切换。
- CI：`npm run lint && npm run typecheck && npm test`。ESLint + coverage 配置在 PR 1。
- PR 4/5 必须有：无 `systemRole` 登录 401；reset flag 无密码拒启；有 admin 无 `ADMIN_PASSWORD` 仍 listen。

测试夹具示例（路由层）：

```ts
it("operator cannot create users", async () => {
  const { app, cookie } = await loginAs("operator");
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/users",
    cookies: { gb_crm_sid: cookie },
    payload: { nickname: "x", username: "x", password: "secret-ok-1" },
  });
  expect(res.statusCode).toBe(403);
});
```

### 11. 飞书导入（v1 不做）

v1 **不提供**飞书 API / CSV 导入脚本。四张主数据在管理端维护。

飞书字段已全部移除（K36–K38）；`username` / `wechat_openid` 的 unique 含 `deleted_at IS NULL`。

不在 v1 做：webhook、定时同步、写回飞书、一次性导入。

### 12. Git 工作流落地

现状（2026-08-21 实测）：

```
df6b542 (HEAD -> main, origin/main, origin/dev, dev) docs: initial project documentation
```

`origin/dev` **已经存在且与 main 同 SHA**。不要再 `git branch dev`。当前检出是 `main`，落地先 `git checkout dev`。

1. PR 0：把工作区里的 `docs/core.md`、`docs/style.md`（替换空 blob）、未跟踪的 `docs/dev.md` 与 `example/` **从 `dev` 提交**。
2. 本地：`git fetch origin && git checkout dev && git pull`。
3. 功能：`git checkout -b feat/<topic> dev`（修复 `fix/<topic>`）。
4. PR **base = `dev`**。合入后删除远程功能分支。
5. 发布：`dev` 稳定后开 PR `dev` → `main`（允许 squash 或 merge commit，团队选一种写进 README；建议 **merge commit** 保留 feat 历史）。
6. **禁止**从 `main` 拉功能分支；**禁止**直推 `main` / `dev`。

```mermaid
gitGraph
  commit id: "docs init"
  branch dev
  checkout dev
  commit id: "chore: monorepo"
  branch feat_auth
  commit id: "feat: session"
  checkout dev
  merge feat_auth
  checkout main
  merge dev tag: "v0.1"
```

保护规则（GitHub，能开就开）：`dev` 与 `main` require PR + CI green；`main` 再加 restrict who can merge。

### 13. 开发与生产启动

本地：

```bash
cp .env.example .env          # 填 ADMIN_* 与 SESSION_SECRET
npm install
npm run db:migrate
npm run dev                   # api :3001 + web :5173
```

生产（内网 Docker，K32）：

```bash
docker compose up -d --build
```

Fastify 在 `NODE_ENV=production` 托管 `apps/web/dist`：**已存在的静态文件按路径提供**；其它非 `/api/*` 的 GET 一律 `index.html`（K20 SPA fallback）。`db/client.ts` 在创建库文件后 `chmod 600`。容器内 `HOST=0.0.0.0`，SQLite 走 named volume（`/data`），**不** COPY 进镜像。前面放内网 Caddy 做 HTTPS；`COOKIE_SECURE=true`、`TRUST_PROXY=true`。非 loopback 且未 Secure 时进程仍启动但 pino warn。不暴露公网。

`docker-compose.yml` 要点（PR 14 落地，不是示意草稿）：

```yaml
services:
  crm:
    build: .
    ports: ["3001:3001"]   # 或只让 Caddy 连 compose 网络，不对外 publish
    environment:
      NODE_ENV: production
      HOST: "0.0.0.0"
      PORT: "3001"
      DATABASE_PATH: /data/gb-crm.sqlite
      TRUST_PROXY: "true"
      COOKIE_SECURE: "true"
      # SESSION_SECRET / ADMIN_* 用 env_file 或 secrets，不写进 compose
    volumes:
      - crm-data:/data
    restart: unless-stopped
volumes:
  crm-data:
```

无 Docker 的本机调试仍可用上面 `npm` 路径，绑 `127.0.0.1`。

---

## API / Interface Changes

全新 API。统一前缀 `/api/v1`。成功列表：

```ts
type ListEnvelope<T> = {
  data: T[];
  meta: { page: number; pageSize: number; total: number };
};
```

成功单资源：`{ data: T }`。**GET list 的元素、GET one、PATCH/POST 响应是同一形状**（含 expansions）。所有 JSON 字段 camelCase。

错误：

```ts
type ErrorEnvelope = {
  error: {
    code:
      | "INVALID_CREDENTIALS"
      | "UNAUTHORIZED"
      | "FORBIDDEN"
      | "NOT_FOUND"
      | "VALIDATION"
      | "CONFLICT"
      | "RATE_LIMITED";
    message: string; // 中文，可直接 Toast
    details?: unknown;
  };
  data?: unknown; // CONFLICT 时带上当前行
};
```

HTTP：401 / 403 / 404 / 409 / 422 / 429。校验失败 422。

### 鉴权

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/v1/auth/login` | body `{ username, password }`；成功 204 + Set-Cookie |
| POST | `/api/v1/auth/logout` | 204；清 cookie、删 session |
| GET | `/api/v1/auth/me` | 当前用户（无 hash） |
| PATCH | `/api/v1/auth/password` | `{ currentPassword, newPassword }` |
| POST | `/api/v1/auth/tokens` | 免 cookie。body `{ username, password, scope: "read"\|"write", name? }`；201，明文 token **只返回一次**。限流与 login 同档 |
| GET | `/api/v1/auth/tokens` | 当前用户的令牌列表（prefix/scope，无 hash） |
| DELETE | `/api/v1/auth/tokens/:id` | 撤销自己的令牌；204 |
| GET | `/agent/login.sh` | 免登录。macOS/Linux 本机 `curl … \| sh` 签发脚本（写入 `~/.gb-crm/credentials.json`） |
| GET | `/agent/login.ps1` | 免登录。Windows `irm … \| iex` 签发脚本 |
| POST | `/api/v1/agent/sql` | Agent 自由 SQL（仅 Bearer PAT，cookie 403）。`{ sql }`；只读任意 scope/角色，写需 admin + write scope；单语句；读上限 1000 行截断 |

签发命令、凭证文件、Skill 用法见 `docs/dev.md` 与仓库 `skills/gb-crm/SKILL.md`。行为决策见上文 §5「Agent 个人令牌（K35）」。

### 资源路由（users / channels / products / customers 同构）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/v1/{res}` | `page,pageSize,q,sort,order` + 资源过滤（camelCase） |
| POST | `/api/v1/{res}` | 创建 |
| GET | `/api/v1/{res}/:id` | 单条；软删 404 |
| PATCH | `/api/v1/{res}/:id` | patch kernel + **必带 `updatedAt`** |
| DELETE | `/api/v1/{res}/:id` | 软删；204 |

过滤（实现并单测；v1 UI 只用标了 UI 的）：

- users：`systemRole`、`accountStatus`（UI）、`employmentStatus`、`jobTitle`
- channels：`platform`、`channelType`、`accountType`、`status`（UI）
- products：`productType`、`status`（UI）、`isPackage`
- customers：`customerType`（UI）、`ownerId`、`channelId`

### PATCH 内核（所有资源，`lib/patch-kernel.ts`）

Zod：`customerPatchSchema = customerWriteSchema.partial().extend({ updatedAt: z.number().int() })`。`.partial()` 只表示键可缺席，**实现不得**把缺席键绑成 SQL NULL。

规则：

| body | 行为 |
| --- | --- |
| 键缺席 | 该列 / 该 join **不动** |
| 键存在且值为 `null` | 标量列 SET NULL（可空列）；非空列 422 |
| 键存在且值为 `""` | 文本列 SET `''`（与 NULL 不同） |
| 键存在且为普通值 | SET 该列 |
| 关系键缺席 | join 表不动 |
| 关系键 `[]` | 清空 join |
| 关系键 `[ids]` | 事务内整表替换 |
| 必须有 `updatedAt` | 与行上 `updated_at` 比较 |

动态拼 `UPDATE … SET` **仅包含出现的标量键** + `updated_at` + `updated_by`，`WHERE id=? AND updated_at=? AND deleted_at IS NULL`。`changes===0`：软删 → 404，否则 409 且 `data` 为当前完整行（含 expansions）。关系替换与主行同一事务并 bump `updated_at`。

必测：

1. 行有 `phone='1'`，`PATCH { nickname, updatedAt }` → phone 仍 `'1'`。
2. `PATCH {}` 仅 `updatedAt` → join 与 owner 不变；`PATCH { ownerId: null, updatedAt }` → 归属人清空。
3. 同一 `id` 两条 inject PATCH 带 **同一个** `updatedAt`：第一条 200，第二条 409。
4. 第二条用第一条返回的 `updatedAt`：200。

序列化：Drizzle TS 属性已是 camelCase；路由返回 assembler 结果，禁止把 snake_case 列名漏到 JSON。

### 列表组装（避免 N+1）

一页最多 25–100 行。`assembleCustomers(ids)`：

1. `SELECT * FROM customers WHERE id IN (…) AND deleted_at IS NULL`
2. `SELECT * FROM customer_social_accounts WHERE customer_id IN (…)`（K41）
3. 同样拉 source join（owner 是主行标量 `owner_id`，无 join）
4. `SELECT id, nickname FROM users WHERE id IN (…) AND deleted_at IS NULL`
5. `SELECT id, name FROM channels WHERE id IN (…) AND deleted_at IS NULL`

内存拼：

```ts
{
  owner: { id, nickname } | null;      // 只含 live（K9：软删 → null，owner_id 保留）
  socialAccounts: { platform, account }[];  // K41
  sourceChannels: { id, name }[];
  createdBy: { id, nickname } | null;  // live only
  updatedBy: { id, nickname } | null;
}
```

软删用户 **不** 清 `customers.owner_id`（K9 精神）。GET 只是不把死人展开进去。列表测试：给客户一个 owner，软删该 user，GET customer → `owner: null`，`owner_id` 列仍指向原用户。

渠道 GET：assistant 的 `accountId`/`registerPhone`/`registrant`/`realNamePerson`/`loginDevice` 为 `null`；operator/admin 原值。

产品：`priceCents: number | null`。非法非整数 422。UI `(cents/100).toFixed(2)`。

### 共享 Zod 示例

```ts
export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(200).optional(),
  order: z.enum(["asc", "desc"]).optional(),
});
export const customerListQuerySchema = pageQuerySchema.extend({
  sort: z.enum(["updatedAt", "createdAt", "nickname"]).optional(),
  customerType: customerTypeSchema.optional(),
  tag: tagSchema.optional(),
  ownerId: z.coerce.number().int().positive().optional(),
  channelId: z.coerce.number().int().positive().optional(),
});
```

禁止 web 另写字段白名单。

### 客户 PATCH body

```ts
{
  nickname?: string;
  realName?: string | null;
  /* 其余标量 … */
  customerType?: CustomerType;
  wechatOpenid?: string | null;
  socialAccounts?: { platform: SocialPlatform; account: string }[];  // 缺席=不动；[]=清空（K41）
  ownerId?: number | null;     // 单值（K39）：缺席=不动；null=清空
  sourceChannelIds?: number[];
  updatedAt: number;           // 必填
}
```

---

## Data Model Changes

| K63 | **素材库（图片为主的文件素材 + 文件夹归档 + AI 识别）**：把 K57 的 kind=file 通道升级为团队共享素材库——双端上传（网页多文件拖拽 / agent multipart）、文件夹树 + 标签双维归档、入库自动采集元数据、vision LLM 自动识别描述/标签/归档建议、双端检索与下载。① **数据模型**（`0034_material_library.sql`）：新表 `material_folders`（parent_id 自引用树，live 唯一 `coalesce(parent_id,0)+name` 表达式索引=同级不重名跨级可重名；路径不落库由递归推导，rename/移动零联动；**仅空文件夹可删**——有 live 直接资料或子文件夹 → 409 带计数）；`delivery_materials` 加列 `description`（≤2000 字，入 FTS）/`folder_id`/`image_width`/`image_height`/`checksum`（sha256 hex，索引）/`ai_status`（pending/ready/failed/skipped，NULL=从未排队）/`enriched_at`；FTS 重建 `fts5(title, description, content)` + 触发器 + 存量回填。② **文件夹 API**（权限复用 materials 资源不新开 ACL）：`GET/POST /material-folders`、`GET/PATCH/DELETE /:id`（PATCH 改名/移动防环 422、OCC；GET 全量不分类带 path+直接计数）；创建/上传可带 `folderId` 或 `folderPath`（如「客户A/下午茶/现场图」**逐级缺则自动建**，优先级高于 folderId，同事务；PATCH 只认 folderId 防改一条资料顺手建目录链）。③ **列表过滤**（agent NL 检索的目标参数集）：`folderId`（0=未分类）/`folderPath`（未解析→空结果）/`tagIds` 逗号 AND/`tagNames` 按名 AND（解析不到 live material 域词→空结果，免查 id）/`checksum` 等值（上传前防重预查）/`aiStatus`；q 的 LIKE 分支并入 description。④ **入库管线**：sha256 恒算 + 零依赖手写图片头解析（image-meta.ts：PNG IHDR/JPEG SOF/GIF/WebP VP8·VP8L·VP8X→宽高，O(1) 未知格式 null）；上传/替换响应带 `duplicateOfId`（同 checksum 更早 live file 资料 id，**软提示不拦截**）；multipart 增 description/folderPath/aiEnrich（"false"/"0" 才关，缺省开）。⑤ **AI 识别**（vision LLM 异步）：配置 `system_configs code='assetsLlm'`（完整优先，回退 code='llm'；GET/PATCH/test 完全复制 copywritingLlm 先例，仅 admin）+ `lib/llm.ts` content 放宽 multimodal 数组（image_url base64，零新依赖）；上传/替换图片后 `scheduleMaterialEnrich` 调度矩阵——aiEnrich≠false 且可预览图片：>16MB（MATERIAL_AI_ENRICH_MAX_BYTES，base64 膨胀）→ skipped；LLM 未配置 → skipped（**静默，绝不影响上传成功**）；否则 pending+入队 K51 任务 `material-ai-enrich`（单料，validate LLM 就绪 422）；执行：S3 拉对象→vision prompt（注入标题/文件名/宽高/大小/候选标签词/候选文件夹路径）→ JSON {description,tags,folder}→落库规则：**description 只填空**（人/agent 写过的不覆盖）、标签并集合并走 K58 newTagNames 免审批通道（总 ≤8）、**folder 只精确匹配现有 live 完整路径**（AI 不建目录防树长歪）；失败→failed，`POST /materials/:id/enrich` 手动重跑（显式请求：非图片/超限/LLM 未配置→422）；替换成非图片→ai_status 清 null。⑥ **存量回填**：K51 任务 `material-file-meta-backfill`（params enrich?：扫 checksum 或宽高缺失的 live file 行从 S3 拉对象补静态元数据；enrich=true 顺带给未识别图片排队；未配置资料存储→失败；幂等只补缺）。⑦ **前端**：新菜单「素材库」`/library`（PAGE_REGISTRY；资料专区移除「文件专区」tab 回归纯语料，MaterialFileAlbum 并入后删除）——左侧文件夹树（全部/未分类/live 缩进+计数，内联新建/重命名/删除）+ 标签 chips 多选（tagNames AND）+ q；相册卡片（缩略图/描述首行/`3024×4032` 徽标/归档路径/AI 状态角标/标签/下载）；**多文件上传**（hidden input multiple→串行 POST，duplicateOfId 汇总 toast，归档当前文件夹）；**多选批量**（移入文件夹/加标签，逐行 OCC PATCH）；failed/skipped 卡片「重跑识别」；表单弹窗描述+文件夹下拉（path 层级）；查看弹窗描述/归档/尺寸·格式·sha256 短码/AI 状态；系统设置新 tab「素材识别」（AssetsLlmTab，掩码/回退状态/测试连接）。⑧ **skill 0.16.0**：新「素材库」节——upload 一步带全元数据（**agent 看得见图自带描述/标签 + folderPath + aiEnrich=false 省识别**，质量高于服务端 vision 且零成本）、新 `download <id> [路径]` 子命令（Content-Disposition 原始文件名落盘）、**NL→过滤参数检索表**（自然语言拆成 q/tagNames/folderPath/checksum 再 GET，不手写 SQL）、sha256 防重约定、文件夹 REST CRUD 与仅空可删、aiStatus 语义与重跑端点；表结构补 K63 列与 material_folders。**不做**：缩略图生成/图片编解码库（sharp；原图+lazy loading，将来真痛再加 thumb_object_key 一列）、EXIF 方向/GPS、公开桶直链（维持代理回源）、相似图搜索、批量移动 UI 化拖拽、硬去重拦截 | 2026-10-10 产品决策（用户拍板：素材库独立菜单双端上传消费；AI 自动识别描述/标签/分类；agent 自带元数据优先服务端识别兜底；文件夹仅空可删；去重软提示；>8MB 不送识别。**2026-11-21 追加（用户拍板）：阈值 8MB→16MB**——手机原图普遍超 8MB 而质量增益趋零，放宽以覆盖存量超大图重识别）。`0034_material_library.sql` 迁移。skill 0.16.0 素材库节 |
| K64 | **小程序客户同步（CRM 拉模式，无 DDL）**：小程序（gb-backend）users 持续同步进 customers，团队在 CRM 内完成全量客群分析。**架构**：小程序后端零改动；CRM 新增 K51 任务类型 `miniprogram-users-sync`（`customers.create` 权限，operator 可跑；「后台任务/定时任务」两 tab 自动出现），日常由 K52 cron 调度；拉取走小程序后端既有 `/agent/sql` 只读端点（read 档 PAT + `gb_agent_ro` 角色 + 只读事务/单语句/10s 超时/1000 行上限），CRM 只持有只读凭证，写库全部发生在 CRM 进程内。**配置**：`system_configs code='miniprogramSync'` = `{ enabled, baseUrl, token, channelId, tagId, watermark }`（v1 无管理 UI，admin 经 agent SQL 一次性写入；token 与 LLM apiKey 同级：只落库、任何响应不回读）；来源渠道与客户标签在管理端手工先建好，配置只存 id。**同步语义**：匹配顺序 `wechat_openid`（K 系预留列，live 唯一部分索引兜底）→ phone 精确匹配（链接线下老客、回填 openid，守卫更新防并发双链接）→ 新建（nickname 空白兜底「小程序用户<id>」，挂来源渠道 + 客户标签 + K55 `kind=lead` 维护记录锚定注册时间，**不刷 last_followed_at**——注册不是销售跟进；不写 originStory/notes，避免触发 K62 LLM 信号抽取洪泛）；**只新建 + 只填空，永不覆盖人工维护值**；openid 命中软删行 → 跳过不复活不新建；源端硬删不回传。**增量**：水印 `(updated_at, id)` 元组（`to_timestamp(ms/1000)` 毫秒精度，源库微秒级行由幂等重扫兜住，tiebreak 防同毫秒漏行），每批 500 行处理完落库再拉下一批，失败/取消从水印续跑；`params.full=true` 重置零点水印全量重扫（幂等）。单行独立事务，坏行（解析失败/并发冲突/唯一索引竞争）跳过并计入 `result.failures`（≤20 条明细）不中断整批；远端 401/403 → 中文指引重签 PAT，其它非 2xx/网络/格式异常 → 新错误码 502 `UPSTREAM_ERROR`。**不做**：成交/会员等级同步（跑稳后二期再议）、双向同步、webhook 推模式、配置管理 UI | 2026-10-13 |
| K65 | **客户邮箱字段（可空标量）**：customers 加 `email TEXT`（`0035_customer_email.sql`，可空、无唯一约束、纯人工维护——K64 小程序同步不写此列）。走 PATCH 内核标准语义（缺席不动 / null 清空）；权限同普通标量（assistant 可改，`customers.update`）；进入列表列 / 新增与全字段编辑弹窗（列驱动）/ 总览页基本信息 / 导出 Excel「邮箱」列 / 圈子工作台可选字段；q 模糊搜索**不含** email（§9 搜索列不变） | 2026-10-13 产品决策（用户要求补邮箱联系方式）。`0035_customer_email.sql` 迁移 |
| K66 | **视觉语言切换：项目刊物编辑化（Editorial Design）**：整体替换 style.md 旧「女商玄黑/冷灰/冷漆红」为暖纸 `#F3F2ED` / 墨 `#20231F` / 品牌钴蓝 `#344FC4`（点睛 ≤5%）+ 语义三色（ok/warn/bad，危险一律 `--bad` 不再借用 accent）。**实现约束：token 名全部保留**（`--bg/--surface/--ink/--accent/--text-*/--hairline/--note/--line-dark/--on-ink/--cream`），只换值 + 新增 `--panel/--line-strong/--font-display/--bad*/--warn*/--ok*/--brand-*/--shadow-*`；`base.css` 保持全部选择器与几何（DataGrid 冻结列/吸顶/滚动高度/z-index、表单网格、甘特/矩阵坐标），组件层零改动换肤——键盘流、`Ctrl/Cmd+K`、`/` 聚焦、批量操作、分组折叠等交互不受影响。新增：宋体展示标题（页级 `h1` 26px / 登录标语 / 品牌名 / `.stat-value`）、页首重墨上缘线、侧栏由玄黑改纸面「刊物目录」（分组小字距注记 + CSS 计数器真实序号 + 选中品牌浅底/左缘指示条）、按钮/徽章/chip 胶囊化、160–200ms 微动效（路由 `.main` 入场 / 弹层 pop-in）+ 完整 `prefers-reduced-motion` 降级、登录页双栏编辑化封面（表单字段与 accessible name 不变，登录页标题断言随版面更新为「欢迎回来」）。旧 `--muted` 未定义 token 的隐性失效引用（task/meta 类）顺手归一到 `--text-3`；K63 素材库裸色值并入 token。完整规范沉淀在 prd-forge `templates/design-system.md`（七份标准文档之一） | 2026-10-15 产品决策（用户拍板：与 gb-pmo 同风格的编辑化视觉）。推翻 style.md 旧版设计语言 |
| K68 | **语料同步端点（外部大脑消费的拉模式变更流）**：向外部系统提供带授权 key 的 HTTP 接口获取文本类语料（transcript/text）。① **授权 = corpus 专用 PAT 档**：`token_scope` 加第三档 `corpus`（`0035_corpus_token_scope.sql` 重建 api_tokens：scope CHECK 加 corpus + **expires_at 改可空**），签发即**永不过期**（治理靠 /tokens 吊销 + last_used_at 审计，前缀 `gbcrm_co_`）；session-auth 路径白名单钉死 corpus 令牌**只能** GET/HEAD `/api/v1/corpus/**` + 撤销自己的 DELETE /auth/tokens/:id，其余一律 403「此令牌仅限语料同步接口」——不扩 read 的全站只读面。read PAT 与 cookie（materials 读权限）同样可访问 corpus 端点（不新开 ACL 资源）。② **端点**（`modules/corpus/`，repo 复用 materials 的 searchWhere/liveDeliveryOfKind，装配复用 assembleMaterialDetails 投影——不含内部用户/归档/AI 元数据）：`GET /corpus/documents`（全量=updatedSince 缺席仅 live；增量=live 更新行 + **墓碑行** `{id,deleted:true,updatedAt}`——软删语料进流、**不受 q/标签/交付类型过滤影响**，删除事实必须总能传到消费方）；排序默认 updated_at 升序并列 id 升序（排空顺序，updated_at 单调 + 消费方按 id 幂等 upsert 保证不丢行；order=desc 供反向翻阅）；`meta.nextSince` = 本页最大 updatedAt，翻完所有页用最后一页接力；同毫秒碰撞理论漏行由消费方回退 1s 重叠兜底（幂等）；过滤参数 q（FTS）/tagIds·tagNames AND（K63 同语义：解析不到 → 空结果）/deliveryKind 只作用于 live 行；`include=content` 内联全文（content 缺省 null，只有 contentLength），**此时 pageSize 上限 25**（CORPUS_CONTENT_MAX_PAGE_SIZE，transcript 单条数万字）；`GET /corpus/documents/:id` 单条补拉（恒带 content；软删/非文本 → 404）；`GET /corpus/head` 水位探针（latestUpdatedAt 含已删行——墓碑也推进前沿；liveDocuments 只数 live 文本类）。③ **消费协议**（对接文档伪代码）：watermark=0 → 循环拉 `?updatedSince=watermark&include=content` 翻页 → deleted:true 移除索引 / 否则按 id upsert → 翻完取最后一页 nextSince 为新 watermark，轮询 ≥60s。v1 **不加限流**（SQLite 同步 handler 便宜）。注：K65 文档所引 `0035_customer_email.sql` 实未落库（email 列不存在），0035 号由本迁移占用 | 2026-11-16 产品决策（用户拍板：端点命名 corpus/documents；key 永不失效但保留 lastUsedAt 审计；全量+增量水位接力；不加限流）。`0035_corpus_token_scope.sql` 迁移 |
| K69 | **实习生角色（第四档 `system_role=intern`）+ 客户点查**：给「整理语料 / 素材入库」的实习生一个能干活、但拿不走客户全量的角色。核心是把客户的**点查**与**批量列表**拆成两个动作——实习生只拿点查。① **矩阵**：新增 `customers.lookup`（list 的子能力，admin/operator/assistant 同给）；`intern` = `customers: lookup/read/create/update`（无 list → 客户列表与全部 xlsx 导出随 403；无 delete / updateOwners）、`customerRecords: list/read/create/update`、`materials: list/read/create/update`（可增改不可删；文件夹可建可改名）、`tags: list/read`、`auth: setPassword`，其余资源缺席 = deny。默认菜单：资料专区 / 素材库 / 客户标签词表（只读，admin 可在角色权限里收缩），登录落地资料专区。② **点查端点** `GET /customers/lookup`（`customers.lookup`，注册在 `/:id` 之前）：与列表同一模糊 WHERE（`listWhere`），但 `q` 必填且去空格后 ≥2 字、`pageSize` ≤10、固定 `updatedAt DESC, id DESC`（不收 sort 与列表过滤），只回脱敏投影 `{ id, nickname, customerType, city, phoneMasked（留尾 4）, wechatMasked（首尾各 2）}`，不经 assemble、不查关联。③ **assistant 放开 `customers.create`**：K31 的 create 半条作废（updateOwners 仍锁）；同时补上新建侧的归属人闸——`POST /customers` body 含 `ownerId` 键（与 PATCH 同规则，null 也算）同样要求 `customers.updateOwners`，否则助手 / 实习生可经新建绕过。连带：按 `customers.create` 把关的 K64 任务 `miniprogram-users-sync` 助手也能手动触发（只新建不覆盖，接受）。④ **两处整体拒绝（不走矩阵）**：`POST /agent/sql` 对 intern 读写一律 403「实习生账号不可使用 SQL 端点，请改用 REST 接口」，放在 parse / prepare **之前**并按请求时角色判（运营被降级后旧令牌立即失效，PRAGMA 也不会执行）；`/corpus/**` 对 intern 一律 403，**先于 corpus 令牌放行**——corpus 档可经 `POST /auth/tokens` 自助签发（端点不限角色），顺序反了实习生就能整库拉走语料。⑤ **读接口限速**（`plugins/read-throttle.ts`，只管 intern 的 GET/HEAD，按 userId 固定窗口、进程内，挂在 session-auth 之后）：客户点查 120/分·1000/时；客户详情（`/customers/*` 其余，含维护记录）30/分·300/时；其它读 300/分·3000/时；`/materials/:id/file` 是相册缩略图流量不计。超限 429 `RATE_LIMITED` + `req.log.warn`（谁、哪档）。定位是绊线不是墙——拆动作堵「一次拿一片」，限速兜「脚本慢慢刷」，挡不住耐心翻页。⑥ **迁移** `0036_system_role_intern.sql`：`users.system_role` 的 CHECK 加 intern 用**列级替换**（stash → `DROP COLUMN` → 带新 CHECK 的 `ADD COLUMN` → 回填 → 删 stash）。**不能照 0035 的重建表写法**：users 被 34 张表 65 处外键引用，`foreign_keys=ON` 下 `DROP TABLE users` 会先隐式 DELETE，把 59 处 `ON DELETE SET NULL` 列清空（实测）；列级替换不重建表，行 / rowid / 索引 / 外键都不动（需 SQLite ≥ 3.35，better-sqlite3 内置 3.53）。`db.test.ts` 在带数据的库上重跑该 SQL 钉死保真。⑦ **前端**：`MaterialFormModal` 的客户选择按 `can()` 取数——有 list 走原 loader，否则走点查且至少 2 字（候选带脱敏联系方式区分重名）；无 `deliveries.list` 时隐藏交付单选择；新增「新建客户」与 chip 上的「编辑」入口（对所有有权限角色显示）打开嵌套 `RecordFormModal`（无 `channels.list` 时去掉来源渠道字段），创建后自动挂上。连带修两个基础问题：`Modal` 每个实例都在 window 捕获阶段监听 Esc，嵌套时一次 Esc 两层全关 → 模块级弹窗栈只让栈顶响应；`EntityPicker` loader 无 `.catch` → 403/422 变未处理拒绝。`RolesTab` 加实习生列（角色与标签取 shared 的 `PAGE_ACCESS_ROLES` / `systemRoleLabels`，替换四处硬编码）。⑧ **pageAccess**：intern 加入可配置角色（`PAGE_ACCESS_ROLES`），默认不收缩。⑨ **Agent**：实习生照常安装 skill、签发 write 令牌（签发流程与端点均不限角色）；SQL 端点拒绝后写操作全部落在受 `can()` 约束的 REST 上（资料 upload / POST / PATCH、客户新建 / PATCH、维护记录 REST），**不需要新令牌档**。skill 0.18.0 加「实习生令牌」节（能力表 + 入库工作流差别：lookup 代替 SQL 定位客户、跳过交付落位与 insights、报告多一块「待运营处理」）。**不做**：行级 ACL、字段级脱敏读（实习生有 `customers.read`，要编辑就得看全）、按内容的审计、e2e 实习生用例；assistant 可经 SQL 端点读全量客户是 K35 既有口子，本次不动 | 2026-11-29 产品决策（用户拍板：实习生可查阅更新全部资料素材并入库；入库时可关联 / 新建 / 补全客户；不可泛条件批量查询或下载客户与资料信息；助手与实习生都可新建客户；实习生可用 skill 入库且安装签发流程不变；素材可更新不可删除）。`0036_system_role_intern.sql` 迁移。skill 0.18.0 实习生令牌节 |
| K70 | **客户内部身份（会籍）体系与检索性能优化**：把「客户在团队体系里的服务身份/会籍」从无状态画像词表 `tags` 中独立出来（三张表 + 一个实时只读视图，`0037_customer_identities.sql`），与 AI 打标彻底隔离。① **三表一视图**：`identity_types`（稳定 `code` 创建后不可改、`name`、`group_code`/`group_name`、`tier`、`enabled`、软删，预置私董族群 `group_code='sidong'` 四档：`sd_mini` 小私董 / `sd_member` 女商私董 / `sd_founder` 创始私董 / `sd_advisor` 年度幕僚，允许 admin 自由新增任意身份与族群）；`identity_rules`（绑定 `product` 或 `delivery_type` → 身份，`include_gift` 默认 1 即 `paid`+`gift` 均触发、退款/关闭/软删不触发；四种有效期模式：`fixed` 统一年度起止日如 2026-08-01~2027-07-31 / `delivery` 跟随交付单 / `rolling` 按月顺延 / `permanent` 长期有效）；`customer_identities`（每 `(customer_id, identity_type_id)` 一行物化，`starts_at`/`ends_at`/`source(auto\|manual)`/`manual_status`/`evidence_json`/`note`，建 `(identity_type_id, ends_at, customer_id)` 与 `(customer_id, ends_at)` 索引）；只读视图 `v_customer_identities` 实时按 `manual_status` 或 `ends_at IS NULL OR ends_at >= unixepoch()*1000` 推导 `status(active\|expired)`（在期覆盖预售与服务期内，与 `deliveries` 圈子口径一致），供 Agent SQL 直查零 JOIN。② **在期/历史口径**：细分身份 `identity=<code>` 按该档判在期/历史/全部；族群大类 `identityGroup=<group>` 下 `active`=组内至少一档在期、`expired`（待续费召回口径）=组内有记录但当前无任何在期同组身份（已升级在期者不算历史流失）、`all`=曾拥有任意同组身份；另支持 `identityKey` 自动识别 `group_code` 或 `code`。③ **事务内实时同步 + 一键重算**：`deals`（create/patch/delete）与 `deliveries`（create/patch/delete）在事务内同步重算受影响客户的 `auto` 身份，绝不覆盖 `source='manual'` 人工行；`POST /api/v1/identities/recompute` 单事务全量重算存量客户。④ **ACL**：新增 `identities` 资源（admin 全 CRUD，其余只读 `list/read`）；`customers` 新增 `updateIdentities`（admin/operator 可手工授/改/删、批量赋予与触发重算，assistant/intern 403）；`GET /identities/summary` 走 `customers.list`（intern 403）。⑤ **检索、洞察与性能**：`GET /customers` 与导出 Excel 支持 `identityGroup`/`identity`/`identityKey`/`identityStatus`/`tagIds`，响应带 `identities[]`、导出含「内部身份」列；补齐 `customers(updated_at DESC, id DESC) WHERE deleted_at IS NULL` 与 `deals(customer_id, stage)` / `(product_id, stage)` 局部索引；洞察透视台新增 `identityGroup` / `identity` 两轴；Web 业务设置页维护身份与规则、客户页/我的客户顶部快捷筛选条 + 内部身份列 + 批量赋予、客户总览内部身份卡、`Cmd+K` 展示在期徽章；Agent Skill 升级 `0.19.0` 新增 `identities` / `members` 子命令与 `v_customer_identities` 查询规范。⑥ **追加（复盘「教育类型的私董有哪些」）**：客户列表 `q` 模糊搜索补 `industry`、`title` 两列与标签词（`customer_tags ⋈ tags` 上的 EXISTS，软删标签不计）——原先 `q` 不含行业，`members sidong q=教育` 返回 0 条而 `industry=` 参数被静默忽略；行业是自由文本、**不做标准化**（用户拍板：与关键字沾边即可），近义词由 agent 各跑一次 `q` 再合并。skill 0.20.1：`members` 默认自动翻页拉全名单（上限 1000 条，指定 `page=` 则只取该页），SKILL.md 补「按行业 / 关键词找私董」写法。skill 0.20.2：通用 `METHOD PATH key=value` 的 PATH 里直接写中文查询串（`GET "/api/v1/customers?q=教育"`）也能发——此前 urllib 不代为编码，报误导性的「无法连接」，`#` 之后的内容还被当 fragment 悄悄丢掉；现按 UTF-8 百分号编码（已编码的 `%XX` 不二次编码），连接类报错带异常类名，脚本自测 `scripts/test_gb_crm.py` 进 CI | 2026-12-03 产品决策（用户拍板：区分在期/历史、赠单触发、私董四档共用统一年度有效期如 2026-08-01~2027-07-31、允许自定义新增身份与规则、提供 Agent Skill 便捷查询；同日追加：关键字模糊匹配标签与属性字段即可，不做行业标准化）。`0037_customer_identities.sql` 迁移。skill 0.19.0 → 0.20.2 |
| K71 | **客户权益台账（按次录入 / 核销 / 撤销 / 存量转化 / 全操作留痕）**：把「已购未交付权益」从 `deals.delivery_date IS NULL` 中解耦为独立轻量台账（三张表 + 一个实时只读视图，`0038_customer_entitlements.sql`）。① **三表一视图**：`customer_entitlements`（按次计量 `total_count`/`used_count`、`source(deal\|manual)`、可空 `deal_id` 创建后不可改、`product_id`/`delivery_type_id`/`expires_at`/`voided_at`/`void_reason`、`delivery_date_synced`/`delivery_date_synced_value` 回填快照、审计四列 + 软删）；`entitlement_redemptions`（核销流水永不删，支持 `delivery_id` 挂交付单、支持 `revoked_at`/`revoked_by`/`revoke_reason` 撤销回滚余额）；`entitlement_events`（append-only 全操作留痕表，无软删：`create`/`update`/`redeem`/`revoke`/`void`/`delete`，存 `customer_id` + `entitlement_title` 快照 + `data_json`）；只读视图 `v_customer_entitlements` 实时推导 `remaining_count` 与 `status(voided>expired>exhausted>active)`。② **核心规则**：不做产品自动发券规则（录入成交时以 Skill 提示词约束同步登记权益）；`expires_at` **含当天**——服务端按 `expires_at < now` 判过期，写入方一律存当天最后一毫秒（Web `dateToEpochMsEndOfDay`、skill `expires=YYYY-MM-DD` 自动按北京时间换算；存零点会让截止日当天提前过期）；提供 `GET/POST /entitlements/convert(/preview)` 一次性把历史 `deals(stage IN ('paid','gift'), delivery_date IS NULL)` 幂等转为权益；核销/撤销/作废/删除后事务内自动协调关联 `deals.delivery_date`（只管系统自动回填值，永不覆盖人工值）；`POST /agent/sql` 写路径加表名绊线禁止直写权益三表（403 提示走 REST，读视图放行）。③ **ACL & 页面**：新增 `entitlements` 资源（admin/operator 全 CRUD，assistant 只读，intern 缺席 deny）；侧栏「运营流程」新增「客户权益」`/entitlements`（权益台账 + 统计汇总 + 存量转化 + 操作记录双 tab）；客户总览页新增「客户权益」卡；交付详情页新增「待核销权益」顺手核销卡；`GET /customers` 新增 `entitlementStatus` 过滤；Agent Skill 升级 `0.20.0` 新增 `entitlements` / `grant` / `redeem` / `revoke` 四条命令与成交同步登记提示词 | 2026-12-03 产品决策（用户拍板：全部按次计量；不做自动发券规则由录入成交提示词约束；提供历史未交付成交一次性存量转化；新增独立 Web 页面支持查/录/核销/删/未交付统计并保留全部操作记录供追溯）。`0038_customer_entitlements.sql` 迁移。skill 0.20.0 |
| K72 | **飞书成交同步（CRM 拉模式单向，deals 外部来源引用）**：把团队在飞书多维表「成交登记总表」的报单流程自动汇入 CRM——定时任务 `feishu-deals-sync` 经飞书开放平台 bitable `records/search` 全量拉取，与 deals 当前值逐键比对后 upsert（新增与更新）：bitable search 响应不回传 `last_modified_time`，v1 不做水位跳过而做**变更检测**——值完全一致 → `unchanged` 零写入（不动 updated_at），有变化才 OCC 写入。**数据模型**（`0039_deal_source_ref.sql`）：deals 加 `source_type`/`source_ref` 两列 + **live 唯一部分索引 `deals_source_ref_live_uq`**（数据库层强制同一外部记录永不可能绑出两条 live 成交——绝对 1:1）；存量 138 条人工迁移记录从 payment_remark 的「记录：recXXX」三步截取回填（先截『；』再修剪换行、句号，生产验证 138/138 干净无重复）。**匹配顺序**：`source_ref` 精确（命中软删行跳过不复活）→ order_no 精确命中无来源 live 成交则**收养**（补写 source 列，双录兜底）→ 新建（stage=paid）；订单号命中已有来源的成交 → 计 failure 不改动。**客户定位梯子**（仅新建路径；更新/收养以成交上 customerId 为准，永不因客户解析挂起）：手机号精确 → 客户昵称/姓名精确 → 子串（记录名 ⊂ 档案名，最小 2 字）；唯一候选即绑定，多候选 → 挂起附候选列表待人工；全落空 → **自动新建客户**（昵称=客户昵称→客户姓名→「飞书客户#recId」兜底，`result.customersCreated` 计数）；飞书表无微信号列，微信号不参与匹配；「购买产品」自由文本经 `productMap` 归一，键支持 `产品写法|付款平台` 复合形式（先复合后纯键，如「365连麦|微店」→365连麦(微店)、「365连麦」缺省→微博）；两级未命中 → 落 `externalProductId` 指定的**外部分销产品**兜底行（具体是什么由备注「购买产品：原文」标记），兜底也未配置才挂起；产品未归一**只在新建路径挂起**，已同步成交的更新/收养照常进行、不碰产品。「成交小助手」昵称归属两路（报单有时写团队成员本名、有时写助手号昵称，都要归到正确的人）：`assistantUserMap` 昵称→users 直配（不挂渠道）；`assistantChannelMap` 昵称→**渠道**→`channel_owners` 归属人（恰好 1 人且 live 才采用，0/多人留空不猜），并挂该渠道为客户来源渠道（客户→来源渠道 M2M→渠道管理人=归属销售的教义）。**字段所有权**：飞书覆盖 amountCents/dealDate/orderNo/paymentRemark（合成【飞书成交登记】格式备注，恒内嵌 记录：recId）；productId/ownerId 只填空；`deliveryDate` 只在 CRM 为空时填（文本 "-"→NULL、日期按 Web parseLocalDay 口径=本地时区当日零点），K71 权益回填协调不破坏；stage 已有成交一般不改（退款联动例外见 K74 改 0 备注、K75 源表删行）。**配置**：`system_configs code='feishuDealSync'` = `{ enabled, baseUrl, appId, appSecret, appToken, tableId, productMap, assistantMap, watermark: { lastModifiedMs } }`（对齐 K64：无管理 UI、admin 经 agent SQL 一次性写入、appSecret 与 LLM apiKey 同级不回读）。**增量与幂等**：v1 全量比对 + 变更检测（幂等重扫零写入）；配置里保留 `watermark` 字段（预留，当前恒 0）；order_no 收养为**单次 OCC 写**（source 两列+字段+审计一次写入，避免双写撞自己 bump 的 updated_at）；单行独立事务、failures 上限 20、502 `UPSTREAM_ERROR` 中文报错。**创建闸**：`deals.create` 权限（admin/operator 可跑，assistant/intern 403）；「后台任务/定时任务」两 tab 经 registry 自动发现，前端零改动。**不做**：双向同步、webhook 推模式、凭证/映射管理 UI、成交凭证附件同步（二期议）、通用退款状态同步（唯一「金额 0 + 已退款」自动标 `refunded` 例外见 K74） | 2026-12-08 产品决策（用户拍板：标准定时任务 + deals 结构化记录飞书 record_id 保证绝对 1:1 匹配）。`0039_deal_source_ref.sql` 迁移 |
| K73 | **客户 × 权益 Excel 式维护矩阵**：在 K71 台账上增加聚合读模型，不物理合并历史权益、不新增表。① **行列口径**：`/entitlements` 默认「权益矩阵」，每行一个 live 客户（含无权益客户，25/50/100 分页 + 客户模糊搜索）、每列一个精确 `title`（全局列清单不受客户分页影响）；同名多条只显示一格，主数字 = 成员行中 `status=active` 的 `remainingCount` 合计，过期/作废的算术剩余不计可用；空白 = 无 live 记录，0 = 已用完或当前不可用，成员总数/已核销/到期/状态仍随 cell 返回供提示，原「权益台账 / 操作记录」保留批次调整、核销、撤销、作废、删除和完整审计。② **API**：`GET /entitlements/matrix` 返回 `{data: rows, columns, meta}`；`PATCH /entitlements/matrix/:customerId` 收 `{title, remainingCount, version}`，权限复用 `entitlements.list/update`。③ **格子写语义 = 调整授予额度，不是核销**：增加时优先复用该格最新未过期/未作废成员行加 `totalCount`（单行上限 999，容量不足才建 manual 行），过期/作废不复活；减少时按成员 id 倒序减少 active 行 `totalCount`，恒满足 `totalCount >= usedCount`，不改 `usedCount`、不新增 redemption、不触发成交 `delivery_date` 协调；因 K71 CHECK 要求 `total_count > 0`，完全未使用成员被减到 0 时软删并写带矩阵原因的 delete 事件。跨行分摊、逐行 create/update/delete 留痕全在一个事务，失败整体回滚。④ **聚合 OCC**：矩阵行另有 opaque `version` = 该客户全部 live 权益 id/updatedAt/关键值的 sha256，200/409 都回完整行；DataGrid `rowVersion` 可插拔，连续改不同格仍按客户行串行并续接新版本，普通表格继续用数字 `updatedAt`。⑤ **Web**：复用 DataGrid 双击/Enter/Tab/Esc、乐观更新、冲突回滚与卸载 flush；补动态列 reconcile（新列默认显示、保留用户隐藏、固定客户列）与 `parseValue` 非负整数预检；assistant 只读、intern 仍 deny | 2026-12-10 产品决策（用户拍板：每行客户、每列权益、格子直接维护**剩余次数**，同一权益聚合成一个数量而非多行 1；实际核销仍走原弹窗）。无数据库迁移 |
| K74 | **飞书退款「金额改 0 + 已退款备注」自动标 `refunded` 联动（方案 B，配合 gb-pmo K91）**：团队退款唯一标准动作定为在多维表《成交登记总表》原行把「金额」改为 `0`、在「备注」写入固定词 `已退款`（可在原备注后追加保留上下文），不删行。**触发条件严格为双条件同时满足**：①对应飞书行命中已同步成交 `byRef`（`source_ref` 精确匹配路径，**收养与新建路径不触发**）；②`rec.amountCents === 0`（`金额` 格元数值 0 → `amountCents = 0`，空金额 `null` 不等于 0）且 `rec.remark`（飞书「备注」原文）包含子串 `'已退款'`（`已退款` 三字天然不含于「不退款 / 未退款」，避免误伤「不退款，预存…」类真实备注）。**动作**：在 `byRef` 更新分支把 `stage` 纳入本次 OCC 写入（`stage: 'refunded'`，仅当 `byRef.stage === 'paid'` 时才改写——`gift`/`closed`/已是 `refunded` 不动），同时照常覆盖 `amountCents/dealDate/orderNo/paymentRemark` 及既有只填空字段；走既有 `occUpdateDeal` 更新成功后调用原有 `recomputeCustomerIdentities`（`refunded` 不属于 paid/gift 触发源，仅靠该笔产生的 auto 会籍身份自动清理收回，人工 `manual` 授予身份不动；已核销权益不自动作废，权益处理仍归权益流程）。**幂等**：已是 `refunded` 后再次同步，`fields` 不含 `stage` 且金额/备注等值一致 → `unchanged` 零写入（不动 `updated_at`）；**若同一笔 CRM 成交之后被人工在 CRM 改回 `paid` 但多维表该行仍是「0 + 已退款」，下轮同步会再次标回 `refunded`**（多维表是该单状态源——取消退款须同步去掉表里 0 与 `已退款` 备注或人工处理）。**不触发范围**：普通金额 0 但备注无 `已退款` 的单（如私董划卡、`转小程序会员`）只按原规则覆盖 `amountCents=0`、`stage` 保持原值；备注写「不退款」不含 `已退款` 不触发；`order_no` 收养路径新建/收养不自动改 `stage`（新建仍 `stage='paid'` 仅对非退款新行，本规则只针对已存在 `paid` 单冲销）。与 K71 边界说明：`reconcileDealDeliveryDate` 只在权益核销/撤销/作废/删除时协调 `delivery_date`，本同步改 `stage` 不触碰 `delivery_date`；不产生物理删除（不软删行，`deleted_at` 保持 NULL） | 2026-12-28 产品决策（用户拍板方案 B：多维表金额改 0 + 备注 `已退款` 作为唯一标准退款入口，gb-pmo 早报冲销与 gb-crm 自动标 `refunded` 一起改到位）。无数据库迁移 |
| K75 | **多维表删行视同退款与误删自动恢复（配合 gb-pmo K92）**：作为 K74「金额改 0 + 备注已退款」的补充标准入口，团队**直接在《成交登记总表》删除某行**也视为退款处理。① **只在完整全量快照且无异常/未取消时检测**：`records/search` 一次性全量拉全（任一分页报错会直接抛错中止，不进主循环更不会做删行清扫）；仅当 `!result.cancelled && records.length > 0` 且任务参数 `syncMissingRefunds !== false`（新增可选参数，`feishuDealSyncJobParamsSchema` 放开该布尔键）时，在主循环结束后执行删行清扫——**空表（`records.length === 0`）或任务已取消一律不做删行退款**，防误清空/API 异常把全库成交标退款。② **清扫对象严格限定**：`deals` 中 `source_type = 'feishu_bitable'` 且 `source_ref IS NOT NULL` 且 `deleted_at IS NULL`（live）且 `stage = 'paid'`、且其 `source_ref` **不在本轮多维表全部 `record_id` 集合**中的成交（主循环内收集的是拉到的全部 `recordId`，**不受 `last_modified_time` 水位跳过影响**）。纯人工录入（无 `source_ref`）、已 `refunded`/`closed`/`gift`、已软删行一律不动——**既不改变 `updated` 计数，也不新插/软删行**（删行退款单独计 `result.refundedMissing`）。③ **动作**：单事务 OCC 更新 `stage = 'refunded'`（**保留原 `amount_cents` 金额供退款追溯**，与现有人工标 refunded 的口径一致），`payment_remark` 末尾追加固定标记 `；已退款（多维表删行自动标记）`（若已含则不重复追加），并调 `recomputeCustomerIdentities` 清理仅靠该单产生的 auto 会籍。④ **误删恢复可逆**：若被删行之后重新出现在源表（如从飞书回收站恢复，同 `record_id`）进入 `byRef` 分支：当 `byRef.stage === 'refunded'` 且 `payment_remark` 含专属标记 `多维表删行自动标记`，且当前飞书行**不是**「金额 0 + 备注含已退款」的 K74 退款形态时，自动恢复 `stage = 'paid'`，`payment_remark` 用标准 `composeRemark` 重写（自动去掉专属标记），走 OCC 更新并重算会籍（恢复付费身份）；再次同步 `unchanged` 幂等。**人工在 CRM 手标的 `refunded`（备注无专属标记）即使源表仍在也不会被自动恢复成 `paid`**，守住「人工退款归 CRM 管」。⑤ **恢复路径计数**：自动恢复行走 `byRef` 正常 `updated` 计数。与 K71 边界：只改 `stage`/备注不碰 `delivery_date` 与权益台账（已核销权益是否作废仍走权益流程） | 2026-12-28 产品决策（用户拍板「发现删除了，也当做退款来处理」，要求与已上线的方案 B 协同） |

全新库。Drizzle schema 放 `apps/api/src/db/schema.ts`；SQL migration 放 `apps/api/drizzle/`（`0000_init.sql` 主数据，`0001_api_tokens.sql` 为 K35 PAT，`0002_drop_customer_fields.sql` 为 K36 客户字段删除，`0003_drop_feishu_record_ids.sql` 为 K37 三表飞书 id 删除，`0004_drop_feishu_remnants.sql` 为 K38 飞书历史列清理，`0005_single_customer_owner.sql` 为 K39 客户归属人单值，`0006_drop_customer_tags.sql` 为 K40 删客户标签，`0007_customer_social_accounts.sql` 为 K41 客户社交媒体信息表，`0011_deal_amount.sql` 为 K42 成交金额字段，`0012/0013/0014` 为 K44 交付日期/类型分类/交付项排期，`0015_customer_tags_ai.sql` 为 K45–K48 标签词表 + 客户标签 + ai_config + customers.industry，`0016_session_impersonation.sql` 为 K49 admin 扮演用户，`0017_system_configs.sql` 为 K50 通用系统配置表 system_configs（ai_config 迁入 code='llm' 并 drop），`0018_background_jobs.sql` 为 K51 后台任务表，`0019_job_schedules.sql` 为 K52 定时任务调度表，`0020_delivery_materials.sql` 为 K54 交付资料表 + FTS5 虚表，`0021_customer_maintenance_records.sql` 为 K55 客户维护记录表，`0028_delivery_name.sql` 为 K44 交付单名称列，`0029_payout_batches.sql` 为 K59 payout 结算批次表，`0030_copywriting.sql` 为 K60 文案工作台模板词表 + 已保存文案表，`0031_copy_templates_seed.sql` 为 K60+ 初始化——21 条六维度提示词模板种子（源自私董运营文案手册，表空才插不覆盖 UI 维护），`0032_workbench_versions.sql` 为 K61 工作台快照版本表，`0033_customer_insights.sql` 为 K62 客户洞察三表，`0034_material_library.sql` 为 K63 素材库 material_folders + delivery_materials 扩列 + FTS 重建，`0035_corpus_token_scope.sql` 为 K68 api_tokens 重建——scope CHECK 加 corpus 档 + expires_at 改可空，`0036_system_role_intern.sql` 为 K69 intern 角色，`0037_customer_identities.sql` 为 K70 客户内部身份三表 + 只读视图 + 性能索引，`0038_customer_entitlements.sql` 为 K71 客户权益台账三表 + 只读视图，`0039_deal_source_ref.sql` 为 K72 成交外部来源引用）。

### ER

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ api_tokens : pats
  users ||--o{ channels : created
  users ||--o{ channel_owners : owns
  users ||--o{ customers : owns    # customers.owner_id（K39 单值）
  channels ||--o{ channel_owners : has
  channels ||--o{ customer_source_channels : source
  customers ||--o{ customer_social_accounts : social  # K41
  customers ||--o{ customer_source_channels : from

  users {
    int id PK
    text username
    text password_hash
    text system_role
    text account_status
    text job_title
    text employment_status
  }
  channels {
    int id PK
    text name
    text platform
    text status
  }
  products {
    int id PK
    text name
    int price_cents
    text status
  }
  customers {
    int id PK
    text nickname
    text wechat_openid
    int owner_id FK
  }
```

### 审计与软删（所有业务表）

```sql
created_at     INTEGER NOT NULL,          -- epoch ms UTC
updated_at     INTEGER NOT NULL,
created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
updated_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
deleted_at     INTEGER                    -- NULL = 活着
```

`sessions` 与 `api_tokens` 无软删、无审计人。PAT 行用 `revoked_at` 作废。Bootstrap 管理员 `created_by` 允许 NULL。

### 完整 SQL（0000_init.sql 核心）

`-- 0000_init.sql 不含 PRAGMA。foreign_keys / busy_timeout 按连接设置，WAL 虽可持久化但统一放 client.ts：
--   PRAGMA foreign_keys = ON;
--   PRAGMA journal_mode = WAL;
--   PRAGMA busy_timeout = 5000;
--   PRAGMA synchronous = NORMAL;
-- 新建文件后 chmod 600。

CREATE TABLE users (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  username          TEXT,
  password_hash     TEXT,
  nickname          TEXT NOT NULL,
  real_name         TEXT,
  phone             TEXT,
  wechat            TEXT,
  job_title         TEXT NOT NULL DEFAULT 'other'
                    CHECK (job_title IN (
                      'ip','partner','ops','assistant','content',
                      'other','part_time_helper','intern'
                    )),
  system_role       TEXT CHECK (system_role IN ('admin','operator','assistant')),
  employment_status TEXT NOT NULL DEFAULT 'employed'
                    CHECK (employment_status IN ('employed','handing_over','left')),
  account_status    TEXT NOT NULL DEFAULT 'disabled'
                    CHECK (account_status IN ('enabled','disabled')),
  duties            TEXT,
  notes             TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_at        INTEGER
);

CREATE UNIQUE INDEX users_username_live_uq
  ON users(username) WHERE username IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE sessions (
  id               TEXT PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       INTEGER NOT NULL,  -- 绝对 10y 锚点
  expires_at       INTEGER NOT NULL,  -- idle 1y 滑动截止
  last_touched_at  INTEGER NOT NULL,
  ip               TEXT,
  user_agent       TEXT
);
CREATE INDEX sessions_user_id_idx ON sessions(user_id);
CREATE INDEX sessions_expires_at_idx ON sessions(expires_at);

-- 0001_api_tokens.sql（K35）
CREATE TABLE api_tokens (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    TEXT NOT NULL,
  token_prefix  TEXT NOT NULL,
  scope         TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  name          TEXT,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  revoked_at    INTEGER
);
CREATE UNIQUE INDEX api_tokens_token_hash_uq ON api_tokens(token_hash);
CREATE INDEX api_tokens_user_id_idx ON api_tokens(user_id);
CREATE INDEX api_tokens_expires_at_idx ON api_tokens(expires_at);

CREATE TABLE channels (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,
  description       TEXT,
  account_id        TEXT,
  register_phone    TEXT,
  registrant        TEXT,
  real_name_person  TEXT,
  login_device      TEXT,
  notes             TEXT,
  platform          TEXT NOT NULL DEFAULT 'other'
                    CHECK (platform IN (
                      'wechat','weibo','xiaohongshu','douyin','xiaoyuzhou',
                      'other','bilibili','xigua','wechat_channels'
                    )),
  channel_type      TEXT NOT NULL DEFAULT 'private'
                    CHECK (channel_type IN (
                      'private','public','private_assistant',
                      'public_assistant','fixed_wechat'
                    )),
  account_type      TEXT NOT NULL DEFAULT 'public_account'
                    CHECK (account_type IN (
                      'public_account','private_assistant','fixed_wechat',
                      'wechat_group','weibo_group','xhs_group'
                    )),
  status            TEXT NOT NULL DEFAULT 'operating'
                    CHECK (status IN ('operating','paused','pending')),
  follower_count    INTEGER,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_at        INTEGER
);

CREATE TABLE channel_owners (
  channel_id INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (channel_id, user_id)
);

CREATE TABLE products (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,
  notes             TEXT,
  sop_url           TEXT,
  package_includes  TEXT,
  delivery_cycle    TEXT,
  product_type      TEXT NOT NULL DEFAULT 'c_consulting'
                    CHECK (product_type IN (
                      'c_consulting','b_consulting','ad_coop','content_coop',
                      'knowledge','circle_sub','campaign','team_delivery'
                    )),
  is_package        INTEGER NOT NULL DEFAULT 0 CHECK (is_package IN (0, 1)),
  status            TEXT NOT NULL DEFAULT 'on_sale'
                    CHECK (status IN ('on_sale','off_sale','in_dev')),
  price_cents       INTEGER,                 -- NULL = 未定价
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  created_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_at        INTEGER
);

CREATE TABLE customers (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  nickname              TEXT NOT NULL,
  real_name             TEXT,
  title                 TEXT,
  phone                 TEXT,
  wechat                TEXT,
  other_social          TEXT,
  wechat_channels_account TEXT,
  xiaoyuzhou_account    TEXT,
  xiaohongshu_account   TEXT,
  weibo_account         TEXT,
  douyin_account        TEXT,
  country               TEXT,
  city                  TEXT,
  origin_story          TEXT,
  notes                 TEXT,
  customer_type         TEXT NOT NULL DEFAULT 'customer'
                        CHECK (customer_type IN (
                          'guest','customer','company','invite','partner'
                        )),
  wechat_openid         TEXT,
  last_followed_at      INTEGER,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL,
  created_by            INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by            INTEGER REFERENCES users(id) ON DELETE SET NULL,
  deleted_at            INTEGER
);
CREATE UNIQUE INDEX customers_wechat_openid_live_uq
  ON customers(wechat_openid) WHERE wechat_openid IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX customers_phone_idx ON customers(phone);

CREATE TABLE customer_tags (
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  tag         TEXT NOT NULL CHECK (tag IN (
                'stage_0_1','stage_1_10','stage_10_100',
                'vip','ip','side_hustle','guest','partner'
              )),
  PRIMARY KEY (customer_id, tag)
);

CREATE TABLE customer_owners (
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (customer_id, user_id)
);

CREATE TABLE customer_source_channels (
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  channel_id  INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  PRIMARY KEY (customer_id, channel_id)
);
```

父记录已移除（K36），不再有 parent_id 校验。

### 枚举 ↔ 飞书中文

`packages/shared/src/labels.ts` 必须 **全量**（与 CHECK 一一对应）。完整表 + 字段名映射见 **Appendix A**。导入遇到未知 select：该字段回 DEFAULT，行仍插入，warn 计数 +1。

### Drizzle 对应片段

```ts
// apps/api/src/db/schema.ts（节选）
import { sqliteTable, integer, text, primaryKey, uniqueIndex, index } from "drizzle-orm/sqlite-core";

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username"),
  passwordHash: text("password_hash"),
  nickname: text("nickname").notNull(),
  jobTitle: text("job_title").notNull().default("other"),
  systemRole: text("system_role"),
  employmentStatus: text("employment_status").notNull().default("employed"),
  accountStatus: text("account_status").notNull().default("disabled"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  createdBy: integer("created_by"),
  updatedBy: integer("updated_by"),
  deletedAt: integer("deleted_at"),
}, (t) => ({
  // partial unique 的 WHERE 以 0000_init.sql 为准；Drizzle kit 生成后必须人工对齐
}));
```

`db/client.ts` 打开后执行 PRAGMA（见上）并 `fs.chmod(path, 0o600)`（文件已存在则仍确保 600）。

Migration 以 SQL 为准；Drizzle kit generate 后 **人工过一遍 CHECK 与 partial unique**，不要盲目相信 generator。

### 导入后数据量与存储

按飞书行数：用户 16 + 渠道 64 + 产品 24 + 客户 393 + 若干 join（渠道 64 条 × 负责人、客户 393 × 少量标签 / 渠道）。整库估计 **< 5 MB**，SQLite 默认页大小足够。不必做分区、不必做归档。

Phase 2 若加成交 176 + 权益 526，仍然是单文件 SQLite 舒适区。

---

## Alternatives Considered

### A. 后端框架：Express vs Hono vs Fastify

| | Express | Hono | Fastify（选中） |
| --- | --- | --- | --- |
| TS | 需大量手工类型 | 好 | 好，Zod type provider |
| TDD | supertest 绑端口或 hack | `app.request` 可用 | **`inject()` 官方一等** |
| 插件 | 中间件无封装边界 | 轻 | 封装 + 依赖声明 |
| 场景 | 遗留默认 | Worker / edge | 单 Node 长期进程 |

Express 类型与异步错误处理偏旧。Hono 在本机 SQLite 上没有优势。选 Fastify。

### B. ORM：Prisma vs Drizzle vs 手写 SQL

| | Prisma | 手写 SQL | Drizzle（选中） |
| --- | --- | --- | --- |
| Migration | 自有格式 | 完全可控 | 真实 SQL |
| TDD 临时库 | generate client 摩擦 | 低 | 低 |
| 类型 | 强，但脱离 SQL | 弱 | SQL 贴近 + TS |
| SQLite | 可用，不是主场 | 可用 | 一等 |

手写 SQL 在 join 表多时重复劳动过多。Prisma 对「每测一个文件库」不友好。选 Drizzle。

### C. 认证：JWT vs Cookie session

JWT 无状态，但作废困难（禁用账户仍持有旧 token，除非上黑名单 = 又要存储）。第一方 Admin 用 session 更直接。选 cookie session，存 SQLite，不上 Redis。Agent / CLI 无法持有 HttpOnly cookie，故 **另发可撤销 PAT**（K35），仍存 SQLite、只存 hash，不引入 JWT。

### D. 表格：Handsontable / AG Grid vs TanStack Table

完整 spreadsheet 的复制填充、多选编辑确实更像 Excel，但 AG Grid Enterprise 与 Handsontable 均有商业许可风险；团队内部工具不值得。TanStack Table MIT。交互是 **双击编辑**（不是 mhtml 那种行点击，也不是单击即改）。选 TanStack。

### E. 提交粒度：整行保存 vs 单格 PATCH

整行保存实现简单，但 20+ 列的客户行并发时冲突率高，且审计只能记「整行被谁碰过」。单格 PATCH + 行级 `updatedAt` 折中。没有 **行内队列** 时 Tab 两格会自 409——队列是该方案的必部件，不是优化。不在 v1 做列级锁。

### F. 删除：硬删 vs 软删

硬删 + 确认框实现短，但客户 PII 误删不可逆，且破坏 Phase 2 外键预留。软删多一列和一个默认 WHERE。产品已拍板 **只软删、无硬删/回收站**（K33）。

### G. 与女商同应用

同应用能复用登录与侧栏，但女商已有自己的用户表（`/admin/web-users`）和完全不同的领域模型。硬合会把「微信用户」和「飞书客户名单」做成一张表或两套并存的混乱。独立（K1）。若产品坚持统一入口，Phase 2 再做反向代理级导航，而不是共享数据库。

### H. 飞书 API 导入 vs CSV/xlsx 导出

v1 **两者都不做**。主数据在管理端维护，不接飞书 app，也不提交 CSV 灌库脚本。

### I. 开发双端口 SPA vs 从第一天单进程 / Next

K20 最终是 Fastify 托管静态。开发期 Vite `:5173` + 代理保留 HMR，cookie 仍 same-site。上 Next 会丢掉 Fastify `inject()` TDD 与「API 包内 sqlite」的切分。不选 Next。生产用 Docker Compose 跑该单进程（K32），与框架选择正交；PR 1–11 仍不依赖镜像。

---

## Security & Privacy Considerations

### 威胁模型（内部工具，不是公网 SaaS）

| 威胁 | 严重度 | 缓解 |
| --- | --- | --- |
| 弱口令 / 撞库 | 高 | 登录 10 次/分钟/IP；argon2id；账户禁用立即删 session |
| env 里的管理员密码泄漏 | 高 | 有 live admin 后可不设 `ADMIN_PASSWORD`；gitignore；日志打码；reset 不得长期为 true |
| SQLite 文件被拷走 | 高 | `HOST=127.0.0.1`；创建时 chmod 600；**at-rest 加密 = 非目标**（依赖 OS） |
| 会话窃取 | 中 | 签名 HttpOnly + SameSite=Lax；idle 1 年滑动 + 10y 绝对上限（2026-10-26 产品要求浏览器保留 cookie ≥1 年）；禁用即删 session |
| 兼职助手越权改产品 / 删客户 / 改归属人 | 中 | `can()` 矩阵；助手不能 create/delete 客户、不能 updateOwners |
| 助手改渠道登录资产（手机号/设备/账号ID） | 中 | 密钥字段 GET 对助手为 null，PATCH 要 `updateChannelSecrets` |
| 非 loopback 明文 HTTP | 中 | `HOST=0.0.0.0` 且未 `COOKIE_SECURE` 时启动 warn；应用层不强制 TLS |
| 登录限流被反代打到 127.0.0.1 | 中 | 仅 `TRUST_PROXY=true` 时才信 `X-Forwarded-For` |
| XSS 偷 cookie | 中 | React 默认转义；`@fastify/helmet`；不做 `dangerouslySetInnerHTML` |
| CSRF | 低 | same-site cookie；生产同源部署 |
| 并发覆盖他人编辑 | 中 | 行级 `updatedAt` OCC + 客户端队列 |

### 认证细节

- 密码最小长度 8，存在 `packages/shared`；hash 用 argon2id（`memoryCost` 65536、`timeCost` 3、`parallelism` 1，可按机器调整但要有测试钉住）。
- 登录失败响应统一「用户名或密码错误」，不暴露用户是否存在。
- `GET /users` 对 operator 可见业务字段，不可见 hash；assistant 403。
- 改 `system_role` / `account_status` 仅 admin。

### PII

客户与成员的手机号、微信号、真实姓名、社交账号均为 PII。v1：

- 不打业务字段到 info 日志（只打 id、耗时、user id）。
- 不把 sqlite 放到公开目录；`.gitignore` `*.sqlite*` `data/`。
- 不做「导出全部客户到 CSV」按钮（需要时 Phase 2 再做带审计的导出）。
- `wechatOpenid` 视为凭证，默认列隐藏。
- 渠道密钥字段对 assistant 不可见。

### 安全头与 CORS

生产同源，不开放 CORS。开发 Vite 代理，API 仍可设 `CORS_ORIGIN=http://localhost:5173` 且 `credentials: true`，仅 `NODE_ENV!==production` 生效。

---

## Observability

v1 内部工具，不做 Prometheus / Sentry 强制接入。

- **日志**：Fastify 默认 pino。字段：`reqId`、`userId`、`method`、`url`、`statusCode`、`responseTime`。level 由 `LOG_LEVEL` 控制，生产 `info`。
- **审计**：业务表四列即审计；不另建 `audit_events` 表（Phase 2 若合规需要再加）。
- **慢查询**：repo 层若单语句 > 100ms debug 日志（393 行几乎不会触发，主要为以后）。
- **启动**：打印 node 版本、sqlite path（不是内容）、WAL 是否成功、bootstrap 是 create 还是 skip（不打印密码）。
- **告警**：无 pager。容器 `restart: unless-stopped`（K32）；无 Docker 调试时可用 systemd/launchd。

---

## Rollout Plan

### 阶段

1. **工程骨架**（PR1–3）：monorepo、shared、sqlite schema。此时无产品功能，但 CI 已绿。
2. **API 竖切**（PR4–7）：auth → users → channels/products → customers。每 PR 可独立用 inject 测试。
3. **Web 竖切**（PR8–11）：壳 + DataGrid + 四页。对本地空库即可。
4. **稳定**（PR13–14）：Playwright 冒烟、SPA fallback、**Dockerfile + compose**。

### Feature flag

v1 不引入 LaunchDarkly / 自研 flag。权限即开关。

### 发布

- 日常合 `dev`。
- 内网试用：从 `dev` 跑，`DATABASE_PATH` 指向试用文件。
- 认可后 `dev` → `main`，同一台机器拉 `main` 重启进程。
- SQLite 备份 **唯一** 配方（禁止 `cp` 热库）：

```bash
sqlite3 "$DATABASE_PATH" ".backup '${DATABASE_PATH}.bak-$(date +%F)'"
# 或在进程内 db.backup(dest)
```

### 回滚

- 代码：回退到上一 `main` commit，重启。
- Schema：v1 有 `0000_init` + `0001_api_tokens`；若后续 migration 失败，保留 bak 文件回拷。**不做 down migration 自动化**（SQLite 实践里 forward-fix 更稳）。
- 导入：导入前备份；脚本幂等，坏了可回拷 bak 再跑。

### 环境变量

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `NODE_ENV` | 否 | `development` | `production` 时关 CORS、开 Secure 建议 |
| `HOST` | 否 | `127.0.0.1` | Compose 内用 `0.0.0.0`；非 loopback 且未 Secure → 启动 warn |
| `PORT` | 否 | `3001` | |
| `DATABASE_PATH` | 否 | `./data/gb-crm.sqlite` | 相对路径锚定仓库根（本地 → `<root>/data/`，Docker 用绝对路径 `/data/`）；创建后 chmod 600 |
| `SESSION_SECRET` | **是** | — | ≥32 字符，**cookie 签名** |
| `COOKIE_SECURE` | 否 | `false` | HTTPS 时 `true` |
| `TRUST_PROXY` | 否 | `false` | 反代后才 true |
| `ADMIN_USERNAME` | 零 live admin 时必填 | — | |
| `ADMIN_PASSWORD` | 创建或 reset 时必填 | — | live admin 已在则可省略 |
| `ADMIN_BOOTSTRAP_RESET_PASSWORD` | 否 | `false` | **禁止长期 true**；true 且无密码 → 拒启 |
| `CORS_ORIGIN` | 否 | `http://localhost:5173` | 仅开发 |
| `LOG_LEVEL` | 否 | `info` | |

`.env.example` 提交；`.env` 永不提交。

---

## Risks

| 风险 | 严重度 | 可能性 | 缓解 |
| --- | --- | --- | --- |
| SQLite 写锁 / 同步 API 堵住事件循环 | 中 | 中 | WAL、busy_timeout、session 30min 才 touch；v1 不上线程池 |
| 同一用户 Tab 两格自 409 | 高（体验） | 高（无队列时） | 行内 PATCH 队列 + rebase updatedAt |
| 两人改同一行不同格 | 中 | 中 | 行级 OCC；409 丢本地 pending |
| 客户 25+ 列导致表格难用，团队拒绝迁移 | 中 | 中 | 默认列子集 + 列选择器 + 冻结昵称 |
| `ADMIN_PASSWORD` 长期留在 unit | 高 | 中 | 有 live admin 后可从 env 拿掉密码 |
| 本机 sqlite 无备份丢失数据 | 高 | 低 | 发布 checklist 含 `.backup`（K29） |
| 把 gb-crm 做成女商插件导致范围爆炸 | 中 | 低 | K1：独立应用 |
| TDD 声明后只写快乐路径 | 中 | 中 | 80% 含 plugins/lib；`can()` 每一格有测 |
| Agent PAT 落在 home 目录被拷走 | 中 | 低 | 文件 600；明文不落库；禁用即撤销；skill 禁止把 token 打进对话 |
| Agent SQL 端点被滥用（误写 / 拖库） | 高 | 中 | K35（2026-08-21 改判）：写仅 admin + write scope；只读全量开放（含渠道密钥列）为产品接受；单语句；读 1000 行截断；SKILL.md 守则只做 CRUD |

---

## Open Questions

**无剩余开放问题。** 全部产品选择已关闭（2026-08-21 用户签字）：

| 原编号 | 决议 | Key Decision |
| --- | --- | --- |
| Q5 | 助手不能建客户（**K69 作废**）、不能改归属人 | K31 / K69 |
| Q7 | 内网 + Docker（sqlite volume；非公网） | K32 |
| Q9 | 只软删，无硬删/回收站 | K33 |
| Q13 | 品牌文案「女商 私域运营管理端」 | K34 |
| （后补） | Agent 用 PAT + 托管 `login.sh` + 仓库 `skills/gb-crm/`；不开 SQL | K35 |

此前已关闭、不再提问：四张表（Goals/K19）、角色拆分（K10）、不做飞书导入（K16）、独立应用（K1）、Excel 深度（K8/K30）、父记录列（K15，2026-08-22 由 K36 撤销）、归属人 M2M（K15，2026-08-22 由 K39 撤销为单值）、离职闸门（K10）、无登录成员进 users（K10）、`dev` 已存在（K17）。

---

## Appendix A — 飞书字段对照

**来源**：父对话对 Base 的查询摘录 + 工作区 `docs/core.md` URL。本环境 **未** 再连飞书；table id / 记录数视为未复核声明。`fld*` **未出现在任务摘录或仓库中，本附录不编造 field id**。导入按 **字段中文名** 匹配。PR 12 若有 live dump，把 `fld*` 填进同一列，禁止手猜。

Base 标题：团队核心数据库。摘录 `base_token=IWFEbuZcfalvQus6vkOcJXUjn2d`。Wiki：https://ghy685ffir.feishu.cn/wiki/QTd7wwFuCiRQwckp61xcbVGAnMg

| 飞书表 | table_id（摘录） | 记录数（摘录） | v1 |
| --- | --- | --- | --- |
| 团队成员 | `tbl7HlE2tDnNCbwC` | 16 | `users` |
| 渠道资产 | `tblx3PGzNONP3Ugk` | 64 | `channels` |
| 产品目录 | `tblljYU2iuLOOb5F` | 24 | `products` |
| 客户名单 | `tblvKLGIHObVQ3dV` | 393 | `customers` |
| 成交表 | `tblU9xWQEC9vt5yb` | 176 | `deals`（K42） |
| 用户权益明细表 | `tbl5PQgyV5vfKia0` | 526 | `deliverables`（K43） |
| 活动交付记录 | `tblZaAryoZeXyKEs` | 12 | Phase 2 |
| 内容资产表 | `tblFUT6iCNZEXfU2` | 56 | Phase 2 DROP |
| 客户跟进记录 | `tblI8KxzaJW7lXTL` | 0 | Phase 2 DROP |
| 团队调休流水表 | `tbl3QdNXtm7EpbWP` | 48 | Phase 2 DROP |

每行另存飞书 record id → `feishu_record_id`（已由 K36/K37 移除）。

### A.1 团队成员 → `users`

| 飞书字段 | 类型 | 选项/说明 | 列 | 变换 |
| --- | --- | --- | --- | --- |
| 昵称 | text | 对外/内部常用称呼 | `nickname` | 空 → `未命名成员` |
| 真实姓名 | text | 身份证/合同 | `real_name` | 原样 |
| 电话 | phone | | `phone` | 文本 |
| 个人微信 | text | | `wechat` | 原样 |
| 角色 | select | IP / 合伙人 / 运营 / 助理 / 内容 / 其他 / 兼职小助手 / 实习生 | `job_title` | 见枚举表 |
| 状态 | select | 在职 / 交接中 / 已离职 | `employment_status` | 见枚举表；`left` 时 INSERT `account_status=disabled` |
| 职责描述 | text | | `duties` | 原样 |
| 其他备注 | text | | `notes` | 原样 |
| 调休余额 | formula | | DROP | |
| 负责的渠道 | link → 渠道资产 | | `channel_owners` | 第二遍 |
| 负责的客户 | link → 客户名单 | | `customers.owner_id` | 第二遍（K39 单值） |
| 客户名单 | link → 客户名单 | 与「负责的客户」可能重叠 | `customers.owner_id` | 第二遍去重（K39 单值） |
| 负责的线索 | link → 成交 | | DROP | |
| 调休加班记录 | link | | DROP | |
| 客户跟进记录 | link | | DROP | |
| （本系统） | — | | `username,password_hash,system_role` | **INSERT NULL** |
| （本系统） | — | | `account_status` | **INSERT `disabled`** |

### A.2 渠道资产 → `channels`

| 飞书字段 | 类型 | 选项 | 列 | 变换 |
| --- | --- | --- | --- | --- |
| 渠道名称 | text | | `name` | 空 → `未命名渠道` |
| 渠道说明 | text | | `description` | |
| 账号ID | text | **密钥** | `account_id` | |
| 注册手机号 | phone | **密钥** | `register_phone` | |
| 注册人 | text | **密钥** | `registrant` | |
| 实名认证人 | text | **密钥** | `real_name_person` | |
| 登录设备 | text | **密钥** | `login_device` | |
| 备注 | text | | `notes` | |
| 平台 | select | 微信 / 微博 / 小红书 / 抖音 / 小宇宙 / 其他 / Bilibili / 西瓜视频 / 微信视频号 | `platform` | |
| 渠道类型 | select | 私域 / 公域 / 私域助手号 / 公域助手号 / 固定微信 | `channel_type` | |
| 账号类型 | select | 公域账号 / 私域助手号 / 固定微信 / 微信群 / 微博群 / 小红书群 | `account_type` | |
| 状态 | select | 运营中 / 暂停 / 待开通 | `status` | |
| 粉丝/好友数 | number | | `follower_count` | |
| 负责人 | link → 团队成员 | | `channel_owners` | 第二遍 |
| 渠道来源的客户 | link | | inverse，不写出边 | |
| 社群中的客户 | link | | DROP | |

### A.3 产品目录 → `products`

| 飞书字段 | 类型 | 选项 | 列 | 变换 |
| --- | --- | --- | --- | --- |
| 产品名称 | text | | `name` | 空 → `未命名产品` |
| 备注 | text | | `notes` | |
| SOP链接 | url | | `sop_url` | |
| 套餐包含 | text | | `package_includes` | |
| 交付周期 | text | | `delivery_cycle` | |
| 产品类型 | select | C端咨询 / B端咨询 / 广告合作 / 内容合作 / 知识付费 / 圈子订阅 / 运营活动 / 团队交付 | `product_type` | |
| 是否套餐 | select | 否 / 是 | `is_package` | 否=0 是=1 |
| 状态 | select | 在售 / 停售 / 开发中 | `status` | |
| 价格 | currency CNY 2dec | | `price_cents` | `Math.round(yuan * 100)`；非数 NULL |
| 相关线索 | link → 成交 | | DROP | |
| 产品交付记录 | link → 权益 | | DROP | |

### A.4 客户名单 → `customers`

| 飞书字段 | 类型 | 选项 | 列 | 变换 |
| --- | --- | --- | --- | --- |
| 客户昵称 | text | | `nickname` | 空 → `未命名客户` |
| 真实姓名 | text | | `real_name` | |
| 用户称谓 Title | text | | `title` | |
| 手机号 | phone | | `phone` | |
| 微信号 | text | | `wechat` | |
| 其他社交账号 | text | | `customer_social_accounts(platform='other')` | K41 迁移 |
| 视频号账号 | text | | `customer_social_accounts(platform='wechat_channels')` | K41 迁移 |
| 小宇宙账号 | text | | `customer_social_accounts(platform='xiaoyuzhou')` | K41 迁移 |
| 小红书账号 | text | | `customer_social_accounts(platform='xiaohongshu')` | K41 迁移 |
| 微博账号 | text | | `customer_social_accounts(platform='weibo')` | K41 迁移 |
| 抖音账号 | text | | `customer_social_accounts(platform='douyin')` | K41 迁移 |
| 国家 | text | | `country` | |
| 城市 | text | | `city` | |
| 3句话元故事 | text | | `origin_story` | |
| 备注 | text | | `notes` | |
| 客户类型 | select | 嘉宾 / 客户 / 企业 / 邀请 / 合作伙伴 | `customer_type` | |
| 客户标签 | multi | 业务阶段 0-1 / 1-10 / 10-100 / VIP / IP / 副业 / 嘉宾 / 合作伙伴 | DROP | K40 删标签 |
| 最近跟进时间 | datetime | | `last_followed_at` | |
| 来源渠道 | link → 渠道 | | `customer_source_channels` | |
| 归属人 | link → 成员 | | `customers.owner_id` | K39 单值 |
| 归属人_飞书用户 | lookup | | DROP | |
| 交付/线索成交/跟进 | link | | DROP | |
| （本系统） | — | | `wechat_openid` | INSERT NULL |

### A.5 枚举全表（code ↔ 飞书中文）

| enum | code | 中文 |
| --- | --- | --- |
| job_title | ip | IP |
| job_title | partner | 合伙人 |
| job_title | ops | 运营 |
| job_title | assistant | 助理 |
| job_title | content | 内容 |
| job_title | other | 其他 |
| job_title | part_time_helper | 兼职小助手 |
| job_title | intern | 实习生 |
| system_role | admin | 管理员 |
| system_role | operator | 团队运营 |
| system_role | assistant | 兼职助手 |
| system_role | intern | 实习生（K69） |
| employment_status | employed | 在职 |
| employment_status | handing_over | 交接中 |
| employment_status | left | 已离职 |
| account_status | enabled | 有效 |
| account_status | disabled | 失效 |
| platform | wechat | 微信 |
| platform | weibo | 微博 |
| platform | xiaohongshu | 小红书 |
| platform | douyin | 抖音 |
| platform | xiaoyuzhou | 小宇宙 |
| platform | other | 其他 |
| platform | bilibili | Bilibili |
| platform | xigua | 西瓜视频 |
| platform | wechat_channels | 微信视频号 |
| channel_type | private | 私域 |
| channel_type | public | 公域 |
| channel_type | private_assistant | 私域助手号 |
| channel_type | public_assistant | 公域助手号 |
| channel_type | fixed_wechat | 固定微信 |
| account_type | public_account | 公域账号 |
| account_type | private_assistant | 私域助手号 |
| account_type | fixed_wechat | 固定微信 |
| account_type | wechat_group | 微信群 |
| account_type | weibo_group | 微博群 |
| account_type | xhs_group | 小红书群 |
| channel.status | operating | 运营中 |
| channel.status | paused | 暂停 |
| channel.status | pending | 待开通 |
| product_type | c_consulting | C端咨询 |
| product_type | b_consulting | B端咨询 |
| product_type | ad_coop | 广告合作 |
| product_type | content_coop | 内容合作 |
| product_type | knowledge | 知识付费 |
| product_type | circle_sub | 圈子订阅 |
| product_type | campaign | 运营活动 |
| product_type | team_delivery | 团队交付 |
| product.status | on_sale | 在售 |
| product.status | off_sale | 停售 |
| product.status | in_dev | 开发中 |
| customer_type | guest | 嘉宾 |
| customer_type | customer | 客户 |
| customer_type | company | 企业 |
| customer_type | invite | 邀请 |
| customer_type | partner | 合作伙伴 |
| social_platform | wechat_channels | 视频号 |
| social_platform | xiaoyuzhou | 小宇宙 |
| social_platform | xiaohongshu | 小红书 |
| social_platform | weibo | 微博 |
| social_platform | douyin | 抖音 |
| social_platform | other | 其他 |

「业务阶段 1-10 / 10-100」等 tag 枚举已随 K40 删除（客户画像未来单独做）。

### A.6 成交表 → `deals`（K42，2026-08-22 实地读 Base 字段）

| 飞书字段 | 类型 | 选项/说明 | 列 | 变换 |
| --- | --- | --- | --- | --- |
| 客户名称 | link → 客户名单 | | `customer_id` | 单值 FK，创建必填 |
| 意向产品 | link → 产品目录 | | `product_id` | 单值 FK，可空 |
| 负责人 | link → 团队成员 | | `owner_id` | 单值 FK，可空 |
| 阶段 | select | 赠送 / 已付款 / 退款 / 已关闭 | `stage` | 默认 `gift`（赠送） |
| 订单号 | text | | `order_no` | |
| 支付信息备注 | text | | `payment_remark` | |
| 成交日期 | datetime yyyy-MM-dd | 必填 | `deal_date` | epoch ms；UI 文本 YYYY-MM-DD（非空，新建必填） |
| 交付日期 | datetime yyyy-MM-dd | | `delivery_date` | epoch ms；UI 文本 YYYY-MM-DD |
| 客户城市 | lookup（客户名单.城市） | | 展开 `customer.city` | 只读展示列 |
| 创建日期 | datetime | | `created_at` | 系统审计列 |
| 负责人奖金 / 提现基数 / 税后系数 / 成交人奖金 / 奖金金额 / 奖金系数 / 成交人比例 / 实际金额 | formula / number | | DROP | 财务类（K42 不做） |
| 成交人 | link → 团队成员 | | DROP | K42 先不做 |
| 奖金核算记录 | text | | DROP | 财务核算记录 |
| 线索标题 | formula | `[意向产品]&" - "&[创建日期]&" - "&[客户名称]` | DROP | 派生展示 |
| 是否进群 / 是否发货 | text | | DROP | 2026-08-22 产品拍板先不做 |

### A.7 用户权益明细表 → `deliverables`（K43 → K44 演进）

K43 初版（已由 K44 重构）：交付项挂成交（`deal_id`，客户从成交继承），`status`/日期字段。**K44（`0010_deliverables_v2.sql`）**：交付项改挂交付单 `deliveries`（弱关联成交），`dimension`（project/customer）替代状态（打勾进度即状态），`delivery_tasks.customer_id` 可空实现「客户维度每客户分别打勾/备注」。新增 `delivery_types` 配置表（名称/说明/默认动作模板），产品 `default_tasks` 模板移除。

**K54（`0020_delivery_materials.sql`）交付资料**：`delivery_materials`（可空 `delivery_id` + kind/title/url/content + 审计/软删）+ `delivery_material_customers` M2M + FTS5 虚表 `delivery_materials_fts`（trigram，触发器同步）。每一场咨询 = 一条 `deliveries`；资料是场次的产出物（语料/文本全文入库，音视频只存链接），可孤儿导入后补关联。详见 K54。

---

## Appendix B — 列规格（DataGrid）

约定：`editable=N` 的格双击无编辑器。`passwordHash` / `deletedAt` 不上表。管理员设密码走 Modal，不是单元格。

### customers（冻结 `nickname`）

| key | 标签 | 编辑器 | 可编 | 默认可见 | 来源 |
| --- | --- | --- | --- | --- | --- |
| nickname | 昵称 | text | Y | Y | 标量 |
| realName | 真实姓名 | text | Y | Y | 标量 |
| phone | 手机号 | text | Y | Y | 标量 |
| email | 邮箱 | text | Y | Y | 标量 |
| wechat | 微信号 | text | Y | Y | 标量 |
| customerType | 类型 | select | Y | Y | 标量 |
| city | 城市 | text | Y | Y | 标量 |
| owner | 归属人 | relation-one | Y* | Y | expansion（K39 单值） |
| updatedAt | 更新时间 | — | N | Y | 标量 |
| title | 称谓 | text | Y | Y | 标量 |
| country | 国家 | text | Y | Y | 标量 |
| originStory | 元故事 | textarea | Y | Y | 标量 |
| notes | 备注 | textarea | Y | Y | 标量 |
| wechatOpenid | OpenID | text | Y | Y | 标量 |
| lastFollowedAt | 最近跟进 | — | N | Y | 标量 |
| sourceChannels | 来源渠道 | relation | Y | Y | expansion |
| id / createdAt / createdBy / updatedBy | | — | N | Y | |

\* assistant：`owner` 只读（K31：`updateOwners` deny）。有「新增」按钮（K69 放开 `create`；带 `ownerId` 的新建 403）。删除按钮对助手隐藏（无 `delete`）。

社交账号 **不在列表页/导出**（K41：独立表 `customer_social_accounts`，仅数据层 + API；列表页已无标签列（K40），画像/详情页再做 UI）。

### channels（冻结 `name`）

全部列默认可见。密钥列（accountId、registerPhone、registrant、realNamePerson、loginDevice）对 operator/admin 显示原值、assistant 显示 `—` 且不可编。可编：非密钥标量 + owners（admin/operator）。id/审计列只读。

### products（冻结 `name`）

全部列默认可见。可编：admin/operator 的业务列（name、productType、isPackage、status、priceCents（UI 元）、sopUrl、packageIncludes、deliveryCycle、notes）。

### users（冻结 `nickname`）

全部列默认可见。可编（仅 admin）：nickname、realName、phone、wechat、jobTitle、systemRole、accountStatus、duties、notes。username 创建时可写，之后只读（改用户名不在 v1）。密码列不上表。

### deals（K42，冻结无；客户必填）

全部列默认可见。可编（admin/operator）：customer（relation-one 单值，必填）、product（relation-one）、owner（relation-one）、stage（select）、orderNo（text）、dealDate（text，UI YYYY-MM-DD → epoch ms，非空必填）、deliveryDate（text，UI YYYY-MM-DD → epoch ms）、paymentRemark（textarea）。city（客户城市）只读，来自 `customer.city` expansion。assistant 整表只读（K42：deals update deny），无「新增」按钮。

### deliveries 域（K44，五个页面）

**交付类型页 `/delivery-types`**：DataGrid——类型名称（text）、类型 kind（select：咨询类/活动类/圈子类/其他类）、状态 status（select：有效/失效）、说明（textarea）、默认动作模板（textarea，每行一个动作，创建交付项时预填）。新增/修改/删除；删除被交付单引用 → 422。

**交付管理页 `/deliveries`**：DataGrid——交付类型（只读展示）、客户数（`N 人`）、开始日期/结束日期（date 日历输入，UI YYYY-MM-DD → epoch ms）、备注（textarea 可编）、更新时间。新建/修改用 DeliveryFormModal：**类型下拉 + 起止日期（date 输入，可空）+ 客户选择（① 手动搜索多选 ② 按意向产品从成交 merge：意向产品**多选**，分页拉全各产品成交客户合并去重，可一键「合并全部成交」）+ 备注；客户可不选（空交付单）**。行操作：详情（→ 交付单详情页）、修改、删除。q 搜客户昵称。

**交付单详情页 `/deliveries/:id`**：信息卡（类型/客户 chips/备注/动作总进度）+ 交付项列表（content、维度 badge、进度：项目 `n/m`、客户 `k/m 客户已覆盖 · n/m`、说明/链接）+ 新增交付项弹窗（标题、维度单选；客户维度选覆盖客户默认全选）+ 修改/删除 + 「动作」按钮打开 ItemModal + 页头「甘特图 / 状态矩阵」入口。

**甘特图页 `/deliveries/:id/gantt`**（项目维度交付项，纯 CSS 网格无第三方库）：时间范围 = 已排期项 ∪ 交付单起止（天粒度，横向滚动，左列 sticky）；行 = 项目交付项（标题 + 起止日期行内编辑 + 进度 + 删除），条块按日期绝对定位；两端日期齐全才入时间轴，缺一端列「未排期」区。可新增项目交付项（标题必填 + 起止日期可选）。起止日期 PATCH 走交付项 updatedAt OCC。

**状态矩阵页 `/deliveries/:id/matrix`**（客户维度交付项）：行 = 交付单客户，列 = 客户维度交付项；格由 `item.tasks` 按客户匹配——无记录（如后加入的客户）= 未完成（不建记录、点击仅提示）；`done` 未完成/完成（✓）；`remark` 角标 + hover 气泡。单击格打勾（250ms 防双击）、双击格内联编辑备注，均 PATCH 任务（updatedAt OCC）；列头显示交付项进度，行尾显示客户完成数。

**ItemModal（动作打勾）**：项目维度单组清单；客户维度按客户分组，每组独立打勾/备注/增删动作。打勾/备注即时 PATCH（任务 updatedAt 行级 OCC）。

assistant 全域只读（无新增/修改/删除/动作按钮；甘特/矩阵仅展示）。

---


## References

- 产品需求：`/Users/xiaowenz/Development/gb-crm/docs/core.md`
- 工程约束：`/Users/xiaowenz/Development/gb-crm/docs/dev.md`
- 设计语言：`/Users/xiaowenz/Development/gb-crm/docs/style.md`
- 视觉快照：`/Users/xiaowenz/Development/gb-crm/example/example_page.html.mhtml`（女商 · 运营管理端 `https://gb-dev.localhosts.vip/admin/wechat-users`）
- 飞书 Base：https://ghy685ffir.feishu.cn/wiki/QTd7wwFuCiRQwckp61xcbVGAnMg （`base_token=IWFEbuZcfalvQus6vkOcJXUjn2d`）
- 仓库：https://github.com/TheSecondCurve/gb-crm
- Fastify inject：https://fastify.dev/docs/latest/Guides/Testing/
- Drizzle SQLite：https://orm.drizzle.team/docs/get-started-sqlite
- TanStack Table：https://tanstack.com/table/latest
- OWASP Password Storage（argon2id）：https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html

---

## PR Plan

原则：每个 PR 可独立审查、CI 绿才能合入 `dev`；功能分支从 **已存在的** `dev` 拉出，合入后删除。测试与实现同一 PR。PR 7（客户+三张 join+patch kernel）与 PR 9（DataGrid 队列）允许偏大——这才是风险点，不要把精力花在把 PR 6 拆成 6a/6b。

### PR 0 — `docs: 对齐 core/dev/style 与视觉样例`

- **依赖**：无。从 `dev` 拉分支（先 `git checkout dev`，当前 HEAD 是 `main`）。
- **影响文件**：`docs/core.md`、`docs/dev.md`、`docs/style.md`、`example/example_page.html.mhtml`
- **说明**：替换 git 里 0 字节的 core/style；加入未跟踪的 dev.md 与 mhtml。

### PR 1 — `chore: npm workspaces monorepo 骨架与 CI`

- **依赖**：PR 0（可合并）
- **影响文件**：根 `package.json`、`package-lock.json`、`tsconfig.base.json`（无 bundler）、`apps/api/tsconfig.json`（NodeNext）、`apps/web/tsconfig.json`（bundler）、`packages/shared/package.json`（`exports` → `src/index.ts`）、`eslint.config.js`、coverage 配置、`.nvmrc`、`.gitignore`、`.env.example`、`README.md`（含 Xcode CLT / Python、`origin/dev` 已在）、`.github/workflows/ci.yml`
- **说明**：`lint` + `typecheck` + `test`。无业务代码。

### PR 2 — `feat(shared): Zod、全量 labels、acl.can`

- **依赖**：PR 1
- **影响文件**：`packages/shared/src/{enums,labels,acl,schemas/*}.ts` + vitest
- **说明**：Appendix A 全量枚举；camelCase list query 分资源 sort；`can()` 矩阵每格单测；patch schema「键可缺席」。评审对照 Appendix A，而不是把飞书设计推到以后。

### PR 3 — `feat(api): Drizzle schema、连接 PRAGMA、测试夹具`

- **依赖**：PR 2
- **影响文件**：`apps/api/src/db/**`、`drizzle/0000_init.sql`（**无** PRAGMA）、`test/helpers/tmp-db.ts`、空壳 `app.ts`、`env.ts`
- **说明**：四主表+join+`sessions.last_touched_at`。client.ts：PRAGMA + chmod 600。测试：CHECK、partial unique、username 软删后可复用。

### PR 4 — `feat(api): 签名 session、touch 节流、bootstrap`

- **依赖**：PR 3
- **影响文件**：`modules/auth/**`、`bootstrap-admin.ts`、`plugins/{cookie,session-auth,error-handler}.ts`
- **说明**：argon2id、签名 cookie、login 限流、`TRUST_PROXY`、GC、`/auth/*`。测试：无 systemRole 登录 401；有 live admin 且无 `ADMIN_PASSWORD` → listen；reset=true 无密码 → 拒启；连续两个 GET /me 不写两次 `sessions`（30min 内）；禁用踢 session。

### PR 5 — `feat(api): users CRUD + requireCan`

- **依赖**：PR 4
- **影响文件**：`modules/users/**`、`plugins/rbac.ts`
- **说明**：`requireCan` 只读 shared。PATCH kernel 在本资源上先落地（PATCH nickname 不碰 phone）。operator 只读；assistant 403。

### PR 6 — `feat(api): channels + products`

- **依赖**：PR 5
- **影响文件**：`modules/channels/**`、`modules/products/**`
- **说明**：保持一个 PR（不要 6a/6b）。`priceCents` 上线。助手 GET 渠道密钥为 null；PATCH 密钥 403；PATCH 非密钥 200。

### PR 7 — `feat(api): customers + 关系 + patch kernel 收口`

- **依赖**：PR 6
- **影响文件**：`modules/customers/**`、`lib/{patch-kernel,assemble}.ts`
- **说明**：社交账号 / 来源渠道子表 + 归属人单值（K39）、`wechatOpenid`。必测：partial PATCH、`ownerId null` vs `{}`、`socialAccounts []` vs `{}`、双 PATCH 同 `updatedAt` 第二条 409、软删 owner 后 GET `owner:null`（`owner_id` 保留）、**assistant POST 201（K69 放开）/ 带 ownerId 403**、**assistant PATCH ownerId 403**（K31 锁定策略，不是待改默认）、list 带 expansions。

### PR 8 — `feat(web): 视觉壳、router、登录`

- **依赖**：PR 4；可与 5–7 并行
- **影响文件**：`styles/*`（mhtml CSS 几乎原文，含 collapse/empty/disabled/sticky/badge）、`main.tsx`（BrowserRouter + QueryClientProvider）、`App.tsx` 路由、layout、LoginPage
- **说明**：品牌常量锁定 `女商 私域运营管理端`（K34），登录标题与侧栏共用。

### PR 9 — `feat(web): DataGrid 内核`

- **依赖**：PR 8
- **影响文件**：`components/DataGrid/**`（含 `rowPatchQueue.ts`）、Pagination（pageSize 25/50/100）、Testing Library
- **说明**：允许偏大。mock 数据。必测：双击才编辑、Tab 两格串行且无 409、unmount flush、Esc、409 整行替换。不接业务列。

### PR 10 — `feat(web): 客户 / 渠道 / 产品页`

- **依赖**：PR 7、PR 9
- **影响文件**：三页 + `columns/*.ts`（Appendix B）
- **说明**：按列规格接线。助手隐藏增删与归属人编辑器。

### PR 11 — `feat(web): 团队成员页与菜单权限`

- **依赖**：PR 5 + PR 8 + PR 9（**不**依赖 PR 10）
- **影响文件**：`UsersPage.tsx`、Sidebar 过滤、设密码 Modal
- **说明**：可与 PR 10 并行。

### PR 12 — ~~`feat(api): 飞书导入 + CSV 回退`~~（不做）

- **依赖**：—
- **影响文件**：—
- **说明**：v1 不做飞书 / CSV 导入。主数据在管理端维护。

### PR 13 — `test(e2e): Playwright 冒烟`

- **依赖**：PR 10 或 PR 11（有登录+至少一张可编辑表即可）。**不**依赖 PR 12。
- **影响文件**：`e2e/**`、CI job（允许 fail 不挡 merge，或单独 workflow）
- **说明**：种子库：bootstrap admin + 1 条客户（测试 helper 插入，不是飞书导入）。登录、搜、双击改昵称、刷新仍在、助手看不到 `/users`。

### PR 14 — `chore: SPA fallback、Dockerfile 与 compose`

- **依赖**：PR 8（有 dist 即可）；可与 10–13 并行
- **影响文件**：`plugins/static-spa.ts`、**`Dockerfile`**、**`docker-compose.yml`**、`.dockerignore`、README 生产（volume、Caddy、`COOKIE_SECURE`/`TRUST_PROXY`）、`HOST` warn
- **说明**：**Dockerfile 与 compose 为必做**（K32），不是 optional。非 `/api/*` 且非静态文件的 GET → `index.html`。sqlite **只** 在 volume。镜像不打包 `.sqlite` / `.env`。备份文档只写 `.backup`。不包含公网加固。

### PR 15 — `feat(api): Agent PAT + 托管 login.sh + skills/gb-crm`

- **依赖**：PR 4（login / session-auth）；资源写路径走已有 REST（PR 5–7）
- **影响文件**：`drizzle/0001_api_tokens.sql`、`modules/auth/{token-repo,token-service,login.sh,login-script}`、`plugins/session-auth.ts`、`skills/gb-crm/**`、`docs/{design,dev}.md`
- **说明**：K35。`POST /api/v1/auth/tokens` 用户名密码签发；Bearer 与 cookie 并行；`GET /agent/login.sh`；read 令牌拒写；禁用撤销 PAT。测试：明文不落库、Host 注入回退、`curl|sh` 非交互写入 `~/.gb-crm`（listen 须异步 spawn，避免堵事件循环）。**不开** SQL 查询接口。

**合并顺序**：0 → 1 → 2 → 3 → 4 → 5 → 6 → 7；4 之后并行 8 → 9；9+7 → 10；5+8+9 → 11；12 / 13 / 14 并行；15 在 4 与资源 REST 之后。不要在 PR 3 前写业务路由，不要在 PR 9 前堆业务页。
