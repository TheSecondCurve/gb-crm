// /api/v1/entitlements 路由（§3 routes 层：只做 Zod、requireCan、HTTP 映射，不写 SQL）。
// RBAC（K71）：admin/operator 全量；assistant 只读（list/read）；intern 缺席 = deny。
// 核销/撤销/作废挂 update；录入与存量转化挂 create；操作记录查询挂 read。
import {
  entitlementConvertSchema,
  entitlementEventListQuerySchema,
  entitlementListQuerySchema,
  entitlementMatrixCellPatchSchema,
  entitlementMatrixQuerySchema,
  entitlementPatchSchema,
  entitlementRedeemSchema,
  entitlementRevokeSchema,
  entitlementVoidSchema,
  entitlementWriteSchema,
} from "@gb-crm/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import type { Db } from "../../db/client.js";
import { listMeta } from "../../lib/pagination.js";
import { requireCan } from "../../plugins/rbac.js";
import {
  convertDeals,
  convertPreview,
  createEntitlement,
  deleteEntitlement,
  getEntitlementDetailResult,
  getEntitlementSummary,
  listCustomerEntitlementsResult,
  listCustomerRedemptions,
  listEntitlementEventsResult,
  listEntitlementMatrixResult,
  listEntitlementsResult,
  patchEntitlement,
  patchEntitlementMatrixCell,
  redeemEntitlement,
  revokeRedemption,
  voidEntitlement,
} from "./service.js";

export interface EntitlementsRoutesOptions {
  db: Db;
  now: () => number;
}

const idParamSchema = z.object({ id: z.coerce.number().int().positive() });
const redemptionIdParamSchema = z.object({ redemptionId: z.coerce.number().int().positive() });
const customerIdParamSchema = z.object({ id: z.coerce.number().int().positive() });
const matrixCustomerParamSchema = z.object({ customerId: z.coerce.number().int().positive() });
const deleteQuerySchema = z.object({ reason: z.string().trim().max(200).optional() });

export function entitlementsRoutes(app: FastifyInstance, opts: EntitlementsRoutesOptions): void {
  const { db, now } = opts;
  const auditCtx = (req: { user: { id: number } | null }) => ({
    now: now(),
    userId: req.user!.id, // requireCan 已保证非空
  });

  // 静态路由注册在 /:id 之前
  app.get("/api/v1/entitlements", { preHandler: requireCan("entitlements", "list") }, async (req) => {
    const query = entitlementListQuerySchema.parse(req.query ?? {});
    const { data, total } = listEntitlementsResult(db, query, now());
    return { data, meta: listMeta(query.page, query.pageSize, total) };
  });

  // 汇总统计（与列表同筛选口径；按状态全量分桶）
  app.get(
    "/api/v1/entitlements/summary",
    { preHandler: requireCan("entitlements", "list") },
    async (req) => {
      const query = entitlementListQuerySchema.parse({ ...(req.query ?? {}), status: "all" });
      return { data: getEntitlementSummary(db, query, now()) };
    },
  );

  // K73 客户 × 权益矩阵：客户分页 + 全局动态列；PATCH 返回/409 均为完整矩阵行。
  app.get(
    "/api/v1/entitlements/matrix",
    { preHandler: requireCan("entitlements", "list") },
    async (req) => {
      const query = entitlementMatrixQuerySchema.parse(req.query ?? {});
      const { data, columns, total } = listEntitlementMatrixResult(db, query, now());
      return { data, columns, meta: listMeta(query.page, query.pageSize, total) };
    },
  );

  app.patch(
    "/api/v1/entitlements/matrix/:customerId",
    { preHandler: requireCan("entitlements", "update") },
    async (req) => {
      const { customerId } = matrixCustomerParamSchema.parse(req.params);
      const body = entitlementMatrixCellPatchSchema.parse(req.body ?? {});
      return { data: patchEntitlementMatrixCell(db, customerId, body, auditCtx(req)) };
    },
  );

  // 操作记录（append-only 留痕，全局可追溯）
  app.get(
    "/api/v1/entitlements/events",
    { preHandler: requireCan("entitlements", "read") },
    async (req) => {
      const query = entitlementEventListQuerySchema.parse(req.query ?? {});
      const { data, total } = listEntitlementEventsResult(db, query);
      return { data, meta: listMeta(query.page, query.pageSize, total) };
    },
  );

  // 存量转化：预览 + 执行（一次性把历史未交付成交转入权益台账，幂等）
  app.get(
    "/api/v1/entitlements/convert/preview",
    { preHandler: requireCan("entitlements", "create") },
    async () => ({ data: convertPreview(db) }),
  );

  app.post(
    "/api/v1/entitlements/convert",
    { preHandler: requireCan("entitlements", "create") },
    async (req) => ({ data: convertDeals(db, entitlementConvertSchema.parse(req.body ?? {}), auditCtx(req)) }),
  );

  // 撤销核销（按流水 id；路径含字面段，放在 /:id 之前）
  app.post(
    "/api/v1/entitlements/redemptions/:redemptionId/revoke",
    { preHandler: requireCan("entitlements", "update") },
    async (req) => {
      const { redemptionId } = redemptionIdParamSchema.parse(req.params);
      const body = entitlementRevokeSchema.parse(req.body ?? {});
      return { data: revokeRedemption(db, redemptionId, body, auditCtx(req)) };
    },
  );

  app.post(
    "/api/v1/entitlements",
    { preHandler: requireCan("entitlements", "create") },
    async (req, reply) =>
      reply.code(201).send({ data: createEntitlement(db, entitlementWriteSchema.parse(req.body ?? {}), auditCtx(req)) }),
  );

  app.get(
    "/api/v1/entitlements/:id",
    { preHandler: requireCan("entitlements", "read") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      return { data: getEntitlementDetailResult(db, id, now()) };
    },
  );

  app.patch(
    "/api/v1/entitlements/:id",
    { preHandler: requireCan("entitlements", "update") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      return { data: patchEntitlement(db, id, entitlementPatchSchema.parse(req.body ?? {}), auditCtx(req)) };
    },
  );

  app.delete(
    "/api/v1/entitlements/:id",
    { preHandler: requireCan("entitlements", "delete") },
    async (req, reply) => {
      const { id } = idParamSchema.parse(req.params);
      const { reason } = deleteQuerySchema.parse(req.query ?? {});
      deleteEntitlement(db, id, reason, auditCtx(req));
      return reply.code(204).send();
    },
  );

  app.post(
    "/api/v1/entitlements/:id/redeem",
    { preHandler: requireCan("entitlements", "update") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      return { data: redeemEntitlement(db, id, entitlementRedeemSchema.parse(req.body ?? {}), auditCtx(req)) };
    },
  );

  app.post(
    "/api/v1/entitlements/:id/void",
    { preHandler: requireCan("entitlements", "update") },
    async (req) => {
      const { id } = idParamSchema.parse(req.params);
      return { data: voidEntitlement(db, id, entitlementVoidSchema.parse(req.body ?? {}), auditCtx(req)) };
    },
  );

  // 单客户快捷端点：全部权益 + 核销流水（客户总览页 / Skill）
  app.get(
    "/api/v1/customers/:id/entitlements",
    { preHandler: requireCan("entitlements", "list") },
    async (req) => {
      const { id } = customerIdParamSchema.parse(req.params);
      return {
        data: listCustomerEntitlementsResult(db, id, now()),
        redemptions: listCustomerRedemptions(db, id),
      };
    },
  );
}
