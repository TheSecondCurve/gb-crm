// K71 核销弹窗：次数（≤ 剩余）+ 使用日期（默认今天，可补录）+ 可选交付单 + 备注；
// 交付详情页入口预填 deliveryId。校验失败/409 由调用方 toast。
import { useState, type FormEvent } from "react";
import { can } from "@gb-crm/shared";

import type { EntitlementDto } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { dateToEpochMs, epochMsToDate } from "../columns/common";
import { deliveryLabelCache, deliveryOptionsLoader } from "../columns/relation";
import { EntityPicker } from "./EntityPicker";
import { Modal } from "./Modal";

interface RedeemModalProps {
  entitlement: EntitlementDto;
  /** 交付详情页「顺手核销」预填 */
  presetDeliveryId?: number;
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
}

export function RedeemModal({ entitlement, presetDeliveryId, busy, onClose, onSubmit }: RedeemModalProps) {
  const { me } = useAuth();
  const canPickDelivery = can(me?.systemRole ?? null, "deliveries", "list");
  const [quantity, setQuantity] = useState("1");
  const [usedDay, setUsedDay] = useState(epochMsToDate(Date.now()));
  const [deliveryIds, setDeliveryIds] = useState<number[]>(presetDeliveryId ? [presetDeliveryId] : []);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty < 1) {
      setError("核销次数须为不小于 1 的整数");
      return;
    }
    if (qty > entitlement.remainingCount) {
      setError(`核销次数超过剩余次数（剩余 ${entitlement.remainingCount} 次）`);
      return;
    }
    const redeemedAt = dateToEpochMs(usedDay);
    if (redeemedAt === null) {
      setError("使用日期无效");
      return;
    }
    setError(null);
    void onSubmit({
      quantity: qty,
      redeemedAt,
      deliveryId: deliveryIds[0] ?? null,
      note: note.trim() === "" ? null : note.trim(),
    });
  };

  return (
    <Modal title={`核销：${entitlement.title}`} onClose={onClose} form>
      <form className="form-grid" onSubmit={handleSubmit}>
        <div className="field">
          客户
          <input type="text" value={entitlement.customer?.nickname ?? `#${entitlement.customerId}`} disabled />
        </div>
        <div className="field">
          剩余次数
          <input type="text" value={`${entitlement.remainingCount} / ${entitlement.totalCount}`} disabled />
        </div>
        <label className="field">
          本次核销次数<span className="req-star">*</span>
          <input
            type="number"
            min={1}
            max={entitlement.remainingCount}
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
          />
        </label>
        <label className="field">
          使用日期<span className="req-star">*</span>
          <input type="date" value={usedDay} onChange={(e) => setUsedDay(e.target.value)} />
        </label>
        {canPickDelivery && (
          <div className="field">
            关联交付单（可选；客户须在交付单中）
            <EntityPicker
              loader={deliveryOptionsLoader}
              cache={deliveryLabelCache}
              selectedIds={deliveryIds}
              onChange={setDeliveryIds}
              multiple={false}
              placeholder="搜索交付单…"
              ariaLabel="核销关联交付单"
            />
          </div>
        )}
        <label className="field">
          备注
          <input type="text" value={note} placeholder="如 第一次咨询已交付" onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-foot">
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="btn-primary" disabled={busy}>
            {busy ? "核销中…" : "确认核销"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
