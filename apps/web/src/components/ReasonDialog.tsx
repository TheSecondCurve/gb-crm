// K71 带原因输入的确认弹窗：撤销核销 / 作废 / 删除权益都要留可追溯的原因。
// reasonRequired=true 时空原因禁止提交（服务端同样 422 兜底）。
import { useState, type FormEvent } from "react";

import { Modal } from "./Modal";

interface ReasonDialogProps {
  title: string;
  message: string;
  confirmText: string;
  reasonRequired?: boolean;
  reasonLabel?: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}

export function ReasonDialog({
  title,
  message,
  confirmText,
  reasonRequired = false,
  reasonLabel = "原因",
  busy,
  onClose,
  onConfirm,
}: ReasonDialogProps) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (reasonRequired && reason.trim() === "") {
      setError("请填写原因（用于操作记录追溯）");
      return;
    }
    setError(null);
    void onConfirm(reason.trim());
  };

  return (
    <Modal title={title} onClose={onClose} form>
      <form className="form-grid" onSubmit={handleSubmit}>
        <p className="form-hint">{message}</p>
        <label className="field">
          {reasonLabel}
          {reasonRequired && <span className="req-star">*</span>}
          <input
            type="text"
            value={reason}
            maxLength={200}
            placeholder={reasonRequired ? "必填，写入操作记录" : "可选，写入操作记录"}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-foot">
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button type="submit" className="btn-danger" disabled={busy}>
            {busy ? "处理中…" : confirmText}
          </button>
        </div>
      </form>
    </Modal>
  );
}
