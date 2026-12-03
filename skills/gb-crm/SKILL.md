---
name: gb-crm
version: 0.20.2
description: >
  女商 私域运营管理端（gb-crm）本机 HTTP 客户端。用 ~/.gb-crm/credentials.json 的 PAT
  通过单一 SQL 端点或 REST 查询/维护客户、内部身份（私董/小私董/女商私董/创始私董/年度幕僚，在期与历史）、
  客户权益（已购未交付的次数型权益：查待核销 / 登记 / 核销 / 撤销，见「客户权益」节）、
  渠道、产品、团队成员、成交记录、交付管理与资料。
  当用户提到 CRM 查找（查客户/名单/私董名单/在期私董/历史私董/某行业或某类型的私董（如「教育类型的私董有哪些」，走 members + q 沾边匹配）/资料/语料/待核销权益）、CRM 更新（增改删客户/渠道/产品/成交/交付/
  资料/维护记录）、客户跟进、新增客户维护（给客户记一条维护记录/状态变化/线索/备注）、
  客户咨询了什么产品/对什么感兴趣（要落成客户线索记录）、录入成交（要同步登记权益）、核销权益、
  复杂资料整理入库（把一坨资料/
  录音稿/聊天记录/咨询记录拆解成客户+跟进+交付+资料，见「复杂资料整理入库」节）、
  客户洞察（温度/全景/信号/需求/撮合，走 insights 端点）、素材库（上传/搜索/下载图片等
  文件素材，文件夹+标签归档，AI 自动识别描述与标签，见「素材库」节）这类对系统的增删改查操作，
  或提到 CRM、客户名单、私董、小私董、女商私董、创始私董、年度幕僚、内部身份、权益、待核销、未交付、核销、渠道资产、产品目录、团队成员、成交、交付、资料、语料、素材库、找图、gb-crm、
  女商私域运营管理端，或要查/改客户时使用。
  Use when the user runs /gb-crm.
metadata:
  short-description: 用本机 PAT 对 gb-crm 跑 SQL
  compatibility: Requires python3
---

# gb-crm

品牌文案 **「女商 私域运营管理端」**。

`SKILL_DIR` = 本文件所在目录。所有 HTTP **只**走脚本，不要自己拼 `Authorization`，不要 Read `~/.gb-crm/credentials.json`，不要把 token / 密码写进对话或命令行。

## 安装 / 更新（内网，免 GitHub）

若本 skill 尚未安装或需更新，让用户**自己**在终端跑一条命令（安装器会把 skill 文件装到当前 AGENT、codex 全局 `~/.codex/skills`、claude 全局 `~/.claude/skills` 三处，并在本机授权；密码只在终端输入、不经 AGENT）：

macOS / Linux：

```bash
curl -fsSL http://<crm-host>/agent/skill/gb-crm/install.sh | sh
```

Windows（PowerShell；已装 python 则 `python3` 换成 `python` 或 `py`）：

```powershell
powershell -ExecutionPolicy Bypass -Command "irm http://<crm-host>/agent/skill/gb-crm/install.ps1 | iex"
```

装完即可用：当前 AGENT 调用本 skill；codex / claude 也能在同一台机器的各自全局 SKILL 目录里发现并加载它。

**更新 = 重跑同一条命令**。安装器每次都会从服务器拉取最新文件覆盖 `SKILL.md`/`gb-crm.py`（`install.sh`/`install.ps1` 本身也是每次现取，改动自动生效）。若本机已有 `~/.gb-crm/credentials.json`，默认**跳过重复授权**、只更新文件；需要重新签发时再设 `GB_CRM_FORCE_LOGIN=1`，或只装文件不授权用 `GB_CRM_SKIP_LOGIN=1`（之后自行跑 `/agent/login.sh` 或 `/agent/login.ps1`）。

## 用法（主路径：一条 SQL）

```bash
python3 "$SKILL_DIR/scripts/gb-crm.py" sql "SELECT id, nickname FROM customers WHERE deleted_at IS NULL LIMIT 20"
python3 "$SKILL_DIR/scripts/gb-crm.py" me    # 我是谁：id / username / nickname / systemRole
```

**上传文件资料**（`kind=file`，POST /api/v1/materials/upload，multipart；一次请求同时建行 + 挂交付 + 挂客户 + 挂标签）：

```bash
python3 "$SKILL_DIR/scripts/gb-crm.py" upload ./录音稿.pdf title="3月下午茶整场" deliveryId=12 customerIds='[3,5]' newTagNames='["下午茶"]'
```

文件**必须小于 32MB**（超限请先压缩/拆分）；`title` 必填，`deliveryId`/`folderId` 是数字、`customerIds`/`tagIds`/`newTagNames` 是 JSON 数组字符串；可选 `description=`（文字描述，可被全文搜索）、`folderPath="客户A/下午茶"`（逐级缺则自动建文件夹，优先于 folderId）、`aiEnrich=false`（agent 已自带描述/标签时关掉服务端 AI 识别）；需要 **write scope**（admin / operator / 实习生可写，assistant 对资料只读）。`deliveryId`/`customerIds` 只在资料明确属于某场次/交付时才带（按「资料」一节的规则匹配/新建交付单，主要服务「复杂资料整理入库」场景；**实习生不要带 `deliveryId`**，见「实习生令牌」）；**用户说管理素材/传素材库/归档图片 → 不匹配、不新建、不追问交付单**，按「素材库」节上传。图片入库自动采集像素宽高与 sha256；响应带 `duplicateOfId`（与既有素材同内容的 id，软提示不拦截）。

Windows 上若命令 `python3` 不存在，用 `python` 或 `py`（如 `py "$SKILL_DIR/scripts/gb-crm.py" me`）。脚本本身无第三方依赖，跨平台。

脚本把 SQL 拼成 `POST /api/v1/agent/sql` 的 `{ "sql": "..." }`。

- **读**（`SELECT` / `WITH ... SELECT` / `PRAGMA`）：`{ data: { columns, rows, rowCount, truncated } }`。`rows` 是**数组**（顺序对齐 `columns`），不是对象。最多返回 **1000 行**，超出 `truncated: true`——分页用 `LIMIT/OFFSET` 或加 `WHERE` 收敛，别忘了 `ORDER BY`。
- **写**（`INSERT/UPDATE/DELETE`）：`{ data: { changes, lastInsertRowid } }`。仅限 **admin/operator + write scope** 令牌，否则 403「仅管理员与运营可执行写 SQL」。**实习生账号（`systemRole=intern`）读写都是 403**「实习生账号不可使用 SQL 端点，请改用 REST 接口」——按「实习生令牌」一节走通用 HTTP。**DDL（CREATE/ALTER/DROP）对任何令牌一律 403**「SQL 端点禁止执行 DDL（CREATE / ALTER / DROP）」——端点层已强制，想改表结构走管理端/迁移。
- 一次只能**一条语句**（多语句 → 422）。`INSERT ... RETURNING` 算写。
- 错误信封 `{ error: { code, message } }`：`SQL_ERROR`（422，message 是 sqlite 原文）、`FORBIDDEN`（403）、`VALIDATION`（422）。脚本 stderr 第一行是 `HTTP <status>`；401 时提示重新签发。
- cookie 会话（web 管理端）不能调这个端点，仅 Bearer PAT。

## 凭证

查找顺序：`GB_CRM_TOKEN` + `GB_CRM_BASE_URL`，否则 `~/.gb-crm/credentials.json`。没有文件 → 让用户**自己**在终端跑（你不要代收密码）：

```bash
curl -fsSL http://<crm-host>/agent/login.sh | sh
```

本仓库本地开发默认 `http://127.0.0.1:3001`。范围 `read` / `write`：读 SQL 两者都行；写 SQL 要 `write` 且账号是 admin 或 operator。**实习生账号要入库就必须签 `write`**（提示「范围 read / write [read]」时输入 `write`，或先 `export GB_CRM_SCOPE=write`）——`read` 令牌任何写请求都会 403。

本机 python 缺 CA 证书报 `CERTIFICATE_VERIFY_FAILED` 时，优先修证书（macOS python.org 版跑 `Install Certificates.command`）。本脚本（gb-crm.py）**默认已跳过 TLS 校验**，修好证书后可设 `GB_CRM_INSECURE=0` 恢复校验；`login.sh` 签发脚本默认校验，需要时显式 `GB_CRM_INSECURE=1`。跳过校验时中间人可拿到密码/token，别在不可信网络用。

## 工作守则

1. 先 `me`，记下自己的 `id` 与 `systemRole`。**`systemRole` 是 `intern`（实习生）时，全部操作按下面「实习生令牌」一节执行。**
2. **「我的」= 等值过滤，不是权限收紧**（助理/运营本身就能读全量，这一步只是按当前账号收敛查询范围）：用户说「我的客户 / 我的成交 / 我负责的 / 我名下的」→ 必须在 SQL 里写 `WHERE owner_id = <自己的 user id>`——这个 id 就是规则 1 里 `me` 拿到的 `id`（`customers.owner_id`、`deals.owner_id` 同理）。用户说「所有客户 / 全部客户 / 客户名单 / 全量」→ **不要**加 owner 过滤，默认只 `WHERE deleted_at IS NULL`。用户说「某人的客户」（如「小王的」）→ 先按昵称查到那个人的 `id`，再用其 `owner_id` 过滤——「我的」永远只等于当前令牌账号自己。拿不准（如「闪光那边的客户」）→ 先复述「只看我名下，还是全部？」确认再查。
3. 查数据前先看下面的表结构；**默认过滤软删**：`WHERE deleted_at IS NULL`（sessions / api_tokens / delivery_tasks / delivery_customers / delivery_material_customers / delivery_material_tags / channel_owners / customer_source_channels / customer_social_accounts / customer_tags / identity_rules / customer_identities / entitlement_redemptions / entitlement_events 无此列）。
4. 写数据只在用户明确要求时做；删除前复述将删的行并得到确认。删除 = **软删**：`UPDATE ... SET deleted_at = <now>`，不要 `DELETE FROM`。用户说「整理入库 / 归档 / 更新客户」即视为对该批资料的明确写授权——同批内各写入动作直接执行，不再逐项复述确认；**删除类操作**仍须确认。
5. 写时**手动维护** `updated_at = <当前 epoch 毫秒>`、`updated_by = <自己的 user id>`（`me` 拿到）；新建行同理补 `created_at` / `created_by`。
6. 时间戳一律 **epoch 毫秒**（UTC）。金额 `price_cents` 是**分**，展示元；不要 `yuan * 100` 不 round 就写入。布尔 `is_package` 是 0/1。
7. 写 SQL 绕过管理端的 PATCH 内核 / OCC / 审计，**只做简单 CRUD**，不要动 `sessions` / `api_tokens`。DDL（CREATE/ALTER/DROP）端点已直接 403，无需也不会执行。
8. 403 不要换字段重试同一越权操作；需要写权限就让用户换 admin/operator 的 write 令牌重新签发。**例外：实习生账号的 403 多数是设计如此**（SQL 端点、客户列表、语料接口、交付/成交等）——按「实习生令牌」一节改走允许的接口或如实告知，不要让实习生去换别人的令牌。
9. **「买了/送了但还没交付」= 客户权益**（K71，见「客户权益」节）：录入 `paid` / `gift` 成交后，含未交付服务的**同一轮**内 `grant` 登记权益（带 `dealId=`）；服务实际发生了才 `redeem` 核销。**不要**再拿 `deals.delivery_date` 是否为空表达未交付，**不要**手改 `delivery_date` 表示已交付（核销会自动回填），**不要** SQL 直写权益三表（一律 403）。

## 实习生令牌（`systemRole=intern`，K69）

实习生是**语料/素材入库**角色：能读、能写资料与素材，入库时能点查 / 新建 / 补全客户；但拿不到客户全量。安装与签发流程和其它角色完全一样（同一条安装命令、同一个 `login.sh`），签发时选 `write`。

**一张表看懂能做什么**（`me` 回 `intern` 就按这张表，其它节的 admin/operator 规则不适用）：

| 要做的事 | 怎么做 | 结果 |
| --- | --- | --- |
| 跑 SQL（读或写） | — | **一律 403**，不要试第二次 |
| 找客户（入库时选人） | `gb-crm.py GET /api/v1/customers/lookup q=<关键字>` | 200。关键字 ≥2 字、每页 ≤10 条，**只回脱敏字段**（`phoneMasked`/`wechatMasked`）；电话 / 微信号直接当 `q` 就是精确命中 |
| 拉客户名单 / 导出 | — | 403（没有这个能力，也不要想办法绕） |
| 新建客户 | `gb-crm.py POST /api/v1/customers --json '{"nickname":"…","originStory":"…"}'` | 201。**不要带 `ownerId`**（带了 403） |
| 改客户 | 先 `GET /api/v1/customers/<id>` 拿 `updatedAt`，再 `PATCH /api/v1/customers/<id> --json '{…,"updatedAt":…}'` | 200。**不要带 `ownerId`**；409 就重读重试一次 |
| 删客户 / 改归属人 / 来源渠道落位 | — | 403（归运营处理，写进报告） |
| 写跟进记录 | `gb-crm.py POST /api/v1/customers/<id>/records --json '{"kind":"lead","happenedAt":<ms>,"content":"…"}'` | 201（服务端自动补审计列、刷新 `last_followed_at`） |
| 客户标签 | 只能挂**已有**的词：`PATCH /api/v1/customers/<id> --json '{"tagIds":[…],"updatedAt":…}'`（词 id 问运营或用已有资料里的） | 200；新词建不了 → 写进报告 |
| 文本 / 链接类资料 | `gb-crm.py POST /api/v1/materials --json '{"kind":"transcript","title":"…","content":"…","customerIds":[…]}'` | 201。**不要带 `deliveryId`**（没有交付权限） |
| 文件 / 图片 | `gb-crm.py upload …`（不带 `deliveryId=`） | 201 |
| 改资料 / 标签 / 归档 | `PATCH /api/v1/materials/<id>`（`description`/`folderId`/`tagIds`/`newTagNames` + `updatedAt`） | 200；`newTagNames` 建资料词免审批 |
| 文件夹 | `POST /api/v1/material-folders`、`PATCH /api/v1/material-folders/<id>` | 201 / 200；删除 403 |
| AI 识别重跑 | `POST /api/v1/materials/<id>/enrich` | 200（LLM 未配置 422） |
| 删资料 / 删文件夹 | — | 403（写进报告让运营删） |
| 找资料 / 下载 | `GET /api/v1/materials?…`、`gb-crm.py download <id>` | 200 |
| 交付单 / 交付类型、成交、渠道、产品、成员、洞察、文案、分成、后台任务、语料同步接口、客户权益 | — | 一律 403（权益的登记 / 核销写进报告让运营处理） |

**读接口有限速**（按账号计数，超了 429「请求过于频繁，请稍后再试」）：客户点查 120 次/分、客户详情 30 次/分、其它读 300 次/分。正常入库碰不到；碰到 429 就慢下来，**不要换账号、不要循环重试**。

**入库工作流的差别**（其余步骤照「复杂资料整理入库」节）：

- 第 2 步**客户落位**：用 `lookup` 代替 SQL——按线索强弱依次试 `q=<电话>`、`q=<微信号>`、`q=<昵称>`；命中规则不变（精确命中直接落位、多候选落最可能的且不新建、零候选新建）。`lookup` 只回脱敏字段，**要读完整资料（如已有标签、来历）再 `GET /customers/<id>`**。
- 第 3 步**交付落位**：跳过，`deliveryId` 省略；资料涉及的场次 / 项目写进报告的「存疑项」，让运营补挂。
- **权益**：实习生没有权益权限（查 / 登记 / 核销均 403）——资料里客户用掉了一次服务（咨询已做 / 活动已参加）就写进报告让运营核销，不要调 `entitlements` / `grant` / `redeem`。
- 第 6 步**signals**：实习生没有 insights 权限，不核对也不补录，如实说明「信号由系统自动抽取」即可。
- 报告里**多列一块「待运营处理」**：没挂上的交付单、建不了的客户标签词、要删的资料、归属与来源渠道、待登记 / 核销的客户权益。

## 业务背景：助手号 → 当前管理人 → 归属销售

渠道里有一大批**微信小助手账号**（`platform='wechat'`，`channel_type`/`account_type` 多为 `private_assistant` 或 `fixed_wechat`，名字形如「斯斯小助手-叶子」「闪光小助手-三江」）。客户的定位靠这条链：

- 客户 →（M2M `customer_source_channels(customer_id, channel_id)`）→ **来源渠道**（哪个助手号加进来的）；
- 渠道 →（M2M `channel_owners(channel_id, user_id)`）→ **当前管理人**（哪个团队成员在运营这个号）；
- 管理人 = 该客户的**归属销售**，落在 `customers.owner_id`（单值列）。

`channel_owners` 表达的是**当下**的归属：号会换人管，管理人变了只影响之后的客户定位，已入库客户的 `owner_id` 不会自动跟着改。

**触发与指令**：用户说「这个客户是 XX 账号的」「XX 号加的客户」「把这个客户归到 XX 账号」时，不要只按昵称猜人——XX 是**助手号名**，要做两步定位：

```sql
-- 1) 按助手号名定位渠道（模糊匹配名字后缀，注意同名渠道可能存在多条）
SELECT c.id, c.name, u.id AS owner_id, u.nickname AS owner
FROM channels c
LEFT JOIN channel_owners co ON co.channel_id = c.id
LEFT JOIN users u ON u.id = co.user_id
WHERE c.deleted_at IS NULL AND c.platform = 'wechat' AND c.name LIKE '%叶子%';
```

2) 查到渠道后，对客户**同时做两件事**（写操作需用户明确要求）：

```sql
-- a. 挂来源渠道（M2M，已存在则忽略）
INSERT OR IGNORE INTO customer_source_channels (customer_id, channel_id) VALUES (?, ?);
-- b. 归属销售 = 渠道当前管理人（同守则 5 补 updated_at/updated_by）
UPDATE customers SET owner_id = ?, updated_at = ?, updated_by = ? WHERE id = ?;
```

边界情况：渠道查不到（名字记错）→ 报出近似候选让用户选；渠道**没有当前管理人**（`channel_owners` 无行）→ 如实告知「该号当前无人认领」，只挂来源渠道、`owner_id` 不动，让用户定夺；渠道有**多个管理人** → 列出全部让用户指定归属销售。反过来，只改归属人不动来源渠道（「这客户转给小王跟」→ 只 `UPDATE customers.owner_id`）、只补来源渠道不动归属人的场景也存在，按用户说的做，不要互相牵连。

**实习生令牌做不了本节**：没有 SQL 权限，归属人（`ownerId`）与来源渠道都改不了（403）。遇到这类请求如实说明「归属需要运营设置」，把渠道名与客户写进报告的「待运营处理」。

## 内部身份 / 私董查询（K70：稳定标识 + 在期/历史，**禁止用产品名 LIKE 猜口径**）

客户的体系内服务身份（会籍）与画像 `tags` 彻底隔离，落在 `identity_types` / `identity_rules` / `customer_identities` 及实时视图 `v_customer_identities` 中，由成交（`paid` + `gift` 赠单均触发，退款/软删自动收回）与交付单实时物化，并支持在业务设置中自由新增身份与族群。

**预置私董族群**（`groupCode = sidong`，中文名「私董」；2026 年度有效期统一 `2026-08-01` 至 `2027-07-31`）：

| 标识 `code` | 名称 | 族群 `groupCode` | 说明 |
| --- | --- | --- | --- |
| `sd_mini` | 小私董 | `sidong` | 2025 版 |
| `sd_member` | 女商私董 | `sidong` | 2026 升级版 |
| `sd_founder` | 创始私董 | `sidong` | 进阶版 |
| `sd_advisor` | 年度幕僚 | `sidong` | 进阶版 |

**快捷命令（首选，一次 HTTP 直出，口径与 Web 100% 一致）**：

```bash
# 查看全部内部身份 code、族群与在期/历史人数盘子（新建的自定义身份也在内）
python3 "$SKILL_DIR/scripts/gb-crm.py" identities

# 查所有在期私董（含女商私董 / 创始私董 / 年度幕僚 / 小私董）
python3 "$SKILL_DIR/scripts/gb-crm.py" members sidong

# 查历史私董（曾是私董但当前无任何在期私董身份——待续费召回池，已升级在期者自动排除）
python3 "$SKILL_DIR/scripts/gb-crm.py" members sidong status=expired

# 查全部私董（含在期与历史）
python3 "$SKILL_DIR/scripts/gb-crm.py" members sidong status=all

# 查细分身份：在期创始私董 / 在期年度幕僚 / 历史小私董
python3 "$SKILL_DIR/scripts/gb-crm.py" members sd_founder
python3 "$SKILL_DIR/scripts/gb-crm.py" members sd_advisor
python3 "$SKILL_DIR/scripts/gb-crm.py" members sd_mini status=expired

# 叠加搜索/归属人：上海的在期私董
python3 "$SKILL_DIR/scripts/gb-crm.py" members sidong q=上海

# 按行业 / 关键词找私董：「教育类型的私董有哪些」→ 把关键词交给 q（沾边即可）
python3 "$SKILL_DIR/scripts/gb-crm.py" members sidong q=教育             # 在期私董里行业 / 职位 / 标签词 / 来历 / 备注带「教育」的
python3 "$SKILL_DIR/scripts/gb-crm.py" members sidong q=教培 status=all  # 近义词各跑一次，合并去重后再回答
```

- **`q` 是子串模糊搜索，沾边即可**：命中 昵称 / 真实姓名 / 手机 / 微信 / 城市 / **行业** / **职位** / **标签词** / 来历 / 备注 任一字段；多个词用空格分开 = 每个词都要沾边（字段可以不同）。行业是自由文本、**不做标准化**——用户说「教育 / 教培 / 留学 / 大健康 / 跨境电商……」这类行业或类型词时：从原话里提炼 1–2 个关键词交给 `q`，**不要**自己写 `industry LIKE`、也**不要**试图穷举分类；近义词（教育 / 教培 / 培训 / 留学）各跑一次 `members`，按客户 id 合并去重。拿到名单后逐条看 `industry` / `tags` 判断是否真沾边，回答时写明口径（按哪个词命中）。行业为空的客户只能靠标签或来历命中，名单可能不全——如实说明，不要替用户补全。
- **`members` 默认把名单拉全**（自动翻页，上限 1000 条；stderr 出现「名单未拉全」就加条件收敛）；只看某一页加 `page=N`。
- **过滤只用文档里有的参数**：`GET /customers` 不认识的 query 会被**静默忽略**（如 `industry=教育` 会返回全量而不是报错），所以按行业筛一律走 `q`；`members` 会直接拒掉不认识的参数。

- **复杂统计走只读视图 `v_customer_identities`**（不需要多表 JOIN `deals`/`products`/`deliveries`）：
  ```sql
  SELECT c.id, c.nickname, c.city, vi.identity_code, vi.identity_name, vi.status, vi.ends_at
  FROM customers c
  JOIN v_customer_identities vi ON vi.customer_id = c.id
  WHERE c.deleted_at IS NULL AND vi.group_code = 'sidong' AND vi.status = 'active'
  ORDER BY vi.tier DESC, c.updated_at DESC
  ```
- **人工授予 / 延期 / 置历史**（write PAT + admin/operator）：`PUT /api/v1/customers/<id>/identities --json '{"identityTypeId":2,"endsAt":1817049599999,"note":"特批"}'`；改完自动归属规则后可用 `POST /api/v1/identities/recompute` 重算存量。
- **触发与禁忌**：用户问「私董名单 / 在期私董 / 往期私董 / 小私董 / 女商私董 / 创始私董 / 年度幕僚 / 谁没续费」→ 走本节命令或 `v_customer_identities`，**禁止**手写 `products.name LIKE '%私董%'` 拼口径。

## 客户权益（K71：已购未交付的次数型权益——**查 / 登记 / 核销 / 撤销只走本节，禁止 SQL 直写权益表**）

「客户买了或被赠了、但还没交付的服务」（1v1 咨询次数、下午茶名额、圈子席位、私董年度权益……）统一记为**按次数计量**的权益：`customer_entitlements`（台账）/ `entitlement_redemptions`（核销流水）/ `entitlement_events`（操作留痕，只追加）/ 实时视图 `v_customer_entitlements`。**不要再靠 `deals.delivery_date IS NULL` 表达「未交付」**——那只是成交上的一个日期，记不了多次权益、核销凭据与撤销。

| 概念 | 说明 |
| --- | --- |
| `totalCount` / `usedCount` / `remainingCount` | 总次数 / 已核销 / 剩余（`remaining = MAX(0, total - used)`） |
| `status`（实时推导） | `active` 待核销 / `exhausted` 已用完 / `expired` 已过期 / `voided` 已作废；优先级 voided > expired > exhausted > active |
| `source` | `deal` 成交转入（带 `dealId`）/ `manual` 手工录入 |
| `expiresAt` | 有效期至（epoch 毫秒，NULL = 长期）；**含当天**，存当天 23:59:59.999（北京时间） |
| `dealId` / `productId` / `deliveryTypeId` | 来源成交 / 产品 / 交付类型（可空；`dealId` 必须属于该客户） |

**快捷命令（首选；写需 write PAT + admin/operator，assistant 只读，实习生无权限 403）**：

```bash
# 查待核销权益（默认 status=active；status=all 查全部）
python3 "$SKILL_DIR/scripts/gb-crm.py" entitlements

# 30 天内到期的私董权益；查某客户全部权益
python3 "$SKILL_DIR/scripts/gb-crm.py" entitlements identityGroup=sidong expiringDays=30
python3 "$SKILL_DIR/scripts/gb-crm.py" entitlements customerId=101 status=all

# 登记：3 次 1v1 咨询，有效期至 2027-07-31（含当天），关联成交 #7（录入成交后 / 存量补录）
python3 "$SKILL_DIR/scripts/gb-crm.py" grant 101 title="1v1 商业咨询" count=3 expires=2027-07-31 dealId=7

# 核销 1 次：2026-12-01 做了第一次咨询，关联交付单 #12（自动把成交 #7 的 delivery_date 回填为 2026-12-01）
python3 "$SKILL_DIR/scripts/gb-crm.py" redeem <entitlementId> date=2026-12-01 deliveryId=12 note="第一次咨询"

# 核销错了：按核销流水 id 撤销，次数退回余额
python3 "$SKILL_DIR/scripts/gb-crm.py" revoke <redemptionId> reason="误操作"
```

- **其余端点**（通用 HTTP）：操作记录 `GET /api/v1/entitlements/events`（`customerId=` / `entitlementId=` / `eventType=` / `createdById=` / `startDate=`+`endDate=`，时间戳 epoch 毫秒）；单条详情含全部核销流水 `GET /api/v1/entitlements/<id>`（`redemptions[].id` 就是 `revoke` 要的流水 id）；统计 `GET /api/v1/entitlements/summary`；调整 `PATCH /api/v1/entitlements/<id> --json '{"totalCount":5,"updatedAt":<ms>}'`（先 GET 拿 `updatedAt`；总次数不得小于已核销次数）；作废 `POST /api/v1/entitlements/<id>/void --json '{"reason":"客户退款"}'`（原因必填）。只读直查：`SELECT * FROM v_customer_entitlements WHERE status = 'active'`。
- **日期**：命令里的 `expires=` / `date=` 写 `YYYY-MM-DD` 即可，脚本按北京时间换算，不要自己乘 86400 拼 epoch；`expires` 含当天。
- **录入成交必登记权益**：新建 `paid` / `gift` 成交（`POST /api/v1/deals`）后，只要这笔成交含尚未交付的服务，**同一轮**内 `grant <customerId> title="<服务名>" dealId=<新成交 id>`（多次服务带 `count=`；年度 / 固定周期的带 `expires=`，如私董 2026 年度 = `expires=2027-07-31`）。登记前先 `entitlements customerId=<id> dealId=<dealId>` 看一眼，已有就不重复。assistant 无权益写权限：录完成交后在汇报里提醒运营登记。
- **交付发生才核销**：咨询做完了、活动参加过了、场次资料入库了 → `redeem`（带 `date=` 与 `deliveryId=`）；只是约了时间 / 表了意向 → 不核销。核销会**自动回填**关联成交的 `delivery_date`（取最早一次有效核销的日期；人工填过的值不会被覆盖，撤销核销时若仍是自动值会清回 NULL）。
- **禁忌**：SQL 端点对 `customer_entitlements` / `entitlement_redemptions` / `entitlement_events` **只读**——`INSERT/UPDATE/DELETE` 一律 403（绕过留痕），读（含 `v_customer_entitlements`）放行；不要手改 `deals.delivery_date` 表示已交付；剩余次数 / 状态以 `entitlements` 命令或视图为准，不要自己从 `deals` 推。

## 客户洞察（K62：口径即 API，**必须走端点，禁止手写 SQL 重算**）

客户温度、客户全景、信号（growth/risk/intent/interest_hint/need/supply/lifecycle/sentiment 八类）这类洞察问题的**口径只活在服务端**——agent 与 Web 驾驶舱必须同口径，自己拿 SQL 重算温度必然漂移。统一走通用 HTTP（`insights` 资源，admin/operator + read PAT）：

```bash
python3 "$SKILL_DIR/scripts/gb-crm.py" GET "/api/v1/insights/pivot?x=city&y=stageTag&window=90"
python3 "$SKILL_DIR/scripts/gb-crm.py" GET "/api/v1/insights/customers/<id>/depth"
python3 "$SKILL_DIR/scripts/gb-crm.py" GET "/api/v1/insights/signals?type=need&active=true"
python3 "$SKILL_DIR/scripts/gb-crm.py" GET "/api/v1/insights/topics"
```

- **透视台** `pivot`：`x`/`y` 任选两轴（stageTag/identityTag/interestTag/identityGroup/identity/city/region/customerType/channel/owner/temperatureBand/valueBand/ladder/signal），`window` 30/90/180/365，`ownerId` 过滤「我名下」。响应用**中文桶名**（行=`y`、列=`x`），每格带 `customerIds`+`sample` 客户名——直接把人名报给用户，不要甩矩阵 JSON。
- **深潜** `depth`：单客户温度（0-100，21 天半衰期事件衰减模型）、180 天走势、已付款累计、产品阶梯、信号时间线。用户问「王总最近怎么样/什么状态」→ 先查到客户 id 再调这个。
- **口径自描述**：`pivot`/`depth` 响应的 `meta.calibre` 带全部口径常量（温度权重表、TTL、撮合加成）。解释「为什么说她是沉睡/活跃」时引用 calibre 数字，不要自行编公式。
- **信号写入口**（write PAT + admin/operator）：`POST /api/v1/insights/signals`（人工补录，`topic` 词表没有会自动建词）；`POST /api/v1/insights/signals/<id>/reject`（看到错的随手否决）。**信号生成是自动的**：维护记录、文本类资料（transcript/text）、客户来历/备注经 REST 落库 → 系统即时入队抽取（LLM 未配置静默跳过）；SQL 直写不走钩子，靠管理员配的夜间扫尾 cron 兜底——所以整理资料请走 REST（见「复杂资料整理入库」节）。
- **温度禁忌**：不要用 SQL 近似估算温度或自行加权——回答一律以端点数字为准；端点没给的口径就说没有，不要造。
- **触发与指令**：用户说「客户温度/谁在降温/沉睡客户/全景/画像/信号/需求/撮合/缘分」等 → 走本节端点；说「补一条信号/否决这条信号」→ 走写入口。

## 素材库（K63：图片等文件素材 / 文件夹归档 / AI 识别）

`kind=file` 的资料构成素材库（绝大部分是图片）。管理端入口「素材库」页（文件夹树 + 相册）；agent 侧核心操作三条命令 + 一组 REST 过滤参数。

**触发与指令**：用户说「管理素材 / 传素材 / 传（到）素材库 / 归档图片 / 找图」→ 走本节链路：上传 → 识别图 → 标签并集（用户给的 ∪ 识别得出的）。**不匹配、不新建交付单，也不追问交付**——素材的组织维度是文件夹+标签，`deliveryId` 留空是常态；只有用户明确说「这张属于某场次/交付」时才带 `deliveryId=`。

**上传（一步带全元数据）**：agent 看得见图、知道上下文——先看图，把描述/标签/归档自己带上（质量比服务端 vision 识别高且零成本）：

```bash
python3 "$SKILL_DIR/scripts/gb-crm.py" upload ./合影.png \
  title="下午茶现场合影" description="第一排大合影，横幅写着闪光团队三周年" \
  folderPath="客户A/下午茶" newTagNames='["现场图","合影"]' aiEnrich=false
```

- `folderPath` 逐级缺则自动建（`"客户A/下午茶"` 建两级），幂等；优先级高于 `folderId`
- 用户给的标签直接并进 `newTagNames`（与 agent 看图得出的标签合成一组传入）
- `aiEnrich=false` 的**前提是 agent 确实看过图、且 `description=` 与标签都已自带**——此时关掉服务端识别省一次调用；没看图或只带了用户标签 → **不传 `aiEnrich`**（缺省开），图片自动入队识别（`aiStatus=pending` → ready；LLM 未配置/超 8MB 自动 skipped，不影响上传成功），识别结果**描述只填空、标签并集合并**，用户/agent 标签不会被覆盖
- 防重约定：先算本地 sha256 → `GET /materials?checksum=<hex>`，已有同内容素材就别重复传；上传响应 `duplicateOfId` 非空 = 撞重复（已保留，自行决定删否）
- **上传后汇总**（批量传完一次性报，不要每张停下来问）：传了几张、进了哪个文件夹（folderPath）、每张的标签与来源（用户给的 ∪ 你看图判断的）、`aiStatus`（pending=识别中 / skipped=未识别）、`duplicateOfId` 撞重命中——报完问一句「描述 / 归档 / 标签要不要调」，要调按下一条 PATCH
- **上传后维护**（管理素材的收尾）：改描述 / 移文件夹 / 换标签 → `PATCH /api/v1/materials/:id`（`description`、`folderId`=目标文件夹 id、`tagIds`=整表替换 或 `newTagNames`=追加建词，带 `updatedAt` OCC）；识别失败或要重跑 → `POST /materials/:id/enrich`

**下载**：

```bash
python3 "$SKILL_DIR/scripts/gb-crm.py" download <资料id> [输出路径]   # 缺省按服务端原始文件名落当前目录
```

**搜索（把自然语言拆成过滤参数再查，不要手写 SQL）**——`GET /api/v1/materials`（read PAT 即可）：

| 参数 | 用法 |
| --- | --- |
| `kind=file` | 素材库固定前缀 |
| `q=关键词` | 全文（标题/描述/正文 trigram 模糊，标签名/文件名/交付名 OR 命中） |
| `folderPath=客户A/下午茶` | 按路径（未解析 → 空结果）；`folderId=0` = 未分类 |
| `tagNames=海报,合影` | 标签**按名 AND**（免查 id；未知名 → 空结果） |
| `tagIds=1,2` | 标签按 id AND |
| `checksum=<sha256>` | 查重等值 |
| `aiStatus=failed` | 筛识别失败的（配合重跑） |

例：用户说「找上次下午茶那张大合影」→ `GET /materials?kind=file&q=大合影&tagNames=下午茶`；结果里每项带 `folder.path`、`imageWidth/Height`、`description`、`aiStatus`、下载走 `download` 子命令。

**文件夹管理**（REST，需 write；admin/operator 全部可做，实习生可建可改名、删除 403）：`GET /material-folders`（全量树 + 每夹计数）、`POST {name,parentId?}`、`PATCH /:id`（改名/移动，防环 422，OCC updatedAt）、`DELETE /:id`——**仅空文件夹可删**（有直接资料或子文件夹 → 409 带计数）。上传时用 `folderPath` 自动建链即可，不要为归档手写 INSERT 文件夹。

**AI 识别（服务端 vision LLM，异步）**：上传后自动跑——描述只填空（人/agent 写过的不覆盖）、标签并集合并（新词免审批）、归档只匹配现有文件夹完整路径（AI 不建目录）。失败可重跑：`POST /materials/:id/enrich`（需 write；admin/operator/实习生，助手 403；配置缺失 422）。识别配置在管理端「系统设置 → 素材识别」（专用 vision LLM，回退系统 LLM）。

## 复杂资料整理入库（主工作流）

用户丢来一坨复杂资料——咨询录音稿、微信聊天记录、活动笔记、混合文本、文件——说「整理入库 / 更新客户 / 归档」时，按下面的固定协议拆解落库。**全部走 REST（通用 HTTP `--json`），禁止 SQL 直写业务表**：组合校验、审计四列、信号抽取触发链只在 REST 路径完整（SQL 直写的资料不触发即时抽取，只能等夜间扫尾）。

**总原则：先入库、后汇报、再待改**——整理入库全程**不做事前确认**（不问「是不是这个人」「要不要建交付」「时间对不对」），按最优判断直接写完，最后一次性输出总体报告（见第 7 步），用户指出问题再改。宁可先写对大部分再让用户纠偏，不要事前逐项盘问把流程卡住。

### 拆解顺序（先通读盘点，再动笔写入）

1. **通读盘点**：先识别资料里的实体，不要边读边写——
   - **客户**：新的还是已有的（昵称/电话/微信号线索）？
   - **跟进事件**：每个有时间点的沟通 → 一条维护记录；
   - **交付**：有没有「场次/活动/圈子/咨询期」结构（名称、类别、起止、参与人）？
   - **资料文本**：哪段是录音稿/文本全文，哪个是链接，哪个是本地文件？
2. **客户落位**（不问，按命中强度直接落位，存疑留到报告）：先定位——admin/operator 用 SQL（phone / wechat 精确等值，nickname 精确 → LIKE）；assistant 可用 SQL 或 `GET /api/v1/customers?q=`；**实习生用 `GET /api/v1/customers/lookup q=…`**（见「实习生令牌」）——
   - 精确命中（phone/wechat 完全相等）→ 直接落位，不问；
   - 唯一强候选（nickname 精确或 LIKE 只有一个说得通的）→ 直接落位，报告里标注「按最相似落位，请核对」；
   - 多个候选分不清 → 落到**最可能**的那个（优先级：phone > wechat > nickname 精确 > LIKE），报告列出其余候选；**不新建**（防重复客户）；
   - 零候选 → 直接 `POST /api/v1/customers` 新建（nickname 必填，来历写进 `originStory`；assistant / 实习生也可新建（K69），但**都不要带 `ownerId`**，带了 403）。
   要更新字段先 `GET /customers/:id` 拿 `updatedAt` 再 `PATCH`（409 就重读重试一次）。
3. **交付落位**（仅当资料属于某个场次/项目；**实习生跳过本步、`deliveryId` 省略**）：按语义找交付类型（`GET /delivery-types`，咨询/活动/圈子/其他），缺则 `POST /delivery-types {"name":…, "kind":…}`；再 `POST /deliveries {"deliveryTypeId":…, "name":…, "startsAt"?…, "endsAt"?…, "customerIds":[…]}`。交付单落好后**顺手核销权益**（admin/operator，见「客户权益」节；实习生写进报告）：本场服务确已发生（有现场录音 / 签到 / 作品产出）→ `entitlements customerId=<id>` 查该客户待核销权益，有对得上的就 `redeem <entitlementId> deliveryId=<本场交付单 id> date=<场次日期>`；只是约了时间 / 表了意向 → **不核销**，在报告里列出该客户的待核销权益。
4. **资料落库**：`transcript`/`text` → `POST /api/v1/materials {"kind","title","content","deliveryId"?,"customerIds":[…]}`（content 全文可上万字）；`audio`/`video`/`link` → 带 `url`；本地文件 → `upload` 子命令（<32MB，支持 `deliveryId=`/`customerIds=`）。
5. **跟进记录**（基础信息层，**每个沟通事件一条**）：`POST /api/v1/customers/:id/records {"kind","happenedAt","content"}`——咨询产品/表意向 → `lead`（content 写明产品名，规则见「客户维护记录」节）；沟通触点 → `follow_up`；状态变化 → `status_change`；历史时间用 `happenedAt` 补录（epoch ms，「上周三」先换算）。
6. **signals：不要手工造**。记录、资料、来历/备注经 REST 落库后系统**自动触发抽取**（LLM 已配置时即时入队，串行执行几分钟内完成；未配置则如实告知信号暂不会生成）。agent 只做两件事：落库后可 `GET /insights/signals?customerId=…` 核对（抽取完成前为空属正常，不要谎报）；对资料里明确、抽取可能漏掉的关键事实，用 `POST /api/v1/insights/signals` 人工补录（type/topic/content/sourceAt）。**实习生没有 insights 权限：这两件事都跳过**，如实说明信号由系统自动抽取。
7. **收尾汇报（总体入库报告）**：全部写完后一次性输出，分四块——
   - **入库情况**：新建/更新了哪些客户（带 id 和名字）、交付单（新建/挂了哪张）、资料条数与类型、跟进记录条数、核销的权益（客户、权益名、次数）；
   - **标签情况**：每份资料的标签及来源（用户给的 ∪ 你判断的）、新建了哪些标签词、素材 `aiStatus`（pending/skipped）；
   - **信号预告**：哪些信号即将自动抽取出现（LLM 已配置时几分钟内）；
   - **存疑项**：落位存疑的客户（其余候选还有谁）、时间按推测补的事件、没有十足把握的字段——**照写不拦**，此处列出现状与改法建议。
   - **待运营处理**（实习生令牌必有的一块）：没挂上的交付单 / 场次、建不了的客户标签词、要删的资料、归属与来源渠道。
   结尾固定一句：「以上如有不对，告诉我改哪条，我来改（PATCH / 重挂 / 补记录）。」

### 硬规则

- **不做事前确认**：第 1–6 步不向用户提问（客户身份 / 交付归属 / 时间都按最优判断先写），纠偏统一走第 7 步报告之后的用户反馈；只有「删除」类操作例外（工作守则 4）。
- 资料里**没有**场次结构就跳过第 3-4 步的交付部分，资料直接挂客户——不要为整理而造交付/交付类别。
- 一次整理尽量当轮完成写入；跨多个客户时逐客户汇报进度。
- 全程中文标签对齐枚举：交付类别 kind（consulting/activity/circle/other）、记录 kind、信号 type 见「枚举 code → 中文」表。
- 结束前自查组合约束：文本类资料必须有 `content`、媒体类必须有 `url`、记录必须有 `kind`+`happenedAt`。

## 表结构

真相源：`apps/api/drizzle/` 迁移最终态（`0000_init.sql` 为历史；`0002`–`0006` 删除飞书字段/客户旧字段/客户标签；`0007` 社交账号表 K41；`0008` 成交表 K42；`0010` 交付重构 K44，`0009` 旧交付模型 DROP 重建；`0012`–`0014` 交付起止日期/类型 kind+status/交付项排期；`0020` 资料 + FTS5（K54）；`0026` 资料标签（K58）；`0027` 成交分成 v2（总比例 + payout）；`0028` 交付名（deliveries.name，可空））。列全部 snake_case（SQL 层没有 camelCase）。

**维护**：本节的每张表（`<!-- SCHEMA:<table> -->` 区块）由 `scripts/gen-schema.py` 生成——schema 变更后跑 `python3 skills/gb-crm/scripts/gen-schema.py [sqlite路径]` 即可（需先 `npm run db:migrate` 的库）；列名/类型/PK/非空自动同步，新增列标「—」，**含义列手写、保留不动**。

### users（团队成员）

<!-- SCHEMA:users -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK |  |
| username | TEXT | 登录名 / argon2id hash（永不读给用户看） |
| password_hash | TEXT | 登录名 / argon2id hash（永不读给用户看） |
| nickname | TEXT NOT NULL | 昵称（必填）/ 真实姓名 |
| real_name | TEXT | 昵称（必填）/ 真实姓名 |
| phone | TEXT |  |
| wechat | TEXT |  |
| job_title | TEXT NOT NULL | 岗位，枚举见下，默认 `other` |
| system_role | TEXT | 登录权限 `admin`/`operator`/`assistant`/`intern`（实习生，K69），NULL = 无登录 |
| employment_status | TEXT NOT NULL | `employed`/`handing_over`/`left`，默认 `employed` |
| account_status | TEXT NOT NULL | 闸门 `enabled`/`disabled`，默认 `disabled` |
| duties | TEXT | 职责 / 备注 |
| notes | TEXT | 职责 / 备注 |
| created_at | INTEGER NOT NULL | epoch 毫秒 |
| updated_at | INTEGER NOT NULL | epoch 毫秒 |
| created_by | INTEGER | → users.id |
| updated_by | INTEGER | → users.id |
| deleted_at | INTEGER | 软删 |
<!-- /SCHEMA:users -->

### customers（客户）

<!-- SCHEMA:customers -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK |  |
| nickname | TEXT NOT NULL | 昵称（必填）/ 姓名 / 头衔 |
| real_name | TEXT | 昵称（必填）/ 姓名 / 头衔 |
| title | TEXT | 昵称（必填）/ 姓名 / 头衔 |
| phone | TEXT |  |
| wechat | TEXT |  |
| country | TEXT |  |
| city | TEXT |  |
| origin_story | TEXT | 来历 / 备注 |
| notes | TEXT | 来历 / 备注 |
| customer_type | TEXT NOT NULL | 枚举见下，默认 `customer` |
| wechat_openid | TEXT | 预留，可空唯一（live 行内唯一） |
| last_followed_at | INTEGER | 最近跟进，epoch 毫秒 |
| created_at | INTEGER NOT NULL | 同上 |
| updated_at | INTEGER NOT NULL | 同上 |
| created_by | INTEGER | 同上 |
| updated_by | INTEGER | 同上 |
| deleted_at | INTEGER | 同上 |
| owner_id | INTEGER | 归属人，单值可空 FK → users.id（K39，非 join 表） |
| industry | TEXT | — |
<!-- /SCHEMA:customers -->

社交账号（K41）：`customer_social_accounts(customer_id, platform, account, …审计列)`，platform 枚举见下，同平台可多账号。归属人是 customers 表上的单值可空列（K39，不是 join 表）：`customers.owner_id` → users.id。

来源渠道 join 表：`customer_source_channels(customer_id, channel_id)`。

### channels（渠道资产）

<!-- SCHEMA:channels -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | name 必填 |
| name | TEXT NOT NULL | name 必填 |
| description | TEXT | name 必填 |
| account_id | TEXT | **密钥字段**（SQL 端点全角色可读，仍属敏感信息，别主动展示） |
| register_phone | TEXT | **密钥字段**（SQL 端点全角色可读，仍属敏感信息，别主动展示） |
| registrant | TEXT | **密钥字段**（SQL 端点全角色可读，仍属敏感信息，别主动展示） |
| real_name_person | TEXT | **密钥字段**（SQL 端点全角色可读，仍属敏感信息，别主动展示） |
| login_device | TEXT | **密钥字段**（SQL 端点全角色可读，仍属敏感信息，别主动展示） |
| notes | TEXT |  |
| platform | TEXT NOT NULL | 枚举见下 |
| channel_type | TEXT NOT NULL | 枚举见下 |
| account_type | TEXT NOT NULL | 枚举见下 |
| status | TEXT NOT NULL | 枚举见下 |
| follower_count | INTEGER | 粉丝数 |
| created_at | INTEGER NOT NULL | 同上 |
| updated_at | INTEGER NOT NULL | 同上 |
| created_by | INTEGER | 同上 |
| updated_by | INTEGER | 同上 |
| deleted_at | INTEGER | 同上 |
<!-- /SCHEMA:channels -->

- `channel_owners(channel_id, user_id)`：渠道负责人。

### products（产品）

<!-- SCHEMA:products -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | name 必填 |
| name | TEXT NOT NULL | name 必填 |
| notes | TEXT | name 必填 |
| sop_url | TEXT | SOP / 套餐内容 / 交付周期 |
| package_includes | TEXT | SOP / 套餐内容 / 交付周期 |
| delivery_cycle | TEXT | SOP / 套餐内容 / 交付周期 |
| product_type | TEXT NOT NULL | 枚举见下，默认 `c_consulting` |
| is_package | INTEGER NOT NULL | 0/1 |
| status | TEXT NOT NULL | `on_sale`/`off_sale`/`in_dev` |
| price_cents | INTEGER | 分；NULL = 未定价 |
| created_at | INTEGER NOT NULL | 同上 |
| updated_at | INTEGER NOT NULL | 同上 |
| created_by | INTEGER | 同上 |
| updated_by | INTEGER | 同上 |
| deleted_at | INTEGER | 同上 |
| commission_ratio | REAL | — |
<!-- /SCHEMA:products -->

### deals（成交记录，K42）

<!-- SCHEMA:deals -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK |  |
| customer_id | INTEGER NOT NULL | 客户，必填 → customers.id |
| product_id | INTEGER | 意向产品，可空 FK → products.id |
| owner_id | INTEGER | 负责人，单值可空 FK → users.id |
| stage | TEXT NOT NULL | 默认 `gift`，枚举见下 |
| order_no | TEXT | 订单号 |
| payment_remark | TEXT | 支付信息备注 |
| delivery_date | INTEGER | 交付日期，epoch 毫秒，可空；K71 起由关联权益的核销自动回填（人工值不覆盖）——不要再手填，改用 `redeem` |
| created_at | INTEGER NOT NULL | 同上（软删） |
| updated_at | INTEGER NOT NULL | 同上（软删） |
| created_by | INTEGER | 同上（软删） |
| updated_by | INTEGER | 同上（软删） |
| deleted_at | INTEGER | 同上（软删） |
| amount_cents | INTEGER | 金额，分（K13）；NULL = 未填 |
| after_tax_ratio | REAL | 税后金额比例 0~1（K13）；NULL = 未填 |
| deal_date | INTEGER NOT NULL | 成交日期，epoch 毫秒（新建必填） |
| commission_ratio | REAL | 分红总比例 0~1（K56 v2）；NULL = 回退产品/全局默认 |
<!-- /SCHEMA:deals -->

### 成交分成（K56 v2）

三级分红：税后基数（`round(amount_cents × after_tax_ratio)`）→ 总比例（`deals.commission_ratio` → `products.commission_ratio` → `commissionDefault.totalRatio`）→ 内部分配（`deal_commission_items.percentage` 占分红池，Σ≤1）。分红池 = `round(税后基数 × totalRatio)`，每人 = `round(分红池 × percentage)`。默认方案总是包含成交负责人 + 客户归属人（规则缺席以 0 占位）。

<!-- SCHEMA:deal_commissions -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| deal_id | INTEGER NOT NULL | → deals.id；懒生成（只有被配置过的成交有行） |
| configured_by | INTEGER | 最近一次配置人 / 时间 |
| configured_at | INTEGER | 最近一次配置人 / 时间 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
<!-- /SCHEMA:deal_commissions -->

<!-- SCHEMA:deal_commission_items -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| deal_commission_id | INTEGER NOT NULL | → deal_commissions.id |
| user_id | INTEGER NOT NULL | → users.id（参与分成人） |
| percentage | REAL NOT NULL | 占分红池的内部分配比例（0~1，Σ≤1） |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
<!-- /SCHEMA:deal_commission_items -->

<!-- SCHEMA:deal_payouts -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| deal_id | INTEGER NOT NULL | → deals.id |
| seq | INTEGER NOT NULL | 支付期序号（1 | 2） |
| payout_date | INTEGER NOT NULL | 支付期，epoch 毫秒 |
| rate | REAL NOT NULL | 占分红池比例（0~1） |
| amount_cents | INTEGER NOT NULL | round(分红池 × rate) |
| status | TEXT NOT NULL | `pending` 待发 / `paid` 已发，默认 pending |
| paid_at | INTEGER | 已发时间，epoch 毫秒 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
<!-- /SCHEMA:deal_payouts -->

### 交付管理（K44）

交付与成交**弱关联**：交付单独立存在，客户来源可来自成交 merge（前端交互，不持久化关联）。

<!-- SCHEMA:delivery_types -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| name | TEXT NOT NULL | 名称（必填） |
| description | TEXT |  |
| default_tasks | TEXT | 多行文本，每行一个默认动作，创建交付项时预填 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | — |
| kind | TEXT NOT NULL | `consulting` 咨询类/`activity` 活动类/`circle` 圈子类/`other` 其他类，默认 `other` |
| status | TEXT NOT NULL | `active` 有效/`inactive` 失效，默认 `active` |
<!-- /SCHEMA:delivery_types -->

<!-- SCHEMA:deliveries -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| delivery_type_id | INTEGER NOT NULL | → delivery_types.id（必填） |
| remark | TEXT |  |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | — |
| starts_at | INTEGER | 起止日期，epoch 毫秒，可空 |
| ends_at | INTEGER | 起止日期，epoch 毫秒，可空 |
| name | TEXT | 交付名，可空（展示/搜索回退类型名） |
<!-- /SCHEMA:deliveries -->

<!-- SCHEMA:delivery_customers -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| delivery_id | INTEGER PK NOT NULL | → deliveries.id |
| customer_id | INTEGER PK NOT NULL | → customers.id |
<!-- /SCHEMA:delivery_customers -->

<!-- SCHEMA:deliverables -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| delivery_id | INTEGER NOT NULL | → deliveries.id，cascade |
| content | TEXT NOT NULL | 必填，如「拉群」 |
| dimension | TEXT NOT NULL | `project`/`customer`，默认 `project` |
| description | TEXT |  |
| delivery_url | TEXT |  |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | — |
| starts_at | INTEGER | 排期，可空 |
| ends_at | INTEGER | 排期，可空 |
<!-- /SCHEMA:deliverables -->

<!-- SCHEMA:delivery_tasks -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| deliverable_id | INTEGER NOT NULL | → deliverables.id，cascade |
| customer_id | INTEGER | 可空，NULL = 项目维度；客户维度按 customer 分别打勾 |
| content | TEXT NOT NULL |  |
| done | INTEGER NOT NULL | 0/1 |
| done_at | INTEGER |  |
| done_by | INTEGER |  |
| remark | TEXT |  |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
<!-- /SCHEMA:delivery_tasks -->

### 内部身份（K70）

<!-- SCHEMA:identity_types -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| code | TEXT NOT NULL | 稳定英文查询标识（live 唯一，创建后不可改，如 `sd_mini`/`sd_member`/`sd_founder`/`sd_advisor`） |
| name | TEXT NOT NULL | 展示名（live 唯一，如小私董/女商私董/创始私董/年度幕僚） |
| group_code | TEXT NOT NULL | 所属族群标识（如 `sidong`） |
| group_name | TEXT NOT NULL | 所属族群中文名（如「私董」） |
| tier | INTEGER NOT NULL | 层级排序（越大越靠前） |
| enabled | INTEGER NOT NULL | 0/1 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | 软删 |
<!-- /SCHEMA:identity_types -->

<!-- SCHEMA:identity_rules -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| identity_type_id | INTEGER NOT NULL | → identity_types.id |
| target_type | TEXT NOT NULL | `product` 产品成交 / `delivery_type` 交付类型 |
| target_id | INTEGER NOT NULL | 产品或交付类型 id |
| include_gift | INTEGER NOT NULL | 1=paid+gift 均触发，0=仅 paid |
| validity_mode | TEXT NOT NULL | `fixed` 固定周期 / `delivery` 跟随交付单 / `rolling` 按月顺延 / `permanent` 长期 |
| starts_at | INTEGER | 固定周期生效时间（epoch ms） |
| ends_at | INTEGER | 固定周期截止时间（epoch ms） |
| duration_months | INTEGER | rolling 模式有效月数 |
| enabled | INTEGER NOT NULL | 0/1 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
<!-- /SCHEMA:identity_rules -->

<!-- SCHEMA:customer_identities -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| customer_id | INTEGER NOT NULL | → customers.id |
| identity_type_id | INTEGER NOT NULL | → identity_types.id |
| starts_at | INTEGER | 生效时间（epoch ms） |
| ends_at | INTEGER | 截止时间（epoch ms，NULL=长期在期） |
| source | TEXT NOT NULL | `auto` 规则自动同步 / `manual` 人工授予（不被重算冲掉） |
| manual_status | TEXT | 可空 `active`/`expired` 人工强制覆写 |
| evidence_json | TEXT | 自动来源溯源 JSON（dealIds/deliveryIds） |
| note | TEXT | 备注 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
<!-- /SCHEMA:customer_identities -->

只读视图 `v_customer_identities`（实时按 `manual_status` 或 `ends_at IS NULL OR ends_at >= unixepoch()*1000` 推导 `status` = `'active' | 'expired'`，已过滤软删客户与软删身份定义）：

<!-- SCHEMA:v_customer_identities -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER | customer_identities.id |
| customer_id | INTEGER | 客户 id |
| identity_type_id | INTEGER | 身份定义 id |
| identity_code | TEXT | 稳定查询标识（如 `sd_member`） |
| identity_name | TEXT | 展示名（如「女商私董」） |
| group_code | TEXT | 族群标识（如 `sidong`） |
| group_name | TEXT | 族群名（如「私董」） |
| tier | INTEGER | 层级排序 |
| starts_at | INTEGER | 生效时间 |
| ends_at | INTEGER | 截止时间（NULL=长期） |
| source | TEXT | `auto` / `manual` |
| manual_status | TEXT | 人工覆写状态（可空） |
| status |  | 实时状态：`active`（在期）/ `expired`（历史） |
| evidence_json | TEXT | 溯源 JSON |
| note | TEXT | 备注 |
| updated_at | INTEGER | — |
<!-- /SCHEMA:v_customer_identities -->

### 客户权益（K71）

客户已购 / 获赠但尚未交付的服务按**次数**记为权益（`customer_entitlements`），每次核销一行流水（`entitlement_redemptions`，撤销只打标不删行），录入 / 调整 / 核销 / 撤销 / 作废 / 删除全部只追加写入留痕表（`entitlement_events`）。状态实时推导（`voided` > `expired` > `exhausted` > `active`），不落列。**写入只走 REST / `grant` / `redeem` / `revoke`**——SQL 端点对这三张表只读（写一律 403）。

<!-- SCHEMA:customer_entitlements -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| customer_id | INTEGER NOT NULL | → customers.id |
| title | TEXT NOT NULL | 权益名（如「1v1 商业咨询」） |
| total_count | INTEGER NOT NULL | 总次数（≥1） |
| used_count | INTEGER NOT NULL | 已核销次数（≤ total_count，事务内维护） |
| source | TEXT NOT NULL | `deal` 成交转入（有 deal_id）/ `manual` 手工录入 |
| deal_id | INTEGER | 来源成交 → deals.id（可空；核销后自动回填该成交的 delivery_date） |
| product_id | INTEGER | → products.id（可空） |
| delivery_type_id | INTEGER | → delivery_types.id（可空） |
| expires_at | INTEGER | 有效期至，epoch 毫秒（含当天，存 23:59:59.999）；NULL = 长期 |
| voided_at | INTEGER | 作废时间（epoch 毫秒）；NULL = 未作废 |
| void_reason | TEXT | 作废原因 |
| delivery_date_synced | INTEGER NOT NULL | 1 = 本权益已自动回填成交 delivery_date |
| delivery_date_synced_value | INTEGER | 自动回填到成交 delivery_date 的值快照（防覆盖人工值、支持撤销回滚） |
| note | TEXT | 备注 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | 软删（操作记录仍保留） |
<!-- /SCHEMA:customer_entitlements -->

<!-- SCHEMA:entitlement_redemptions -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | 核销流水 id（`revoke` 用它） |
| entitlement_id | INTEGER NOT NULL | → customer_entitlements.id |
| quantity | INTEGER NOT NULL | 本次核销次数（≥1） |
| redeemed_at | INTEGER NOT NULL | 实际使用日期，epoch 毫秒（可补录历史） |
| delivery_id | INTEGER | 关联交付单 → deliveries.id（可空） |
| note | TEXT | 备注 |
| revoked_at | INTEGER | 撤销时间（epoch 毫秒）；NULL = 有效 |
| revoked_by | INTEGER | 撤销人 → users.id |
| revoke_reason | TEXT | 撤销原因（必填） |
| created_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
<!-- /SCHEMA:entitlement_redemptions -->

<!-- SCHEMA:entitlement_events -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| entitlement_id | INTEGER NOT NULL | → customer_entitlements.id |
| customer_id | INTEGER NOT NULL | → customers.id |
| entitlement_title | TEXT NOT NULL | 当时权益名快照 |
| event_type | TEXT NOT NULL | `create` 录入 / `update` 调整 / `redeem` 核销 / `revoke` 撤销核销 / `void` 作废 / `delete` 删除 |
| data_json | TEXT | 事件详情 JSON（update 带 changes 前后值；redeem 带 redemptionId） |
| created_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
<!-- /SCHEMA:entitlement_events -->

只读视图 `v_customer_entitlements`（实时推导 `remaining_count` 与 `status`，已过滤软删客户与软删权益）：

<!-- SCHEMA:v_customer_entitlements -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER | customer_entitlements.id |
| customer_id | INTEGER | 客户 id |
| customer_nickname | TEXT | 客户昵称 |
| title | TEXT | 权益名 |
| total_count | INTEGER | 总次数 |
| used_count | INTEGER | 已核销次数 |
| remaining_count |  | 剩余次数 = MAX(0, total - used) |
| status |  | `active` 待核销 / `exhausted` 已用完 / `expired` 已过期 / `voided` 已作废 |
| source | TEXT | `deal` / `manual` |
| deal_id | INTEGER | 来源成交 |
| product_id | INTEGER | 产品 |
| delivery_type_id | INTEGER | 交付类型 |
| expires_at | INTEGER | 有效期至（NULL = 长期） |
| voided_at | INTEGER | 作废时间 |
| void_reason | TEXT | 作废原因 |
| note | TEXT | 备注 |
| created_at | INTEGER | — |
| updated_at | INTEGER | — |
| created_by | INTEGER | — |
<!-- /SCHEMA:v_customer_entitlements -->

### 资料（K54/K58）

领域模型：资料是**交付的产出物**，挂在交付单上；交付不只有咨询——`delivery_types.kind` 分 `consulting` 咨询 / `activity` 活动 / `circle` 圈子 / `other` 其他（如微博365连麦、线下1v1咨询是 consulting，商业下午茶是 activity：一场 5-6 人，客户走 `delivery_customers`）。匹配关系与库结构一致：`delivery_materials.delivery_id` 是**可空** FK → deliveries.id，NULL = 未关联交付的孤儿（只应作为历史遗留/过渡状态存在）。

<!-- SCHEMA:delivery_materials -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| delivery_id | INTEGER | 可空 FK → deliveries.id；NULL = 未关联交付的孤儿 |
| kind | TEXT NOT NULL | `transcript` 录音文字稿 / `text` 文本资料 / `audio` 音频 / `video` 视频 / `link` 其他链接 / `file` 对象存储 |
| title | TEXT NOT NULL | 必填，标题+说明 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | — |
| object_key | TEXT | 仅 `kind=file`（对象存储 key） |
| content_type | TEXT | 仅 `kind=file` |
| file_size | INTEGER | 仅 `kind=file` |
| original_filename | TEXT | 仅 `kind=file` |
| url | TEXT | 媒体类必填 |
| content | TEXT | **文本类全文**，可上万字 |
| description | TEXT | K63 文字描述（入 FTS；AI 只填空不覆盖人写） |
| folder_id | INTEGER | K63 可空 FK → material_folders.id；NULL = 未分类 |
| image_width / image_height | INTEGER | K63 图片像素宽高（入库自动解析；非图片 NULL） |
| checksum | TEXT | K63 sha256 hex（kind=file 恒算；查重用） |
| ai_status | TEXT | K63 `pending/ready/failed/skipped`；NULL = 从未排队（非图片） |
| enriched_at | INTEGER | K63 AI 识别完成时间 |
<!-- /SCHEMA:delivery_materials -->

<!-- SCHEMA:material_folders -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| parent_id | INTEGER | 自引用，NULL = 根；路径不落库由 API 推导 |
| name | TEXT NOT NULL | 1..100 字，不含 `/`；live 唯一「同级不重名」 |
| created_at/updated_at/created_by/updated_by/deleted_at | — | 审计 + 软删 |
<!-- /SCHEMA:material_folders -->

<!-- SCHEMA:delivery_material_customers -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| material_id | INTEGER PK NOT NULL | → delivery_materials.id |
| customer_id | INTEGER PK NOT NULL | → customers.id |
<!-- /SCHEMA:delivery_material_customers -->

<!-- SCHEMA:delivery_material_tags -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| material_id | INTEGER PK NOT NULL | → delivery_materials.id |
| tag_id | INTEGER PK NOT NULL | → tags.id（material 域） |
| created_at | INTEGER NOT NULL | 审计 |
| created_by | INTEGER | 审计 |
<!-- /SCHEMA:delivery_material_tags -->

组合约束（管理端 Zod 强制，写 SQL 时自觉遵守）：`transcript`/`text` 必须有 `content`，`audio`/`video`/`link` 必须有 `url`，`file` 必须有 `object_key`（**kind=file 走脚本的 `upload` 子命令**（见「用法」），不要手写 SQL 塞二进制——手写 INSERT 没有真实对象存储文件，管理端下载会坏）。

**新增资料先落交付单**（按语义匹配，不限咨询类；**素材库 kind=file 归档除外**——见「素材库」节）：

1. **匹配**：按交付名（deliveries.name）/ 交付类型名 / 起止日期 / 关联客户收窄，查 live 交付单（`deliveries` JOIN `delivery_types`，两边都 `deleted_at IS NULL`）——**按语义直接选最贴合的一条填 `delivery_id`，不问**（多个都像就选重合信号最多的，报告/回复里标注其余候选）；
2. **新建**：没有合适的交付单就新建一条——先查 `delivery_types`（`deleted_at IS NULL AND status='active'`）选语义贴合的类型（kind 不限 consulting，活动/圈子/其他都可以）；连类型都不贴切就用 kind='other' 的通用类型（缺则建），**不要停下来问**。新交付单补审计四列，参与客户走 `delivery_customers`；
3. 不要主动造孤儿资料；只有用户明确说「先不关联交付」时才留 `delivery_id = NULL`。这条约束的是咨询/场次类资料——素材库 kind=file 归档不走本节流程，`delivery_id` 留空是常态。

全文搜索（FTS5，`trigram` 分词，中文子串友好）：

```sql
-- 索引表 delivery_materials_fts 由触发器自动同步（软删的行自动移出索引），不要手写它
SELECT m.id, m.title FROM delivery_materials m
WHERE m.deleted_at IS NULL
  AND m.id IN (SELECT rowid FROM delivery_materials_fts
               WHERE delivery_materials_fts MATCH '"私域运营"');
```

- MATCH token 必须 **≥3 个字符**（trigram），用双引号包裹；短词（如 2 字「咨询」）退回 `LIKE '%咨询%'`（title 和 content 两列）。管理端列表 q 的完整覆盖面 = title/content（FTS 或 LIKE）**OR 资料标签名 OR 文件名（original_filename）OR 关联交付名（deliveries.name，live 交付）**；skill 直写 SQL 搜资料时对齐这个口径（标签名 join `delivery_material_tags`+`tags`，文件名 `m.original_filename LIKE`，交付名 `EXISTS (SELECT 1 FROM deliveries d WHERE d.id = m.delivery_id AND d.deleted_at IS NULL AND d.name LIKE ...)`）。
- 常用过滤：`kind = 'transcript'`、孤儿资料 `delivery_id IS NULL OR NOT EXISTS (SELECT 1 FROM delivery_material_customers mc WHERE mc.material_id = m.id)`、某客户的资料 `JOIN delivery_material_customers mc ON mc.material_id = m.id AND mc.customer_id = ?`、某交付的资料 `m.delivery_id = ?`。
- 写资料时同守则 4 补审计列；软删走 `UPDATE ... SET deleted_at = <now>`（触发器会清 FTS，不用管）。

**资料标签（K58）**：资料词与客户词同在 `tags` 表，按 `domain` 分域（`customer` / `material`），live 唯一按 `(domain, name)`——同名词在两域可以并存，解析时**必须带域**。关联表 `delivery_material_tags`：`(material_id, tag_id)` 复合 PK + `created_at`/`created_by`；**硬删**，无 `deleted_at`（同 customer_tags 形态）。

加标签：按名字解析时带 `AND domain='material'`：

```sql
SELECT id FROM tags WHERE name=? AND domain='material' AND deleted_at IS NULL;
```

同名 live 资料词直接复用；词表没有时**直接建** material 域行（`scope='other'`、`enabled=1`、补 `created_at`/`created_by` 审计列）——与客户词表「先跟用户确认再建行」不同，资料词**免审批**（与管理端资料表单 `newTagNames` 行为一致）。然后：

```sql
INSERT OR IGNORE INTO delivery_material_tags (material_id, tag_id, created_at, created_by) VALUES (?, ?, <now>, <me>);
```

删标签：`DELETE FROM delivery_material_tags WHERE material_id=? AND tag_id=?`（先按名字解析出 `tag_id`，删前向用户复述）。

### 客户维护记录（K55）

销售为每个客户随手记录跟进触点，纯时间线表达客户状态（**不新增 `customers.status` 列**）。一张记录对应一个客户（`customer_id` → `customers.id`），单表标量时间线，**无父子 / 无 M2M / 无多态 / 无 FTS**。

<!-- SCHEMA:customer_maintenance_records -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| customer_id | INTEGER NOT NULL | 必填，指向客户 → customers.id |
| kind | TEXT NOT NULL | 必填，枚举见下 |
| happened_at | INTEGER NOT NULL | 记录对应的时间点，epoch 毫秒，**可回填**补录旧记录，与 created_at 分开 |
| content | TEXT | 自由文本，可空 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | — |
<!-- /SCHEMA:customer_maintenance_records -->

kind 枚举（CHECK 限定）：`follow_up` 跟进 / `status_change` 状态变化 / `lead` 线索 / `note` 备注 / `other` 其他。

**触发与指令**：用户说「**客户跟进**」「**新增客户维护**」「给客户记一条跟进/记录」「客户状态变化」「补一条线索/备注」等，一律走本表**新增一条记录**，不要往 `customers` 塞列。`kind` 按语义取（无需用户说枚举值）：跟进/回访/联系 → `follow_up`；状态变了（改主意/转介绍）→ `status_change`；新意向/线索 → `lead`；随手记 → `note`/`other`。`content` = 用户描述的事；`happened_at` 未说明则用现在，说明「补记周五那次/上次」就给对应时间点（可回填）。一律落在某个 `customer_id` 上——先按昵称找到对应客户，找不到就明确告知。

**产品咨询 / 兴趣 = 线索**：用户说「客户咨询了 XX 产品」「客户对 XX 感兴趣 / 想了解 XX」「问过价格 / 排期 / 怎么报名」这类**意向信号**，一律翻译成「**客户 + 一条 `kind='lead'` 维护记录**」：定位到 `customer_id` 后 INSERT 一条 lead，`content` 写明产品名 / 兴趣点与用户原话要点（如「咨询产品：商业下午茶，问了排期和价格」）。记录表**没有产品 FK**——产品关联写进 `content` 文本即可，不要造关联列，也**不要为此建 deal**（`deals.stage` 只有 gift/paid/refunded/closed 四档成交阶段，没有线索档；建成交是付款/赠送落地后的事）。产品名先按名称在 `products` 里核对，写记录时用产品目录里的正式名称。若用户还想沉淀兴趣画像，可另按「客户标签」一节给该客户打 `scope='interest'` 标签（词表没有先确认再建），记录与标签是两件事，别互相替代。

**写记录约定**：skill 直写 SQL，绕过了 service 层，需手动对齐管理端行为——

- 同守则 4/5：软删只更新 `deleted_at`，不硬删；补 `created_at`/`created_by`、`updated_at`/`updated_by`。
- `kind` 为 `follow_up` / `lead`（跟进/线索）时，**同步刷新该客户的 `customers.last_followed_at`**，取「当前值与本次 `happened_at` 的较大者」——与「最近跟进」展示保持一致。

**实习生令牌**没有 SQL 权限，写记录一律走 REST（服务端自动补审计列、刷新 `last_followed_at`，不用手动对齐）：

```bash
python3 "$SKILL_DIR/scripts/gb-crm.py" POST /api/v1/customers/11/records --json '{"kind":"lead","happenedAt":1760000000000,"content":"咨询产品：商业下午茶，问了排期和价格"}'
```

### 客户信号与洞察词表（K62）

LLM 从客户自由文本（来历/备注/维护记录）抽取的类型化事实，**无人工确认、生效即用**。状态是推导值：`rejected_by` 非空 = 已否决；`superseded_by` 非空 = 已被取代；有效 = 未软删 ∧ 未否决 ∧ 未取代 ∧ (`expires_at` 为空 或 > now)。**查询/否决优先走「客户洞察」一节的端点**；本表直读只用于核对数据，不要手工 INSERT 造信号（抽取任务 `insights-signal-extract` 自动维护，维护记录落库即自动入队重抽）。

<!-- SCHEMA:signal_topics -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| name | TEXT NOT NULL | 归一主题词（「领域/平台+动作或对象」，如 小红书运营；live 唯一） |
| enabled | INTEGER NOT NULL | 0 = 停用（不参与归一/撮合），默认 1 |
| sort | INTEGER NOT NULL | 排序，默认 0 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | 软删（同义词合并 = 软删 + 信号改指） |
<!-- /SCHEMA:signal_topics -->

词表图谱 `signal_topic_relations(topic_id, related_topic_id, source('llm'/'admin'), created_at, created_by)`：LLM 建新词必须同时给 nearest 现有词 → 自动落 related 边；这是撮合两级召回的第二级。

<!-- SCHEMA:customer_signals -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| customer_id | INTEGER NOT NULL | → customers.id |
| type | TEXT NOT NULL | growth 成长/risk 风险/intent 意向/interest_hint 兴趣/need 需求/supply 供给/lifecycle 人生节点/sentiment 情感 |
| topic_id | INTEGER | → signal_topics.id（可空） |
| content | TEXT NOT NULL | 一句话事实摘要 |
| source_type | TEXT NOT NULL | maintenance_record/origin_story/note/transcript/manual |
| source_id | INTEGER | 出处行 id（origin_story/note/manual 为 NULL） |
| source_at | INTEGER NOT NULL | 原文发生时间（epoch ms） |
| mention_count | INTEGER NOT NULL | 同义事实提及次数（跨源合并累加），默认 1 |
| confidence | REAL NOT NULL | LLM 置信度 0-1；人工补录 = 1 |
| superseded_by | INTEGER | 被哪条新信号取代（时间序列不删旧） |
| rejected_by | INTEGER | 随手否决人（可选纠错，非流程） |
| rejected_at | INTEGER | — |
| expires_at | INTEGER | 按 type TTL 推导：intent/need 90 天、risk/sentiment/interest_hint 180 天、supply 365 天、growth/lifecycle 不过期 |
| prompt_version | TEXT NOT NULL | 抽取 prompt 版本（manual 固定 'manual'） |
| extracted_at | INTEGER NOT NULL | 抽取/录入时间 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | 软删（来源记录被删时信号随之软删） |
<!-- /SCHEMA:customer_signals -->

### 客户标签（K45）

<!-- SCHEMA:tags -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| name | TEXT NOT NULL | 必填 |
| scope | TEXT NOT NULL | `identity` 身份 / `stage` 阶段 / `interest` 兴趣 / `other` 其它 |
| sort | INTEGER NOT NULL | 排序 |
| enabled | INTEGER NOT NULL | 0/1 |
| created_at | INTEGER NOT NULL | — |
| updated_at | INTEGER NOT NULL | — |
| created_by | INTEGER | — |
| updated_by | INTEGER | — |
| deleted_at | INTEGER | — |
| domain | TEXT NOT NULL | `customer` 客户 / `material` 资料，缺省 customer；live 唯一按 `(domain, name)`，同名跨域允许 |
<!-- /SCHEMA:tags -->

<!-- SCHEMA:customer_tags -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| customer_id | INTEGER PK NOT NULL | → customers.id |
| tag_id | INTEGER PK NOT NULL | → tags.id（customer 域） |
| created_at | INTEGER NOT NULL | 审计 |
| created_by | INTEGER | 审计 |
<!-- /SCHEMA:customer_tags -->

资料侧的标签词（`domain='material'`）与 `delivery_material_tags` 见上面「资料」一节。

**加标签**：先按名字解析词表 `SELECT id FROM tags WHERE name=? AND domain='customer' AND deleted_at IS NULL`，同名 live 词直接复用；词表没有先跟用户确认再建行（补 `scope`/`enabled=1`/审计列，domain 缺省即 customer）。然后：

```sql
INSERT OR IGNORE INTO customer_tags (customer_id, tag_id, created_at, created_by) VALUES (?, ?, <now>, <me>);
```

**删标签**：join 表唯一允许的硬删——`DELETE FROM customer_tags WHERE customer_id=? AND tag_id=?`（先按名字解析出 `tag_id`，删前向用户复述）。

**实习生令牌**：没有 SQL 权限，只能挂**已有**的词——`GET /api/v1/customers/<id>` 拿 `updatedAt` 与现有 `tags`，再 `PATCH /api/v1/customers/<id> --json '{"tagIds":[<原有…>,<新增…>],"updatedAt":…}'`（`tagIds` 是整表替换，记得带上原有 id）；词表里没有的词建不了，写进报告。

**AI 打标（K46，日常主力，走端点）**：用户说「给客户打标签 / 给我名下的客户打标 / 重新打标这批」时——

```bash
# 批量：按筛选范围创建后台任务（params = 客户列表筛选项，缺省 = 全部 live 客户；串行逐客户一次 LLM 调用）
python3 "$SKILL_DIR/scripts/gb-crm.py" POST /api/v1/background-jobs --json '{"type":"customer-tags-generate-all","params":{"ownerId":3}}'
# 单个客户（同步，直接生效）
python3 "$SKILL_DIR/scripts/gb-crm.py" POST /api/v1/customers/11/tags/generate
```

- params 组合：`q`（昵称/电话模糊）、`ownerId`（某归属人）、`customerType`、`channelId`（来源渠道）、`tagId`（已带某标签）——如「给我名下的打标」用 `{"ownerId":<me>}`。**批量建任务前先复述范围与客户数，用户确认再建**（写操作 + LLM 成本，范围错了白跑）。
- 行为：产出 身份/阶段/兴趣 三类标签与已有手工标签**并集合并**（不覆盖），行业非空则覆盖写回；进度用 `GET /api/v1/background-jobs` 查，失败客户在任务详情 failures 里。
- 权限：customers.update（admin/operator/assistant/实习生单条都可；批量任务另需 jobs 权限，assistant 可建、**实习生 403**）。
- 边界：没有「只打未打标」的过滤——重复跑会对范围内全部客户重打（幂等无害但费 LLM）；点名式小批量（两三个客户）直接逐个 `tags/generate`，别建任务。LLM 未配置 → 批量任务创建即 422、单条 502，如实告知。

### 系统表（别动）

认证用，看一眼结构即可，**不要写**。

<!-- SCHEMA:sessions -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | TEXT PK | — |
| user_id | INTEGER NOT NULL | — |
| created_at | INTEGER NOT NULL | — |
| expires_at | INTEGER NOT NULL | — |
| last_touched_at | INTEGER NOT NULL | — |
| ip | TEXT | — |
| user_agent | TEXT | — |
| impersonated_by | INTEGER | — |
<!-- /SCHEMA:sessions -->

<!-- SCHEMA:api_tokens -->
| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | INTEGER PK | — |
| user_id | INTEGER NOT NULL | — |
| token_hash | TEXT NOT NULL | — |
| token_prefix | TEXT NOT NULL | — |
| scope | TEXT NOT NULL | — |
| name | TEXT | — |
| created_at | INTEGER NOT NULL | — |
| expires_at | INTEGER | 过期时间，epoch 毫秒；NULL = 永不过期（corpus 档，K68） |
| last_used_at | INTEGER | — |
| revoked_at | INTEGER | — |
| revoked_by | INTEGER | — |
<!-- /SCHEMA:api_tokens -->

## 枚举 code → 中文（完整表，对齐 `packages/shared/src/labels.ts`）

- system_role：`admin` 管理员 / `operator` 团队运营 / `assistant` 兼职助手 / `intern` 实习生（语料入库角色，无 SQL 权限，见「实习生令牌」）
- job_title：`ip` IP / `partner` 合伙人 / `ops` 运营 / `assistant` 助理 / `content` 内容 / `other` 其他 / `part_time_helper` 兼职小助手 / `intern` 实习生
- employment_status：`employed` 在职 / `handing_over` 交接中 / `left` 已离职
- account_status：`enabled` 有效 / `disabled` 失效
- customer_type：`guest` 嘉宾 / `customer` 客户 / `company` 企业 / `invite` 邀请 / `partner` 合作伙伴
- social_platform：`wechat_channels` 视频号 / `xiaoyuzhou` 小宇宙 / `xiaohongshu` 小红书 / `weibo` 微博 / `douyin` 抖音 / `other` 其他（K41，客户社交账号）
- platform：`wechat` 微信 / `weibo` 微博 / `xiaohongshu` 小红书 / `douyin` 抖音 / `xiaoyuzhou` 小宇宙 / `other` 其他 / `bilibili` Bilibili / `xigua` 西瓜视频 / `wechat_channels` 微信视频号
- channel_type：`private` 私域 / `public` 公域 / `private_assistant` 私域助手号 / `public_assistant` 公域助手号 / `fixed_wechat` 固定微信
- account_type：`public_account` 公域账号 / `private_assistant` 私域助手号 / `fixed_wechat` 固定微信 / `wechat_group` 微信群 / `weibo_group` 微博群 / `xhs_group` 小红书群
- channel status：`operating` 运营中 / `paused` 暂停 / `pending` 待开通
- product_type：`c_consulting` C端咨询 / `b_consulting` B端咨询 / `ad_coop` 广告合作 / `content_coop` 内容合作 / `knowledge` 知识付费 / `circle_sub` 圈子订阅 / `campaign` 运营活动 / `team_delivery` 团队交付
- product status：`on_sale` 在售 / `off_sale` 停售 / `in_dev` 开发中
- deal stage：`gift` 赠送 / `paid` 已付款 / `refunded` 退款 / `closed` 已关闭
- entitlement（K71）status：`active` 待核销 / `exhausted` 已用完 / `expired` 已过期 / `voided` 已作废；source：`deal` 成交转入 / `manual` 手工录入；event type：`create` 录入权益 / `update` 调整权益 / `redeem` 核销权益 / `revoke` 撤销核销 / `void` 作废权益 / `delete` 删除权益
- deliverable dimension：`project` 项目 / `customer` 客户
- delivery_type kind：`consulting` 咨询类 / `activity` 活动类 / `circle` 圈子类 / `other` 其他类；status：`active` 有效 / `inactive` 失效
- material kind（K54/K57）：`transcript` 录音文字稿 / `text` 文本资料 / `audio` 音频 / `video` 视频 / `link` 其他链接 / `file` 对象存储
- maintenance kind（K55）：`follow_up` 跟进 / `status_change` 状态变化 / `lead` 线索 / `note` 备注 / `other` 其他
- signal type（K62）：`growth` 成长信号 / `risk` 风险信号 / `intent` 明确意向 / `interest_hint` 兴趣提示 / `need` 需求 / `supply` 供给 / `lifecycle` 人生节点 / `sentiment` 情感倾向；source_type：`maintenance_record` 维护记录 / `origin_story` 来历 / `note` 备注 / `transcript` 场次语料 / `manual` 人工补录

对用户列出结果时用昵称/名称与中文 label，不要甩一堆 id 和 code；需要跟进时再附 id。

## 通用 HTTP（备用，非主路径）

REST 资源路由仍服务 web 管理端。SQL 端点做不到的事（如撤销令牌）可用通用形式；**实习生令牌的主路径就是这一节**（见「实习生令牌」）：

```bash
python3 "$SKILL_DIR/scripts/gb-crm.py" GET /api/v1/auth/tokens
python3 "$SKILL_DIR/scripts/gb-crm.py" DELETE /api/v1/auth/tokens/3
python3 "$SKILL_DIR/scripts/gb-crm.py" GET /api/v1/customers q=闪光 pageSize=50
python3 "$SKILL_DIR/scripts/gb-crm.py" GET /api/v1/customers/lookup q=闪光          # 实习生：点查（≥2 字、≤10 条、联系方式脱敏）
python3 "$SKILL_DIR/scripts/gb-crm.py" POST /api/v1/customers --json '{"nickname":"闪光姐","originStory":"下午茶经人介绍"}'
python3 "$SKILL_DIR/scripts/gb-crm.py" GET /api/v1/entitlements/events customerId=101     # 客户权益操作记录
python3 "$SKILL_DIR/scripts/gb-crm.py" GET /api/v1/customers/101/entitlements             # 单客户权益 + 核销流水
python3 "$SKILL_DIR/scripts/gb-crm.py" GET "/api/v1/customers?q=教育&pageSize=50"          # 查询串直接写进路径也行
```

查询参数两种写法等价：跟在路径后面的 `key=value`，或直接写进路径的 `?key=value&…`（可混用）。路径里的中文、空格、`#` 由脚本自动百分号编码，已编码的 `%XX` 不会二次编码，照原样写即可。
