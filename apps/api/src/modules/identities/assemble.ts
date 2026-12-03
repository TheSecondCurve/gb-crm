// K70 内部身份 DTO 装配（camelCase；状态按 now 实时推导，与 v_customer_identities 一致）。
import type {
  IdentityRuleTargetType,
  IdentitySource,
  IdentityStatus,
  IdentityValidityMode,
} from "@gb-crm/shared";

import type { Db } from "../../db/client.js";
import {
  findLiveDeliveryTypeNames,
  findLiveProductNames,
  listAllLiveIdentityTypes,
  listCustomerIdentityRows,
  type CustomerIdentityJoinedRow,
  type IdentityRuleRow,
  type IdentityTypeRow,
} from "./repo.js";

export interface IdentityTypeDto {
  id: number;
  code: string;
  name: string;
  groupCode: string;
  groupName: string;
  tier: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface IdentityRuleDto {
  id: number;
  identityTypeId: number;
  identityCode: string | null;
  identityName: string | null;
  targetType: IdentityRuleTargetType;
  targetId: number;
  targetName: string | null;
  includeGift: boolean;
  validityMode: IdentityValidityMode;
  startsAt: number | null;
  endsAt: number | null;
  durationMonths: number | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CustomerIdentityEvidenceDto {
  dealIds: number[];
  deliveryIds: number[];
}

export interface CustomerIdentityDto {
  id: number;
  identityTypeId: number;
  code: string;
  name: string;
  groupCode: string;
  groupName: string;
  tier: number;
  status: IdentityStatus;
  startsAt: number | null;
  endsAt: number | null;
  source: IdentitySource;
  manualStatus: IdentityStatus | null;
  evidence: CustomerIdentityEvidenceDto | null;
  note: string | null;
  updatedAt: number;
}

/** 单条身份在期/历史实时判定（唯一真相逻辑） */
export function computeIdentityStatus(
  row: { manualStatus: string | null; endsAt: number | null },
  now: number,
): IdentityStatus {
  if (row.manualStatus === "active" || row.manualStatus === "expired") return row.manualStatus;
  return row.endsAt === null || row.endsAt >= now ? "active" : "expired";
}

function parseEvidence(raw: string | null): CustomerIdentityEvidenceDto | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw) as { dealIds?: unknown; deliveryIds?: unknown };
    const dealIds = Array.isArray(obj.dealIds)
      ? obj.dealIds.filter((x): x is number => typeof x === "number")
      : [];
    const deliveryIds = Array.isArray(obj.deliveryIds)
      ? obj.deliveryIds.filter((x): x is number => typeof x === "number")
      : [];
    return { dealIds, deliveryIds };
  } catch {
    return null;
  }
}

export function assembleIdentityType(row: IdentityTypeRow): IdentityTypeDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    groupCode: row.groupCode,
    groupName: row.groupName,
    tier: row.tier,
    enabled: row.enabled === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function assembleIdentityTypes(rows: readonly IdentityTypeRow[]): IdentityTypeDto[] {
  return rows.map(assembleIdentityType);
}

export function assembleIdentityRules(db: Db, rows: readonly IdentityRuleRow[]): IdentityRuleDto[] {
  if (rows.length === 0) return [];
  const types = new Map(listAllLiveIdentityTypes(db).map((t) => [t.id, t]));
  const productIds = rows.filter((r) => r.targetType === "product").map((r) => r.targetId);
  const dtIds = rows.filter((r) => r.targetType === "delivery_type").map((r) => r.targetId);
  const productNames = findLiveProductNames(db, productIds);
  const dtNames = findLiveDeliveryTypeNames(db, dtIds);

  return rows.map((r) => {
    const it = types.get(r.identityTypeId);
    const targetName =
      r.targetType === "product"
        ? (productNames.get(r.targetId) ?? null)
        : (dtNames.get(r.targetId) ?? null);
    return {
      id: r.id,
      identityTypeId: r.identityTypeId,
      identityCode: it?.code ?? null,
      identityName: it?.name ?? null,
      targetType: r.targetType as IdentityRuleTargetType,
      targetId: r.targetId,
      targetName,
      includeGift: r.includeGift === 1,
      validityMode: r.validityMode as IdentityValidityMode,
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      durationMonths: r.durationMonths,
      enabled: r.enabled === 1,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
}

export function toCustomerIdentityDto(
  row: CustomerIdentityJoinedRow,
  now: number,
): CustomerIdentityDto {
  return {
    id: row.id,
    identityTypeId: row.identityTypeId,
    code: row.code,
    name: row.name,
    groupCode: row.groupCode,
    groupName: row.groupName,
    tier: row.tier,
    status: computeIdentityStatus(row, now),
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    source: row.source as IdentitySource,
    manualStatus: (row.manualStatus as IdentityStatus | null) ?? null,
    evidence: parseEvidence(row.evidenceJson),
    note: row.note,
    updatedAt: row.updatedAt,
  };
}

/** 按客户 ID 批量装配身份列表（在期在前、同状态按 tier 降序） */
export function assembleIdentitiesByCustomerId(
  db: Db,
  customerIds: readonly number[],
  now: number,
): Map<number, CustomerIdentityDto[]> {
  const map = new Map<number, CustomerIdentityDto[]>();
  const rows = listCustomerIdentityRows(db, customerIds);
  for (const r of rows) {
    const dto = toCustomerIdentityDto(r, now);
    const list = map.get(r.customerId) ?? [];
    list.push(dto);
    map.set(r.customerId, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => {
      if (a.status !== b.status) return a.status === "active" ? -1 : 1;
      if (a.tier !== b.tier) return b.tier - a.tier;
      return a.code.localeCompare(b.code);
    });
  }
  return map;
}
