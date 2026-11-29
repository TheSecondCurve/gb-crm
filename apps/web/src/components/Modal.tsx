import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface ModalProps {
  title: string;
  onClose: () => void;
  /** .modal-wide（560px），默认 420px */
  wide?: boolean;
  /** .modal-form：近全屏宽（多列表单用，RecordFormModal） */
  form?: boolean;
  children: ReactNode;
}

/**
 * 打开中的弹窗栈（模块级）。每个实例都在 window 捕获阶段监听 Esc，不设栈的话
 * 嵌套时（K69：资料表单里开客户表单）一次 Esc 会把内外两层一起关掉，外层已填内容全丢。
 * 栈只在挂载 / 卸载时增删，不随父组件重渲染变动——否则外层 onClose 换了引用会被重新压栈顶。
 */
const openModals: object[] = [];

/** 白底、顶 3px --accent；点遮罩或按 Esc 关闭（嵌套时仅最上层响应 Esc） */
export function Modal({ title, onClose, wide, form, children }: ModalProps) {
  // Esc 回调经 ref 取最新值，让监听只在挂载时注册一次（栈序稳定）
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const token = {};
    openModals.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (openModals[openModals.length - 1] !== token) return; // 不是栈顶：留给上层弹窗
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      const index = openModals.indexOf(token);
      if (index >= 0) openModals.splice(index, 1);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  // portal 到 body：position: fixed 必须相对视口定位。内联在页面树里时，
  // 任何祖先的 transform（如 .main page-enter 动画残留）都会把遮罩劫持成
  // 相对整页内容定位——长页面（设置/后台任务）弹窗会落到滚动深处。
  return createPortal(
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={form ? "modal modal-form" : wide ? "modal modal-wide" : "modal"}
        role="dialog"
        aria-label={title}
      >
        <h2>{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}
