// /api/v1/identities 与 /api/v1/customers/:id/identities 路由（§3 routes 层，不写 SQL）。
import {
  customerIdentityBatchAssignSchema,
  customerIdentityUpsertSchema,
  identityRulePatchSchema,
  identityRuleWriteSchema,
  identityTypeListQuerySchema,
  identityTypePatchSchema,
  identityTypeWriteSchema,
} from "@gb-crm/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { Db } from "../../db/client.js";
import { listMeta } from "../../lib/pagination.js";
import { requireCan } from "../../plugins/rbac.js";
import {
  batchAssignCustomerIdentities,
  createIdentityRule,
  createIdentityType,
  deleteIdentityRuleById,
  deleteIdentityType,
  getIdentitiesSummary,
  listIdentityRulesResult,
  listIdentityTypesResult,
  patchIdentityRule,
  patchIdentityType,
  recomputeAllCustomerIdentities,
  removeCustomerIdentity,
  upsertCustomerManualIdentity,
} from "./service.js";

export interface IdentitiesRoutesOptions {
  db: Db;
  now: () => number;
}

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });
const customerIdentityParamSchema = z.object({
  id: z.coerce.number().int().positive(),
  identityTypeId: z.coerce.number().int().positive(),
});
const ruleListQuerySchema = z.object({
  identityTypeId: z.coerce.number().int().positive().optional(),
});

export function identitiesRoutes(app: FastifyInstance, opts: IdentitiesRoutesOptions): void {
  const { db, now } = opts;
  const auditCtx = (req: { user: { id: number } | null }) => ({
    now: now(),
    userId: req.user!.id,
  });

  // 静态路由注册在 /:id 之前
  app.get("/api/v1/identities", { preHandler: requireCan("identities", "list") }, async (req) => {
    const query = identityTypeListQuerySchema.parse(req.query ?? {});
    const { data, total } = listIdentityTypesResult(db, query);
    return { data, meta: listMeta(query.page, query.pageSize, total) };
  });

  // 含客户人数汇总：走 customers.list 门槛（K69 实习生不可探测全库客户规模 → 403）
  app.get(
    "/api/v1/identities/summary",
    { preHandler: requireCan("customers", "list") },
    async () => ({ data: getIdentitiesSummary(db, now()) }),
  );

  // 全量重算存量客户自动身份（admin / operator）
  app.post(
    "/api/v1/identities/recompute",
    { preHandler: requireCan("customers", "updateIdentities") },
    async (req) => ({ data: recomputeAllCustomerIdentities(db, auditCtx(req)) }),
  );

  // 绑定规则 CRUD（读：全角色；写：仅 admin）
  app.get(
    "/api/v1/identities/rules",
    { preHandler: requireCan("identities", "list") },
    async (req) => {
      const { identityTypeId } = ruleListQuerySchema.parse(req.query ?? {});
      return { data: listIdentityRulesResult(db, identityTypeId) };
    },
  );

  app.post(
    "/api/v1/identities/rules",
    { preHandler: requireCan("identities", "create") },
    async (req, reply) => {
      const body = identityRuleWriteSchema.parse(req.body ?? {});
      return reply.code(201).send({ data: createIdentityRule(db, body, auditCtx(req)) });
    },
  );

  app.patch(
    "/api/v1/identities/rules/:id",
    { preHandler: requireCan("identities", "update") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      const patch = identityRulePatchSchema.parse(req.body ?? {});
      return { data: patchIdentityRule(db, id, patch, auditCtx(req)) };
    },
  );

  app.delete(
    "/api/v1/identities/rules/:id",
    { preHandler: requireCan("identities", "delete") },
    async (req, reply) => {
      const { id } = idParamSchema.parse(req.params);
      deleteIdentityRuleById(db, id);
      return reply.code(204).send();
    },
  );

  // 身份定义 CRUD（仅 admin 写）
  app.post(
    "/api/v1/identities",
    { preHandler: requireCan("identities", "create") },
    async (req, reply) => {
      const body = identityTypeWriteSchema.parse(req.body ?? {});
      return reply.code(201).send({ data: createIdentityType(db, body, auditCtx(req)) });
    },
  );

  app.patch(
    "/api/v1/identities/:id",
    { preHandler: requireCan("identities", "update") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      const patch = identityTypePatchSchema.parse(req.body ?? {});
      return { data: patchIdentityType(db, id, patch, auditCtx(req)) };
    },
  );

  app.delete(
    "/api/v1/identities/:id",
    { preHandler: requireCan("identities", "delete") },
    async (req, reply) => {
      const { id } = idParamSchema.parse(req.params);
      deleteIdentityType(db, id, auditCtx(req));
      return reply.code(204).send();
    },
  );

  // 客户级手工授予/更新/移除 & 批量赋予（admin / operator）
  app.post(
    "/api/v1/customers/identities/batch",
    { preHandler: requireCan("customers", "updateIdentities") },
    async (req) => {
      const body = customerIdentityBatchAssignSchema.parse(req.body ?? {});
      return { data: batchAssignCustomerIdentities(db, body, auditCtx(req)) };
    },
  );

  app.put(
    "/api/v1/customers/:id/identities",
    { preHandler: requireCan("customers", "updateIdentities") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      const body = customerIdentityUpsertSchema.parse(req.body ?? {});
      return { data: upsertCustomerManualIdentity(db, id, body, auditCtx(req)) };
    },
  );

  app.delete(
    "/api/v1/customers/:id/identities/:identityTypeId",
    { preHandler: requireCan("customers", "updateIdentities") },
    async (req, reply) => {
      const { id, identityTypeId } = customerIdentityParamSchema.parse(req.params);
      removeCustomerIdentity(db, id, identityTypeId);
      return reply.code(204).send();
    },
  );
}
