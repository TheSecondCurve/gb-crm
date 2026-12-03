// K70 业务设置页「内部身份与自动归属规则」区块：
// - 身份定义词表（支持自由新建/编辑/软删，支持复用已有族群或创建新族群）；
// - 自动绑定规则（产品成交 / 交付类型 → 内部身份，含赠单开关、四种有效期模式，支持统一年度固定起止日）；
// - 一键重算存量客户自动身份（admin / operator）。
import { useMemo, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  can,
  identityRuleTargetTypeLabels,
  identityValidityModeLabels,
  type IdentityRuleTargetType,
  type IdentityValidityMode,
} from "@gb-crm/shared";

import { api, ApiError } from "../api/client";
import type {
  DeliveryTypeDto,
  IdentitiesSummaryDto,
  IdentityRuleDto,
  IdentityTypeDto,
  ProductDto,
} from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { badge } from "../columns/common";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { useToast } from "./Toast";

const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;

/** epoch ms → 上海墙钟 YYYY-MM-DD（供 <input type="date"> 使用） */
export function msToShanghaiDay(ts: number | null | undefined): string {
  if (ts == null) return "";
  const d = new Date(ts + SHANGHAI_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** YYYY-MM-DD → 上海当日 00:00:00.000 或 23:59:59.999 的 UTC epoch ms */
export function shanghaiDayToMs(day: string, edge: "start" | "end"): number | null {
  const trimmed = day.trim();
  if (!trimmed) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const utc =
    edge === "start"
      ? Date.UTC(y, mo, d, 0, 0, 0, 0) - SHANGHAI_OFFSET_MS
      : Date.UTC(y, mo, d, 23, 59, 59, 999) - SHANGHAI_OFFSET_MS;
  return utc;
}

function formatRuleValidity(r: IdentityRuleDto): string {
  if (r.validityMode === "fixed") {
    const s = msToShanghaiDay(r.startsAt) || "—";
    const e = msToShanghaiDay(r.endsAt) || "—";
    return `固定周期：${s} 至 ${e}`;
  }
  if (r.validityMode === "delivery") return "跟随交付单起止日期";
  if (r.validityMode === "rolling") return `按月滚动：${r.durationMonths ?? "—"} 个月（续费顺延）`;
  return "长期有效";
}

export function BusinessIdentitiesSection() {
  const { me } = useAuth();
  const role = me?.systemRole ?? null;
  const showToast = useToast();
  const queryClient = useQueryClient();

  const canRead = can(role, "identities", "list");
  const canManage = can(role, "identities", "create") && can(role, "identities", "update");
  const canDelete = can(role, "identities", "delete");
  const canRecompute = can(role, "customers", "updateIdentities");
  const canSeeSummary = can(role, "customers", "list");

  const [busy, setBusy] = useState(false);
  const [creatingType, setCreatingType] = useState(false);
  const [editingType, setEditingType] = useState<IdentityTypeDto | null>(null);
  const [deletingType, setDeletingType] = useState<IdentityTypeDto | null>(null);
  const [creatingRule, setCreatingRule] = useState(false);
  const [editingRule, setEditingRule] = useState<IdentityRuleDto | null>(null);
  const [deletingRule, setDeletingRule] = useState<IdentityRuleDto | null>(null);

  const { data: identityTypes = [] } = useQuery({
    queryKey: ["identities", "types"],
    enabled: canRead,
    queryFn: async () =>
      (await api.get<{ data: IdentityTypeDto[] }>("/identities?pageSize=100"))?.data ?? [],
  });

  const { data: rules = [] } = useQuery({
    queryKey: ["identities", "rules"],
    enabled: canRead,
    queryFn: async () =>
      (await api.get<{ data: IdentityRuleDto[] }>("/identities/rules"))?.data ?? [],
  });

  const { data: summary } = useQuery({
    queryKey: ["identities", "summary"],
    enabled: canSeeSummary,
    queryFn: async () =>
      (await api.get<{ data: IdentitiesSummaryDto }>("/identities/summary"))?.data ?? null,
  });

  const { data: products = [] } = useQuery({
    queryKey: ["products", "identity-rule-options"],
    enabled: canManage && (creatingRule || editingRule !== null),
    queryFn: async () =>
      (await api.get<{ data: ProductDto[] }>("/products?pageSize=100"))?.data ?? [],
  });

  const { data: deliveryTypes = [] } = useQuery({
    queryKey: ["delivery-types", "identity-rule-options"],
    enabled: canManage && (creatingRule || editingRule !== null),
    queryFn: async () =>
      (await api.get<{ data: DeliveryTypeDto[] }>("/delivery-types?pageSize=100"))?.data ?? [],
  });

  const summaryById = useMemo(
    () => new Map((summary?.identities ?? []).map((s) => [s.id, s])),
    [summary],
  );

  const existingGroups = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of identityTypes) {
      if (!map.has(t.groupCode)) map.set(t.groupCode, t.groupName);
    }
    return [...map.entries()].map(([groupCode, groupName]) => ({ groupCode, groupName }));
  }, [identityTypes]);

  const invalidateAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ["identities"] });
    await queryClient.invalidateQueries({ queryKey: ["customers"] });
  };

  const toastErr = (err: unknown, fallback: string) =>
    showToast(err instanceof ApiError ? err.message : fallback);

  const submitType = async (body: Record<string, unknown>, target: IdentityTypeDto | null) => {
    setBusy(true);
    try {
      if (target) {
        await api.patch(`/identities/${target.id}`, { ...body, updatedAt: target.updatedAt });
      } else {
        await api.post("/identities", body);
      }
      setCreatingType(false);
      setEditingType(null);
      await invalidateAll();
      showToast("已保存内部身份");
    } catch (err) {
      toastErr(err, "保存内部身份失败");
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteType = async () => {
    if (!deletingType) return;
    setBusy(true);
    try {
      await api.delete(`/identities/${deletingType.id}`);
      setDeletingType(null);
      await invalidateAll();
      showToast("已删除内部身份");
    } catch (err) {
      toastErr(err, "删除失败");
    } finally {
      setBusy(false);
    }
  };

  const submitRule = async (body: Record<string, unknown>, target: IdentityRuleDto | null) => {
    setBusy(true);
    try {
      if (target) {
        await api.patch(`/identities/rules/${target.id}`, { ...body, updatedAt: target.updatedAt });
      } else {
        await api.post("/identities/rules", body);
      }
      setCreatingRule(false);
      setEditingRule(null);
      await invalidateAll();
      showToast("已保存绑定规则（可点击「重算存量客户」立即同步历史订单）");
    } catch (err) {
      toastErr(err, "保存绑定规则失败");
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteRule = async () => {
    if (!deletingRule) return;
    setBusy(true);
    try {
      await api.delete(`/identities/rules/${deletingRule.id}`);
      setDeletingRule(null);
      await invalidateAll();
      showToast("已删除绑定规则");
    } catch (err) {
      toastErr(err, "删除规则失败");
    } finally {
      setBusy(false);
    }
  };

  const recomputeAll = async () => {
    setBusy(true);
    try {
      const res = await api.post<{
        data: { upserted: number; removed: number; manualPreserved: number };
      }>("/identities/recompute");
      await invalidateAll();
      const d = res?.data;
      showToast(
        d
          ? `重算完成：更新 ${d.upserted} 条，收回 ${d.removed} 条（保留人工 ${d.manualPreserved} 条）`
          : "已完成存量重算",
      );
    } catch (err) {
      toastErr(err, "重算失败");
    } finally {
      setBusy(false);
    }
  };

  if (!canRead) return null;

  return (
    <>
      <div className="card">
        <div className="card-head">
          <h2>客户内部身份（会籍）</h2>
          <div className="row-actions">
            {canRecompute && (
              <button type="button" disabled={busy} onClick={() => void recomputeAll()}>
                重算存量客户
              </button>
            )}
            {canManage && (
              <button type="button" className="btn-primary" onClick={() => setCreatingType(true)}>
                新增身份
              </button>
            )}
          </div>
        </div>
        <div className="card-body-flush">
          <table className="data-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>查询标识（code）</th>
                <th>所属族群</th>
                <th>层级</th>
                {canSeeSummary && <th>在期 / 历史</th>}
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {identityTypes.map((t) => {
                const stat = summaryById.get(t.id);
                return (
                  <tr key={t.id}>
                    <td>{badge(t.name, "accent")}</td>
                    <td>
                      <code>{t.code}</code>
                    </td>
                    <td>
                      {t.groupName}（<code>{t.groupCode}</code>）
                    </td>
                    <td>{t.tier}</td>
                    {canSeeSummary && (
                      <td>
                        {stat ? `在期 ${stat.activeCount} / 历史 ${stat.expiredCount}` : "—"}
                      </td>
                    )}
                    <td>{badge(t.enabled ? "启用" : "停用", t.enabled ? "plain" : "muted")}</td>
                    <td>
                      <span className="row-actions">
                        {canManage && (
                          <button type="button" onClick={() => setEditingType(t)}>
                            修改
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            className="btn-danger"
                            onClick={() => setDeletingType(t)}
                          >
                            删除
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
              {identityTypes.length === 0 && (
                <tr>
                  <td colSpan={canSeeSummary ? 7 : 6} className="task-empty">
                    暂无内部身份定义
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <h2>内部身份自动归属规则</h2>
          {canManage && (
            <button
              type="button"
              className="btn-primary"
              disabled={identityTypes.length === 0}
              onClick={() => setCreatingRule(true)}
            >
              新增规则
            </button>
          )}
        </div>
        <div className="card-body-flush">
          <table className="data-table">
            <thead>
              <tr>
                <th>赋予身份</th>
                <th>触发来源</th>
                <th>绑定对象</th>
                <th>含赠单</th>
                <th>有效期策略</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.id}>
                  <td>{badge(r.identityName ?? `#${r.identityTypeId}`, "accent")}</td>
                  <td>{identityRuleTargetTypeLabels[r.targetType]}</td>
                  <td>{r.targetName ?? `#${r.targetId}`}</td>
                  <td>{r.targetType === "product" ? (r.includeGift ? "含赠单" : "仅付款") : "—"}</td>
                  <td>{formatRuleValidity(r)}</td>
                  <td>{badge(r.enabled ? "启用" : "停用", r.enabled ? "plain" : "muted")}</td>
                  <td>
                    <span className="row-actions">
                      {canManage && (
                        <button type="button" onClick={() => setEditingRule(r)}>
                          修改
                        </button>
                      )}
                      {canDelete && (
                        <button
                          type="button"
                          className="btn-danger"
                          onClick={() => setDeletingRule(r)}
                        >
                          删除
                        </button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
              {rules.length === 0 && (
                <tr>
                  <td colSpan={7} className="task-empty">
                    暂无自动规则，配置后成交/交付将自动同步客户在期与历史身份
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {(creatingType || editingType) && (
        <IdentityTypeFormModal
          title={creatingType ? "新增内部身份" : `修改内部身份：${editingType?.name}`}
          item={editingType}
          existingGroups={existingGroups}
          busy={busy}
          onClose={() => {
            setCreatingType(false);
            setEditingType(null);
          }}
          onSubmit={(body) => submitType(body, editingType)}
        />
      )}

      {deletingType && (
        <ConfirmDialog
          title="删除内部身份"
          message={`确定删除内部身份「${deletingType.name}（${deletingType.code}）」吗？已关联该身份的客户将不再展示此身份。`}
          confirmText="删除"
          loading={busy}
          onConfirm={() => void confirmDeleteType()}
          onCancel={() => setDeletingType(null)}
        />
      )}

      {(creatingRule || editingRule) && (
        <IdentityRuleFormModal
          title={creatingRule ? "新增自动归属规则" : "修改自动归属规则"}
          rule={editingRule}
          identityTypes={identityTypes}
          products={products}
          deliveryTypes={deliveryTypes}
          busy={busy}
          onClose={() => {
            setCreatingRule(false);
            setEditingRule(null);
          }}
          onSubmit={(body) => submitRule(body, editingRule)}
        />
      )}

      {deletingRule && (
        <ConfirmDialog
          title="删除绑定规则"
          message={`确定删除「${deletingRule.targetName ?? `#${deletingRule.targetId}`} → ${deletingRule.identityName ?? ""}」规则吗？`}
          confirmText="删除"
          loading={busy}
          onConfirm={() => void confirmDeleteRule()}
          onCancel={() => setDeletingRule(null)}
        />
      )}
    </>
  );
}

interface IdentityTypeFormModalProps {
  title: string;
  item: IdentityTypeDto | null;
  existingGroups: { groupCode: string; groupName: string }[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
}

function IdentityTypeFormModal({
  title,
  item,
  existingGroups,
  busy,
  onClose,
  onSubmit,
}: IdentityTypeFormModalProps) {
  const [code, setCode] = useState(item?.code ?? "");
  const [name, setName] = useState(item?.name ?? "");
  const [groupCode, setGroupCode] = useState(item?.groupCode ?? "sidong");
  const [groupName, setGroupName] = useState(item?.groupName ?? "私董");
  const [tier, setTier] = useState(String(item?.tier ?? 1));
  const [enabled, setEnabled] = useState(item ? item.enabled : true);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!item && !/^[a-z][a-z0-9_]{1,39}$/.test(code.trim())) {
      setError("标识须以小写字母开头，仅含小写字母、数字和下划线（2–40 位）");
      return;
    }
    if (!name.trim() || !groupName.trim()) {
      setError("名称与族群名称不能为空");
      return;
    }
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(groupCode.trim())) {
      setError("族群标识须以小写字母开头，仅含小写字母、数字和下划线（2–40 位）");
      return;
    }
    setError(null);
    const body: Record<string, unknown> = {
      name: name.trim(),
      groupCode: groupCode.trim(),
      groupName: groupName.trim(),
      tier: Math.max(0, Number(tier) || 0),
      enabled,
    };
    if (!item) body.code = code.trim();
    void onSubmit(body);
  };

  return (
    <Modal title={title} onClose={onClose} form>
      <form onSubmit={handleSubmit}>
        <div className="modal-body">
          <div className="form-grid">
            {!item && (
              <div className="form-field">
                <label htmlFor="id-code">
                  查询标识 code <span className="required">*</span>
                </label>
                <input
                  id="id-code"
                  type="text"
                  placeholder="如 sd_member、academy_vip（创建后不可改）"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  disabled={busy}
                />
              </div>
            )}
            <div className="form-field">
              <label htmlFor="id-name">
                展示名称 <span className="required">*</span>
              </label>
              <input
                id="id-name"
                type="text"
                placeholder="如 女商私董"
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={busy}
              />
            </div>
            {existingGroups.length > 0 && (
              <div className="form-field">
                <label htmlFor="id-group-preset">快速套用已有族群</label>
                <select
                  id="id-group-preset"
                  value={existingGroups.some((g) => g.groupCode === groupCode) ? groupCode : ""}
                  onChange={(e) => {
                    const found = existingGroups.find((g) => g.groupCode === e.target.value);
                    if (found) {
                      setGroupCode(found.groupCode);
                      setGroupName(found.groupName);
                    }
                  }}
                  disabled={busy}
                >
                  <option value="">自定义新族群…</option>
                  {existingGroups.map((g) => (
                    <option key={g.groupCode} value={g.groupCode}>
                      {g.groupName}（{g.groupCode}）
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="form-field">
              <label htmlFor="id-group-code">
                族群标识 groupCode <span className="required">*</span>
              </label>
              <input
                id="id-group-code"
                type="text"
                placeholder="如 sidong"
                value={groupCode}
                onChange={(e) => setGroupCode(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="form-field">
              <label htmlFor="id-group-name">
                族群中文名 <span className="required">*</span>
              </label>
              <input
                id="id-group-name"
                type="text"
                placeholder="如 私董"
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="form-field">
              <label htmlFor="id-tier">层级排序（数字越大越靠前）</label>
              <input
                id="id-tier"
                type="number"
                min={0}
                value={tier}
                onChange={(e) => setTier(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="form-field">
              <label htmlFor="id-enabled">状态</label>
              <select
                id="id-enabled"
                value={enabled ? "true" : "false"}
                onChange={(e) => setEnabled(e.target.value === "true")}
                disabled={busy}
              >
                <option value="true">启用</option>
                <option value="false">停用</option>
              </select>
            </div>
          </div>
          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-foot">
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

interface IdentityRuleFormModalProps {
  title: string;
  rule: IdentityRuleDto | null;
  identityTypes: IdentityTypeDto[];
  products: ProductDto[];
  deliveryTypes: DeliveryTypeDto[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
}

function IdentityRuleFormModal({
  title,
  rule,
  identityTypes,
  products,
  deliveryTypes,
  busy,
  onClose,
  onSubmit,
}: IdentityRuleFormModalProps) {
  const [identityTypeId, setIdentityTypeId] = useState(
    String(rule?.identityTypeId ?? identityTypes[0]?.id ?? ""),
  );
  const [targetType, setTargetType] = useState<IdentityRuleTargetType>(
    rule?.targetType ?? "product",
  );
  const [targetId, setTargetId] = useState(String(rule?.targetId ?? ""));
  const [includeGift, setIncludeGift] = useState(rule ? rule.includeGift : true);
  const [validityMode, setValidityMode] = useState<IdentityValidityMode>(
    rule?.validityMode ?? "fixed",
  );
  // 默认填入 2026 年度私董区间 2026-08-01 ~ 2027-07-31，新建时一键改改就能保存
  const [startsDay, setStartsDay] = useState(
    rule ? msToShanghaiDay(rule.startsAt) : "2026-08-01",
  );
  const [endsDay, setEndsDay] = useState(rule ? msToShanghaiDay(rule.endsAt) : "2027-07-31");
  const [durationMonths, setDurationMonths] = useState(String(rule?.durationMonths ?? 12));
  const [enabled, setEnabled] = useState(rule ? rule.enabled : true);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!rule && (!identityTypeId || !targetId)) {
      setError("请选择要赋予的身份及绑定的产品/交付类型");
      return;
    }
    const startsAt = validityMode === "fixed" ? shanghaiDayToMs(startsDay, "start") : null;
    const endsAt = validityMode === "fixed" ? shanghaiDayToMs(endsDay, "end") : null;
    if (validityMode === "fixed" && endsAt == null) {
      setError("固定周期模式必须填写截止日期");
      return;
    }
    if (startsAt != null && endsAt != null && endsAt < startsAt) {
      setError("截止日期不能早于开始日期");
      return;
    }
    const months = validityMode === "rolling" ? Number(durationMonths) : null;
    if (validityMode === "rolling" && (!months || months < 1)) {
      setError("按月滚动模式请填写正整数月数");
      return;
    }
    setError(null);

    const body: Record<string, unknown> = {
      includeGift,
      validityMode,
      startsAt,
      endsAt,
      durationMonths: months,
      enabled,
    };
    if (!rule) {
      body.identityTypeId = Number(identityTypeId);
      body.targetType = targetType;
      body.targetId = Number(targetId);
    }
    void onSubmit(body);
  };

  return (
    <Modal title={title} onClose={onClose} form>
      <form onSubmit={handleSubmit}>
        <div className="modal-body">
          <div className="form-grid">
            {!rule && (
              <>
                <div className="form-field">
                  <label htmlFor="rule-identity">
                    赋予内部身份 <span className="required">*</span>
                  </label>
                  <select
                    id="rule-identity"
                    value={identityTypeId}
                    onChange={(e) => setIdentityTypeId(e.target.value)}
                    disabled={busy}
                  >
                    {identityTypes.map((it) => (
                      <option key={it.id} value={it.id}>
                        {it.groupName} · {it.name}（{it.code}）
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="rule-target-type">触发来源</label>
                  <select
                    id="rule-target-type"
                    value={targetType}
                    onChange={(e) => {
                      const next = e.target.value as IdentityRuleTargetType;
                      setTargetType(next);
                      setTargetId("");
                      if (next === "product" && validityMode === "delivery") {
                        setValidityMode("fixed");
                      }
                    }}
                    disabled={busy}
                  >
                    {(["product", "delivery_type"] as const).map((k) => (
                      <option key={k} value={k}>
                        {identityRuleTargetTypeLabels[k]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="rule-target">
                    {targetType === "product" ? "绑定产品" : "绑定交付类型"}{" "}
                    <span className="required">*</span>
                  </label>
                  <select
                    id="rule-target"
                    value={targetId}
                    onChange={(e) => setTargetId(e.target.value)}
                    disabled={busy}
                  >
                    <option value="">请选择…</option>
                    {targetType === "product"
                      ? products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))
                      : deliveryTypes.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                  </select>
                </div>
              </>
            )}

            {targetType === "product" && (
              <div className="form-field">
                <label htmlFor="rule-gift">赠单触发</label>
                <select
                  id="rule-gift"
                  value={includeGift ? "true" : "false"}
                  onChange={(e) => setIncludeGift(e.target.value === "true")}
                  disabled={busy}
                >
                  <option value="true">已付款 + 赠送均触发</option>
                  <option value="false">仅已付款触发</option>
                </select>
              </div>
            )}

            <div className="form-field">
              <label htmlFor="rule-validity">有效期策略</label>
              <select
                id="rule-validity"
                value={validityMode}
                onChange={(e) => setValidityMode(e.target.value as IdentityValidityMode)}
                disabled={busy}
              >
                {(["fixed", "delivery", "rolling", "permanent"] as const)
                  .filter((m) => m !== "delivery" || targetType === "delivery_type")
                  .map((m) => (
                    <option key={m} value={m}>
                      {identityValidityModeLabels[m]}
                    </option>
                  ))}
              </select>
            </div>

            {validityMode === "fixed" && (
              <>
                <div className="form-field">
                  <label htmlFor="rule-starts">生效日期</label>
                  <input
                    id="rule-starts"
                    type="date"
                    value={startsDay}
                    onChange={(e) => setStartsDay(e.target.value)}
                    disabled={busy}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="rule-ends">
                    截止日期 <span className="required">*</span>
                  </label>
                  <input
                    id="rule-ends"
                    type="date"
                    value={endsDay}
                    onChange={(e) => setEndsDay(e.target.value)}
                    disabled={busy}
                  />
                </div>
              </>
            )}

            {validityMode === "rolling" && (
              <div className="form-field">
                <label htmlFor="rule-months">
                  有效月数 <span className="required">*</span>
                </label>
                <input
                  id="rule-months"
                  type="number"
                  min={1}
                  max={120}
                  value={durationMonths}
                  onChange={(e) => setDurationMonths(e.target.value)}
                  disabled={busy}
                />
              </div>
            )}

            <div className="form-field">
              <label htmlFor="rule-enabled">状态</label>
              <select
                id="rule-enabled"
                value={enabled ? "true" : "false"}
                onChange={(e) => setEnabled(e.target.value === "true")}
                disabled={busy}
              >
                <option value="true">启用</option>
                <option value="false">停用</option>
              </select>
            </div>
          </div>
          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-foot">
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? "保存中…" : "保存"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
