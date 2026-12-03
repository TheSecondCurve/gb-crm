## 技术栈

- 前端 react
- 后端 nodejs
- 数据库 sqlite 本地即可

## 规范

- 项目严格按照 TDD 的思路进行开发，需要有严格和完善的测试覆盖
- 工程结构模块化，清晰，符合最佳实践

## 仓库规范

- 总是从 dev 分支拉取 feat/fix 来开发，pr 合并，合并后删除功能分支

## Agent 令牌与 Skill（K35）

架构决策见 `docs/design.md` §5「Agent 个人令牌」与 Key Decision K35。这里只写怎么用。

已部署的库若还没有 `api_tokens` 表，先：

```bash
npm run db:migrate
```

### 签发（无需克隆本仓库）

本机要有 `curl` 和 `python3`（macOS 自带；Windows 用 PowerShell 时不需要 python，`login.ps1` 用 .NET HttpClient）。对着**已经跑着的 CRM** 拉脚本：

macOS / Linux：

```bash
curl -fsSL http://<crm-host>/agent/login.sh | sh
```

Windows（PowerShell）：

```powershell
powershell -ExecutionPolicy Bypass -Command "irm http://<crm-host>/agent/login.ps1 | iex"
```

本地开发：

```bash
curl -fsSL http://127.0.0.1:3001/agent/login.sh | sh
```

交互输入用户名、密码、范围（`read` / `write`，默认 read）。写入 `~/.gb-crm/credentials.json`（POSIX 目录 `700`、文件 `600`；Windows 尽力收紧 ACL）。明文 token **不会**打到终端。

非交互：

```bash
GB_CRM_USERNAME=alice GB_CRM_PASSWORD='***' GB_CRM_SCOPE=read \
  curl -fsSL http://<crm-host>/agent/login.sh | sh
```

Windows 非交互（PowerShell）：

```powershell
$env:GB_CRM_USERNAME='alice'; $env:GB_CRM_PASSWORD='***'; $env:GB_CRM_SCOPE='read'; irm http://<crm-host>/agent/login.ps1 | iex
```

覆盖签发地址：`GB_CRM_BASE_URL=http://127.0.0.1:3001`。

凭证文件形状：

```json
{
  "baseUrl": "http://127.0.0.1:3001",
  "token": "gbcrm_ro_…",
  "scope": "read",
  "username": "alice"
}
```

之后请求头：`Authorization: Bearer <token>`。不要把 token 写进 git / skill / 对话。

| 范围 | 能做什么 |
| --- | --- |
| `read` | GET；`POST /api/v1/agent/sql` 的只读语句；可 `DELETE` 自己的 `/api/v1/auth/tokens/:id` |
| `write` | 上面 + 现有 REST 的 POST/PATCH/DELETE（仍受该用户 `can()` 约束）+ agent/sql 写语句（写还需 admin） |

禁用或软删用户会撤销其全部令牌。改自己密码不撤令牌。默认 90 天过期。列表/撤销：`GET` / `DELETE /api/v1/auth/tokens`（Bearer 或 cookie）。

### Skill 包

仓库 `skills/gb-crm/` 是备用包（`SKILL.md` + `scripts/gb-crm.py`），**不会**被 Grok 自动扫描。要用时拷到：

- 本仓库 `.grok/skills/gb-crm/`，或
- 用户目录 `~/.grok/skills/gb-crm/`

Agent 只跑脚本，不要 Read 凭证文件、不要代收密码：

```bash
python3 skills/gb-crm/scripts/gb-crm.py me
python3 skills/gb-crm/scripts/gb-crm.py sql "SELECT id, nickname FROM customers WHERE deleted_at IS NULL LIMIT 20"
```

凭证查找顺序：环境变量 `GB_CRM_TOKEN` + `GB_CRM_BASE_URL`，否则 `~/.gb-crm/credentials.json`。没有文件时脚本退出码 2，并提示跑上面的 `login.sh`。

脚本是零依赖的 HTTP 客户端，PATH 里直接写中文查询串（`GET "/api/v1/customers?q=教育"`）与 `key=value` 写法等价。改动脚本后跑自测（标准库 unittest，CI 也跑）：`python3 skills/gb-crm/scripts/test_gb_crm.py`。

### Skill 远程安装 / 更新（渠道 A，内网 · 免 GitHub）

团队只连内网、访问不了 GitHub 时，由 CRM 服务器直接下发 skill。端点都在 `/agent/*`（不走登录鉴权，信任面同 `/agent/login.sh`）：

| 端点 | 作用 |
| --- | --- |
| `GET /agent/skill/gb-crm/install.sh` | 安装器（shell）：确定目标目录（当前 AGENT + codex/claude 全局）→ 逐个下载 skill → 引导授权 |
| `GET /agent/skill/gb-crm/install.ps1` | 安装器（PowerShell，Windows） |
| `GET /agent/skill/gb-crm/SKILL.md` | skill 主文件 |
| `GET /agent/skill/gb-crm/scripts/gb-crm.py` | python 脚本 |

**对非技术同事，一条命令（回车后输入用户名/密码）**：

macOS / Linux：

```bash
curl -fsSL http://<crm-host>/agent/skill/gb-crm/install.sh | sh
```

Windows（PowerShell）：

```powershell
powershell -ExecutionPolicy Bypass -Command "irm http://<crm-host>/agent/skill/gb-crm/install.ps1 | iex"
```

Windows 组策略禁远程脚本（`irm | iex` 被拦）时，改用「下载后本地执行」两步（已在实际成员机验证可用）。**用相对文件名**：落在当前目录（一定存在；别用 `C:\temp`——那不是 Windows 自带目录，很多机器没有），cmd.exe 与 PowerShell 会话都能直接跑；**与工作台安装器文件名不同**（`gb-crm-skill-install.ps1` / `gb-crm-workbench-install.ps1`），互不覆盖：

```powershell
powershell -Command "irm http://<crm-host>/agent/skill/gb-crm/install.ps1 -OutFile gb-crm-skill-install.ps1"
powershell -ExecutionPolicy Bypass -File gb-crm-skill-install.ps1
```

> 在 cmd.exe 里**不要**写 `$env:TEMP`——那是 PowerShell 语法，cmd 会原样传给 `-File`，报「不支持给定路径的格式」。当前目录不可写时改用 `"%TEMP%\gb-crm-skill-install.ps1"`（`%TEMP%` 系统必有，cmd 展开）；PowerShell 会话里才可写 `$env:TEMP\...`。

安装器行为：校验 `python3`（shell 版；ps1 版探测 `python3`/`python`/`py`，缺则警告仍装文件）→ 确定目标目录并逐个安装（当前 AGENT 项目级 `./.agents/skills` 否则 `~/.agents/skills`，外加 codex 全局 `~/.codex/skills` 与 claude 全局 `~/.claude/skills`）→ 每目录各下载一份 `SKILL.md` + `scripts/gb-crm.py` → shell 版 `chmod +x` → 最后复用 `/agent/login.sh`（或 `/agent/login.ps1`）用用户名/密码签发 PAT，写入 `~/.gb-crm/credentials.json`（POSIX 600；Windows 尽力收紧 ACL）。

**更新 = 重跑同一条命令**：每次重跑都会从服务器现取最新 `install.sh`/`install.ps1` 并覆盖 `SKILL.md`/`gb-crm.py`，安装器本体改动自动生效。若本机已有 `~/.gb-crm/credentials.json`，默认**跳过重复授权**、只更新文件；需要重新签发设 `GB_CRM_FORCE_LOGIN=1`；只装文件不授权用 `GB_CRM_SKIP_LOGIN=1`。

**让 AGENT 替非技术用户装**（把这段话交给对方 AGENT；密码不经 AGENT）：

```
请帮我安装 gb-crm skill：
  macOS/Linux 运行 `curl -fsSL http://<crm-host>/agent/skill/gb-crm/install.sh | sh`；
  Windows 运行 `powershell -ExecutionPolicy Bypass -Command "irm http://<crm-host>/agent/skill/gb-crm/install.ps1 | iex"`，
  若被组策略拦截则改两步（相对文件名，cmd / PowerShell 都能跑）：
  `powershell -Command "irm http://<crm-host>/agent/skill/gb-crm/install.ps1 -OutFile gb-crm-skill-install.ps1"` 再
  `powershell -ExecutionPolicy Bypass -File gb-crm-skill-install.ps1`。
若缺 python3 就告诉我；不要读取或回显 ~/.gb-crm/credentials.json，别让我在对话里输密码。
```

安全：skill 不含任何密钥；凭证只写本地 `~/.gb-crm/credentials.json`(600)；安装器对 `Host` 做白名单校验（非法值回退 `127.0.0.1:3001`，防 shell 注入）。生产容器需将 `skills/` 拷进镜像（`Dockerfile` runtime 阶段 `COPY skills ./skills`，已含）。安装验证：`python3 ~/.agents/skills/gb-crm/scripts/gb-crm.py me` 能回显当前用户。

Agent 数据访问走单一自由 SQL 端点 `POST /api/v1/agent/sql`（仅 Bearer PAT）：`stmt.readonly` 判读写，只读语句任意 scope / 角色放行，写语句必须 admin/operator + write scope；单语句；读上限 1000 行截断——详见 `skills/gb-crm/SKILL.md` 与 design.md K35。REST 资源路由保留给 web 管理端。

**实习生（`system_role=intern`，K69）走 REST，不走 SQL**：安装与签发流程和其它角色一样（同一条安装命令、同一个 `login.sh`），签发时选 `write`。SQL 端点对该角色读写一律 403（在 parse 之前按请求时角色判），语料同步接口同样 403。入库所需的写操作都在 REST 上且受 `can()` 约束：资料 `POST /materials`、`upload`、`PATCH /materials/:id`；客户定位用点查 `GET /customers/lookup?q=…`（≥2 字、≤10 条、联系方式脱敏），新建 `POST /customers`、修改 `PATCH /customers/:id`（都不要带 `ownerId`）；跟进记录 `POST /customers/:id/records`。规则全部写在 `skills/gb-crm/SKILL.md`（0.18.0）的「实习生令牌」节。给实习生排障时先 `gb-crm.py me` 确认 `systemRole`，再对照该节的能力表——大多数 403 是设计如此，不是故障。

「我的客户 / 我的成交」的语义收敛见 `skills/gb-crm/SKILL.md` 工作守则第 2 条：SQL 查询须按当前令牌账号写 `WHERE owner_id = <me 的 id>`；用户说「所有 / 全部 / 名单」则**不加** owner 过滤（助理 / 运营本就可读全量，这一步只是等值过滤，**不是**权限收紧）。

### 工作台安装（K61，成员机）

成员机一条命令装最新 gb-content 快照（授权复用 gb-crm PAT，同一 `~/.gb-crm/credentials.json`；默认装到 `~/闪光团队工作台`，首参或 `GB_WORKBENCH_DIR` 可覆盖；已有凭证自动跳过登录）：

macOS / Linux：

```bash
curl -fsSL http://<crm-host>/agent/workbench/install.sh | sh
```

Windows（PowerShell）：

```powershell
powershell -ExecutionPolicy Bypass -Command "irm http://<crm-host>/agent/workbench/install.ps1 | iex"
```

Windows 组策略禁远程脚本（`irm | iex` 被拦）时，改用「下载后本地执行」两步（已在实际成员机验证可用）。**用相对文件名**：落在当前目录（一定存在；别用 `C:\temp`——那不是 Windows 自带目录，很多机器没有），cmd.exe 与 PowerShell 会话都能直接跑；**与 skill 安装器文件名不同**（`gb-crm-workbench-install.ps1` / `gb-crm-skill-install.ps1`），互不覆盖：

```powershell
powershell -Command "irm http://<crm-host>/agent/workbench/install.ps1 -OutFile gb-crm-workbench-install.ps1"
powershell -ExecutionPolicy Bypass -File gb-crm-workbench-install.ps1
```

> 在 cmd.exe 里**不要**写 `$env:TEMP`——那是 PowerShell 语法，cmd 会原样传给 `-File`，报「不支持给定路径的格式」。当前目录不可写时改用 `"%TEMP%\gb-crm-workbench-install.ps1"`（`%TEMP%` 系统必有，cmd 展开）；PowerShell 会话里才可写 `$env:TEMP\...`。

装完后日常更新**不要**重跑安装器（重跑 = 覆盖重装，本地改动会被覆盖）：运行目标目录里的 sync 脚本（`_工作区仓库/脚本/sync.sh`；Windows 跑同目录 `sync.ps1`——PowerShell 原生，无需 Git Bash / WSL），或对电脑上的 agent 说「同步工作台」。安装器行为细节见 design.md K61 ⑤。
