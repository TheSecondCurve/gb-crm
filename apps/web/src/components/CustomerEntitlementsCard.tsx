// K71 客户总览页「客户权益」卡：该客户全部状态的权益 + 一键核销 / 新增；跳转权益页看全部记录。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { can, entitlementSourceLabels, entitlementStatusFilterLabels } from "@gb-crm/shared";
import { useNavigate } from "react-router-dom";

import { api, ApiError, buildQuery } from "../api/client";
import type { EntitlementDto } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { badge, epochMsToDate, type BadgeTone } from "../columns/common";
import { EntitlementFormModal } from "./EntitlementFormModal";
import { RedeemModal } from "./RedeemModal";
import { useToast } from "./Toast";

const STATUS_TONES: Record<string, BadgeTone> = { active: "accent", exhausted: "muted", expired: "muted", voided: "muted" };

interface CustomerEntitlementsCardProps {
  customerId: number;
  onChanged: () => Promise<unknown>;
}

export function CustomerEntitlementsCard({ customerId, onChanged }: CustomerEntitlementsCardProps) {
  const { me } = useAuth();
  const role = me?.systemRole ?? null;
  const canCreate = can(role, "entitlements", "create");
  const canUpdate = can(role, "entitlements", "update");
  const canList = can(role, "entitlements", "list");
  const showToast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [redeeming, setRedeeming] = useState<EntitlementDto | null>(null);
  const [busy, setBusy] = useState(false);

  const { data: entitlements = [] } = useQuery({
    queryKey: ["entitlements", "customer", customerId],
    enabled: canList,
    queryFn: async () =>
      (await api.get<{ data: EntitlementDto[] }>(`/customers/${customerId}/entitlements`))?.data ?? [],
  });

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["entitlements"] });
    await queryClient.invalidateQueries({ queryKey: ["deals"] });
    await onChanged();
  };

  const run = async (fn: () => Promise<unknown>, ok: string, fallback: string) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
      showToast(ok);
      return true;
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : fallback);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!canList) return null;
  const active = entitlements.filter((e) => e.status === "active");

  return (
    <>
      <div className="card">
        <div className="card-head">
          <h2>客户权益{active.length > 0 && `（待核销 ${active.length}）`}</h2>
          <div className="row-actions">
            <button type="button" onClick={() => navigate(`/entitlements${buildQuery({ customerId, tab: "ledger" })}`)}>
              全部记录
            </button>
            {canCreate && (
              <button type="button" className="btn-primary" onClick={() => setCreating(true)}>
                新增权益
              </button>
            )}
          </div>
        </div>
        <div className="card-body-flush">
          {entitlements.length === 0 ? (
            <div className="task-empty">暂无权益记录</div>
          ) : (
            entitlements.map((e) => (
              <div className="item-row" key={e.id}>
                <div className="item-main">
                  <div className="item-title">
                    {e.title}
                    <span className="badge-wrap">
                      {badge(entitlementStatusFilterLabels[e.status], STATUS_TONES[e.status] ?? "muted")}
                      {badge(entitlementSourceLabels[e.source], e.source === "deal" ? "plain" : "muted")}
                    </span>
                  </div>
                  <div className="item-meta">
                    <span>
                      已用 {e.usedCount} / {e.totalCount}，剩余 {e.remainingCount} 次
                    </span>
                    <span>· {e.expiresAt ? `有效期至 ${epochMsToDate(e.expiresAt)}` : "长期有效"}</span>
                    {e.note && <span>· {e.note}</span>}
                  </div>
                </div>
                {canUpdate && e.status === "active" && (
                  <span className="row-actions">
                    <button type="button" onClick={() => setRedeeming(e)}>
                      核销
                    </button>
                  </span>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {creating && (
        <EntitlementFormModal
          title="新增权益"
          presetCustomerId={customerId}
          busy={busy}
          onClose={() => setCreating(false)}
          onSubmit={async (body) => {
            if (await run(() => api.post("/entitlements", body), "已录入权益", "录入权益失败")) setCreating(false);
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
    </>
  );
}
