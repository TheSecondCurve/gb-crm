// K70 内部身份业务规则（§3 service 层）。
import type {
  CustomerIdentityBatchAssign,
  CustomerIdentityUpsert,
  IdentityRulePatch,
  IdentityRuleWrite,
  IdentityTypeListQuery,
  IdentityTypePatch,
  IdentityTypeWrite,
} from "@gb-crm/shared";

import type { Db } from "../../db/client.js";
import { createAudit, updateAudit, type AuditContext } from "../../lib/audit.js";
import { conflict, notFound, unprocessable } from "../../plugins/error-handler.js";
import {
  assembleIdentitiesByCustomerId,
  assembleIdentityRules,
  assembleIdentityType,
  assembleIdentityTypes,
  computeIdentityStatus,
  type CustomerIdentityDto,
  type IdentityRuleDto,
  type IdentityTypeDto,
} from "./assemble.js";
import {
  deleteCustomerIdentity,
  deleteIdentityRule,
  findDuplicateRule,
  findLiveCustomerIds,
  findLiveDeliveryTypeById,
  findLiveProductById,
  getCustomerIdentity,
  getIdentityRuleById,
  getIdentityTypeByIdAny,
  getLiveIdentityTypeByCode,
  getLiveIdentityTypeByName,
  insertIdentityRule,
  insertIdentityType,
  listAllLiveCustomerIdentityRows,
  listAllLiveIdentityTypes,
  listIdentityRules,
  listIdentityTypes,
  occUpdateIdentityRule,
  occUpdateIdentityType,
  softDeleteIdentityType,
  upsertCustomerIdentity,
} from "./repo.js";
import { recomputeCustomerIdentities, type RecomputeSummary } from "./sync.js";

function inTx<T>(db: Db, fn: (tx: Db) => T): T {
  return db.transaction((tx) => fn(tx as unknown as Db));
}

// ---- 身份定义词表 ----

export function listIdentityTypesResult(
  db: Db,
  query: IdentityTypeListQuery,
): { data: IdentityTypeDto[]; total: number } {
  const { rows, total } = listIdentityTypes(db, query);
  return { data: assembleIdentityTypes(rows), total };
}

export function createIdentityType(
  db: Db,
  body: IdentityTypeWrite,
  ctx: AuditContext,
): IdentityTypeDto {
  if (getLiveIdentityTypeByCode(db, body.code)) {
    throw conflict(`身份标识「${body.code}」已存在`);
  }
  if (getLiveIdentityTypeByName(db, body.name)) {
    throw conflict(`身份名称「${body.name}」已存在`);
  }
  const id = insertIdentityType(db, {
    code: body.code,
    name: body.name,
    groupCode: body.groupCode,
    groupName: body.groupName,
    tier: body.tier,
    enabled: body.enabled ? 1 : 0,
    ...createAudit(ctx),
  });
  return assembleIdentityType(getIdentityTypeByIdAny(db, id)!);
}

const PATCHABLE_TYPE_KEYS = new Set(["name", "groupCode", "groupName", "tier", "enabled"]);

export function patchIdentityType(
  db: Db,
  id: number,
  patch: IdentityTypePatch,
  ctx: AuditContext,
): IdentityTypeDto {
  if (patch.name !== undefined && getLiveIdentityTypeByName(db, patch.name, id)) {
    throw conflict(`身份名称「${patch.name}」已存在`);
  }
  const set: Record<string, unknown> = { ...updateAudit(ctx) };
  for (const [key, value] of Object.entries(patch)) {
    if (key === "updatedAt" || value === undefined) continue;
    if (key === "enabled") {
      set.enabled = value ? 1 : 0;
      continue;
    }
    if (!PATCHABLE_TYPE_KEYS.has(key)) continue;
    set[key] = value;
  }
  const changes = occUpdateIdentityType(db, id, patch.updatedAt, set);
  if (changes === 0) {
    const row = getIdentityTypeByIdAny(db, id);
    if (!row || row.deletedAt !== null) throw notFound("内部身份不存在");
    throw conflict("数据已被他人修改，请刷新后重试", assembleIdentityType(row));
  }
  return assembleIdentityType(getIdentityTypeByIdAny(db, id)!);
}

export function deleteIdentityType(db: Db, id: number, ctx: AuditContext): void {
  const changes = softDeleteIdentityType(db, id, {
    deletedAt: ctx.now,
    ...updateAudit(ctx),
  });
  if (changes === 0) throw notFound("内部身份不存在");
}

// ---- 绑定规则 ----

export function listIdentityRulesResult(db: Db, identityTypeId?: number): IdentityRuleDto[] {
  return assembleIdentityRules(db, listIdentityRules(db, identityTypeId));
}

function assertRuleSemantics(rule: {
  targetType: string;
  validityMode: string;
  startsAt: number | null;
  endsAt: number | null;
  durationMonths: number | null;
}): void {
  if (rule.validityMode === "delivery" && rule.targetType !== "delivery_type") {
    throw unprocessable("「跟随交付单」仅适用于绑定交付类型的规则");
  }
  if (rule.validityMode === "rolling" && (rule.durationMonths == null || rule.durationMonths < 1)) {
    throw unprocessable("「按月滚动」模式必须填写有效月数");
  }
  if (rule.validityMode === "fixed") {
    if (rule.endsAt == null) throw unprocessable("「固定周期」模式必须填写截止日期");
    if (rule.startsAt != null && rule.endsAt < rule.startsAt) {
      throw unprocessable("截止日期不能早于开始日期");
    }
  }
}

export function createIdentityRule(
  db: Db,
  body: IdentityRuleWrite,
  ctx: AuditContext,
): IdentityRuleDto {
  const it = getIdentityTypeByIdAny(db, body.identityTypeId);
  if (!it || it.deletedAt !== null) {
    throw unprocessable("内部身份不存在或已删除");
  }
  if (body.targetType === "product") {
    if (!findLiveProductById(db, body.targetId)) throw unprocessable("关联产品不存在或已删除");
  } else {
    if (!findLiveDeliveryTypeById(db, body.targetId)) {
      throw unprocessable("关联交付类型不存在或已删除");
    }
  }
  if (findDuplicateRule(db, body.identityTypeId, body.targetType, body.targetId)) {
    throw conflict("该身份与目标的绑定规则已存在");
  }
  const id = insertIdentityRule(db, {
    identityTypeId: body.identityTypeId,
    targetType: body.targetType,
    targetId: body.targetId,
    includeGift: body.includeGift ? 1 : 0,
    validityMode: body.validityMode,
    startsAt: body.startsAt ?? null,
    endsAt: body.endsAt ?? null,
    durationMonths: body.durationMonths ?? null,
    enabled: body.enabled ? 1 : 0,
    ...createAudit(ctx),
  });
  return assembleIdentityRules(db, [getIdentityRuleById(db, id)!])[0]!;
}

export function patchIdentityRule(
  db: Db,
  id: number,
  patch: IdentityRulePatch,
  ctx: AuditContext,
): IdentityRuleDto {
  const existing = getIdentityRuleById(db, id);
  if (!existing) throw notFound("绑定规则不存在");

  const nextValidityMode = patch.validityMode ?? existing.validityMode;
  const nextStartsAt = patch.startsAt !== undefined ? patch.startsAt : existing.startsAt;
  const nextEndsAt = patch.endsAt !== undefined ? patch.endsAt : existing.endsAt;
  const nextDurationMonths =
    patch.durationMonths !== undefined ? patch.durationMonths : existing.durationMonths;
  assertRuleSemantics({
    targetType: existing.targetType,
    validityMode: nextValidityMode,
    startsAt: nextStartsAt,
    endsAt: nextEndsAt,
    durationMonths: nextDurationMonths,
  });

  const set: Record<string, unknown> = { ...updateAudit(ctx) };
  if (patch.includeGift !== undefined) set.includeGift = patch.includeGift ? 1 : 0;
  if (patch.validityMode !== undefined) set.validityMode = patch.validityMode;
  if (patch.startsAt !== undefined) set.startsAt = patch.startsAt;
  if (patch.endsAt !== undefined) set.endsAt = patch.endsAt;
  if (patch.durationMonths !== undefined) set.durationMonths = patch.durationMonths;
  if (patch.enabled !== undefined) set.enabled = patch.enabled ? 1 : 0;

  const changes = occUpdateIdentityRule(db, id, patch.updatedAt, set);
  if (changes === 0) {
    const cur = getIdentityRuleById(db, id);
    if (!cur) throw notFound("绑定规则不存在");
    throw conflict("数据已被他人修改，请刷新后重试", assembleIdentityRules(db, [cur])[0]!);
  }
  return assembleIdentityRules(db, [getIdentityRuleById(db, id)!])[0]!;
}

export function deleteIdentityRuleById(db: Db, id: number): void {
  const changes = deleteIdentityRule(db, id);
  if (changes === 0) throw notFound("绑定规则不存在");
}

// ---- 汇总与全量重算 ----

export interface IdentityGroupSummaryDto {
  groupCode: string;
  groupName: string;
  activeCount: number;
  expiredCount: number;
  totalCount: number;
}

export interface IdentityTypeSummaryDto {
  id: number;
  code: string;
  name: string;
  groupCode: string;
  groupName: string;
  tier: number;
  enabled: boolean;
  activeCount: number;
  expiredCount: number;
  totalCount: number;
}

export interface IdentitiesSummaryDto {
  groups: IdentityGroupSummaryDto[];
  identities: IdentityTypeSummaryDto[];
}

export function getIdentitiesSummary(db: Db, now: number): IdentitiesSummaryDto {
  const types = listAllLiveIdentityTypes(db);
  const rows = listAllLiveCustomerIdentityRows(db);

  // 按细分身份统计在期/历史客户集合
  const typeActive = new Map<number, Set<number>>();
  const typeExpired = new Map<number, Set<number>>();

  // 按族群统计：在期客户集合 + 曾拥有该族群的客户集合（历史 = 曾拥有 - 当前在期）
  const groupNameMap = new Map<string, string>();
  const groupActive = new Map<string, Set<number>>();
  const groupEver = new Map<string, Set<number>>();

  for (const t of types) {
    if (!groupNameMap.has(t.groupCode)) groupNameMap.set(t.groupCode, t.groupName);
  }

  for (const r of rows) {
    const status = computeIdentityStatus(r, now);
    if (status === "active") {
      const s = typeActive.get(r.identityTypeId) ?? new Set<number>();
      s.add(r.customerId);
      typeActive.set(r.identityTypeId, s);
      const ga = groupActive.get(r.groupCode) ?? new Set<number>();
      ga.add(r.customerId);
      groupActive.set(r.groupCode, ga);
    } else {
      const s = typeExpired.get(r.identityTypeId) ?? new Set<number>();
      s.add(r.customerId);
      typeExpired.set(r.identityTypeId, s);
    }
    const ge = groupEver.get(r.groupCode) ?? new Set<number>();
    ge.add(r.customerId);
    groupEver.set(r.groupCode, ge);
  }

  const groups: IdentityGroupSummaryDto[] = [];
  for (const [groupCode, groupName] of groupNameMap) {
    const active = groupActive.get(groupCode) ?? new Set<number>();
    const ever = groupEver.get(groupCode) ?? new Set<number>();
    let expiredCount = 0;
    for (const cid of ever) {
      if (!active.has(cid)) expiredCount += 1;
    }
    groups.push({
      groupCode,
      groupName,
      activeCount: active.size,
      expiredCount,
      totalCount: ever.size,
    });
  }

  const identities: IdentityTypeSummaryDto[] = types.map((t) => {
    const activeCount = typeActive.get(t.id)?.size ?? 0;
    const expiredCount = typeExpired.get(t.id)?.size ?? 0;
    return {
      id: t.id,
      code: t.code,
      name: t.name,
      groupCode: t.groupCode,
      groupName: t.groupName,
      tier: t.tier,
      enabled: t.enabled === 1,
      activeCount,
      expiredCount,
      totalCount: activeCount + expiredCount,
    };
  });

  return { groups, identities };
}

export function recomputeAllCustomerIdentities(db: Db, ctx: AuditContext): RecomputeSummary {
  return inTx(db, (tx) => recomputeCustomerIdentities(tx, null, ctx));
}

// ---- 客户级人工赋予 / 移除 / 批量赋予 ----

export function upsertCustomerManualIdentity(
  db: Db,
  customerId: number,
  body: CustomerIdentityUpsert,
  ctx: AuditContext,
): CustomerIdentityDto[] {
  if (!findLiveCustomerIds(db, [customerId]).has(customerId)) {
    throw notFound("客户不存在");
  }
  const it = getIdentityTypeByIdAny(db, body.identityTypeId);
  if (!it || it.deletedAt !== null) {
    throw unprocessable("内部身份不存在或已删除");
  }
  inTx(db, (tx) => {
    const prev = getCustomerIdentity(tx, customerId, body.identityTypeId);
    upsertCustomerIdentity(tx, {
      customerId,
      identityTypeId: body.identityTypeId,
      startsAt: body.startsAt !== undefined ? body.startsAt : (prev?.startsAt ?? null),
      endsAt: body.endsAt !== undefined ? body.endsAt : (prev?.endsAt ?? null),
      source: "manual",
      manualStatus: body.manualStatus !== undefined ? body.manualStatus : (prev?.manualStatus ?? null),
      evidenceJson: prev?.evidenceJson ?? null,
      note: body.note !== undefined ? body.note : (prev?.note ?? null),
      createdAt: prev?.createdAt ?? ctx.now,
      createdBy: prev?.createdBy ?? ctx.userId,
      updatedAt: ctx.now,
      updatedBy: ctx.userId,
    });
  });
  return assembleIdentitiesByCustomerId(db, [customerId], ctx.now).get(customerId) ?? [];
}

export function removeCustomerIdentity(
  db: Db,
  customerId: number,
  identityTypeId: number,
): void {
  if (!findLiveCustomerIds(db, [customerId]).has(customerId)) {
    throw notFound("客户不存在");
  }
  const changes = deleteCustomerIdentity(db, customerId, identityTypeId);
  if (changes === 0) throw notFound("该客户未关联此内部身份");
}

export function batchAssignCustomerIdentities(
  db: Db,
  body: CustomerIdentityBatchAssign,
  ctx: AuditContext,
): { assigned: number } {
  const it = getIdentityTypeByIdAny(db, body.identityTypeId);
  if (!it || it.deletedAt !== null) {
    throw unprocessable("内部身份不存在或已删除");
  }
  const uniqueIds = [...new Set(body.customerIds)];
  const liveIds = findLiveCustomerIds(db, uniqueIds);
  const missing = uniqueIds.filter((id) => !liveIds.has(id));
  if (missing.length > 0) {
    throw unprocessable("部分客户不存在或已删除", [
      { path: "customerIds", message: `无效客户 id: ${missing.join(",")}` },
    ]);
  }
  inTx(db, (tx) => {
    for (const customerId of uniqueIds) {
      const prev = getCustomerIdentity(tx, customerId, body.identityTypeId);
      upsertCustomerIdentity(tx, {
        customerId,
        identityTypeId: body.identityTypeId,
        startsAt: body.startsAt ?? null,
        endsAt: body.endsAt ?? null,
        source: "manual",
        manualStatus: body.manualStatus ?? null,
        evidenceJson: prev?.evidenceJson ?? null,
        note: body.note ?? null,
        createdAt: prev?.createdAt ?? ctx.now,
        createdBy: prev?.createdBy ?? ctx.userId,
        updatedAt: ctx.now,
        updatedBy: ctx.userId,
      });
    }
  });
  return { assigned: uniqueIds.length };
}
