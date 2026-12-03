// K71 交付详情页「待核销权益」卡：列出本场交付单客户集合中的待核销权益，一键核销并预填关联当前交付单。
// 无待核销权益时整卡不渲染（不打扰日常交付流程）。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { can } from "@gb-crm/shared";

import { api, ApiError, buildQuery } from "../api/client";
import type { EntitlementDto } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { badge } from "../columns/common";
import { RedeemModal } from "./RedeemModal";
import { useToast } from "./Toast";

interface DeliveryEntitlementsCardProps {
  deliveryId: number;
  customerIds: number[];
}

export function DeliveryEntitlementsCard({ deliveryId, customerIds }: DeliveryEntitlementsCardProps) {
  const { me } = useAuth();
  const role = me?.systemRole ?? null;
  const canList = can(role, "entitlements", "list");
  const canUpdate = can(role, "entitlements", "update");
  const showToast = useToast();
  const queryClient = useQueryClient();
  const [redeeming, setRedeeming] = useState<EntitlementDto | null>(null);
  const [busy, setBusy] = useState(false);

  const { data: pending = [] } = useQuery({
    queryKey: ["entitlements", "delivery-pending", deliveryId, customerIds],
    enabled: canList && customerIds.length > 0,
    queryFn: async () =>
      (
        await api.get<{ data: EntitlementDto[] }>(
          `/entitlements${buildQuery({ customerIds: customerIds.join(","), status: "active", pageSize: 100 })}`,
        )
      )?.data ?? [],
  });

  if (!canList || pending.length === 0) return null;

  const redeem = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      await api.post(`/entitlements/${redeeming!.id}/redeem`, body);
      await queryClient.invalidateQueries({ queryKey: ["entitlements"] });
      await queryClient.invalidateQueries({ queryKey: ["deals"] });
      showToast("已核销，并已关联本场交付");
      setRedeeming(null);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "核销失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="card">
        <div className="card-head">
          <h2>待核销权益（{pending.length}）</h2>
        </div>
        <div className="card-body-flush">
          {pending.map((e) => (
            <div className="item-row" key={e.id}>
              <div className="item-main">
                <div className="item-title">
                  {e.customer?.nickname ?? `#${e.customerId}`}
                  <span className="badge-wrap">{badge(e.title, "accent")}</span>
                </div>
                <div className="item-meta">剩余 {e.remainingCount} 次 · 已用 {e.usedCount} / {e.totalCount}</div>
              </div>
              {canUpdate && (
                <span className="row-actions">
                  <button type="button" onClick={() => setRedeeming(e)}>
                    顺手核销
                  </button>
                </span>
              )}
            </div>
          ))}
        </div>
      </div>
      {redeeming && (
        <RedeemModal
          entitlement={redeeming}
          presetDeliveryId={deliveryId}
          busy={busy}
          onClose={() => setRedeeming(null)}
          onSubmit={redeem}
        />
      )}
    </>
  );
}
