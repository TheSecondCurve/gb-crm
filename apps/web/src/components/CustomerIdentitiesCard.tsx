// K70 客户总览页「内部身份（会籍）」卡片：
// - 分区展示在期身份与历史身份（带有效期、自动/人工来源、成交/交付溯源计数与备注）；
// - admin / operator（customers.updateIdentities）可手工授予、编辑有效期、切换状态或移除。
import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { can, identitySourceLabels, identityStatusLabels } from "@gb-crm/shared";

import { api, ApiError } from "../api/client";
import type { CustomerIdentityDto, IdentityTypeDto } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { badge } from "../columns/common";
import { msToShanghaiDay, shanghaiDayToMs } from "./BusinessIdentitiesSection";
import { ConfirmDialog } from "./ConfirmDialog";
import { Modal } from "./Modal";
import { useToast } from "./Toast";

interface CustomerIdentitiesCardProps {
  customerId: number;
  identities: CustomerIdentityDto[];
  onChanged: () => Promise<unknown>;
}

function formatPeriod(id: CustomerIdentityDto): string {
  const s = msToShanghaiDay(id.startsAt);
  const e = msToShanghaiDay(id.endsAt);
  if (s && e) return `${s} 至 ${e}`;
  if (e) return `截至 ${e}`;
  if (s) return `${s} 起（长期）`;
  return "长期有效";
}

function formatEvidence(id: CustomerIdentityDto): string | null {
  if (!id.evidence) return null;
  const parts: string[] = [];
  if (id.evidence.dealIds.length > 0) parts.push(`${id.evidence.dealIds.length} 笔成交`);
  if (id.evidence.deliveryIds.length > 0) parts.push(`${id.evidence.deliveryIds.length} 个交付`);
  return parts.length > 0 ? parts.join(" + ") : null;
}

export function CustomerIdentitiesCard({
  customerId,
  identities,
  onChanged,
}: CustomerIdentitiesCardProps) {
  const { me } = useAuth();
  const canEdit = can(me?.systemRole ?? null, "customers", "updateIdentities");
  const showToast = useToast();
  const queryClient = useQueryClient();

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CustomerIdentityDto | null>(null);
  const [removing, setRemoving] = useState<CustomerIdentityDto | null>(null);
  const [busy, setBusy] = useState(false);

  const { data: identityTypes = [] } = useQuery({
    queryKey: ["identities", "types"],
    enabled: canEdit && (modalOpen || editing !== null),
    queryFn: async () =>
      (await api.get<{ data: IdentityTypeDto[] }>("/identities?pageSize=100"))?.data ?? [],
  });

  const activeList = identities.filter((x) => x.status === "active");
  const expiredList = identities.filter((x) => x.status === "expired");

  const saveIdentity = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api.put(`/customers/${customerId}/identities`, body);
      setModalOpen(false);
      setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ["identities"] });
      await onChanged();
      showToast("已保存内部身份");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "保存内部身份失败");
    } finally {
      setBusy(false);
    }
  };

  const confirmRemove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await api.delete(`/customers/${customerId}/identities/${removing.identityTypeId}`);
      setRemoving(null);
      await queryClient.invalidateQueries({ queryKey: ["identities"] });
      await onChanged();
      showToast("已移除内部身份");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "移除失败");
    } finally {
      setBusy(false);
    }
  };

  const renderRow = (item: CustomerIdentityDto) => {
    const ev = formatEvidence(item);
    return (
      <div className="item-row" key={item.id}>
        <div className="item-main">
          <div className="item-title">
            {badge(item.name, item.status === "active" ? "accent" : "muted")}{" "}
            {badge(identityStatusLabels[item.status], item.status === "active" ? "plain" : "muted")}{" "}
            {badge(identitySourceLabels[item.source], "muted")}
            {item.manualStatus && (
              <span className="muted-text" style={{ marginLeft: 6, fontSize: 12 }}>
                （人工锁定状态）
              </span>
            )}
          </div>
          <div className="item-meta">
            <span>{item.groupName}</span>
            <span>· 有效期：{formatPeriod(item)}</span>
            {ev && <span>· 来源：{ev}</span>}
            {item.note && <span>· 备注：{item.note}</span>}
          </div>
        </div>
        {canEdit && (
          <span className="row-actions">
            <button
              type="button"
              onClick={() => {
                setEditing(item);
                setModalOpen(true);
              }}
            >
              编辑
            </button>
            <button type="button" className="btn-danger" onClick={() => setRemoving(item)}>
              移除
            </button>
          </span>
        )}
      </div>
    );
  };

  return (
    <>
      <div className="card">
        <div className="card-head">
          <h2>内部身份（在期 {activeList.length} / 历史 {expiredList.length}）</h2>
          {canEdit && (
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                setEditing(null);
                setModalOpen(true);
              }}
            >
              授予身份
            </button>
          )}
        </div>
        <div className="card-body-flush">
          {identities.length === 0 ? (
            <div className="task-empty">暂无内部身份记录</div>
          ) : (
            <>
              {activeList.map(renderRow)}
              {expiredList.map(renderRow)}
            </>
          )}
        </div>
      </div>

      {modalOpen && (
        <CustomerIdentityModal
          title={editing ? `编辑身份：${editing.name}` : "授予内部身份"}
          editing={editing}
          identityTypes={identityTypes}
          busy={busy}
          onClose={() => {
            setModalOpen(false);
            setEditing(null);
          }}
          onSubmit={saveIdentity}
        />
      )}

      {removing && (
        <ConfirmDialog
          title="移除内部身份"
          message={`确定移除该客户的「${removing.name}」身份吗？若该客户仍有有效成交/交付命中自动规则，下次重算会重新同步。`}
          confirmText="移除"
          loading={busy}
          onConfirm={() => void confirmRemove()}
          onCancel={() => setRemoving(null)}
        />
      )}
    </>
  );
}

interface CustomerIdentityModalProps {
  title: string;
  editing: CustomerIdentityDto | null;
  identityTypes: IdentityTypeDto[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
}

function CustomerIdentityModal({
  title,
  editing,
  identityTypes,
  busy,
  onClose,
  onSubmit,
}: CustomerIdentityModalProps) {
  const [identityTypeId, setIdentityTypeId] = useState(
    String(editing?.identityTypeId ?? identityTypes[0]?.id ?? ""),
  );
  const [startsDay, setStartsDay] = useState(
    editing ? msToShanghaiDay(editing.startsAt) : "2026-08-01",
  );
  const [endsDay, setEndsDay] = useState(editing ? msToShanghaiDay(editing.endsAt) : "2027-07-31");
  const [manualStatus, setManualStatus] = useState<string>(editing?.manualStatus ?? "");
  const [note, setNote] = useState(editing?.note ?? "");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const tid = Number(identityTypeId || editing?.identityTypeId || 0);
    if (!tid) {
      setError("请选择要授予的内部身份");
      return;
    }
    const startsAt = shanghaiDayToMs(startsDay, "start");
    const endsAt = shanghaiDayToMs(endsDay, "end");
    if (startsAt != null && endsAt != null && endsAt < startsAt) {
      setError("截止日期不能早于开始日期");
      return;
    }
    setError(null);
    void onSubmit({
      identityTypeId: tid,
      startsAt,
      endsAt,
      manualStatus: manualStatus === "" ? null : manualStatus,
      note: note.trim() || null,
    });
  };

  return (
    <Modal title={title} onClose={onClose} form>
      <form onSubmit={handleSubmit}>
        <div className="modal-body">
          <div className="form-grid">
            {!editing && (
              <div className="form-field">
                <label htmlFor="ci-type">
                  内部身份 <span className="required">*</span>
                </label>
                <select
                  id="ci-type"
                  value={identityTypeId}
                  onChange={(e) => setIdentityTypeId(e.target.value)}
                  disabled={busy}
                >
                  <option value="">请选择…</option>
                  {identityTypes.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.groupName} · {it.name}（{it.code}）
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="form-field">
              <label htmlFor="ci-starts">生效日期（留空不限）</label>
              <input
                id="ci-starts"
                type="date"
                value={startsDay}
                onChange={(e) => setStartsDay(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="form-field">
              <label htmlFor="ci-ends">截止日期（留空=长期在期）</label>
              <input
                id="ci-ends"
                type="date"
                value={endsDay}
                onChange={(e) => setEndsDay(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="form-field">
              <label htmlFor="ci-status">状态覆写</label>
              <select
                id="ci-status"
                value={manualStatus}
                onChange={(e) => setManualStatus(e.target.value)}
                disabled={busy}
              >
                <option value="">自动按有效期判断</option>
                <option value="active">强制在期</option>
                <option value="expired">强制历史</option>
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="ci-note">备注</label>
              <input
                id="ci-note"
                type="text"
                placeholder="如 2026 年度特批 / 延期说明"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                disabled={busy}
              />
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
