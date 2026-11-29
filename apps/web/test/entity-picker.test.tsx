// EntityPicker：搜索防抖出选项 → 点击添加 chip → × 移除；换搜索词已选 chips 保留；
// 单选模式选中替换 / × 清空；键盘 ↑↓/Enter 选择；已选滤除；Esc 收起。
// 受控组件：用有状态壳模拟父级回写 selectedIds。
import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { EntityPicker } from "../src/components/EntityPicker";
import type { RelationOption } from "../src/components/DataGrid/DataGrid";

const ALL: RelationOption[] = [
  { id: 1, label: "张三" },
  { id: 2, label: "李四" },
  { id: 3, label: "王五" },
];

/** 简单 loader：按 label 过滤（组件 300ms 防抖后才调到） */
const loader = (search: string) =>
  Promise.resolve(ALL.filter((o) => search.trim() === "" || o.label.includes(search.trim())));

interface HarnessProps {
  multiple?: boolean;
  initial?: number[];
  onChangeSpy?: (ids: number[]) => void;
}

/** 受控壳：内部维护 selectedIds，透传 onChange 给 spy */
function Harness({ multiple = true, initial = [], onChangeSpy }: HarnessProps) {
  const [ids, setIds] = useState<number[]>(initial);
  const [cache] = useState(() => new Map<number, string>([[1, "张三"]]));
  return (
    <EntityPicker
      loader={loader}
      cache={cache}
      selectedIds={ids}
      onChange={(next) => {
        setIds(next);
        onChangeSpy?.(next);
      }}
      multiple={multiple}
      placeholder="搜索客户…"
      ariaLabel="搜索客户"
    />
  );
}

describe("EntityPicker", () => {
  it("搜索防抖出选项 → 点击添加 chip → × 移除", async () => {
    const spy: number[][] = [];
    render(<Harness onChangeSpy={(ids) => spy.push(ids)} />);
    const input = screen.getByLabelText("搜索客户");
    fireEvent.change(input, { target: { value: "张" } });

    const option = await screen.findByRole("option", { name: "张三" });
    fireEvent.mouseDown(option);
    expect(spy.at(-1)).toEqual([1]);
    // 受控回写后 chip 出现（label 来自添加时写入的 cache）
    expect(await screen.findByText("张三")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "移除 张三" }));
    expect(spy.at(-1)).toEqual([]);
    // chip 移除按钮消失（候选下拉里可能仍有「张三」选项，不算）
    await waitFor(() => expect(screen.queryByRole("button", { name: "移除 张三" })).toBeNull());
  });

  it("换搜索词后已选 chips 仍在", async () => {
    render(<Harness initial={[1]} />);
    expect(screen.getByText("张三")).toBeTruthy();

    const input = screen.getByLabelText("搜索客户");
    fireEvent.change(input, { target: { value: "李" } });
    await screen.findByRole("option", { name: "李四" });
    expect(screen.getByText("张三")).toBeTruthy();
  });

  it("单选模式：选中替换、× 清空", async () => {
    const spy: number[][] = [];
    render(<Harness multiple={false} initial={[1]} onChangeSpy={(ids) => spy.push(ids)} />);
    // 已有选中时单选模式不渲染搜索框
    expect(screen.queryByLabelText("搜索客户")).toBeNull();

    // × 清空
    fireEvent.click(screen.getByRole("button", { name: "移除 张三" }));
    expect(spy.at(-1)).toEqual([]);

    // 清空后搜索框回来；选李四
    const option = await screen.findByLabelText("搜索客户");
    fireEvent.change(option, { target: { value: "李" } });
    fireEvent.mouseDown(await screen.findByRole("option", { name: "李四" }));
    expect(spy.at(-1)).toEqual([2]);

    // 单选已有选中时搜索框隐藏；× 掉李四再选王五 → 替换而非追加
    fireEvent.click(screen.getByRole("button", { name: "移除 李四" }));
    expect(spy.at(-1)).toEqual([]);
    const input2 = await screen.findByLabelText("搜索客户");
    fireEvent.change(input2, { target: { value: "王" } });
    fireEvent.mouseDown(await screen.findByRole("option", { name: "王五" }));
    expect(spy.at(-1)).toEqual([3]);
  });

  it("键盘：↓ 移动高亮，Enter 选择", async () => {
    const spy: number[][] = [];
    render(<Harness onChangeSpy={(ids) => spy.push(ids)} />);
    const input = screen.getByLabelText("搜索客户");
    // 聚焦即展开（change 设相同值不触发 onChange）
    fireEvent.focus(input);
    await screen.findByRole("option", { name: "张三" });

    fireEvent.keyDown(input, { key: "ArrowDown" }); // 高亮 李四
    fireEvent.keyDown(input, { key: "Enter" });
    expect(spy.at(-1)).toEqual([2]);
  });

  it("已选项从候选中滤除；Esc 收起下拉", async () => {
    render(<Harness initial={[1]} />);
    const input = screen.getByLabelText("搜索客户");
    fireEvent.focus(input);
    await screen.findByRole("option", { name: "李四" });
    expect(screen.queryByRole("option", { name: "张三" })).toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });
});

// K69：无 customers.list 的角色（实习生）选客户走点查接口——必须带关键字。
describe("EntityPicker · minSearchLength / onEdit / hint（K69）", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("minSearchLength=2：聚焦与单字都不调 loader，提示先输入；满 2 字才请求", async () => {
    const spy = vi.fn(loader);
    render(
      <EntityPicker
        loader={spy}
        cache={new Map<number, string>()}
        selectedIds={[]}
        onChange={() => undefined}
        minSearchLength={2}
        ariaLabel="搜索客户"
      />,
    );
    const input = screen.getByLabelText("搜索客户");

    fireEvent.focus(input);
    expect(await screen.findByText("输入至少 2 个字搜索")).toBeTruthy();
    fireEvent.change(input, { target: { value: "张" } });
    await sleep(450); // 越过 300ms 防抖
    expect(spy).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "张三" } });
    expect(await screen.findByRole("option", { name: "张三" })).toBeTruthy();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe("张三");
  });

  it("从满字数删回单字：候选清空、重新提示，旧选项不残留", async () => {
    render(
      <EntityPicker
        loader={loader}
        cache={new Map<number, string>()}
        selectedIds={[]}
        onChange={() => undefined}
        minSearchLength={2}
        ariaLabel="搜索客户"
      />,
    );
    const input = screen.getByLabelText("搜索客户");
    fireEvent.change(input, { target: { value: "张三" } });
    expect(await screen.findByRole("option", { name: "张三" })).toBeTruthy();

    fireEvent.change(input, { target: { value: "张" } });
    await waitFor(() => expect(screen.queryByRole("option", { name: "张三" })).toBeNull());
    expect(screen.getByText("输入至少 2 个字搜索")).toBeTruthy();
  });

  it("loader 抛错 / 422 不产生未处理拒绝：下拉显示「无匹配项」", async () => {
    const rejecting = vi.fn(() => Promise.reject(new Error("HTTP 422")));
    render(
      <EntityPicker
        loader={rejecting}
        cache={new Map<number, string>()}
        selectedIds={[]}
        onChange={() => undefined}
        ariaLabel="搜索客户"
      />,
    );
    fireEvent.focus(screen.getByLabelText("搜索客户"));
    await waitFor(() => expect(rejecting).toHaveBeenCalledTimes(1)); // 防抖后确实请求了
    expect(screen.getByText("无匹配项")).toBeTruthy();
  });

  it("选项 hint：候选行显示「昵称 · 脱敏联系方式」；chip 只显示 label", async () => {
    const hinted = () =>
      Promise.resolve([
        { id: 7, label: "小白", hint: "****5678 / xi***wx" },
        { id: 8, label: "小白", hint: null },
      ]);
    function Controlled() {
      const [ids, setIds] = useState<number[]>([]);
      const [cache] = useState(() => new Map<number, string>());
      return (
        <EntityPicker
          loader={hinted}
          cache={cache}
          selectedIds={ids}
          onChange={setIds}
          ariaLabel="搜索客户"
        />
      );
    }
    render(<Controlled />);
    fireEvent.focus(screen.getByLabelText("搜索客户"));
    const first = await screen.findByRole("option", { name: "小白 · ****5678 / xi***wx" });
    expect(first.querySelector(".entity-picker-hint")?.textContent).toBe("· ****5678 / xi***wx");
    expect(screen.getByRole("option", { name: "小白" })).toBeTruthy(); // 无 hint 的不加点缀

    fireEvent.mouseDown(first);
    // hint 不进 chip：chip 的文本只有昵称（通过它的「移除」按钮定位，避开下拉里的同名候选）
    const chip = await screen.findByRole("button", { name: "移除 小白" }).then((b) => b.closest(".chip"));
    expect(chip?.textContent).toBe("小白");
  });

  it("onEdit：已选 chip 出现「编辑」按钮并回传 id；不传 onEdit 则没有该按钮", async () => {
    const onEdit = vi.fn();
    render(
      <EntityPicker
        loader={loader}
        cache={new Map<number, string>([[1, "张三"]])}
        selectedIds={[1]}
        onChange={() => undefined}
        onEdit={onEdit}
        ariaLabel="搜索客户"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "编辑 张三" }));
    expect(onEdit).toHaveBeenCalledWith(1);

    cleanup();
    render(
      <EntityPicker
        loader={loader}
        cache={new Map<number, string>([[1, "张三"]])}
        selectedIds={[1]}
        onChange={() => undefined}
        ariaLabel="搜索客户"
      />,
    );
    expect(screen.queryByRole("button", { name: "编辑 张三" })).toBeNull();
    expect(screen.getByRole("button", { name: "移除 张三" })).toBeTruthy();
  });
});
