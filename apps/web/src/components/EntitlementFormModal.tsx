// K71 权益新增 / 调整弹窗。
// 新增：客户（EntityPicker，按 can() 取数）+ 名称 + 总次数 + 可选成交/产品/交付类型 + 有效期 + 备注；
// 调整：预填 + 带 updatedAt（行级 OCC）；总次数不得小于已核销次数（前端预检，服务端兜底 422）。
import { useState, type FormEvent } from "react";
import { can } from "@gb-crm/shared";

import type { EntitlementDto } from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { dateToEpochMsEndOfDay, epochMsToDate } from "../columns/common";
import {
  customerLabelCache,
  customerLookupOptionsLoader,
  customerOptionsLoader,
  dealLabelCache,
  dealOptionsLoader,
  deliveryTypeLabelCache,
  deliveryTypeOptionsLoader,
  productLabelCache,
  productOptionsLoader,
} from "../columns/relation";
import { EntityPicker } from "./EntityPicker";
import { Modal } from "./Modal";

interface EntitlementFormModalProps {
  title: string;
  /** 传 DTO = 调整模式（预填 + OCC updatedAt）；缺席 = 新建 */
  entitlement?: EntitlementDto;
  /** 新建时预选的客户（客户总览页入口） */
  presetCustomerId?: number;
  busy: boolean;
  onClose: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<void>;
}

export function EntitlementFormModal({
  title,
  entitlement,
  presetCustomerId,
  busy,
  onClose,
  onSubmit,
}: EntitlementFormModalProps) {
  const { me } = useAuth();
  const role = me?.systemRole ?? null;
  const editing = entitlement != null;
  const canDeal = can(role, "deals", "list");
  const canDeliveryType = can(role, "deliveries", "list");
  // 资料表单同款：有 customers.list 走列表 loader，否则走点查（K69）
  const customerLoader = can(role, "customers", "list") ? customerOptionsLoader : customerLookupOptionsLoader;
  const minSearchLength = can(role, "customers", "list") ? 0 : 2;

  const [customerIds, setCustomerIds] = useState<number[]>(
    entitlement ? [entitlement.customerId] : presetCustomerId ? [presetCustomerId] : [],
  );
  const [titleValue, setTitleValue] = useState(entitlement?.title ?? "");
  const [totalCount, setTotalCount] = useState(String(entitlement?.totalCount ?? 1));
  const [dealIds, setDealIds] = useState<number[]>(entitlement?.dealId ? [entitlement.dealId] : []);
  const [productIds, setProductIds] = useState<number[]>(entitlement?.productId ? [entitlement.productId] : []);
  const [deliveryTypeIds, setDeliveryTypeIds] = useState<number[]>(
    entitlement?.deliveryTypeId ? [entitlement.deliveryTypeId] : [],
  );
  const [expiresDay, setExpiresDay] = useState(epochMsToDate(entitlement?.expiresAt ?? null));
  const [note, setNote] = useState(entitlement?.note ?? "");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (customerIds.length === 0) {
      setError("请选择客户");
      return;
    }
    if (titleValue.trim() === "") {
      setError("请填写权益名称")
      return;
    }
    const count = Number(totalCount);
    if (!Number.isInteger(count) || count < 1) {
      setError("总次数须为不小于 1 的整数");
      return;
    }
    if (editing && count < entitlement!.usedCount) {
      setError(`总次数不能小于已核销次数（已核销 ${entitlement!.usedCount} 次）`)
      return;
    }
    // 「有效期至」含当天：写当天最后一毫秒，否则截止日当天会被判过期
    const expiresAt = dateToEpochMsEndOfDay(expiresDay);
    if (expiresDay.trim() !== "" && expiresAt === null) {
      setError("有效期日期无效");
      return;
    }
    setError(null);
    // source 由服务端按有无 dealId 推导，前端不传
    void onSubmit({
      ...(editing ? { updatedAt: entitlement!.updatedAt } : { customerId: customerIds[0], dealId: dealIds[0] ?? null }),
      title: titleValue.trim(),
      totalCount: count,
      productId: productIds[0] ?? null,
      deliveryTypeId: deliveryTypeIds[0] ?? null,
      expiresAt,
      note: note.trim() === "" ? null : note.trim(),
    });
  };

  return (
    <Modal title={title} onClose={onClose} form>
      <form className="form-grid" onSubmit={handleSubmit}>
        {editing ? (
          <div className="field">
            客户
            <input type="text" value={entitlement!.customer?.nickname ?? `#${entitlement!.customerId}`} disabled />
          </div>
        ) : (
          <div className="field">
            客户<span className="req-star">*</span>
            <EntityPicker
              loader={customerLoader}
              cache={customerLabelCache}
              selectedIds={customerIds}
              onChange={setCustomerIds}
              multiple={false}
              placeholder="搜索客户…"
              ariaLabel="权益客户"
              minSearchLength={minSearchLength}
            />
          </div>
        )}

        <label className="field">
          权益名称<span className="req-star">*</span>
          <input
            type="text"
            value={titleValue}
            placeholder="如 1v1 商业咨询 / 下午茶名额"
            onChange={(e) => setTitleValue(e.target.value)}
          />
        </label>

        <label className="field">
          总次数<span className="req-star">*</span>
          <input
            type="number"
            min={1}
            max={999}
            value={totalCount}
            onChange={(e) => setTotalCount(e.target.value)}
          />
          {editing && <span className="muted-text">已核销 {entitlement!.usedCount} 次</span>}
        </label>

        {canDeal && !editing && (
          <div className="field">
            关联成交（可选；须属于所选客户）
            <EntityPicker
              loader={dealOptionsLoader}
              cache={dealLabelCache}
              selectedIds={dealIds}
              onChange={setDealIds}
              multiple={false}
              placeholder="搜索成交…"
              ariaLabel="关联成交"
            />
          </div>
        )}

        <div className="field">
          关联产品（可选）
          <EntityPicker
            loader={productOptionsLoader}
            cache={productLabelCache}
            selectedIds={productIds}
            onChange={setProductIds}
            multiple={false}
            placeholder="搜索产品…"
            ariaLabel="关联产品"
          />
        </div>

        {canDeliveryType && (
          <div className="field">
            交付类型（可选）
            <EntityPicker
              loader={deliveryTypeOptionsLoader}
              cache={deliveryTypeLabelCache}
              selectedIds={deliveryTypeIds}
              onChange={setDeliveryTypeIds}
              multiple={false}
              placeholder="搜索交付类型…"
              ariaLabel="关联交付类型"
            />
          </div>
        )}

        <label className="field">
          有效期至（留空 = 长期有效）
          <input type="date" value={expiresDay} onChange={(e) => setExpiresDay(e.target.value)} />
        </label>

        <label className="field">
          备注
          <input
            type="text"
            value={note}
            placeholder="如 2026 存量录入 / 特批赠送"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>

        {error && <div className="form-error">{error}</div>}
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
