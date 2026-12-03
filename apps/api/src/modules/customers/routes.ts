// /api/v1/customers 路由（§3：routes 只做 Zod、requireCan、HTTP 映射，不写 SQL）。
// - POST 用 customers.create（K69 起 assistant / intern 也可新建）。
// - K31：body 含 ownerId 键（POST 与 PATCH 同规则，键存在即拦，null 也算）追加
//   customers.updateOwners 门槛（assistant / intern 403），对齐 channels 的密钥键预检模式。
// - K69：GET /lookup 点查（customers.lookup）——给「要选人但不能批量取客户」的角色，
//   q 必填且 ≥2 字、每页 ≤10、只回脱敏投影；注册在 /:id 之前。
// 策略唯一来源仍是 shared.can()。
import {
  can,
  customerListQuerySchema,
  customerLookupQuerySchema,
  customerPatchSchema,
  customerWriteSchema,
} from "@gb-crm/shared";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";

import type { Db } from "../../db/client.js";
import { listMeta } from "../../lib/pagination.js";
import { forbidden } from "../../plugins/error-handler.js";
import { requireCan } from "../../plugins/rbac.js";
import { buildCustomersXlsx } from "./export.js";
import {
  createCustomer,
  deleteCustomer,
  exportCustomers,
  generateCustomerTags,
  getCustomerOverviewResult,
  getCustomerResult,
  listCustomersResult,
  lookupCustomersResult,
  patchCustomer,
} from "./service.js";

export interface CustomersRoutesOptions {
  db: Db;
  /** 时钟注入（epoch 毫秒） */
  now: () => number;
  /** K46：LLM 客户端 fetch 注入（测试 mock）；默认全局 fetch */
  llmFetch?: typeof fetch;
}

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });

/** POST / PATCH body 含归属人键 → 还需 customers.updateOwners（K31：assistant / intern ✗） */
const OWNER_KEYS = ["ownerId"] as const;
const requireUpdateOwnersWhenOwnerKeys: preHandlerHookHandler = async (req) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (OWNER_KEYS.some((key) => key in body)) {
    if (!can(req.user?.systemRole ?? null, "customers", "updateOwners")) throw forbidden();
  }
};

export function customersRoutes(app: FastifyInstance, opts: CustomersRoutesOptions): void {
  const { db, now, llmFetch } = opts;
  const auditCtx = (req: { user: { id: number } | null }) => ({
    now: now(),
    userId: req.user!.id, // requireCan 已保证非空
  });

  app.get("/api/v1/customers", { preHandler: requireCan("customers", "list") }, async (req) => {
    const query = customerListQuerySchema.parse(req.query ?? {});
    const { data, total } = listCustomersResult(db, query, now());
    return { data, meta: listMeta(query.page, query.pageSize, total) };
  });

  // 导出 Excel：与列表同一 WHERE（含 q/customerType 等筛选），不分页（注册在 /:id 之前）
  app.get(
    "/api/v1/customers/export.xlsx",
    { preHandler: requireCan("customers", "list") },
    async (req, reply) => {
      const query = customerListQuerySchema.parse(req.query ?? {});
      const buf = await buildCustomersXlsx(exportCustomers(db, query, now()));
      const d = new Date(now());
      const pad = (n: number) => String(n).padStart(2, "0");
      const filename = `客户信息-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.xlsx`;
      return reply
        .header(
          "Content-Type",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        .header(
          "Content-Disposition",
          `attachment; filename="customers.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        )
        .send(buf);
    },
  );

  // K69 点查（关联客户选人用）：q 必填且 ≥2 字、每页 ≤10、只回脱敏投影。注册在 /:id 之前。
  app.get(
    "/api/v1/customers/lookup",
    { preHandler: requireCan("customers", "lookup") },
    async (req) => {
      const query = customerLookupQuerySchema.parse(req.query ?? {});
      const { data, total } = lookupCustomersResult(db, query);
      return { data, meta: listMeta(query.page, query.pageSize, total) };
    },
  );

  app.post(
    "/api/v1/customers",
    { preHandler: [requireCan("customers", "create"), requireUpdateOwnersWhenOwnerKeys] },
    async (req, reply) => {
      const body = customerWriteSchema.parse(req.body ?? {});
      const data = createCustomer(db, body, auditCtx(req));
      return reply.code(201).send({ data });
    },
  );

  app.get("/api/v1/customers/:id", { preHandler: requireCan("customers", "read") }, async (req) => {
    const { id } = idParamSchema.parse(req.params);
    return { data: getCustomerResult(db, id, now()) };
  });

  // K47 客户总览（基本信息 + 统计 + 消费记录 + 当前有效圈子）
  app.get(
    "/api/v1/customers/:id/overview",
    { preHandler: requireCan("customers", "read") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      return { data: getCustomerOverviewResult(db, id, now()) };
    },
  );

  // K46 AI 一键打标：读客户信息 → LLM 生成 → 并集合并直接保存（customers.update 权限）
  app.post(
    "/api/v1/customers/:id/tags/generate",
    { preHandler: requireCan("customers", "update") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      return { data: await generateCustomerTags(db, id, auditCtx(req), { fetchFn: llmFetch }) };
    },
  );

  app.patch(
    "/api/v1/customers/:id",
    { preHandler: [requireCan("customers", "update"), requireUpdateOwnersWhenOwnerKeys] },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      const patch = customerPatchSchema.parse(req.body ?? {});
      return { data: patchCustomer(db, id, patch, auditCtx(req)) };
    },
  );

  app.delete(
    "/api/v1/customers/:id",
    { preHandler: requireCan("customers", "delete") },
    async (req, reply) => {
      const { id } = idParamSchema.parse(req.params);
      deleteCustomer(db, id, auditCtx(req));
      return reply.code(204).send();
    },
  );
}
