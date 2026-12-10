// K71/K73 客户权益页（/entitlements）：默认客户 × 权益矩阵，保留权益台账 + 操作记录。
// - 矩阵：每行客户、每列权益，格子维护 active 剩余次数；调整额度不等于核销；
// - 台账：统计卡 + 筛选 + 批次列表 + 新增 / 存量成交转入 / 核销 / 作废 / 删除；
// - 操作记录：录入/调整/核销/撤销/作废/删除全量留痕，可筛选、分页，有效核销可撤销。
// 权限：写动作按 can(role, "entitlements", create|update|delete) 显隐；assistant 只读。
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  can,
  dealStageLabels,
  entitlementEventTypeLabels,
  entitlementSourceLabels,
  entitlementStatusFilterLabels,
  type EntitlementStatusFilter,
} from "@gb-crm/shared";
import { useNavigate, useSearchParams } from "react-router-dom";

import { api, ApiError, buildQuery } from "../api/client";
import type {
  ConvertCandidateDto,
  EntitlementDto,
  EntitlementEventDto,
  EntitlementDetailDto,
  EntitlementRedemptionDto,
  EntitlementSummaryDto,
  IdentitiesSummaryDto,
} from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { badge, epochMsToDate, formatDateTime, optionsOf, type BadgeTone } from "../columns/common";
import { customerLabelCache, customerOptionsLoader } from "../columns/relation";
import { EntitlementFormModal } from "../components/EntitlementFormModal";
import { EntitlementMatrix } from "../components/EntitlementMatrix";
import { EntityPicker } from "../components/EntityPicker";
import { Pagination } from "../components/DataGrid/DataGrid";
import { ReasonDialog } from "../components/ReasonDialog";
import { RedeemModal } from "../components/RedeemModal";
import { SearchBar } from "../components/SearchBar";
import { useToast } from "../components/Toast";

const STATUS_TONES: Record<string, BadgeTone> = {
  active: "accent",
  exhausted: "muted",
  expired: "muted",
  voided: "muted",
};
const EVENT_TONES: Record<string, BadgeTone> = {
  create: "plain",
  update: "plain",
  redeem: "accent",
  revoke: "muted",
  void: "muted",
  delete: "muted",
};

/** 操作记录详情 → 人话摘要（data_json 由服务端结构化写入） */
export function describeEventData(e: EntitlementEventDto): string {
  const d = (e.data ?? {}) as Record<string, unknown>;
  switch (e.eventType) {
    case "create": {
      const parts = [`${d.totalCount ?? 1} 次`];
      if (d.convertedFromDealId != null) parts.push(`由成交 #${d.convertedFromDealId} 转入`);
      if (d.dealId != null) parts.push(`关联成交 #${d.dealId}`);
      return parts.join("，");
    }
    case "redeem":
      return [`核销 ${d.quantity ?? 1} 次`, d.deliveryId != null ? `交付单 #${d.deliveryId}` : null, (d.note as string) || null]
        .filter(Boolean)
        .join("，");
    case "revoke":
      return `撤销核销 ${d.quantity ?? 1} 次（${d.reason ?? "—"}）`;
    case "void":
      return `作废（剩余 ${d.remainingCount ?? 0} 次）：${d.reason ?? "—"}`;
    case "delete":
      return d.reason ? `删除：${d.reason}` : "删除";
    case "update": {
      const changes = (d.changes ?? {}) as Record<string, [unknown, unknown]>;
      const labels: Record<string, string> = {
        totalCount: "总次数",
        expiresAt: "有效期",
        title: "名称",
        productId: "产品",
        deliveryTypeId: "交付类型",
        note: "备注",
      };
      const isEpochField = (k: string) => k === "expiresAt";
      const fmt = (k: string, v: unknown) => {
        if (v === null || v === undefined) return "（空）";
        if (isEpochField(k) && typeof v === "number") return epochMsToDate(v);
        return String(v);
      };
      const parts = Object.entries(changes).map(([k, [a, b]]) => `${labels[k] ?? k}：${fmt(k, a)} → ${fmt(k, b)}`);
      return parts.length > 0 ? parts.join("；") : "无字段变化";
    }
    default:
      return "";
  }
}

interface LedgerFilters {
  q: string;
  status: EntitlementStatusFilter;
  identityGroup: string;
  customerId: number | null;
  ownerId: string;
  expiring: boolean;
}

const EMPTY_FILTERS: LedgerFilters = { q: "", status: "active", identityGroup: "", customerId: null, ownerId: "", expiring: false };

export function EntitlementsPage() {
  const { me } = useAuth();
  const role = me?.systemRole ?? null;
  const showToast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get("tab");
  const [tab, setTab] = useState<"matrix" | "ledger" | "events">(
    initialTab === "ledger" || initialTab === "events" ? initialTab : "matrix",
  );

  const canCreate = can(role, "entitlements", "create");
  const canUpdate = can(role, "entitlements", "update");
  const canDelete = can(role, "entitlements", "delete");
  const canListCustomers = can(role, "customers", "list");

  // URL ?customerId= 预筛（客户总览页「全部记录」入口）
  const presetCustomerId = Number(searchParams.get("customerId")) || null;
  const [filters, setFilters] = useState<LedgerFilters>({
    ...EMPTY_FILTERS,
    customerId: presetCustomerId,
  });
  const [page, setPage] = useState(1);
  const pageSize = 25;

  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<EntitlementDto | null>(null);
  const [redeeming, setRedeeming] = useState<EntitlementDto | null>(null);
  const [voiding, setVoiding] = useState<EntitlementDto | null>(null);
  const [deleting, setDeleting] = useState<EntitlementDto | null>(null);
  const [revoking, setRevoking] = useState<EntitlementEventDto | null>(null);
  const [convertOpen, setConvertOpen] = useState(false);
  const [detailOf, setDetailOf] = useState<EntitlementDto | null>(null);
  const [busy, setBusy] = useState(false);

  const ledgerQuery = useMemo(() => {
    const q: Record<string, string | number | boolean | undefined> = {
      page,
      pageSize,
      status: filters.status,
    };
    if (filters.q) q.q = filters.q;
    if (filters.identityGroup) q.identityGroup = filters.identityGroup;
    if (filters.customerId) q.customerId = filters.customerId;
    if (filters.ownerId) q.ownerId = filters.ownerId;
    if (filters.expiring) q.expiringWithinDays = 30;
    return q;
  }, [filters, page]);

  const { data: ledger, isLoading } = useQuery({
    queryKey: ["entitlements", "list", ledgerQuery],
    enabled: tab === "ledger",
    queryFn: async () => (await api.get<{ data: EntitlementDto[]; meta: { total: number } }>(`/entitlements${buildQuery(ledgerQuery)}`)) ?? { data: [], meta: { total: 0 } },
  });

  // 汇总跟随客户/归属人/身份族/关键词筛选（不受状态与快到期影响，便于一次看全四个状态）
  const summaryQuery = useMemo(() => {
    const q: Record<string, string | number | undefined> = {};
    if (filters.q) q.q = filters.q;
    if (filters.identityGroup) q.identityGroup = filters.identityGroup;
    if (filters.customerId) q.customerId = filters.customerId;
    if (filters.ownerId) q.ownerId = filters.ownerId;
    return q;
  }, [filters]);
  const { data: summary } = useQuery({
    queryKey: ["entitlements", "summary", summaryQuery],
    enabled: tab === "ledger",
    queryFn: async () => (await api.get<{ data: EntitlementSummaryDto }>(`/entitlements/summary${buildQuery(summaryQuery)}`))?.data,
  });

  const { data: identityGroups } = useQuery({
    queryKey: ["identities", "summary"],
    queryFn: async () =>
      (await api.get<{ data: IdentitiesSummaryDto }>("/identities/summary"))?.data?.groups ?? [],
  });

  const { data: convertCandidates } = useQuery({
    queryKey: ["entitlements", "convert-preview"],
    enabled: convertOpen && canCreate,
    queryFn: async () => (await api.get<{ data: ConvertCandidateDto[] }>("/entitlements/convert/preview"))?.data ?? [],
  });

  const [eventFilters, setEventFilters] = useState({
    customerId: presetCustomerId,
    eventType: "",
    q: "",
  });
  const [eventPage, setEventPage] = useState(1);
  const eventQuery = useMemo(() => {
    const q: Record<string, string | number | undefined> = { page: eventPage, pageSize };
    if (eventFilters.customerId) q.customerId = eventFilters.customerId;
    if (eventFilters.eventType) q.eventType = eventFilters.eventType;
    if (eventFilters.q) q.q = eventFilters.q;
    return q;
  }, [eventFilters, eventPage]);
  const { data: events } = useQuery({
    queryKey: ["entitlements", "events", eventQuery],
    enabled: tab === "events",
    queryFn: async () =>
      (await api.get<{ data: EntitlementEventDto[]; meta: { total: number } }>(`/entitlements/events${buildQuery(eventQuery)}`)) ?? { data: [], meta: { total: 0 } },
  });

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ["entitlements"] });
    await queryClient.invalidateQueries({ queryKey: ["customers"] });
    await queryClient.invalidateQueries({ queryKey: ["deals"] });
  };
  const toastErr = (err: unknown, fallback: string) => showToast(err instanceof ApiError ? err.message : fallback);

  const run = async (fn: () => Promise<unknown>, okMessage: string, fallback: string) => {
    setBusy(true);
    try {
      await fn();
      await invalidate();
      showToast(okMessage);
      return true;
    } catch (err) {
      toastErr(err, fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const patchFilters = (patch: Partial<LedgerFilters>) => {
    setPage(1);
    setFilters((f) => ({ ...f, ...patch }));
  };

  const renderStats = () => {
    const s = summary;
    return (
      <div className="stats-grid">
        <div className="stat-item">
          <div className="stat-value">{s ? s.byStatus.active.count : "—"}</div>
          <div className="stat-label">待核销（共 {s ? s.byStatus.active.remainingCount : "—"} 次）</div>
        </div>
        <div className="stat-item">
          <div className="stat-value">{s ? s.expiringSoon.count : "—"}</div>
          <div className="stat-label">{s ? `${s.expiringSoon.withinDays} 天内到期` : "快到期"}</div>
        </div>
        <div className="stat-item">
          <div className="stat-value">{s ? s.byStatus.exhausted.count : "—"}</div>
          <div className="stat-label">已用完</div>
        </div>
        <div className="stat-item">
          <div className="stat-value">{s ? s.byStatus.expired.count : "—"}</div>
          <div className="stat-label">已过期</div>
        </div>
        <div className="stat-item">
          <div className="stat-value">{s ? s.byStatus.voided.count : "—"}</div>
          <div className="stat-label">已作废</div>
        </div>
      </div>
    );
  };

  const detailQuery = useQuery({
    queryKey: ["entitlements", "detail", detailOf?.id],
    enabled: detailOf !== null,
    queryFn: async () => (await api.get<{ data: EntitlementDetailDto }>(`/entitlements/${detailOf!.id}`))?.data,
  });

  return (
    <>
      <div className="page-head">
        <h1>客户权益</h1>
        <div className="search-bar">
          <div className="tabs" role="tablist" aria-label="权益视图">
            <button type="button" role="tab" aria-selected={tab === "matrix"} className={tab === "matrix" ? "tab active" : "tab"} onClick={() => setTab("matrix")}>
              权益矩阵
            </button>
            <button type="button" role="tab" aria-selected={tab === "ledger"} className={tab === "ledger" ? "tab active" : "tab"} onClick={() => setTab("ledger")}>
              权益台账
            </button>
            <button type="button" role="tab" aria-selected={tab === "events"} className={tab === "events" ? "tab active" : "tab"} onClick={() => setTab("events")}>
              操作记录
            </button>
          </div>
          {tab !== "events" && canCreate && (
            <>
              <button type="button" onClick={() => setConvertOpen(true)}>
                存量成交转入
              </button>
              <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
                新增权益
              </button>
            </>
          )}
        </div>
      </div>

      {tab === "matrix" && (
        <EntitlementMatrix
          presetCustomerId={presetCustomerId}
          onOpenLedger={(customerId) => {
            patchFilters({ customerId, status: "all" });
            setTab("ledger");
          }}
        />
      )}

      {tab === "ledger" && (
        <>
          <div className="card">
            <div className="card-body">{renderStats()}</div>
          </div>

          <div className="card">
            <div className="card-body">
              <div className="search-bar">
                <SearchBar onSearch={(q) => patchFilters({ q })} placeholder="搜索权益名称 / 客户…" />
                <select aria-label="权益状态" value={filters.status} onChange={(e) => patchFilters({ status: e.target.value as EntitlementStatusFilter })}>
                  {optionsOf(entitlementStatusFilterLabels).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                {(identityGroups?.length ?? 0) > 0 && (
                  <select aria-label="内部身份族" value={filters.identityGroup} onChange={(e) => patchFilters({ identityGroup: e.target.value })}>
                    <option value="">全部身份</option>
                    {identityGroups!.map((g) => (
                      <option key={g.groupCode} value={g.groupCode}>
                        在期{g.groupName}
                      </option>
                    ))}
                  </select>
                )}
                <label className="expiring-toggle">
                  <input type="checkbox" checked={filters.expiring} onChange={(e) => patchFilters({ expiring: e.target.checked })} />
                  {" "}30 天内到期
                </label>
                {canListCustomers && (
                  <div className="customer-picker">
                    <EntityPicker
                      loader={customerOptionsLoader}
                      cache={customerLabelCache}
                      selectedIds={filters.customerId ? [filters.customerId] : []}
                      onChange={(ids) => patchFilters({ customerId: ids[0] ?? null })}
                      multiple={false}
                      placeholder="按客户筛选…"
                      ariaLabel="按客户筛选权益"
                    />
                  </div>
                )}
              </div>
            </div>
            <div className="card-body-flush">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>客户</th>
                    <th>权益</th>
                    <th>来源</th>
                    <th>进度</th>
                    <th>状态</th>
                    <th>有效期</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {(ledger?.data ?? []).map((e) => (
                    <tr key={e.id}>
                      <td>
                        <button type="button" className="link-button" onClick={() => navigate(`/customers/${e.customerId}`)}>
                          {e.customer?.nickname ?? `#${e.customerId}`}
                        </button>
                        {e.customer?.ownerName && <div className="muted-text">{e.customer.ownerName}</div>}
                      </td>
                      <td>
                        {e.title}
                        <div className="muted-text">
                          {[e.productName, e.deliveryTypeName].filter(Boolean).join(" · ")}
                          {e.dealOrderNo ? ` · ${e.dealOrderNo}` : ""}
                        </div>
                      </td>
                      <td>{badge(entitlementSourceLabels[e.source], e.source === "deal" ? "plain" : "muted")}</td>
                      <td>
                        {e.usedCount} / {e.totalCount}
                        <div className="muted-text">剩余 {e.remainingCount} 次</div>
                      </td>
                      <td>{badge(entitlementStatusFilterLabels[e.status], STATUS_TONES[e.status] ?? "muted")}</td>
                      <td>
                        {e.expiresAt ? (
                          <>
                            {epochMsToDate(e.expiresAt)}
                            {e.status === "active" && e.daysUntilExpiry !== null && e.daysUntilExpiry <= 30 && (
                              <span className="badge-warn-text">（{e.daysUntilExpiry} 天后到期）</span>
                            )}
                          </>
                        ) : (
                          "长期"
                        )}
                      </td>
                      <td>
                        <span className="row-actions">
                          {canUpdate && e.status === "active" && (
                            <button type="button" onClick={() => setRedeeming(e)}>
                              核销
                            </button>
                          )}
                          <button type="button" onClick={() => setDetailOf(e)}>
                            详情
                          </button>
                          {canUpdate && e.status !== "voided" && (
                            <button type="button" onClick={() => setEditing(e)}>
                              调整
                            </button>
                          )}
                          {canUpdate && e.status !== "voided" && (
                            <button type="button" className="btn-danger" onClick={() => setVoiding(e)}>
                              作废
                            </button>
                            )}
                          {canDelete && (
                            <button type="button" className="btn-danger" onClick={() => setDeleting(e)}>
                              删除
                            </button>
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {!isLoading && (ledger?.data.length ?? 0) === 0 && (
                    <tr>
                      <td colSpan={7} className="task-empty">
                        当前筛选下暂无权益
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="card-footer">
              <Pagination page={page} pageSize={pageSize} total={ledger?.meta.total ?? 0} onChange={(p) => setPage(p)} />
            </div>
          </div>
        </>
      )}

      {tab === "events" && (
        <div className="card">
          <div className="card-body">
            <div className="search-bar">
              <SearchBar onSearch={(q) => { setEventPage(1); setEventFilters((f) => ({ ...f, q })); }} placeholder="搜索权益名称…" />
              <select aria-label="操作类型" value={eventFilters.eventType} onChange={(e) => { setEventPage(1); setEventFilters((f) => ({ ...f, eventType: e.target.value })); }}>
                <option value="">全部操作</option>
                {optionsOf(entitlementEventTypeLabels).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {canListCustomers && (
                <div className="customer-picker">
                  <EntityPicker
                    loader={customerOptionsLoader}
                    cache={customerLabelCache}
                    selectedIds={eventFilters.customerId ? [eventFilters.customerId] : []}
                    onChange={(ids) => { setEventPage(1); setEventFilters((f) => ({ ...f, customerId: ids[0] ?? null })); }}
                    multiple={false}
                    placeholder="按客户筛选…"
                    ariaLabel="按客户筛选操作记录"
                  />
                </div>
              )}
            </div>
          </div>
          <div className="card-body-flush">
            <table className="data-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>客户</th>
                  <th>权益</th>
                  <th>操作</th>
                  <th>操作人</th>
                  <th>详情</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {(events?.data ?? []).map((ev) => {
                  // 是否可撤销由服务端判定（redeem 事件带 revoked / redemptionId）
                  const revocable =
                    canUpdate && ev.eventType === "redeem" && ev.revoked === false && ev.redemptionId != null;
                  return (
                    <tr key={ev.id}>
                      <td>{formatDateTime(ev.createdAt)}</td>
                      <td>
                        <button type="button" className="link-button" onClick={() => navigate(`/customers/${ev.customerId}`)}>
                          {ev.customerName ?? `#${ev.customerId}`}
                        </button>
                      </td>
                      <td>{ev.entitlementTitle}</td>
                      <td>{badge(entitlementEventTypeLabels[ev.eventType], EVENT_TONES[ev.eventType] ?? "muted")}</td>
                      <td>{ev.createdBy?.nickname ?? "—"}</td>
                      <td className="event-detail-cell">{describeEventData(ev)}</td>
                      <td>
                        {revocable && (
                          <button type="button" className="btn-danger" onClick={() => setRevoking(ev)}>
                            撤销核销
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {tab === "events" && events && events.data.length === 0 && (
                  <tr>
                    <td colSpan={7} className="task-empty">
                      暂无操作记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="card-footer">
            <Pagination page={eventPage} pageSize={pageSize} total={events?.meta.total ?? 0} onChange={(p) => setEventPage(p)} />
          </div>
        </div>
      )}

      {creating && (
        <EntitlementFormModal
          title="新增权益"
          presetCustomerId={presetCustomerId ?? undefined}
          busy={busy}
          onClose={() => setCreating(false)}
          onSubmit={async (body) => {
            if (await run(() => api.post("/entitlements", body), "已录入权益", "录入权益失败")) setCreating(false);
          }}
        />
      )}
      {editing && (
        <EntitlementFormModal
          title={`调整权益：${editing.title}`}
          entitlement={editing}
          busy={busy}
          onClose={() => setEditing(null)}
          onSubmit={async (body) => {
            if (await run(() => api.patch(`/entitlements/${editing.id}`, body), "已保存", "保存失败")) setEditing(null);
          }}
        />
      )}
      {redeeming && (
        <RedeemModal
          entitlement={redeeming}
          busy={busy}
          onClose={() => setRedeeming(null)}
          onSubmit={async (body) => {
            if (await run(() => api.post(`/entitlements/${redeeming.id}/redeem`, body), "已核销", "核销失败")) setRedeeming(null);
          }}
        />
      )}
      {voiding && (
        <ReasonDialog
          title="作废权益"
          message={`确定作废「${voiding.title}」吗？作废后不可再核销，剩余 ${voiding.remainingCount} 次将作废。`}
          confirmText="作废"
          reasonRequired
          busy={busy}
          onClose={() => setVoiding(null)}
          onConfirm={async (reason) => {
            if (await run(() => api.post(`/entitlements/${voiding.id}/void`, { reason }), "已作废", "作废失败")) setVoiding(null);
          }}
        />
      )}
      {deleting && (
        <ReasonDialog
          title="删除权益"
          message={`确定删除「${deleting.title}」吗？删除后不再显示，操作记录仍可追溯。`}
          confirmText="删除"
          busy={busy}
          onClose={() => setDeleting(null)}
          onConfirm={async (reason) => {
            if (await run(() => api.delete(`/entitlements/${deleting.id}${reason ? `?reason=${encodeURIComponent(reason)}` : ""}`), "已删除", "删除失败")) setDeleting(null);
          }}
        />
      )}
      {revoking && (
        <ReasonDialog
          title="撤销核销"
          message={`确定撤销这次核销吗？次数将退回余额${revoking.data?.deliveryId ? "，并同步协调关联成交的交付日期" : ""}。`}
          confirmText="撤销核销"
          reasonRequired
          reasonLabel="撤销原因"
          busy={busy}
          onClose={() => setRevoking(null)}
          onConfirm={async (reason) => {
            if (await run(() => api.post(`/entitlements/redemptions/${revoking.redemptionId}/revoke`, { reason }), "已撤销核销", "撤销失败")) setRevoking(null);
          }}
        />
      )}
      {detailOf && (
        <DetailDialog
          title={`权益详情：${detailOf.title}`}
          loading={detailQuery.isLoading}
          redemptions={detailQuery.data?.redemptions ?? []}
          onClose={() => setDetailOf(null)}
        />
      )}
      {convertOpen && (
        <ConvertDialog
          candidates={convertCandidates ?? []}
          busy={busy}
          onClose={() => setConvertOpen(false)}
          onConfirm={async (dealIds) => {
            if (await run(() => api.post("/entitlements/convert", dealIds.length === 0 ? {} : { dealIds }), "存量成交已转入权益台账", "转入失败")) setConvertOpen(false);
          }}
        />
      )}
    </>
  );
}

function DetailDialog({
  title,
  loading,
  redemptions,
  onClose,
}: {
  title: string;
  loading: boolean;
  redemptions: EntitlementRedemptionDto[];
  onClose: () => void;
}) {
  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-label={title} style={{ width: 560 }}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button type="button" className="modal-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="modal-body">
          {loading ? (
            <div className="task-empty">加载中…</div>
          ) : redemptions.length === 0 ? (
            <div className="task-empty">暂无核销记录</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>使用日期</th>
                  <th>次数</th>
                  <th>交付单</th>
                  <th>备注</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {redemptions.map((r) => (
                  <tr key={r.id}>
                    <td>{formatDateTime(r.redeemedAt)}</td>
                    <td>{r.quantity}</td>
                    <td>{r.deliveryName ?? "—"}</td>
                    <td>{r.note ?? "—"}</td>
                    <td>
                      {r.revokedAt !== null
                        ? badge(`已撤销（${r.revokeReason ?? "—"}）`, "muted")
                        : badge("有效", "plain")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function ConvertDialog({
  candidates,
  busy,
  onClose,
  onConfirm,
}: {
  candidates: ConvertCandidateDto[];
  busy: boolean;
  onClose: () => void;
  onConfirm: (dealIds: number[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  // 候选异步到达后默认全选（只在该批候选首次出现时初始化一次，不覆盖用户勾选）
  const signature = candidates.map((c) => c.dealId).join(",");
  if (candidates.length > 0 && initializedFor !== signature) {
    setInitializedFor(signature);
    setSelected(candidates.map((c) => c.dealId));
  }
  const toggle = (id: number) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  return (
    <div className="modal-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal-form" role="dialog" aria-label="存量成交转入">
        <div className="modal-head">
          <h3>存量成交转入权益台账</h3>
          <button type="button" className="modal-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="modal-body">
          <p className="form-hint">
            把历史上「已付款 / 赠送但交付日期为空」的成交各转为 1 次权益。已转入过的成交不会重复出现；转化本身不改成交的交付日期，核销时自动回填。
          </p>
          {candidates.length === 0 ? (
            <div className="task-empty">没有可转入的存量成交</div>
          ) : (
            <table className="data-table">
              <thead>
                <tr>
                  <th>转入</th>
                  <th>成交</th>
                  <th>客户</th>
                  <th>产品</th>
                  <th>阶段</th>
                  <th>成交日期</th>
                </tr>
              </thead>
              <tbody>
                {candidates.map((c) => (
                  <tr key={c.dealId}>
                    <td>
                      <input type="checkbox" aria-label={`转入成交 ${c.dealId}`} checked={selected.includes(c.dealId)} onChange={() => toggle(c.dealId)} />
                    </td>
                    <td>{c.orderNo ?? `#${c.dealId}`}</td>
                    <td>{c.customerNickname}</td>
                    <td>{c.productName ?? "—"}</td>
                    <td>{badge(dealStageLabels[c.stage as keyof typeof dealStageLabels] ?? c.stage, c.stage === "gift" ? "muted" : "plain")}</td>
                    <td>{epochMsToDate(c.dealDate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="btn-primary" disabled={busy || selected.length === 0} onClick={() => void onConfirm(selected)}>
            {busy ? "转入中…" : `转入所选（${selected.length}）`}
          </button>
        </div>
      </div>
    </div>
  );
}
