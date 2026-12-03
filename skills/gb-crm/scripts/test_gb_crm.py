#!/usr/bin/env python3
"""gb-crm.py 自测（标准库 unittest，零依赖）：

    python3 skills/gb-crm/scripts/test_gb_crm.py

起一个只记录请求行的本地 HTTP 服务当 CRM，用环境变量 GB_CRM_TOKEN / GB_CRM_BASE_URL 指过去
（不读 ~/.gb-crm/credentials.json），直接调 main() 断言「服务端实际收到了什么」。
"""
from __future__ import annotations

import contextlib
import http.server
import importlib.util
import io
import json
import os
import pathlib
import socket
import sys
import threading
import unittest
from urllib.parse import parse_qsl, urlsplit

SCRIPT = pathlib.Path(__file__).with_name("gb-crm.py")
ENV_KEYS = ("GB_CRM_TOKEN", "GB_CRM_BASE_URL", "GB_CRM_SCOPE")
# 服务端收到的请求：method / target（原始请求行里的路径+查询串）/ authorization / body
HITS: list[dict] = []


def load_cli():
    spec = importlib.util.spec_from_file_location("gb_crm_cli", SCRIPT)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载 {SCRIPT}")
    cli = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cli)
    return cli


class RecordingHandler(http.server.BaseHTTPRequestHandler):
    """只记录请求，固定回 200 {"data":{"ok":true}}"""

    def _handle(self):
        length = int(self.headers.get("Content-Length") or 0)
        HITS.append(
            {
                "method": self.command,
                "target": self.path,
                "authorization": self.headers.get("Authorization"),
                "body": self.rfile.read(length) if length else b"",
            }
        )
        payload = json.dumps({"data": {"ok": True}}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    do_GET = do_POST = do_PATCH = do_DELETE = _handle

    def log_message(self, *_args):
        return


class CliTestCase(unittest.TestCase):
    cli = None
    server = None
    base = ""

    @classmethod
    def setUpClass(cls):
        cls.server = http.server.HTTPServer(("127.0.0.1", 0), RecordingHandler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        cls.cli = load_cli()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        HITS.clear()
        self._saved_env = {key: os.environ.get(key) for key in ENV_KEYS}
        os.environ["GB_CRM_TOKEN"] = "test-token"
        os.environ["GB_CRM_BASE_URL"] = self.base
        os.environ.pop("GB_CRM_SCOPE", None)

    def tearDown(self):
        for key, value in self._saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value

    def run_cli(self, *argv: str, base: str | None = None) -> tuple[int, str, str]:
        """跑一遍 main()，返回 (退出码, stdout, stderr)"""
        if base is not None:
            os.environ["GB_CRM_BASE_URL"] = base
        out, err = io.StringIO(), io.StringIO()
        code = 0
        original_argv = sys.argv
        sys.argv = ["gb-crm.py", *argv]
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                self.cli.main()
        except SystemExit as exc:
            code = exc.code or 0
        finally:
            sys.argv = original_argv
        return code, out.getvalue(), err.getvalue()

    def only_hit(self, code: int, err: str) -> dict:
        self.assertEqual(code, 0, err)
        self.assertEqual(len(HITS), 1, HITS)
        return HITS[0]

    def query_of(self, target: str) -> list[tuple[str, str]]:
        """服务端视角解出来的查询串"""
        return parse_qsl(urlsplit(target).query, keep_blank_values=True)


class GenericRequestTest(CliTestCase):
    """通用 `METHOD PATH key=value`：PATH / 查询参数 / body 怎么落到请求行上"""

    def test_key_value_args_are_urlencoded(self):
        code, _out, err = self.run_cli("GET", "/api/v1/customers", "q=教育", "pageSize=1")
        hit = self.only_hit(code, err)
        self.assertEqual(hit["method"], "GET")
        self.assertEqual(hit["authorization"], "Bearer test-token")
        self.assertEqual(hit["target"], "/api/v1/customers?q=%E6%95%99%E8%82%B2&pageSize=1")
        self.assertEqual(self.query_of(hit["target"]), [("q", "教育"), ("pageSize", "1")])

    def test_chinese_query_written_inside_path_is_encoded(self):
        # 复盘「教育类型的私董有哪些」时踩到：查询串直接写进路径，中文没编码，
        # 请求发不出去却被兜底报成「无法连接」
        code, out, err = self.run_cli("GET", "/api/v1/customers?q=教育&pageSize=1")
        hit = self.only_hit(code, err)
        self.assertEqual(hit["target"], "/api/v1/customers?q=%E6%95%99%E8%82%B2&pageSize=1")
        self.assertEqual(self.query_of(hit["target"]), [("q", "教育"), ("pageSize", "1")])
        self.assertEqual(json.loads(out), {"data": {"ok": True}})

    def test_path_query_and_key_value_args_merge(self):
        code, _out, err = self.run_cli("GET", "/api/v1/customers?q=教育", "pageSize=1")
        hit = self.only_hit(code, err)
        self.assertEqual(hit["target"], "/api/v1/customers?q=%E6%95%99%E8%82%B2&pageSize=1")

    def test_already_encoded_path_is_not_double_encoded(self):
        code, _out, err = self.run_cli("GET", "/api/v1/customers?q=%E6%95%99%E8%82%B2")
        hit = self.only_hit(code, err)
        self.assertEqual(hit["target"], "/api/v1/customers?q=%E6%95%99%E8%82%B2")

    def test_path_encoding(self):
        # (命令行里给的 PATH, 请求行里应出现的 target, 服务端解出的查询串)
        cases = [
            # 空格
            ("/api/v1/customers?q=a b", "/api/v1/customers?q=a%20b", [("q", "a b")]),
            # 落单的 % 是字面量（不是转义），不能让服务端解码时吃掉
            ("/api/v1/customers?q=100%满意", "/api/v1/customers?q=100%25%E6%BB%A1%E6%84%8F", [("q", "100%满意")]),
            # # 不是 fragment 而是关键字的一部分
            ("/api/v1/customers?q=C#", "/api/v1/customers?q=C%23", [("q", "C#")]),
            # 中文路径段
            ("/api/v1/materials/资料", "/api/v1/materials/%E8%B5%84%E6%96%99", []),
            # URL 保留字符原样：分隔符照常生效
            (
                "/api/v1/customers?q=私董,教育&sort=updatedAt&order=desc",
                "/api/v1/customers?q=%E7%A7%81%E8%91%A3,%E6%95%99%E8%82%B2&sort=updatedAt&order=desc",
                [("q", "私董,教育"), ("sort", "updatedAt"), ("order", "desc")],
            ),
        ]
        for path, target, query in cases:
            with self.subTest(path=path):
                HITS.clear()
                code, _out, err = self.run_cli("GET", path)
                hit = self.only_hit(code, err)
                self.assertEqual(hit["target"], target)
                self.assertEqual(self.query_of(hit["target"]), query)

    def test_json_body_is_sent_as_utf8(self):
        code, _out, err = self.run_cli("POST", "/api/v1/customers", "--json", '{"nickname":"未命名客户"}')
        hit = self.only_hit(code, err)
        self.assertEqual(hit["method"], "POST")
        self.assertEqual(hit["target"], "/api/v1/customers")
        self.assertEqual(hit["body"], '{"nickname":"未命名客户"}'.encode("utf-8"))

    def test_connection_error_names_the_exception(self):
        # 连一个没人监听的端口：退出码 1，报错带异常类名，别把编码错误也说成网络问题
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        code, out, err = self.run_cli("GET", "/api/v1/customers", base=f"http://127.0.0.1:{port}")
        self.assertEqual(code, 1)
        self.assertEqual(out, "")
        self.assertEqual(HITS, [])
        self.assertTrue(err.startswith("无法连接（URLError）: "), err)


if __name__ == "__main__":
    unittest.main()
