// K69 实习生读接口限速（按用户计数的固定窗口，进程内——单进程 K14/K32）。
// 拆动作已经堵住「一次拿一片」（无 customers.list / 导出 / SQL 端点 / 语料流），
// 这里兜的是「脚本慢慢刷」：超限 429 + warn 日志（谁、撞了哪档）。定位是绊线不是墙——
// 挡得住短时批量抓取，挡不住耐心翻页。
// 只管 system_role='intern' 的 GET / HEAD；挂在 session-auth 之后，按请求时的角色判（降级即时生效）。
import type { FastifyInstance, FastifyRequest } from "fastify";

import { ApiError } from "./error-handler.js";

export interface ReadThrottleBucket {
  readonly name: string;
  /** 对去掉 query 的路径做前缀匹配；按数组顺序取第一个命中的档 */
  readonly match: RegExp;
  readonly perMinute: number;
  readonly perHour: number;
}

/** 三档阈值表；顺序有意义（第一个命中的档生效） */
export type ReadThrottleLimits = readonly ReadThrottleBucket[];

/**
 * 默认三档（顺序有意义：点查先于「/customers/*」）：
 * - 客户点查：量大利薄（联系方式已脱敏），给得宽；
 * - 客户详情（含单客户维护记录）：返回完整联系方式，给得紧；
 * - 其它读接口：资料列表/全文、词表、文件夹、/auth/me。
 * /materials/:id/file 是相册缩略图流量（一页上百张），不计入。
 */
export const DEFAULT_READ_THROTTLE: ReadThrottleLimits = [
  { name: "customerLookup", match: /^\/api\/v1\/customers\/lookup/, perMinute: 120, perHour: 1000 },
  { name: "customerDetail", match: /^\/api\/v1\/customers\//, perMinute: 30, perHour: 300 },
  { name: "other", match: /^\/api\/v1\/(?!materials\/\d+\/file)/, perMinute: 300, perHour: 3000 },
];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const THROTTLED_ROLE = "intern";

interface WindowState {
  minuteKey: number;
  minuteCount: number;
  hourKey: number;
  hourCount: number;
}

export interface ReadThrottleOptions {
  /** 时钟注入（epoch 毫秒），与 buildApp 的 now 同源 */
  now: () => number;
  /** 覆盖三档阈值（测试调小）；缺省 DEFAULT_READ_THROTTLE */
  limits?: ReadThrottleLimits;
}

export function registerReadThrottle(app: FastifyInstance, opts: ReadThrottleOptions): void {
  const buckets = opts.limits ?? DEFAULT_READ_THROTTLE;
  // key = `${档位}:${userId}`；条目数 = 档位 × 实习生数，量级极小，不做淘汰
  const windows = new Map<string, WindowState>();

  app.addHook("onRequest", async (req: FastifyRequest) => {
    if (req.method !== "GET" && req.method !== "HEAD") return;
    const user = req.user;
    if (user === null || user.systemRole !== THROTTLED_ROLE) return;

    const path = req.url.split("?", 1)[0] ?? req.url;
    const bucket = buckets.find((b) => b.match.test(path));
    if (bucket === undefined) return;

    const t = opts.now();
    const minuteKey = Math.floor(t / MINUTE_MS);
    const hourKey = Math.floor(t / HOUR_MS);
    const key = `${bucket.name}:${user.id}`;
    let state = windows.get(key);
    if (state === undefined) {
      state = { minuteKey, minuteCount: 0, hourKey, hourCount: 0 };
      windows.set(key, state);
    }
    // 固定窗口：跨窗口归零（分钟窗口换了，小时窗口未必换）
    if (state.minuteKey !== minuteKey) {
      state.minuteKey = minuteKey;
      state.minuteCount = 0;
    }
    if (state.hourKey !== hourKey) {
      state.hourKey = hourKey;
      state.hourCount = 0;
    }
    state.minuteCount += 1;
    state.hourCount += 1;

    const window = state.minuteCount > bucket.perMinute ? "minute" : state.hourCount > bucket.perHour ? "hour" : null;
    if (window === null) return;

    req.log.warn(
      { userId: user.id, path, bucket: bucket.name, window, perMinute: bucket.perMinute, perHour: bucket.perHour },
      "intern read throttle exceeded",
    );
    throw new ApiError(429, "RATE_LIMITED", "请求过于频繁，请稍后再试", {
      bucket: bucket.name,
      window,
    });
  });
}
