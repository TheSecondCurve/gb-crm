// K72 飞书开放平台客户端：tenant_access_token + bitable records/search 全量分页拉取。
// 所有请求走注入的 fetchFn（测试 mock / 生产全局 fetch）；错误统一转 502 UPSTREAM_ERROR 中文报错。
import { upstreamError } from "../../plugins/error-handler.js";
import type { ReadyFeishuDealSyncConfig } from "./config.js";

/** 单页拉取行数（records/search 上限 500） */
const PAGE_SIZE = 500;
const FETCH_TIMEOUT_MS = 20_000;

export interface FeishuRecord {
  recordId: string;
  /** 记录最后更新时间（epoch 毫秒，源端提供） */
  lastModifiedMs: number;
  /** 字段名 → 单元格原始值（类型按飞书字段类型异构，由 sync.ts 的取值工具解析） */
  fields: Record<string, unknown>;
}

interface FetchLike {
  (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
  }>;
}

async function callFeishu(
  url: string,
  init: Parameters<FetchLike>[1],
  fetchFn: FetchLike | undefined,
): Promise<Record<string, unknown>> {
  const call = (fetchFn ?? fetch) as unknown as FetchLike;
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await call(url, {
      ...init,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw upstreamError(`飞书开放平台网络异常：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) {
    throw upstreamError(
      res.status === 401 || res.status === 403
        ? `飞书开放平台鉴权失败（HTTP ${res.status}）：请检查 appId/appSecret 与应用权限（bitable 只读）`
        : `飞书开放平台请求失败（HTTP ${res.status}）`,
    );
  }
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    throw upstreamError("飞书开放平台返回格式异常（非 JSON）");
  }
  return (payload ?? {}) as Record<string, unknown>;
}

/** 飞书业务错误码 → 502（code≠0 都视为上游业务失败，msg 直接透出） */
function assertFeishuCode(payload: Record<string, unknown>, what: string): void {
  const code = payload.code;
  if (typeof code === "number" && code !== 0) {
    const msg = typeof payload.msg === "string" ? payload.msg : "";
    throw upstreamError(`飞书${what}失败（code ${code}）${msg ? `：${msg.slice(0, 200)}` : ""}`);
  }
}

/** tenant_access_token（有效期约 2h；同步任务单轮取一次即可） */
export async function getTenantAccessToken(
  cfg: Pick<ReadyFeishuDealSyncConfig, "baseUrl" | "appId" | "appSecret">,
  fetchFn: FetchLike | undefined,
): Promise<string> {
  const base = cfg.baseUrl.replace(/\/+$/, "");
  const payload = await callFeishu(
    `${base}/open-apis/auth/v3/tenant_access_token/internal`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret }),
    },
    fetchFn,
  );
  assertFeishuCode(payload, "获取 tenant_access_token");
  const token = payload.tenant_access_token;
  if (typeof token !== "string" || token === "") {
    throw upstreamError("飞书开放平台未返回 tenant_access_token");
  }
  return token;
}

/** 全量拉取「成交登记总表」记录（内存分页；表体量小，单轮最多几次请求） */
export async function searchAllRecords(
  cfg: Pick<ReadyFeishuDealSyncConfig, "baseUrl" | "appToken" | "tableId">,
  token: string,
  fetchFn: FetchLike | undefined,
): Promise<FeishuRecord[]> {
  const base = cfg.baseUrl.replace(/\/+$/, "");
  const url = `${base}/open-apis/bitable/v1/apps/${encodeURIComponent(cfg.appToken)}/tables/${encodeURIComponent(cfg.tableId)}/records/search`;
  const out: FeishuRecord[] = [];
  let pageToken: string | undefined;
  for (;;) {
    const payload = await callFeishu(
      url,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ page_size: PAGE_SIZE, ...(pageToken ? { page_token: pageToken } : {}) }),
      },
      fetchFn,
    );
    assertFeishuCode(payload, "拉取多维表记录");
    const data = (payload.data ?? {}) as Record<string, unknown>;
    const items = Array.isArray(data.items) ? (data.items as Record<string, unknown>[]) : [];
    for (const item of items) {
      const recordId = typeof item.record_id === "string" ? item.record_id : "";
      if (recordId === "") continue;
      const lastModified =
        typeof item.last_modified_time === "number"
          ? item.last_modified_time
          : 0;
      out.push({
        recordId,
        lastModifiedMs: lastModified,
        fields: (item.fields ?? {}) as Record<string, unknown>,
      });
    }
    if (data.has_more === true && typeof data.page_token === "string") {
      pageToken = data.page_token;
    } else {
      break;
    }
  }
  return out;
}
