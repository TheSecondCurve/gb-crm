// K51 任务类型注册表：type code → 中文名 + 创建所需业务权限 + params schema + 预检 + 执行器。
// 新增任务类型只需在此注册（未来定时任务也是同一套 type，只是 trigger='scheduled'）。
import {
  bulkTagJobParamsSchema,
  feishuDealSyncJobParamsSchema,
  materialAiEnrichJobParamsSchema,
  materialMetaBackfillJobParamsSchema,
  miniprogramSyncJobParamsSchema,
  signalExtractJobParamsSchema,
  type Action,
  type Resource,
} from "@gb-crm/shared";
import { z } from "zod";

import type { Db } from "../../db/client.js";
import { unprocessable } from "../../plugins/error-handler.js";
import { assertAiReady, runBulkTaggingJob } from "../customers/service.js";
import { runMaterialMetaBackfillJob } from "../materials/backfill.js";
import { enrichMaterial, isAssetsLlmReady } from "../materials/enrich.js";
import { runSignalExtractJob } from "../insights/extract.js";
import { isLlmReady } from "../insights/repo.js";
import { assertFeishuDealSyncReady } from "../feishu-deal-sync/config.js";
import { runFeishuDealSyncJob } from "../feishu-deal-sync/sync.js";
import { assertMiniprogramSyncReady } from "../miniprogram-sync/config.js";
import { runMiniprogramSyncJob } from "../miniprogram-sync/sync.js";
import { runDbBackup, type DbBackupJobResult, uploadBackupToS3 } from "./backup.js";export interface JobProgress {
  processed: number;
  total: number;
  succeeded: number;
  failed: number;
}

export interface JobContext {
  db: Db;
  jobId: number;
  /** 执行审计（createdBy 即任务创建人；createdAt 用 runner 时钟） */
  audit: { now: number; userId: number | null };
  fetchFn?: typeof fetch;
  /** 每迭代前检查：已被取消（status='cancelled'）时返回 true */
  isCancelled: () => boolean;
  /** 写进度（初始 + 每客户后） */
  reportProgress: (p: JobProgress) => void;
  /** 落终态（succeeded/partial/failed/cancelled）+ 可选 result/error；handler 必须恰好调用一次 */
  finish: (
    status: "succeeded" | "partial" | "failed" | "cancelled",
    payload: { result?: unknown; error?: string },
  ) => void;
}

export interface JobTypeDef {
  label: string;
  /** 创建任务时的业务权限（路由层 requireCan(jobs, create) 之外的资源权限，如批量打标 → customers.update） */
  requiredPermission: { resource: Resource; action: Action };
  /**
   * params 的 Zod schema（M11）：创建时校验（非法 → 422 VALIDATION）、执行前由 runner 复验；
   * 缺省 = 不校验（params 原样透传）。
   */
  paramsSchema?: z.ZodType<Record<string, unknown>, z.ZodTypeDef, unknown>;
  /** 创建时预检（422，先于入队）：LLM 就绪 / 参数合法 */
  validate?: (db: Db, params: Record<string, unknown>) => void;
  run: (ctx: JobContext, params: Record<string, unknown>) => Promise<void>;
}

/** 解析并校验任务参数（M11）：未注册 schema 原样返回；失败 → 422 VALIDATION（中文 message + 字段明细） */
export function parseJobParams(
  def: Pick<JobTypeDef, "paramsSchema">,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  if (!def.paramsSchema) return raw;
  const parsed = def.paramsSchema.safeParse(raw);
  if (!parsed.success) {
    throw unprocessable("任务参数不合法", parsed.error.issues.map((i) => ({
      path: i.path.join("."),
      message: i.message,
    })));
  }
  return parsed.data;
}

export const JOB_TYPES: Record<string, JobTypeDef> = {
  "customer-tags-generate-all": {
    label: "全量生成客户标签",
    requiredPermission: { resource: "customers", action: "update" },
    // 列表 WHERE 子集（不含分页，任务不分页全量跑）；strict 拒绝未知键
    paramsSchema: bulkTagJobParamsSchema,
    // 创建时即拦：LLM 未配置/词表空 → 422（执行时还会再校验一次，防排队期间配置被清）
    validate: (db) => {
      assertAiReady(db);
    },
    run: async (ctx, params) => {
      // params 已由 runner 经 parseJobParams 复验过，此处仅收窄类型
      const result = await runBulkTaggingJob(ctx.db, params as never, ctx.audit, {
        fetchFn: ctx.fetchFn,
        isCancelled: ctx.isCancelled,
        onProgress: ctx.reportProgress,
      });
      if (result.cancelled) {
        ctx.finish("cancelled", { result });
        return;
      }
      // 全成功=succeeded；部分失败=partial；全失败=failed
      const status = result.failed === 0 ? "succeeded" : result.succeeded > 0 ? "partial" : "failed";
      ctx.finish(status, { result });
    },
  },
  // K62 客户信号抽取：打包客户文本 bundle → LLM → customer_signals（幂等 ingest）。
  // params：customerId 单客户重抽 / all=true 全量回填 / 缺省 = 扫尾（有记录比最近抽取新的客户）。
  // 夜间扫尾建议在「定时任务」配 cron 调本类型（params 留空），兜住 agent SQL 直写记录的路径。
  "insights-signal-extract": {
    label: "客户信号抽取",
    requiredPermission: { resource: "insights", action: "update" },
    paramsSchema: signalExtractJobParamsSchema as unknown as z.ZodType<Record<string, unknown>, z.ZodTypeDef, unknown>,
    validate: (db) => {
      if (!isLlmReady(db)) {
        throw unprocessable("请先在「系统设置」配置 LLM 服务", [
          { path: "llm", message: "缺少 baseUrl/apiKey/model" },
        ]);
      }
    },
    run: async (ctx, params) => {
      const result = await runSignalExtractJob(
        ctx.db,
        params as { customerId?: number; all?: boolean },
        ctx.audit,
        { fetchFn: ctx.fetchFn, isCancelled: ctx.isCancelled, onProgress: ctx.reportProgress },
      );
      if (result.cancelled) {
        ctx.finish("cancelled", { result });
        return;
      }
      const status = result.failed === 0 ? "succeeded" : result.succeeded > 0 ? "partial" : "failed";
      ctx.finish(status, { result });
    },
  },
  "material-ai-enrich": {
    label: "素材图片 AI 识别",
    requiredPermission: { resource: "materials", action: "update" },
    paramsSchema: materialAiEnrichJobParamsSchema as unknown as z.ZodType<
      Record<string, unknown>,
      z.ZodTypeDef,
      unknown
    >,
    validate: (db) => {
      if (!isAssetsLlmReady(db)) {
        throw unprocessable("请先在「系统设置」配置素材识别 LLM（或系统 LLM）", [
          { path: "llm", message: "assetsLlm 或系统 llm 至少一个完整可用" },
        ]);
      }
    },
    // 单资料一次识别；enrichMaterial 内部已把 ready/skipped/failed 落到资料行 ai_status
    run: async (ctx, params) => {
      const result = await enrichMaterial(
        ctx.db,
        (params as { materialId: number }).materialId,
        ctx.audit,
        { fetchFn: ctx.fetchFn },
      );
      ctx.finish("succeeded", { result });
    },
  },
  // K64 小程序客户同步：CRM 侧拉模式——经小程序后端 /agent/sql（read 档 PAT）按水印增量拉
  // users，upsert 进 customers（openid → phone 链接 → 新建；只填空不覆盖人工值；软删不复活）。
  // 连接配置在 system_configs code='miniprogramSync'（含水印），创建/执行两侧都校验就绪。
  // params：full=true 重置水印全量重扫（幂等）；缺省增量。日常由「定时任务」配 cron 调度。
  "miniprogram-users-sync": {
    label: "小程序客户同步",
    requiredPermission: { resource: "customers", action: "create" },
    paramsSchema: miniprogramSyncJobParamsSchema,
    validate: (db) => {
      assertMiniprogramSyncReady(db);
    },
    run: async (ctx, params) => {
      const result = await runMiniprogramSyncJob(
        ctx.db,
        params as { full?: boolean },
        ctx.audit,
        { fetchFn: ctx.fetchFn, isCancelled: ctx.isCancelled, onProgress: ctx.reportProgress },
      );
      if (result.cancelled) {
        ctx.finish("cancelled", { result });
        return;
      }
      const succeeded = result.created + result.linked + result.filled;
      const status =
        result.failed === 0 ? "succeeded" : succeeded > 0 ? "partial" : "failed";
      ctx.finish(status, { result });
    },
  },
  // K72 飞书成交同步：CRM 侧拉模式——经飞书开放平台 bitable records/search 全量拉
  // 「成交登记总表」，按 last_modified_time 水位跳过未变更行，upsert 进 deals
  // （source_ref 结构化 1:1 → order_no 收养 → 新建 stage=paid；客户只按手机号匹配，
  //  匹配不上挂起绝不自动建客户；产品经 productMap 归一；飞书拥有金额/日期/订单号/备注，
  //  productId/ownerId 只填空，deliveryDate 只填空不碰 K71 协调）。
  // 连接配置在 system_configs code='feishuDealSync'（含水印），创建/执行两侧都校验就绪。
  // params：full=true 忽略水位全量重扫（幂等）；缺省增量。日常由「定时任务」配 cron 调度。
  "feishu-deals-sync": {
    label: "飞书成交同步",
    requiredPermission: { resource: "deals", action: "create" },
    paramsSchema: feishuDealSyncJobParamsSchema,
    validate: (db) => {
      assertFeishuDealSyncReady(db);
    },
    run: async (ctx, params) => {
      const result = await runFeishuDealSyncJob(
        ctx.db,
        params as { full?: boolean; syncMissingRefunds?: boolean },
        ctx.audit,
        { fetchFn: ctx.fetchFn, isCancelled: ctx.isCancelled, onProgress: ctx.reportProgress },
      );
      if (result.cancelled) {
        ctx.finish("cancelled", { result });
        return;
      }
      const succeeded = result.created + result.updated + result.adopted;
      let status: "succeeded" | "partial" | "failed";
      if (result.failed === 0 && result.pending === 0) status = "succeeded";
      else if (succeeded > 0 || result.skippedDeleted > 0) status = "partial";
      else status = "failed";
      ctx.finish(status, { result });
    },
  },
  // K63 存量素材元数据回填：老 kind=file 行补 checksum/图片宽高（可 enrich=true 顺带排队 AI 识别）。
  // 一次性手动任务；未配置资料存储 → 422。
  "material-file-meta-backfill": {
    label: "素材元数据回填",
    requiredPermission: { resource: "materials", action: "update" },
    paramsSchema: materialMetaBackfillJobParamsSchema as unknown as z.ZodType<
      Record<string, unknown>,
      z.ZodTypeDef,
      unknown
    >,
    run: async (ctx, params) => {
      const result = await runMaterialMetaBackfillJob(
        ctx.db,
        params as { enrich?: boolean },
        ctx.audit,
        { fetchFn: ctx.fetchFn, isCancelled: ctx.isCancelled },
      );
      const status = result.failed === 0 ? "succeeded" : result.updated > 0 ? "partial" : "failed";
      ctx.finish(status, { result });
    },
  },
  // 数据库备份：仅 admin（system.update）。备份到 <数据库目录>/backups/，gzip + 滚动保留 7 份；
  // K53：配置了启用的 S3 远程存储则再上传一份（覆盖单对象 gb-crm-latest.sqlite.gz），
  // 上传失败 → partial（本地备份不受影响）；一次性任务，进度 total=1。
  // 日常备份由管理员在「定时任务」tab 配 cron 调度。
  "db-backup": {
    label: "数据库备份",
    requiredPermission: { resource: "system", action: "update" },
    run: async (ctx) => {
      ctx.reportProgress({ processed: 0, total: 1, succeeded: 0, failed: 0 });
      if (ctx.isCancelled()) {
        ctx.finish("cancelled", {});
        return;
      }
      const backup = await runDbBackup(ctx.db.$client, ctx.audit.now);
      const remote = await uploadBackupToS3(ctx.db, backup.file, { fetchFn: ctx.fetchFn });
      const result: DbBackupJobResult = { ...backup, remote };
      const remoteFailed = remote !== null && !remote.ok;
      ctx.reportProgress({
        processed: 1,
        total: 1,
        succeeded: remoteFailed ? 0 : 1,
        failed: remoteFailed ? 1 : 0,
      });
      ctx.finish(remoteFailed ? "partial" : "succeeded", { result });
    },
  },
};

/** 未注册的 type → undefined（创建 422 / 执行 failed） */
export function getJobType(type: string): JobTypeDef | undefined {
  return JOB_TYPES[type];
}
