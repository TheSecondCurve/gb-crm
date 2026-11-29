// Modal 的 Esc 行为：单层 Esc 关闭；嵌套时（K69：资料表单里开客户表单）只有最上层响应，
// 否则每个实例都在 window 上监听，一次 Esc 会把两层一起关掉、丢掉外层已填内容。
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { Modal } from "../src/components/Modal";

describe("Modal · Esc", () => {
  it("单层：Esc 调用 onClose", () => {
    const onClose = vi.fn();
    render(
      <Modal title="新增资料" onClose={onClose}>
        <div>表单内容</div>
      </Modal>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    // 其它按键不触发
    fireEvent.keyDown(window, { key: "a" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("嵌套：Esc 只关最上层；上层卸载后下一次 Esc 才关下层", () => {
    const closeOuter = vi.fn();
    function Harness() {
      const [innerOpen, setInnerOpen] = useState(true);
      return (
        <>
          <Modal title="新增资料" onClose={closeOuter}>
            <div>外层表单内容</div>
          </Modal>
          {innerOpen && (
            <Modal title="新建客户" onClose={() => setInnerOpen(false)}>
              <div>内层客户表单</div>
            </Modal>
          )}
        </>
      );
    }
    render(<Harness />);
    expect(screen.getByRole("dialog", { name: "新建客户" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "新增资料" })).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "新建客户" })).toBeNull(); // 内层已关
    expect(screen.getByRole("dialog", { name: "新增资料" })).toBeTruthy(); // 外层还在
    expect(closeOuter).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeOuter).toHaveBeenCalledTimes(1);
  });

  it("卸载后不再响应 Esc（不残留监听）", () => {
    const onClose = vi.fn();
    const { unmount } = render(
      <Modal title="新增资料" onClose={onClose}>
        <div>表单内容</div>
      </Modal>,
    );
    unmount();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
