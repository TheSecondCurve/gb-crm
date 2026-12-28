# AGENTS.md — gb-crm

闪光团队客户信息管理系统（品牌文案 **「女商 私域运营管理端」**）。内网单进程：Vite + React 管理端 + Fastify REST + SQLite。

本文件是给编码代理的**工作契约**：工程结构、命令、硬性约定。功能细节与全部编号决策（K1–K73）查 `docs/design.md` 的 Key Decisions 表——那是唯一真相源，本文件不复述。需求原文 `docs/core.md`，视觉 `docs/style.md`，Agent 签发与 Skill 用法 `docs/dev.md`，远程备份（Cloudflare R2）指南 `docs/remote-backup.md`。

## 工程结构

npm workspaces monorepo。Node **24**（`.nvmrc`）。包管理器是 **npm**，不要引入 pnpm / yarn。

```
gb-crm/
  apps/web/          @gb-crm/web    Vite + React 管理端（中文 UI）
  apps/api/          @gb-crm/api    Fastify + Drizzle + better-sqlite3
  packages/shared/   @gb-crm/shared Zod schema、枚举、labels、can() ACL、PAGE_REGISTRY
  skills/gb-crm/     Agent skill 源目录（软链 .agents/skills/gb-crm 为项目级 skill）
  e2e/               Playwright 冒烟（不进 npm test，不挡合并）
  docs/              core.md / design.md / dev.md / style.md / remote-backup.md
  Dockerfile + docker-compose.yml
```

`@gb-crm/shared` 的 `exports` 指向 `src/index.ts`（无构建产物）。API 用 `tsx` + **NodeNext**；web 用 Vite。根 `tsconfig.base.json` **不要**设 `moduleResolution: bundler`。v1 **不抽** `packages/ui`。视觉 token 在 `apps/web/src/styles/tokens.css`。

### API 分层（每个资源三层，禁止跨层）

`apps/api/src/modules/<resource>/`

| 层 | 文件 | 职责 |
| --- | --- | --- |
| routes | `routes.ts` | Zod 解析、`requireCan`、HTTP 映射。**不写 SQL** |
| service | `service.ts` | 业务规则、PATCH 内核、事务 |
| repo | `repo.ts` | SQL / Drizzle |
| assemble | `assemble.ts` | 行 → JSON（展开 live 关联，INNER 未删除） |

例外：`modules/agent/routes.ts` 单文件模块（K35 Agent SQL 端点），直接用 `db.$client` 原生 better-sqlite3，不走三层。

模块速览（行为细节 = design.md 对应 K 行）：

- `tags`（K45/K58）词表，分域 `domain=customer|material`，admin 写、其余只读；维护入口「业务设置」`/business-settings`
- `system`（K46/K50/K53/K57/K61）通用 `system_configs` 表按 `code` 行扩展，不建表：`llm`（LLM 配置，GET 掩码/PATCH，admin）、`pageAccess`（角色→页面权限，只在 can() 允许集内收缩）、`s3`/`materialsS3`/`workbenchS3`（备份/资料/工作台快照三套互相独立的对象存储，各自 `GET/PATCH + POST .../test`，secret 只回掩码、enabled=true 时四要素齐备否则 422）、`commissionDefault`（K56 分成默认方案）、`copywritingPrompts`（K60+ 文案工作台 generate/review/audit system prompt 覆盖值，GET 生效值缺省内置女商红线默认（prompts.ts 为最后真相）、PATCH null/空串恢复默认，admin）、`copywritingLlm`（K60++ 文案专用 LLM：完整时 copywriting 三端点优先走这里否则回退 code='llm'，GET 掩码 + dedicatedReady、PATCH 空串/缺席保留旧值与 null 清除 key、`POST /system/copywriting-llm/test` 可选 body 现值覆盖探测，admin）、`assetsLlm`（K63 素材识别 vision LLM：完整时素材图片 AI 识别优先走这里否则回退 code='llm'，端点形态与 copywritingLlm 完全同构，admin）
- `jobs`（K51/K52）后台任务 `background_jobs` + 定时调度 `job_schedules`；执行器 `runner.ts` 进程内**串行**消费 queued（`pumpOnce()` 测试 / `start()` 生产），调度器 CAS 推进到期 cron（`lib/cron.ts` 零依赖，按进程本地时区——生产容器 `TZ=Asia/Shanghai`）；任务类型 `registry.ts` 注册（未知 422、params 创建+执行双侧 Zod 校验、创建预检 LLM 就绪 422）
- `miniprogram-sync`（K64）小程序客户同步：拉模式调小程序后端 `/agent/sql`（read 档 PAT），按 `(updated_at,id)` 水印增量 upsert customers——openid 匹配 → phone 精确链接老客 → 新建（挂渠道/标签 + lead 记录锚定注册时间）；**只新建+只填空不覆盖人工值**，软删不复活；配置存 `system_configs code='miniprogramSync'`（无 UI，agent SQL 一次性写入），坏行跳过计入 `result.failures` 不中断整批
- `feishu-deal-sync`（K72）飞书成交同步：拉模式经飞书开放平台 bitable 全量拉「成交登记总表」，按 `last_modified_time` 水位 upsert deals——**source_ref 结构化 1:1（live 唯一索引）→ order_no 收养 → 新建**；客户定位梯子：手机号→昵称/姓名精确→子串（多候选挂起，落空自动建客户）；产品经 productMap 归一（`产品|平台` 复合键分流 365 连麦；未命中落 externalProductId 外部分销产品兜底，兜底也未配置仅新建挂起）；小助手昵称经 assistantUserMap（人名直配）/ assistantChannelMap（渠道→单一归属人）两路解析（渠道路并挂客户来源渠道）；飞书拥有金额/日期/订单号/备注，productId/ownerId 只填空，deliveryDate 只填空；退款联动（K74）：仅 `source_ref` 命中的 `paid` 成交对应飞书行金额改为 0 且备注含「已退款」时自动改 `stage=refunded` 并重算 K70 身份（普通 0 元不改 stage，其它情况 stage 不改）；删行退款联动（K75）：整表完整拉取成功、非空且未取消时，已同步 live `paid` 成交的 `source_ref` 不在源表全量 ID 中则自动标 `refunded`（保留原金额、备注追加专属标记 `已退款（多维表删行自动标记）` 并重算身份，`params.syncMissingRefunds=false` 可关）；源行重新出现且非退款形态时，仅自动恢复带该专属标记的单回 `paid`（人工退款不自动复原）；配置存 `system_configs code='feishuDealSync'`，`params.full=true` 全量重扫
- `materials`（K54/K57/K58/K63）交付资料 + 素材库：可空挂交付单（孤儿允许）+ 客户 M2M；文本类全文入 `content`、媒体类只存 url、file 走 materialsS3 multipart；FTS5 trigram 虚表（索引 title+description+content；≥3 字符 MATCH、<3 回退 LIKE；FTS 不入 Drizzle schema，repo 用 `db.$client`）；K63 素材库——`material_folders` 树（同级唯一/仅空可删/`folderPath` 逐级缺则自动建）、入库采集 sha256+图片宽高（零依赖 header 解析）+ `duplicateOfId` 软去重提示、vision LLM 异步识别（描述填空/标签并集/归档只匹配现有文件夹，`material-ai-enrich` 任务 + `POST /materials/:id/enrich` 重跑 + `material-file-meta-backfill` 存量回填）、列表过滤 folderId/folderPath/tagIds·tagNames AND/checksum/aiStatus
- `corpus`（K68）语料同步端点（外部大脑消费，拉模式变更流）：`GET /corpus/documents`（文本类 transcript/text；updatedSince 缺省全量仅 live、给定增量=live 更新行 + 墓碑 `{id,deleted:true,updatedAt}` 且**墓碑不受内容过滤影响**；默认 updated_at 升序排空、`meta.nextSince` 接力水位；`include=content` 时 pageSize 上限 25；过滤 q/tagIds·tagNames/deliveryKind 只作用 live）+ `GET /corpus/documents/:id` 单条（软删/非文本 404）+ `GET /corpus/head` 水位探针；授权=corpus 档 PAT（永不过期）或 materials 读权限身份，repo 复用 materials 的 searchWhere/liveDeliveryOfKind、装配复用 assembleMaterialDetails 投影；无限流
- `customer-records`（K55）客户维护记录嵌套路由，纯时间线，**不新增 customers.status 列**；新建 follow_up/lead 顺带 bump `customers.last_followed_at`
- `deal-commissions` + `payout-batches`（K56 v2/K59）成交分成三级模型（税后基数→总比例→内部分配）+ payout + 结算批次；每人每期金额**不物化**，shared `splitPayoutAmount` 推导
- `copywriting`（K60）文案工作台：`copy_templates` 模板词表（六维度，live 唯一 `(dimension,name)`，admin/operator 写、assistant 只读；`0031_copy_templates_seed.sql` 种 21 条六维度模板——数字不写死/没把握标「待核」，表空才插不覆盖 UI 维护）+ `copy_items` 已存文案（title 必填、LLM 生成预填）；generate（→`{title,content}`）/ review（逆向检查：第二轮 LLM 审修，修订稿为产出）/ audit 三个 LLM 端点只收最终文本快照、不解析模板 id；system prompt 统一走 `system_configs` code='copywritingPrompts'（内置默认 prompts.ts 不可修改，请求 `systemPrompt`/`reviewPrompt` 可单次覆盖）；LLM 选取 = `copywritingLlm` 完整优先、否则回退 code='llm'，都未配置 422
- `workbench`（K61）工作台快照分发（gb-content → 成员机，授权复用 K35 PAT）：发布仅 admin——multipart `git archive` tar.gz → 零依赖手写 tar 读取器 `tar.ts`（ustar/pax、拒链接与 zip-slip/控制字符、条目/总量/路径三重上限）→ 文件按内容寻址存 workbenchS3 桶 `{prefix}workbench/objects/<sha256>`（先 ListObjects 去重只 PUT 新对象）→ `workbench_versions` 不可变版本行（manifest_json，滚动留 10 份硬删 + 孤儿对象尽力 GC）；读取任意已认证身份（read PAT 即可）：`GET /workbench/versions(/latest/:id)`、`manifest.tsv`（脚本友好 TSV）、`objects/:sha`（CRM 代理 S3 回包，ETag=sha256）；安装器 `GET /agent/workbench/install.sh` + `/agent/workbench/install.ps1`（Windows PowerShell 版，纯 ASCII 模板，同 skill 安装器双脚本模式）公开下发（凭证复用 `~/.gb-crm/credentials.json`，装到 `~/闪光团队工作台`）；客户端 sync/publish 脚本在 gb-content 仓库；前端系统设置 tab「工作台分发」（admin）
- `identities`（K70）客户内部身份（会籍），与画像 `tags` 隔离：`identity_types`（稳定 `code` 创建后不可改 + 族群 `group_code`，预置私董 `sidong` 四档 sd_mini/sd_member/sd_founder/sd_advisor，admin 可自由新增）/ `identity_rules`（产品或交付类型 → 身份，`include_gift` 默认 1，`fixed`/`delivery`/`rolling`/`permanent` 四种有效期）/ `customer_identities`（按 `(customer_id, identity_type_id)` 物化，`auto` 规则同步 / `manual` 人工授予不被重算冲掉）+ 实时视图 `v_customer_identities`（`status` active|expired 按 EndsAt 推导）；`deals` / `deliveries` 的 service 写路径在事务内调 `sync.ts` 的 `recomputeCustomerIdentities` 重算受影响客户，`POST /identities/recompute` 全量重算；在期/历史口径：族群 `active` = 组内至少一档在期、`expired` = 有记录但当前无任何在期同组身份（待续费召回）；**身份筛选 SQL 只有一份** `repo.ts` 的 `buildCustomerIdentityFilterSql`，customers 列表/导出、洞察透视、权益列表全部复用
- `entitlements`（K71/K73）客户权益台账（已购未交付按**次数**计量）：`customer_entitlements`（软删；`status` active|exhausted|expired|voided 实时推导 voided > expired > exhausted > active，**不落列**）/ `entitlement_redemptions`（核销流水，撤销只打 `revoked_at` 不删行）/ `entitlement_events`（录入/调整/核销/撤销/作废/删除全量留痕，只追加）+ 视图 `v_customer_entitlements`；仅 `active` 可核销且 `quantity ≤ remaining`（否则 409），`deliveryId` 须包含该客户（422）；核销/撤销/作废/删除后 `reconcileDealDeliveryDate` 协调关联成交 `delivery_date`（成交为 NULL 或仍等于本权益的自动回填快照才写/清，人工值永不碰）；`GET/POST /entitlements/convert` 把历史 `stage IN (paid,gift) AND delivery_date IS NULL` 成交幂等转入（无自动发券规则——由 Skill 提示词约束录入成交时 `grant`）；**SQL 端点对三张权益表只读**（写 403，`agent/routes.ts` 绊线在 prepare 之前判，绕过留痕一律拒绝）；`expiresAt` 含当天——写入方存当天最后一毫秒（Web `dateToEpochMsEndOfDay` / skill `expires=YYYY-MM-DD` 自动换算）；K73 默认客户×权益矩阵：`GET /entitlements/matrix` 客户分页 + 全局 title 列，同名成员只汇总 active 剩余，`PATCH /entitlements/matrix/:customerId` 用整客户聚合 version 在单事务分摊调整（调整额度≠核销；完全未使用成员减到 0 时软删留痕），200/409 均回完整矩阵行

公共能力：

- `src/lib/` — `patch-kernel.ts`（PATCH 标量内核：键存在才 SET）、`pagination.ts`、`fuzzy.ts`、`audit.ts`、`excel-date.ts`、`llm.ts`、`s3.ts`（SigV4 零依赖，`llmFetch`/`s3Fetch` 可注入 mock）
- `src/plugins/` — cookie、session-auth、rbac、error-handler、static-spa
- `src/db/` — client（PRAGMA）、schema、migrate、bootstrap-admin。`drizzle/*.sql` 是 migration 真相，`schema.ts` 镜像 SQL

测试用 `buildApp()` + `app.inject()`，不 listen。生产入口 `src/index.ts`：parseEnv → 建库 → migrate → bootstrap → listen。

### Web

- 路由：`/login` `/my/customers` `/my/deals` `/customers` `/customers/:id`（总览）`/channels` `/products` `/deals` `/deals/commissions` `/deals/payout-batches(/:id)` `/deliveries` `/deliveries/:id`（含 `/circle` `/gantt` `/matrix`）`/delivery-types` `/materials` `/materials/:id/edit`（文本类全文）`/library`（K63 素材库：文件夹树 + 相册 + 多文件上传 + 批量归档/打标签 + AI 识别状态与重跑）`/copywriting`（文案工作台：生成与审计（六维度纵向整行平铺 + 自动逆向检查开关 + 结果区标题/正文可编辑行内保存）/已保存文案/模板管理/提示词配置 admin——三类 system prompt 覆盖值 + 文案专用 LLM（测试连接 + 保存，留空回退系统 LLM））`/users` `/settings`（tab：LLM/角色权限/远程备份/资料存储/工作台分发/后台任务/定时任务）`/tokens`（授权管理，admin）`/business-settings`（默认页；K70 起含内部身份与归属规则维护）`/entitlements`（K71/K73 客户权益：默认 Excel 式客户×权益矩阵 + 权益台账 + 操作记录三 tab，矩阵格子维护 active 剩余次数、动态权益列、客户搜索分页；统计卡 / 筛选 / 新增 / 核销 / 调整 / 作废 / 删除 / 存量成交转入；客户总览页权益卡、交付详情页「顺手核销」卡）
- 页面权限唯一由 `packages/shared/src/pages.ts` 的 `PAGE_REGISTRY` + `/auth/me.pages` 驱动（安全层 can() ∩ 配置允许集）；`PageGuard` 把无权路由重定向到该角色第一张可看菜单页；详情页跟随父页面。**改菜单/新增页只改注册表**，不要在 Sidebar/App 手写显隐；面包屑由 `layout/breadcrumb.ts` 沿注册表推导
- 表格 `components/DataGrid/`（双击编辑 + 行内 PATCH 队列）；列表容器 `.data-grid-scroll` 竖滚 + 表头吸顶；`selectable` + 受控 `selectedIds` 行多选批量操作；分页含「跳转到第几页」；`/` 聚焦搜索，`Cmd/Ctrl+K` 客户快速搜索（`CommandPalette`）；侧栏分组可折叠（localStorage）
- 图标统一 `@phosphor-icons/react`，**禁止字符 glyph 当控件图标**；小图标 `weight="bold"` + `aria-hidden`
- 列定义 `src/columns/`；列表页 `src/pages/` + `useResourceList.ts`
- 选人控件 `EntityPicker`：选项 loader 在 `columns/relation.ts`。资料表单的客户选择按 `can()` 取数——有 `customers.list` 走列表 loader，否则走点查 `customerLookupOptionsLoader` 且 `minSearchLength=2`；交付单选择只对有 `deliveries.list` 的角色显示。「新建客户 / 编辑客户」开嵌套 `RecordFormModal`——`Modal` 用模块级弹窗栈保证 Esc 只关最上层，新增嵌套弹窗不要另写 Esc 监听。
- 开发 Vite `:5173`，`server.proxy."/api"` → `:3001`；生产 Fastify 托管 `apps/web/dist`，非 `/api/*` 且非静态文件的 GET → `index.html`

## 常用命令

```bash
cp .env.example .env          # 填 SESSION_SECRET（≥32）与首次 ADMIN_*
npm install
npm run db:migrate
npm run dev                   # api :3001 + web :5173

npm run lint
npm run typecheck
npm test                      # 全部 workspace vitest；api 带 v8 覆盖率门禁
npm run e2e                   # 先 build web，再生产模式 api + Playwright（不挡合并）
```

macOS 编译 `better-sqlite3` 需要 Xcode CLT 与 Python 3。原生模块 install 脚本已在根 `package.json` 的 `allowScripts` 放行（argon2 / esbuild / better-sqlite3）。

Workspace 依赖写法：`"@gb-crm/shared": "*"`（npm 不支持 `workspace:*`）。`dev` 用 `concurrently` 并行起 api 与 web。

## 开发标准

### Git

- `origin/dev` 与 `origin/main` **已存在**，禁止再创建 `dev`。
- 功能分支一律从 `dev` 拉：`feat/<topic>` 或 `fix/<topic>`。
- PR **base = `dev`**，CI 绿才合入；合入后删除远程功能分支。
- 禁止从 `main` 拉功能分支；禁止直推 `main` / `dev`。
- 发布：`dev` 稳定后 PR `dev` → `main`，建议 merge commit。

### TDD 与测试

- **先写失败测试再写实现**，实现与测试同一 PR。
- API：Vitest + 临时 sqlite + `inject()`。覆盖率门禁覆盖 `apps/api/src/{modules,plugins,lib,db}/**`（不含 `schema.ts`）合计 **≥ 80%**（statements/branches/functions/lines）。
- 必须覆盖：无 `systemRole` 登录 401；reset flag 无密码拒启；有 live admin 时无 `ADMIN_PASSWORD` 仍可启动；`can()` 矩阵相关 403；实习生（K69）对客户列表 / 导出 / SQL 端点 / 语料接口 403、点查无 `q` 422。
- 迁移是手写 SQL 且在事务里跑（`foreign_keys=ON`）：**改 `users` 这类被多表外键引用的表的 CHECK，用列级替换**（暂存 → `DROP COLUMN` → 带新 CHECK 的 `ADD COLUMN` → 回填），不要用 0035 的「重建表」写法——`DROP TABLE` 会先隐式 DELETE，把子表的 `ON DELETE SET NULL` 列清空（K69 ⑥ 有实测）。
- Web：Testing Library。DataGrid 必须覆盖 Tab 两格无 409、unmount flush、pageSize 切换。
- Playwright 在 `e2e/`，**不进** `npm test`，CI `continue-on-error`，不挡合并。
- `can()` 每一格有单测（`packages/shared/test/acl.test.ts`）。枚举 labels 必须与 Zod enum 双向对齐，禁止节选。

### API 约定

- 前缀 `/api/v1`。成功列表：`{ data, meta: { page, pageSize, total } }`。单资源：`{ data }`。
- 错误：`{ error: { code, message, details? } }`，`message` 中文可直接 Toast。校验失败 422 `VALIDATION`。409 `CONFLICT` 时带当前完整行。
- JSON **一律 camelCase**（含 `sort=updatedAt`）。禁止 snake_case query 混 camelCase body。
- 时间戳：**epoch 毫秒 UTC**。Cookie `maxAge` 例外（秒）。
- 金额：`priceCents` 整数贯穿 DB 与 JSON；UI 展示元。禁止 `yuan * 100` 不 round 就写入。
- PATCH 内核：JSON **键存在** → SET（`null` 清空可空列）；**键缺席** → 不动。关系数组同理：缺席不动，`[]` 清空（`socialAccounts`、`sourceChannelIds`、`tagIds` 同规则）。客户归属人 `ownerId` 单值（K39）：缺席不动、`null` 清空；社交账号 `socialAccounts` 值数组 `{ platform, account }`（K41）。行级 OCC 用 `updatedAt`；客户端每行一条队列、串行、每次带上一次 200 的 `updatedAt`。
- 删除 = 软删 `deleted_at`。v1 **无**回收站、**无**硬删。软删时 **不剥** join 行。GET 展开只 INNER **未删除** 的用户/渠道。
- SQLite PRAGMA（WAL / busy_timeout=5000 / foreign_keys=ON）只在 `db/client.ts` 每条连接上执行，**不写进 migration**。库文件创建后 `chmod 600`。备份只用 `.backup`，禁止 `cp` 热库。
- handler 是同步 SQLite，会堵住事件循环。v1 不上 worker pool / Redis / Postgres。

### 认证与权限

- 服务端 session + 签名 httpOnly cookie（HMAC = `SESSION_SECRET`）。不做 JWT、不做飞书登录。密码 argon2id；登录要求 `system_role ∈ {admin, operator, assistant, intern}`。
- Session idle 1 年滑动 + 10 年绝对上限（cookie Max-Age 与 idle 对齐，浏览器保留 ≥1 年）；最多每 30 分钟 touch 一次（或距上次 touch 超 1h 的回访）。禁用账户立即删 session **并撤销 PAT**。
- **Agent PAT（K35）与 cookie 并行**：`Authorization: Bearer`，有 Bearer 不回落 cookie。数据访问走单一自由 SQL 端点 `POST /api/v1/agent/sql`（仅 Bearer，cookie 403）：better-sqlite3 `stmt.readonly` 判读写——只读语句任意 scope/角色放行（含渠道密钥列；**实习生除外，见下**）；写语句必须 write scope + admin/operator；DDL（CREATE/ALTER/DROP）对任何令牌一律 403；单语句；读上限 1000 行截断。**权益三表对任何令牌只读**（K71：写 `customer_entitlements` / `entitlement_redemptions` / `entitlement_events` 一律 403——留痕只在 REST 路径完整；绊线在 prepare **之前**判，含注释/大小写/引号变体）。
- **PAT 治理**（`/tokens` 授权管理，admin）：`GET /api/v1/auth/tokens/admin`（分页 + `status=active|revoked|expired`/`scope`/`userId` 过滤）+ `DELETE /api/v1/auth/tokens/admin/:id`（吊销任意），ACL `auth.list`/`auth.revoke` 仅 admin；吊销置 `revoked_at`+`revoked_by`，行不删、历史可查。
- **corpus 档 PAT（K68，外部大脑语料同步专用）**：`scope=corpus` 签发即**永不过期**（`expires_at NULL`，前缀 `gbcrm_co_`，治理靠吊销 + `last_used_at` 审计）；session-auth 白名单钉死其只能 GET/HEAD `/api/v1/corpus/**` 与撤销自己的 `DELETE /auth/tokens/:id`，其余一律 403。
- **实习生角色（K69，第四档 `system_role=intern`）**：语料/素材入库角色——对客户「按点操作」而不是「按条件取集合」。① 客户只给 `lookup`（`GET /api/v1/customers/lookup`：`q` 必填且 ≥2 字、`pageSize` ≤10、只回脱敏投影 `{id,nickname,customerType,city,phoneMasked,wechatMasked}`，复用列表模糊 WHERE）/ `read` / `create` / `update`，**不给 `list`**（客户列表与全部 xlsx 导出随 403）、不给 `delete` / `updateOwners`；素材与维护记录可增改不可删；其余资源缺席。② 两处整体拒绝不走矩阵：`POST /agent/sql` 对 intern 读写一律 403（在 parse / prepare **之前**、按请求时角色判——运营被降级后旧令牌立即失效）；`/corpus/**` 对 intern 一律 403 且**先于 corpus 令牌放行**（corpus 档能经 `POST /auth/tokens` 自助签发）。③ 读接口限速 `plugins/read-throttle.ts`（只管 intern 的 GET/HEAD，按 userId 固定窗口，挂在 session-auth 之后）：客户点查 120/分·1000/时、客户详情 30/分·300/时、其它 300/分·3000/时，`/materials/:id/file` 缩略图不计；超限 429 + warn 日志。是绊线不是墙。④ `POST /customers` 与 PATCH 同规则：body 含 `ownerId` 键需 `updateOwners`（assistant / intern 403）。⑤ 实习生照常安装 skill、签发 **write** 令牌；写操作全落在受 `can()` 约束的 REST 上，不需要新令牌档。⑥ 可配置页面权限的角色取 shared 的 `PAGE_ACCESS_ROLES`，不要在 service / repo / RolesTab 里手写角色清单。
- **Skill 下发改装（渠道 A，内网免 GitHub）**：一条命令 `curl -fsSL http://<host>/agent/skill/gb-crm/install.sh | sh`（Windows 用 `install.ps1`），装到项目级 `./.agents/skills`（否则 `~/.agents/skills`）+ codex/claude 全局技能目录，再引导 `login.sh`/`login.ps1` 授权（`~/.gb-crm/credentials.json`）；**更新 = 重跑同一条命令**（现取安装器覆盖 `SKILL.md`/`gb-crm.py`）。版本号单一真相源 = `skills/gb-crm/SKILL.md` front-matter `version`；技能源 = 仓库 `skills/gb-crm`（生产容器已 `COPY skills ./skills`）；`GB_CRM_FORCE_LOGIN=1` 强制重签、`GB_CRM_SKIP_LOGIN=1` 只装文件。Skill 不含密钥。
- **扮演用户（K49）**：admin 可把当前 cookie session 切到任一可加载用户（测「我的运营」）。单层不可嵌套，`sessions.impersonated_by` 记录原身份；`/api/v1/auth/impersonate/{targets,:id,stop}` 仅 cookie（Bearer 403），start 需 `auth.impersonate`，stop 只要求会话处于扮演中；禁止扮演自己，目标须未软删/enabled/有角色；`/auth/me` 带 `impersonatedBy`；Web 用户菜单「切换身份」，扮演中显徽标 + 「退出扮演」。
- 登录限流 10 次/分钟/IP；仅 `TRUST_PROXY=true` 时才信 `X-Forwarded-For`。
- 权限唯一来源：`packages/shared` 的 `can(role, resource, action)`。缺席 = deny。`role===null` → false。路由用 `requireCan`，不要在 service 再抄一套角色判断。
- **无行级 ACL**（没有「只看我的客户」的权限收紧；「我的运营」只是 ownerId 固定过滤的列表页，不限制数据可见性）。
- Bootstrap：零 live admin 时要 `ADMIN_USERNAME` + `ADMIN_PASSWORD`。已有 live admin 可省略密码。`ADMIN_BOOTSTRAP_RESET_PASSWORD=true` 且无密码 → **拒绝启动**。

角色能力摘要：

| | admin | operator | assistant | intern（K69） |
| --- | --- | --- | --- | --- |
| users 写 / 设角色 / 设他人密码 | ✓ | list/read only | ✗ | ✗ |
| channels 全套含密钥字段 | ✓ | ✓ | 可改普通字段；密钥 GET 为 null，不可 PATCH | ✗ |
| products | ✓ | ✓ | list/read only | ✗ |
| customers.create / updateOwners（ownerId 键，K39 单值） | ✓ | ✓ | create ✓（K69）/ updateOwners ✗（仍可 PATCH 其它标量） | create ✓ / updateOwners ✗ |
| customers.list（列表 + xlsx 导出）/ delete | ✓ | ✓ | list ✓ / delete ✗ | **list ✗**（只有点查 `lookup`）/ delete ✗ |
| deals（K42） | ✓ | ✓ | list/read only | ✗ |
| deliveries（K44） | ✓ | ✓ | list/read only | ✗ |
| tags 词表（写=增删改词表） | ✓ | list/read only | list/read only | list/read only |
| materials（K54） | ✓ | ✓ | list/read only | list/read/create/update（**不可删**） |
| customerRecords（K55） | ✓ | ✓ | list/read only | list/read/create/update（不可删） |
| dealCommissions（K56，配置=update；payout 同） | ✓ | ✓ | list/read only | ✗ |
| copywriting（K60，含模板维护与生成/审计） | ✓ | ✓ | list/read only | ✗ |
| identities（K70；手工授予走 `customers.updateIdentities`） | ✓（含定义/规则维护、recompute） | list/read；手工授予 ✓ | list/read；手工授予 ✗ | list/read |
| entitlements（K71；核销/撤销/作废=update，存量转化=create） | ✓ | ✓ | list/read only | ✗ |
| system 配置（K46） | ✓ | ✗ | ✗ | ✗ |
| jobs 后台任务（创建/查看/取消自己的） | ✓（+cancelAny 可取消他人） | ✓ | ✓ | ✗ |
| Agent SQL 端点 / 语料同步接口 | ✓ | ✓ | 可用（SQL 读全量、写需 write） | **一律 403** |

渠道密钥字段：`accountId` / `registerPhone` / `registrant` / `realNamePerson` / `loginDevice`。

成员字段拆分，不要合并：`job_title`（岗位展示）× `system_role`（登录权限）× `employment_status`（在职）× `account_status`（闸门）。无登录成员仍进 `users`。离职不自动改闸门。

### UI / 视觉

- 主底永远冷灰 `#F1F1EF`，禁整页铺玄黑。冷漆红 `#CE1432` 只点睛（面积 ≤5%）。玄黑底上的字用奶白 `#EDEAE3`，别用纯白。
- 表格：**双击**进入编辑（单击只选中）；文本 debounce 300ms；Tab/Enter **先 flush 再导航**。不是完整 spreadsheet，不要上 AG Grid Enterprise。
- 列表页：`q` + pageSize 25/50/100 + 至多一个类型/状态下拉。API 上的 `ownerId`/`channelId` 过滤可以有，**UI 不做**（例外：「我的运营」固定 ownerId=当前用户不加下拉；客户页一个标签下拉——`useResourceList` 的 `secondaryFilterKey`，仅客户页用；成交页 `/deals` 与 `/my/deals` 用多维筛选条 `DealFilterBar`；客户页 / 我的客户页顶部 `IdentityFilterBar`（K70 内部身份族 + 在期/历史）；权益页 `/entitlements` 多维筛选（K71：状态 + 身份族 + 客户 + 30 天内到期））。

### 环境变量

见 `.env.example`。必填：`SESSION_SECRET` ≥ 32。零 live admin 时还要 `ADMIN_*`。`.env` / `.env.production` / `*.sqlite*` / `data/` 永不提交。

本地 API `dev` 脚本会 `--env-file=../../.env`。生产由 compose `env_file` 注入，不要把 `.env` 打进镜像。

可选空字符串不要写进 `.env`（`FOO=` 会变成 `""`，Zod `optional` + `min(1)` 会炸）。需要时再填。

## 主要功能（v1）

四张主数据（users/channels/products/customers）的权限化 CRUD + 成交 + 交付 + 资料/分成/文案等扩展模块，Excel 式就地编辑。各模块完整行为见 design.md 对应 K 行，此处只列入口与跨模块硬规则。活动交付记录 / 内容资产 / 调休流水是 Phase 2，不要在 v1 加。

1. **登录与会话**：bootstrap 管理员；改自己密码；admin 给他人设密码。
2. **团队成员 `/users`**：账户/昵称/真实姓名/电话/微信/岗位/系统角色/雇佣/账户状态。仅 admin 可写。
3. **渠道资产 `/channels`**：内容/对客渠道账号，负责人 M2M；assistant 看不到登录资产。
4. **产品目录 `/products`**：类型/状态/是否套餐/价格（分）。
5. **客户信息 `/customers`**（K39/K41）：分页/模糊搜索（`q` 子串沾边匹配：昵称 / 真实姓名 / 手机 / 微信 / 城市 / 来历 / 备注 + 行业 / 职位 / **标签词**，多词 AND；行业是自由文本，**不做标准化**——「教育类的私董」靠 `q=教育`，近义词由 agent 多跑几次）/来源渠道/归属人单值/社交账号独立表（列表与导出不展示）；导出 `GET /customers/export.xlsx` 复用列表 WHERE、不分页。**所有 xlsx 导出日期单元格必须走 `lib/excel-date.ts` 的 `excelDate`/`excelDayText`**（伪 UTC Date 对齐 Asia/Shanghai 墙钟），禁止 `new Date(ts)` 直进单元格。
6. **成交记录 `/deals`**（K42）：客户 FK 必填、负责人可空、`deal_date` 新建必填、`delivery_date` 可空（K71 起由关联权益的核销自动回填，**不要手改它表达已交付**，改核销权益）；assistant 只读。列表筛选 `DealFilterBar` 参数：`customerId`/`ownerId`/`customerOwnerId`/`startDate`+`endDate`/`deliveryStartDate`+`deliveryEndDate`/`deliveryStatus=empty|notEmpty`——命名与成交分成列表 flat 参数一致。
7. **客户画像**（K45–K51）：标签词表 + 客户 M2M + AI 单条/批量打标（批量走后台任务）+ 总览页 `/customers/:id`（`GET /customers/:id/overview`）；AI 推断 `industry` 总是覆盖写回。
8. **交付管理**（K44）：交付单/交付类型/交付项（项目维度 + 客户维度打勾）；圈子类（kind=circle）有专项工作台 `/deliveries/:id/circle`（+ 甘特/矩阵页）。
9. **我的运营**：`/my/customers`（ownerId=我）`/my/deals`（负责人=我）；复用列表页固定过滤，不提供「新增」。
10. 每张业务表有 `created_at` / `updated_at` / `created_by` / `updated_by`。
11. **Agent 令牌**：见「认证与权限」。
12. **资料专区 `/materials`**（K54/K57/K58）：咨询场次资料库，FTS5 搜索，文本类全文编辑页 `/materials/:id/edit`；assistant 只读；历史补录走 Agent SQL 端点，不做导入功能。
15. **素材库 `/library`**（K63）：kind=file 的图片/文件素材——文件夹树 + 标签归档、多文件上传（sha256/宽高自动采集、软去重提示）、AI 识别（描述/标签/归档，失败可重跑）、双端检索下载（agent 走 skill 0.16.0 upload/download 与过滤参数）。
13. **客户维护记录**（K55）：总览页时间线区块；状态变化用 `status_change` 记录 + content 表达，**不加 customers.status 列**。
14. **文案工作台 `/copywriting`**（K60）：六维度提示词 + LLM 生成/审计 + 保存备查。
16. **客户内部身份（会籍）**（K70）：私董等体系内身份按 `identity_types` / `identity_rules` / `customer_identities` 物化，由成交（`paid`+`gift`）与交付单自动同步、可人工授予，区分在期/历史；客户列表/导出/洞察/权益均可按身份族筛选；agent 走 skill `identities` / `members` 子命令或视图 `v_customer_identities`，**禁止用产品名 LIKE 猜口径**。
17. **客户权益 `/entitlements`**（K71/K73）：已购未交付服务按次数记为权益——录入（含成交 `dealId`）/ 核销（可挂交付单、自动回填成交 `delivery_date`）/ 撤销核销 / 调整 / 作废 / 软删，全部操作留痕可查；一次性「存量成交转入」把历史未交付成交转进来；默认「客户 × 权益矩阵」把同名权益聚合成一个剩余次数格并支持 Excel 式修改，原台账保留批次与核销操作；**`deals.delivery_date IS NULL` 不再是未交付的真相源**，权益台账才是；agent 走 skill `entitlements` / `grant` / `redeem` / `revoke`，SQL 端点对权益表只读。

飞书字段已全部移除（四张主表均无任何 `feishu_*` 列）。**v1 不做飞书 / CSV 导入**，不要加回 `import-feishu` 或 `FEISHU_*` 环境变量；唯一例外是 K72 单向拉取型同步（CRM 只读飞书，不回写）。主数据在管理端维护。

## 明确不要做

- 飞书双向同步、飞书 OAuth、飞书机器人、飞书/CSV 导入脚本（唯一例外：K72 单向拉取，CRM 只读飞书、不回写）
- JWT、GraphQL、微服务、Kafka、Redis、对象存储、Postgres（Agent SQL 端点是 K35 已拍板的唯一例外，规则见上）
- 微信小程序 / 支付（只留 `wechat_openid` 列）
- 移动 App、i18n、暗色主题
- 行级「只看我的客户」
- 硬删除、回收站
- 公网暴露与公网级威胁加固（内网 Docker + 可选 Caddy HTTPS）
- 与女商运营管理端同仓同应用
- 磁盘 at-rest 加密（依赖 OS / 文件权限 600）

## 生产

内网 Docker 单进程（K32）。SQLite **只在 named volume**，不进镜像。推荐前面放 Caddy：`COOKIE_SECURE=true` + `TRUST_PROXY=true`。`HOST` 非 loopback 且未 Secure 时进程 **只 warn 不拒启**。容器非 root（`node`）。备份唯一配方：`sqlite3 "$DATABASE_PATH" ".backup …"`。
