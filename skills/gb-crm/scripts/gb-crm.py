#!/usr/bin/env python3
"""gb-crm HTTP 客户端：从本机凭证发请求，stdout 只打响应 JSON，不打印 token。"""
from __future__ import annotations

import datetime
import json
import mimetypes
import os
import pathlib
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

CRED_PATH = pathlib.Path.home() / ".gb-crm" / "credentials.json"

# 与服务端 MATERIAL_FILE_MAX_BYTES 对齐：资料文件必须小于 32MB
UPLOAD_MAX_BYTES = 32 * 1024 * 1024
UPLOAD_TIMEOUT = 120
# Content-Disposition 的 RFC 5987 文件名（服务端 contentDisposition() 双 filename 里的带 * 形态）
RE_DISPOSITION_REGEX = "filename\\*=UTF-8''([^;\"]+)"
# 业务日期按北京时间换算（服务端时间戳一律 epoch 毫秒；不依赖运行机器时区）
SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
DAY_MS = 24 * 60 * 60 * 1000
# members 自动翻页的名单上限：每页最多 100 条，1000 条 = 10 次请求；与 SQL 端点读上限一致
MEMBERS_MAX_ROWS = 1000
# PATH 原样写在命令行时保留的字符：URL 保留字符 + 已编码的 %XX（不二次编码）。其余（中文、空格、#）
# 按 UTF-8 百分号编码——urllib 不会代劳：中文拼进路径会在发请求时抛 ascii 编码错误并被兜底报成
# 「无法连接」，# 之后的内容还会被当成 fragment 悄悄丢掉
PATH_SAFE_CHARS = "/?=&%:@!$'()*+,;~"
# 落单的 %（后面不是两位十六进制）是字面量而不是转义
STRAY_PERCENT_RE = re.compile(r"%(?![0-9A-Fa-f]{2})")


def encode_path(path: str) -> str:
    """把命令行里原样给的 PATH 变成能直接发出去的 URL 路径（查询串写在里面也行）"""
    return urllib.parse.quote(STRAY_PERCENT_RE.sub("%25", path), safe=PATH_SAFE_CHARS)


def _login_hint(base: str) -> str:
    if sys.platform == "win32":
        return f'powershell -ExecutionPolicy Bypass -Command "irm {base}/agent/login.ps1 | iex"'
    return f"curl -fsSL {base}/agent/login.sh | sh"


def die(msg: str, code: int = 1) -> None:
    print(msg, file=sys.stderr)
    raise SystemExit(code)


def load_creds() -> tuple[str, str, str | None]:
    token = os.environ.get("GB_CRM_TOKEN") or ""
    base = (os.environ.get("GB_CRM_BASE_URL") or "").rstrip("/")
    scope = os.environ.get("GB_CRM_SCOPE") or None
    if token and base:
        return base, token, scope
    if not CRED_PATH.is_file():
        die(
            "未找到本机令牌。请先签发（会写入 ~/.gb-crm/credentials.json）：\n"
            f"  {_login_hint('http://<crm-host>')}\n"
            "或设置环境变量 GB_CRM_TOKEN 与 GB_CRM_BASE_URL。",
            2,
        )
    try:
        data = json.loads(CRED_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        die(f"无法读取 {CRED_PATH}: {exc}", 2)
    base = base or str(data.get("baseUrl") or "").rstrip("/")
    token = token or str(data.get("token") or "")
    scope = scope or data.get("scope")
    if not base or not token:
        die(f"{CRED_PATH} 缺少 baseUrl 或 token，请重新签发。", 2)
    return base, token, str(scope) if scope else None


def request(
    method: str,
    url: str,
    token: str,
    body: bytes | None,
    content_type: str | None = None,
    timeout: int = 30,
) -> tuple[int, str]:
    req = urllib.request.Request(
        url,
        data=body,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            # urllib 默认 UA（Python-urllib/x.y）会被 Cloudflare Bot Fight Mode 拦 1010
            "User-Agent": "gb-crm-agent/1.0",
            **(
                {"Content-Type": content_type or "application/json"}
                if body is not None
                else {}
            ),
        },
    )
    # 本地 skill 默认跳过 TLS 校验（目标机 python.org 版 Python 无 CA 包；
    # 中间人可拿到 token，勿在不可信网络用）。恢复校验：GB_CRM_INSECURE=0
    handlers: list = [urllib.request.ProxyHandler({})]
    if os.environ.get("GB_CRM_INSECURE", "1") != "0":
        import ssl

        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        handlers.append(urllib.request.HTTPSHandler(context=ctx))
    opener = urllib.request.build_opener(*handlers)
    try:
        with opener.open(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        return exc.code, raw
    except Exception as exc:
        die(f"无法连接（{type(exc).__name__}）: {exc}")


def parse_args(argv: list[str]) -> tuple[str, str, dict[str, str], str | None]:
    if len(argv) < 2 or argv[1] in ("-h", "--help"):
        die(
            "用法:\n"
            "  gb-crm.py me\n"
            "  gb-crm.py identities                     # 查看内部身份标识及在期/历史人数汇总\n"
            "  gb-crm.py members sidong                 # 查在期私董名单（支持族群或子 code，如 sd_founder；q=教育 按关键字沾边筛）\n"
            "  gb-crm.py members sidong status=expired  # 查历史私董（未续费召回池）；status=all 查全部\n"
            "  gb-crm.py entitlements                    # 查待核销权益（status=all 查全部；customerId= / identityGroup=sidong / expiringDays=30）\n"
            "  gb-crm.py grant 101 title=\"1v1 商业咨询\" [count=1] [expires=2027-07-31] [dealId=7]   # 给客户登记权益\n"
            "  gb-crm.py redeem 5 [count=1] [date=2026-12-01] [deliveryId=12]                          # 核销权益\n"
            "  gb-crm.py revoke 3 reason=\"误操作\"                                                       # 撤销一次核销\n"
            "  gb-crm.py sql \"SELECT id, nickname FROM customers WHERE deleted_at IS NULL\"\n"
            "  gb-crm.py upload ./合影.png title=\"现场合影\" description=\"第一排大合影\" folderPath=\"客户A/下午茶\"\n"
            "  gb-crm.py download 3 ./合影.png\n"
            "  gb-crm.py GET /api/v1/customers q=闪光 pageSize=50\n"
            "  gb-crm.py GET \"/api/v1/customers?q=闪光&pageSize=50\"    # 查询串也可直接写进路径（中文自动编码）\n"
            "  gb-crm.py POST /api/v1/customers --json '{\"nickname\":\"未命名客户\"}'\n"
            "  gb-crm.py PATCH /api/v1/customers/1 --json '{\"nickname\":\"x\",\"updatedAt\":1}'\n"
            "  gb-crm.py DELETE /api/v1/customers/1",
            0 if argv[1:] in (["-h"], ["--help"]) else 2,
        )
    if argv[1].lower() in ("me", "whoami"):
        return "GET", "/api/v1/auth/me", {}, None
    if argv[1].lower() == "sql":
        if len(argv) < 3 or not argv[2].strip():
            die("缺少 SQL。用法: gb-crm.py sql \"SELECT ...\"")
        return "POST", "/api/v1/agent/sql", {}, json.dumps(
            {"sql": argv[2]}, ensure_ascii=False
        )
    method = argv[1].upper()
    if len(argv) < 3:
        die("缺少 PATH。")
    path = argv[2]
    if not path.startswith("/"):
        die("PATH 必须以 / 开头，例如 /api/v1/customers")
    query: dict[str, str] = {}
    payload: str | None = None
    rest = argv[3:]
    i = 0
    while i < len(rest):
        arg = rest[i]
        if arg in ("--json", "-d"):
            if i + 1 >= len(rest):
                die("--json 后面需要一段 JSON")
            payload = rest[i + 1]
            i += 2
            continue
        if "=" not in arg or arg.startswith("-"):
            die(f"无法解析参数: {arg}（查询用 key=value，body 用 --json '{{...}}'）")
        k, _, v = arg.partition("=")
        query[k] = v
        i += 1
    return method, path, query, payload


def parse_kv(rest: list[str]) -> dict[str, str]:
    fields: dict[str, str] = {}
    for arg in rest:
        if "=" not in arg or arg.startswith("-"):
            die(f"无法解析参数: {arg}（用 key=value，如 title=\"标题\" deliveryId=12）")
        k, _, v = arg.partition("=")
        fields[k] = v
    return fields


def build_multipart(fields: dict[str, str], file_path: pathlib.Path) -> tuple[bytes, str]:
    boundary = "gbcrm" + os.urandom(12).hex()
    buf = bytearray()
    for k, v in fields.items():
        buf += (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{k}"\r\n'
            f"\r\n{v}\r\n"
        ).encode("utf-8")
    # 文件名按浏览器行为直接放原始 UTF-8（服务端 busboy 按 UTF-8 解码）；
    # 引号/反斜杠/换行会破坏 disposition 解析，替换掉
    filename = re.sub(r'["\\\r\n]', "_", file_path.name) or "file"
    content_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
    buf += (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n"
        f"\r\n"
    ).encode("utf-8")
    buf += file_path.read_bytes()
    buf += f"\r\n--{boundary}--\r\n".encode("utf-8")
    return bytes(buf), f"multipart/form-data; boundary={boundary}"


def report(status: int, text: str, base: str) -> None:
    print(f"HTTP {status}", file=sys.stderr)
    if status == 401:
        print(
            f"令牌无效或已过期。请重新签发（不要把密码发给我）：\n  {_login_hint(base)}",
            file=sys.stderr,
        )
    if text:
        sys.stdout.write(text if text.endswith("\n") else text + "\n")
    raise SystemExit(0 if 200 <= status < 300 else 1)


def cmd_upload(argv: list[str]) -> None:
    if not argv or argv[0] in ("-h", "--help"):
        die(
            "用法: gb-crm.py upload <文件> title=\"标题\" [description=\"描述\"] [folderPath=\"客户A/下午茶\"] "
            "[folderId=5] [deliveryId=12] [customerIds='[3,5]'] [tagIds='[1]'] [newTagNames='[\"词\"]'] [aiEnrich=false]\n"
            "上传本地文件为 kind=file 的资料（POST /api/v1/materials/upload），文件必须小于 32MB。\n"
            "title 必填；customerIds/tagIds/newTagNames 是 JSON 数组字符串；folderPath 逐级缺则自动建文件夹；\n"
            "图片入库自动采宽高+sha256；aiEnrich 缺省开（服务端 AI 识别），agent 自带描述/标签时传 aiEnrich=false 省一次识别。",
            0 if argv[:1] in (["-h"], ["--help"]) else 2,
        )
    file_path = pathlib.Path(argv[0])
    if not file_path.is_file():
        die(f"文件不存在: {file_path}")
    size = file_path.stat().st_size
    if size >= UPLOAD_MAX_BYTES:
        die(f"文件 {size} 字节，资料文件必须小于 32MB，请先压缩/拆分再传。")
    fields = parse_kv(argv[1:])
    if not fields.get("title", "").strip():
        die('缺少 title=...。资料标题必填。')
    base, token, _scope = load_creds()
    body, content_type = build_multipart(fields, file_path)
    status, text = request(
        "POST",
        base + "/api/v1/materials/upload",
        token,
        body,
        content_type=content_type,
        timeout=UPLOAD_TIMEOUT,
    )
    report(status, text, base)


def cmd_download(argv: list[str]) -> None:
    if not argv or argv[0] in ("-h", "--help"):
        die(
            "用法: gb-crm.py download <资料id> [输出路径]\n"
            "下载 kind=file 资料的原文件（GET /api/v1/materials/:id/file?download=1）。\n"
            "输出路径缺省 = 服务端原始文件名（拿不到则 material-<id>）写在当前目录。",
            0 if argv[:1] in (["-h"], ["--help"]) else 2,
        )
    if not re.fullmatch(r"\d+", argv[0]):
        die("第一个参数必须是资料 id（正整数）。")
    material_id = argv[0]
    out_path = pathlib.Path(argv[1]) if len(argv) > 1 else None
    base, token, _scope = load_creds()
    req = urllib.request.Request(
        base + f"/api/v1/materials/{material_id}/file?download=1",
        method="GET",
        headers={"Authorization": f"Bearer {token}", "User-Agent": "gb-crm-agent/1.0"},
    )
    handlers: list = [urllib.request.ProxyHandler({})]
    if os.environ.get("GB_CRM_INSECURE", "1") != "0":
        import ssl

        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        handlers.append(urllib.request.HTTPSHandler(context=ctx))
    opener = urllib.request.build_opener(*handlers)
    try:
        with opener.open(req, timeout=UPLOAD_TIMEOUT) as resp:
            data = resp.read()
            disposition = resp.headers.get("Content-Disposition", "")
    except urllib.error.HTTPError as exc:
        report(exc.code, exc.read().decode("utf-8", "replace"), base)
    except Exception as exc:
        die(f"无法连接（{type(exc).__name__}）: {exc}")
    if out_path is None:
        m = re.search(RE_DISPOSITION_REGEX, disposition)
        name = urllib.parse.unquote(m.group(1)) if m else f"material-{material_id}"
        out_path = pathlib.Path(name)
    out_path.write_bytes(data)
    print(json.dumps({"saved": str(out_path), "bytes": len(data)}, ensure_ascii=False))


def cmd_identities(argv: list[str]) -> None:
    if argv[:1] in (["-h"], ["--help"]):
        die(
            "用法: gb-crm.py identities [--defs]\n"
            "默认调用 GET /api/v1/identities/summary 返回全部内部身份标识（code / groupCode）及在期/历史人数；\n"
            "传 --defs 调用 GET /api/v1/identities?pageSize=100 仅返回定义列表。",
            0,
        )
    base, token, _scope = load_creds()
    path = "/api/v1/identities?pageSize=100" if "--defs" in argv else "/api/v1/identities/summary"
    status, text = request("GET", base + path, token, None)
    report(status, text, base)


def cmd_members(argv: list[str]) -> None:
    if not argv or argv[0] in ("-h", "--help"):
        die(
            "用法: gb-crm.py members <group_or_code> [status=active|expired|all] [q=关键字] [ownerId=1] [pageSize=100] [page=1]\n"
            "按内部身份族群（如 sidong）或细分标识（如 sd_mini / sd_member / sd_founder / sd_advisor）查客户名单。\n"
            "status 默认 active（在期）；expired 查历史（大类自动排除已升级在期者）；all 查全部。\n"
            "q 是模糊搜索（子串，沾边即可）：昵称 / 行业 / 职位 / 城市 / 标签词 / 来历 / 备注，多个词用空格分开（都要命中）。\n"
            "  例：members sidong q=教育            # 在期私董里和教育沾边的（行业或标签带「教育」）\n"
            "      members sidong q=教育 status=all  # 含历史。近义词（教培 / 留学 / 培训）各跑一次再合并去重。\n"
            "默认自动翻页把名单拉全（上限 1000 条）；指定 page=N 则只取该页。",
            0 if argv[:1] in (["-h"], ["--help"]) else 2,
        )
    key = argv[0].strip()
    if not re.fullmatch(r"[a-z][a-z0-9_]{1,39}", key):
        die(f"无效身份标识: {key}（应为小写字母开头的英文 code/groupCode，如 sidong / sd_founder）")
    extra = parse_kv(argv[1:])
    # 只放行客户列表真认识的参数：接口会静默忽略不认识的 query（如 industry=），等于悄悄不过滤
    only_keys(
        extra,
        {
            "status", "identityStatus", "q", "ownerId", "customerType", "tagId", "tagIds",
            "entitlementStatus", "sort", "order", "page", "pageSize",
        },
        "members",
    )
    single_page = "page" in extra
    query: dict[str, str] = {
        "identityKey": key,
        "identityStatus": extra.pop("status", extra.pop("identityStatus", "active")),
        "pageSize": extra.pop("pageSize", "100"),
    }
    query.update(extra)
    base, token, _scope = load_creds()
    rows: list = []
    total = 0
    meta: dict = {}
    page = int(query.get("page", "1"))
    while True:
        query["page"] = str(page)
        url = base + "/api/v1/customers?" + urllib.parse.urlencode(query)
        status, text = request("GET", url, token, None)
        if not 200 <= status < 300:
            report(status, text, base)
        body = json.loads(text)
        rows.extend(body["data"])
        meta = body["meta"]
        total = int(meta["total"])
        if single_page or len(rows) >= total or len(rows) >= MEMBERS_MAX_ROWS:
            break
        page += 1
    print("HTTP 200", file=sys.stderr)
    if len(rows) < total:
        print(
            f"名单未拉全：只返回前 {len(rows)} 条（共 {total} 条），请加条件收敛（如 q= / ownerId=）",
            file=sys.stderr,
        )
    if not single_page:
        meta = {**meta, "page": 1, "pageSize": len(rows)}
    sys.stdout.write(json.dumps({"data": rows, "meta": meta}, ensure_ascii=False) + "\n")


def call(method: str, path: str, body: dict | None = None) -> None:
    base, token, _scope = load_creds()
    payload = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    status, text = request(method, base + path, token, payload)
    report(status, text, base)


def positive_int(value: str, label: str) -> int:
    if not re.fullmatch(r"\d+", value) or int(value) < 1:
        die(f"{label} 必须是正整数: {value}")
    return int(value)


def day_to_ms(day: str, label: str, end_of_day: bool = False) -> int:
    """YYYY-MM-DD → 北京时间当天零点的 epoch ms；end_of_day=True 取当天最后一毫秒。

    「有效期至」是含当天的截止时间，要取 23:59:59.999：服务端按 expires_at < now 判过期，
    存零点会让截止日当天提前过期。
    """
    m = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", day)
    if not m:
        die(f"{label} 格式应为 YYYY-MM-DD: {day}")
    y, mo, d = int(m[1]), int(m[2]), int(m[3])
    try:
        datetime.date(y, mo, d)
    except ValueError as exc:
        die(f"{label} 无效日期 {day}（{exc}）")
    start = (
        int(datetime.datetime(y, mo, d, tzinfo=datetime.timezone.utc).timestamp()) * 1000
        - SHANGHAI_OFFSET_MS
    )
    return start + (DAY_MS - 1 if end_of_day else 0)


def only_keys(fields: dict[str, str], allowed: set[str], cmd: str) -> None:
    # 拼错的 key 不静默丢弃（服务端会剥掉未知字段，等于悄悄少写一个条件）
    unknown = sorted(set(fields) - allowed)
    if unknown:
        die(f"{cmd} 不认识的参数: {', '.join(unknown)}（可用: {', '.join(sorted(allowed))}）")


def cmd_entitlements(argv: list[str]) -> None:
    if argv[:1] in (["-h"], ["--help"]):
        die(
            "用法: gb-crm.py entitlements [status=active|exhausted|expired|voided|all] [customerId=101] "
            "[customerIds='[1,2]'] [identityGroup=sidong] [ownerId=3] [productId=5] [deliveryTypeId=2] [dealId=7] "
            "[expiringDays=30] [q=咨询] [page=1] [pageSize=100]\n"
            "查客户权益台账（GET /api/v1/entitlements）：status 默认 active（待核销）；expiringDays=N 只看 N 天内到期；\n"
            "identityGroup 按内部身份族群筛（如 sidong 私董）。每条带 status / remainingCount / daysUntilExpiry。",
            0,
        )
    fields = parse_kv(argv)
    only_keys(
        fields,
        {
            "status", "customerId", "customerIds", "identityGroup", "ownerId",
            "productId", "deliveryTypeId", "dealId", "expiringDays", "q", "page", "pageSize",
        },
        "entitlements",
    )
    status = fields.pop("status", "active")
    if status not in ("active", "exhausted", "expired", "voided", "all"):
        die(f"status 只能是 active / exhausted / expired / voided / all: {status}")
    query = {"status": status, "pageSize": fields.pop("pageSize", "100")}
    if "expiringDays" in fields:
        query["expiringWithinDays"] = positive_int(fields.pop("expiringDays"), "expiringDays")
    query.update(fields)
    base, token, _scope = load_creds()
    status_code, text = request("GET", base + "/api/v1/entitlements?" + urllib.parse.urlencode(query), token, None)
    report(status_code, text, base)


def cmd_grant(argv: list[str]) -> None:
    if not argv or argv[0] in ("-h", "--help"):
        die(
            "用法: gb-crm.py grant <customerId> title=\"1v1 商业咨询\" [count=1] [expires=2027-07-31] "
            "[dealId=7] [productId=5] [deliveryTypeId=2] [note=\"2026 存量\"]\n"
            "给客户登记权益（POST /api/v1/entitlements）。title 必填；count=总次数（默认 1）；expires=有效期至（含当天，"
            "留空=长期）；\n"
            "dealId 必须属于该客户（录入成交后登记权益时带上，来源记为「成交转入」，核销时自动回填成交的交付日期）。\n"
            "assistant / 实习生无权益写权限（403 属设计如此）。",
            0 if argv[:1] in (["-h"], ["--help"]) else 2,
        )
    customer_id = positive_int(argv[0], "客户 id")
    fields = parse_kv(argv[1:])
    only_keys(fields, {"title", "count", "expires", "dealId", "productId", "deliveryTypeId", "note"}, "grant")
    title = fields.pop("title", "").strip()
    if not title:
        die('缺少 title=...（权益名称必填，如 title="1v1 商业咨询"）')
    if len(title) > 100:
        die(f"title 最长 100 字，现在 {len(title)} 字。")
    body: dict = {"customerId": customer_id, "title": title}
    if "count" in fields:
        count = positive_int(fields.pop("count"), "count")
        if count > 999:
            die(f"count 不能超过 999: {count}")
        body["totalCount"] = count
    if "expires" in fields:
        body["expiresAt"] = day_to_ms(fields.pop("expires"), "expires", end_of_day=True)
    for key in ("dealId", "productId", "deliveryTypeId"):
        if key in fields:
            body[key] = positive_int(fields.pop(key), key)
    if "note" in fields:
        body["note"] = fields.pop("note")
    call("POST", "/api/v1/entitlements", body)


def cmd_redeem(argv: list[str]) -> None:
    if not argv or argv[0] in ("-h", "--help"):
        die(
            "用法: gb-crm.py redeem <entitlementId> [count=1] [date=2026-12-01] [deliveryId=12] [note=\"第一次咨询\"]\n"
            "核销权益（POST /api/v1/entitlements/:id/redeem）：count 不得超过剩余次数（否则 409）；date=实际使用日期"
            "（不填=现在，补录历史填它）；\n"
            "deliveryId=关联交付单（客户须在该交付单中，否则 422）。核销后自动回填关联成交的交付日期。",
            0 if argv[:1] in (["-h"], ["--help"]) else 2,
        )
    entitlement_id = positive_int(argv[0], "权益 id")
    fields = parse_kv(argv[1:])
    only_keys(fields, {"count", "date", "deliveryId", "note"}, "redeem")
    body: dict = {}
    if "count" in fields:
        count = positive_int(fields.pop("count"), "count")
        if count > 999:
            die(f"count 不能超过 999: {count}")
        body["quantity"] = count
    if "date" in fields:
        body["redeemedAt"] = day_to_ms(fields.pop("date"), "date")
    if "deliveryId" in fields:
        body["deliveryId"] = positive_int(fields.pop("deliveryId"), "deliveryId")
    if "note" in fields:
        body["note"] = fields.pop("note")
    call("POST", f"/api/v1/entitlements/{entitlement_id}/redeem", body)


def cmd_revoke(argv: list[str]) -> None:
    if not argv or argv[0] in ("-h", "--help"):
        die(
            "用法: gb-crm.py revoke <redemptionId> reason=\"误操作\"\n"
            "撤销一次核销（POST /api/v1/entitlements/redemptions/:id/revoke）：次数退回余额；redemptionId 是核销流水 id\n"
            "（GET /api/v1/entitlements/:id 的 redemptions[].id，或操作记录 redeem 事件的 redemptionId）。reason 必填，写入操作记录。",
            0 if argv[:1] in (["-h"], ["--help"]) else 2,
        )
    redemption_id = positive_int(argv[0], "核销流水 id")
    fields = parse_kv(argv[1:])
    only_keys(fields, {"reason"}, "revoke")
    reason = fields.get("reason", "").strip()
    if not reason:
        die("缺少 reason=...（撤销原因必填，会写入操作记录）")
    if len(reason) > 200:
        die(f"reason 最长 200 字，现在 {len(reason)} 字。")
    call("POST", f"/api/v1/entitlements/redemptions/{redemption_id}/revoke", {"reason": reason})


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1].lower() == "identities":
        cmd_identities(sys.argv[2:])
        return
    if len(sys.argv) > 1 and sys.argv[1].lower() == "members":
        cmd_members(sys.argv[2:])
        return
    if len(sys.argv) > 1 and sys.argv[1].lower() == "upload":
        cmd_upload(sys.argv[2:])
        return
    if len(sys.argv) > 1 and sys.argv[1].lower() == "download":
        cmd_download(sys.argv[2:])
        return
    for name, handler in (
        ("entitlements", cmd_entitlements),
        ("grant", cmd_grant),
        ("redeem", cmd_redeem),
        ("revoke", cmd_revoke),
    ):
        if len(sys.argv) > 1 and sys.argv[1].lower() == name:
            handler(sys.argv[2:])
            return
    method, path, query, payload = parse_args(sys.argv)
    base, token, _scope = load_creds()
    url = base + encode_path(path)
    if query:
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(query)
    body = None
    if payload is not None:
        try:
            json.loads(payload)
        except json.JSONDecodeError as exc:
            die(f"--json 不是合法 JSON: {exc}")
        body = payload.encode("utf-8")
    status, text = request(method, url, token, body)
    report(status, text, base)


if __name__ == "__main__":
    main()
