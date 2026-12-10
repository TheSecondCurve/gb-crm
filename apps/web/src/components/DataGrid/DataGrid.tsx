import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useToast } from "../Toast";
import { ColumnPicker } from "./ColumnPicker";
import { EditableCell } from "./EditableCell";
import {
  createRowPatchQueue,
  type RowPatchQueue,
} from "./rowPatchQueue";
import type { GridColumn, GridRow, GridRowVersion } from "./types";

const TEXT_DEBOUNCE_MS = 300;

export interface DataGridProps<Row extends GridRow> {
  /** 列显隐 localStorage 命名空间 */
  gridId: string;
  columns: GridColumn<Row>[];
  rows: Row[];
  loading?: boolean;
  /** react-query 列表 query key（前缀匹配各页）；乐观更新 / 200 合并 / 409 替换都写它 */
  queryKey: readonly unknown[];
  /** 真正发 PATCH；409 时 reject 带 status/data 的错误（ApiError 即满足） */
  patchRow: (id: number, body: Record<string, unknown>) => Promise<Row>;
  /** 可插拔行版本；缺省使用数字 updatedAt */
  rowVersion?: GridRowVersion<Row>;
  isRowDisabled?: (row: Row) => boolean;
  /** 行尾操作列（删除按钮等） */
  renderRowActions?: (row: Row) => ReactNode;
  emptyText?: string;
  /** 空态副提示（如「点右上角新增」），仅在 rows 为空时展示 */
  emptyHint?: string;
  /** 开启行选择列（最左 checkbox + 表头全选）；selection 由父级受控 */
  selectable?: boolean;
  /** 已选行 id（配合 selectable）；列表页持有并管理（翻页/搜索时清空） */
  selectedIds?: number[];
  /** 选择变化回调（父级更新 selectedIds） */
  onSelectionChange?: (ids: number[]) => void;
  ref?: Ref<DataGridHandle>;
}

export interface DataGridHandle {
  /** 取消文本 debounce 并入队 + await 所有行队列排空（翻页 / 卸载前用） */
  flushAll: () => Promise<void>;
}

interface CellPos {
  rowId: number;
  colKey: string;
}

type ListLike<Row> = { data: Row[]; meta?: unknown };

/** 前缀匹配 queryKey 的所有列表缓存，按 id 就地更新一行 */
function mapRowInQueries<Row extends GridRow>(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  id: number,
  fn: (row: Row) => Row,
): void {
  queryClient.setQueriesData({ queryKey: [...queryKey] }, (old: ListLike<Row> | undefined) => {
    if (!old || !Array.isArray(old.data)) return old;
    return { ...old, data: old.data.map((r) => (r.id === id ? fn(r) : r)) };
  });
}

/** localStorage 列显隐 key 规范（DataGrid 与自定义表格共用，如圈子工作台客户表） */
export function storageKeyOf(gridId: string): string {
  return `gb-crm:datagrid:${gridId}:columns`;
}

function readStoredVisibleKeys(gridId: string): string[] | null {
  try {
    const raw = localStorage.getItem(storageKeyOf(gridId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((key): key is string => typeof key === "string");
  } catch {
    return null;
  }
}

/** 清理已不存在的 key、去重，并保证当前首列始终可见。 */
function normalizeVisibleKeys<Row>(columns: GridColumn<Row>[], keys: string[]): string[] {
  const available = new Set(columns.map((col) => col.key));
  const seen = new Set<string>();
  const next: string[] = [];
  for (const key of keys) {
    if (available.has(key) && !seen.has(key)) {
      seen.add(key);
      next.push(key);
    }
  }
  const first = columns[0]?.key;
  if (first && !seen.has(first)) next.unshift(first);
  return next;
}

function writeStoredVisibleKeys(gridId: string, keys: string[]): void {
  try {
    localStorage.setItem(storageKeyOf(gridId), JSON.stringify(keys));
  } catch {
    /* 忽略持久化失败 */
  }
}

function sameKeys(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

function displayValue<Row>(row: Row, col: GridColumn<Row>): ReactNode {
  if (col.render) return col.render(row);
  const v = col.getValue ? col.getValue(row) : (row as Record<string, unknown>)[col.key];
  if (v == null || v === "") return "";
  if (Array.isArray(v)) return v.join("、");
  return String(v);
}

/**
 * Excel 式表格内核（design.md §7）：
 * 单击选中、双击/Enter 编辑；Enter 下移、Tab 右移、Shift+Tab 左移、Esc 取消；
 * 文本 300ms debounce 入队，select/multi/relation 立即入队；每行串行 PATCH 队列见 rowPatchQueue.ts。
 */
export function DataGrid<Row extends GridRow>({
  gridId,
  columns,
  rows,
  loading,
  queryKey,
  patchRow,
  rowVersion,
  isRowDisabled,
  renderRowActions,
  emptyText = "暂无数据",
  emptyHint,
  selectable = false,
  selectedIds = [],
  onSelectionChange,
  ref,
}: DataGridProps<Row>) {
  const queryClient = useQueryClient();
  const showToast = useToast();

  const [initialStoredKeys] = useState<string[] | null>(() => readStoredVisibleKeys(gridId));
  const [visibleKeys, setVisibleKeys] = useState<string[]>(() =>
    normalizeVisibleKeys(columns, initialStoredKeys ?? columns.map((col) => col.key)),
  );
  const visibleKeysRef = useRef(visibleKeys);
  visibleKeysRef.current = visibleKeys;
  /** 首屏 loading 可能只有固定列：保留原始存储，等首次完整列到达后恢复一次旧显隐 */
  const restoreStoredKeysRef = useRef(true);
  /** 已在当前组件实例中出现过的列：之后新增的列默认可见，旧列的显隐选择不变 */
  const knownColumnKeysRef = useRef<Set<string>>(new Set(columns.map((col) => col.key)));
  const visibleGridIdRef = useRef(gridId);

  const [selected, setSelected] = useState<CellPos | null>(null);
  const [editing, setEditing] = useState<CellPos | null>(null);

  // columns 可异步增删：新列默认可见，旧列保留用户显隐；原地协调而不 remount，避免丢编辑态
  useEffect(() => {
    const gridChanged = visibleGridIdRef.current !== gridId;
    // 未知动态 key 在首屏 loading 不等于已删除；绝不能清理并覆盖原始 localStorage
    if (loading && (restoreStoredKeysRef.current || gridChanged)) return;
    const restoreStored = gridChanged || restoreStoredKeysRef.current;
    const storedKeys = gridChanged ? readStoredVisibleKeys(gridId) : initialStoredKeys;
    const previousKeys = visibleKeysRef.current;
    const freshKeys = restoreStored
      ? []
      : columns.filter((col) => !knownColumnKeysRef.current.has(col.key)).map((col) => col.key);
    const next = restoreStored
      ? normalizeVisibleKeys(columns, storedKeys ?? columns.map((col) => col.key))
      : normalizeVisibleKeys(columns, [...previousKeys, ...freshKeys]);
    restoreStoredKeysRef.current = false;
    visibleGridIdRef.current = gridId;
    knownColumnKeysRef.current = new Set(columns.map((col) => col.key));
    if (!sameKeys(previousKeys, next)) {
      visibleKeysRef.current = next;
      setVisibleKeys(next);
    }
    writeStoredVisibleKeys(gridId, next);
  }, [gridId, columns, loading, initialStoredKeys]);

  const containerRef = useRef<HTMLDivElement>(null);
  /** 每行一条 PATCH 队列（design.md §7.6） */
  const queuesRef = useRef<Map<number, RowPatchQueue>>(new Map());
  /** 文本编辑的 debounce：一格一份 */
  const debounceRef = useRef<{
    timer: ReturnType<typeof setTimeout>;
    row: Row;
    col: GridColumn<Row>;
    value: unknown;
  } | null>(null);

  // 最新回调挂 ref，供 unmount cleanup 使用
  const patchRowRef = useRef(patchRow);
  patchRowRef.current = patchRow;
  const rowVersionRef = useRef(rowVersion);
  rowVersionRef.current = rowVersion;
  const queryKeyRef = useRef(queryKey);
  queryKeyRef.current = queryKey;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const getQueue = useCallback((row: Row): RowPatchQueue => {
    let q = queuesRef.current.get(row.id);
    if (!q) {
      const id = row.id;
      const version = rowVersionRef.current;
      q = createRowPatchQueue<Row>({
        updatedAt: row.updatedAt,
        rowVersion: version,
        initialVersion: version?.get(row),
        patchFn: (body) => patchRowRef.current(id, body),
        onRow: (fresh) => {
          mapRowInQueries(queryClient, queryKeyRef.current, id, () => fresh);
        },
        onConflict: () => showToastRef.current("该行已被他人更新"),
        onError: (err) => {
          showToastRef.current(err instanceof Error ? err.message : "保存失败，请稍后重试");
          // 非 409 失败：乐观写入的缓存不可信（界面会假显「已保存」），invalidate 让列表重新拉取回滚
          void queryClient.invalidateQueries({ queryKey: [...queryKeyRef.current] });
        },
      });
      queuesRef.current.set(id, q);
    }
    return q;
  }, [queryClient]);

  // GET refetch 等外部更新对齐队列版本号（仅空闲时生效）
  useEffect(() => {
    const version = rowVersionRef.current;
    for (const row of rows) {
      queuesRef.current.get(row.id)?.syncUpdatedAt(row.updatedAt, version?.get(row));
    }
  }, [rows]);

  const commitValue = useCallback(
    (row: Row, col: GridColumn<Row>, value: unknown) => {
      let parsed = value;
      try {
        if (col.parseValue) parsed = col.parseValue(value);
      } catch (err) {
        showToastRef.current(err instanceof Error ? err.message : "保存失败，请稍后重试");
        return;
      }
      // 乐观更新 cache（§7.5）
      mapRowInQueries<Row>(queryClient, queryKeyRef.current, row.id, (r) =>
        col.applyOptimistic ? col.applyOptimistic(r, parsed) : ({ ...r, [col.key]: parsed } as Row),
      );
      getQueue(row).enqueue({ [col.patchKey ?? col.key]: parsed });
    },
    [queryClient, getQueue],
  );

  /** Tab/Enter/翻页/卸载前必须调用：取消 debounce 并立即入队（§7.4） */
  const flushDebounce = useCallback(() => {
    const d = debounceRef.current;
    if (!d) return;
    clearTimeout(d.timer);
    debounceRef.current = null;
    commitValue(d.row, d.col, d.value);
  }, [commitValue]);

  const cancelDebounce = useCallback(() => {
    const d = debounceRef.current;
    if (!d) return;
    clearTimeout(d.timer);
    debounceRef.current = null;
  }, []);

  const scheduleTextCommit = useCallback(
    (row: Row, col: GridColumn<Row>, value: unknown) => {
      cancelDebounce();
      debounceRef.current = {
        row,
        col,
        value,
        timer: setTimeout(() => {
          debounceRef.current = null;
          commitValue(row, col, value);
        }, TEXT_DEBOUNCE_MS),
      };
    },
    [cancelDebounce, commitValue],
  );

  const visibleCols = columns.filter((c) => visibleKeys.includes(c.key));
  const isEditableCol = (col: GridColumn<Row>) => col.editable === true && col.editor != null;

  // 行选择（受控）：selectAllRef 设表头 checkbox 的 indeterminate 态
  const selectedSet = new Set(selectedIds);
  const visibleRowIds = rows.map((r) => r.id);
  const allVisibleSelected = rows.length > 0 && rows.every((r) => selectedSet.has(r.id));
  const anyVisibleSelected = rows.some((r) => selectedSet.has(r.id));
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = anyVisibleSelected && !allVisibleSelected;
  }, [anyVisibleSelected, allVisibleSelected]);

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      onSelectionChange?.(selectedIds.filter((id) => !visibleRowIds.includes(id)));
    } else {
      onSelectionChange?.([...new Set([...selectedIds, ...visibleRowIds])]);
    }
  };
  const toggleRow = (id: number) => {
    onSelectionChange?.(selectedSet.has(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
  };

  const move = (dir: "down" | "right" | "left") => {
    const cur = editing;
    if (!cur) return;
    const colIdx = visibleCols.findIndex((c) => c.key === cur.colKey);
    const rowIdx = rows.findIndex((r) => r.id === cur.rowId);
    let target: CellPos | null = null;
    if (dir === "down" && rowIdx >= 0 && rowIdx < rows.length - 1) {
      target = { rowId: rows[rowIdx + 1]!.id, colKey: cur.colKey };
    } else if (dir === "right" && colIdx >= 0 && colIdx < visibleCols.length - 1) {
      target = { rowId: cur.rowId, colKey: visibleCols[colIdx + 1]!.key };
    } else if (dir === "left" && colIdx > 0) {
      target = { rowId: cur.rowId, colKey: visibleCols[colIdx - 1]!.key };
    }
    setEditing(null);
    if (target) {
      setSelected(target);
      const col = visibleCols.find((c) => c.key === target!.colKey);
      // 横向移动直接进入下一格编辑（Excel 式连改）；下移只选中
      if (dir !== "down" && col && isEditableCol(col)) setEditing(target);
    }
  };

  // 非编辑态下让选中格拿到焦点（Enter 进入编辑、焦点断言都依赖它）
  useEffect(() => {
    if (selected && !editing) {
      const cell = containerRef.current?.querySelector<HTMLElement>(
        `[data-cell="${selected.rowId}:${selected.colKey}"]`,
      );
      cell?.focus();
      cell?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
  }, [selected, editing]);

  const flushAll = useCallback(async () => {
    flushDebounce();
    await Promise.all([...queuesRef.current.values()].map((q) => q.flush()));
  }, [flushDebounce]);

  useImperativeHandle(ref, () => ({ flushAll }), [flushAll]);

  // 路由卸载：立即 flush debounce 并入队（§7.6）。PATCH 同步发出，排空由队列自己完成
  const flushAllRef = useRef(flushAll);
  flushAllRef.current = flushAll;
  useEffect(() => {
    return () => {
      void flushAllRef.current();
    };
  }, []);

  const handleCellClick = (row: Row, col: GridColumn<Row>) => {
    if (editing && (editing.rowId !== row.id || editing.colKey !== col.key)) {
      flushDebounce();
      setEditing(null);
    }
    setSelected({ rowId: row.id, colKey: col.key });
  };

  const handleCellDoubleClick = (row: Row, col: GridColumn<Row>) => {
    if (!isEditableCol(col)) return;
    flushDebounce();
    setSelected({ rowId: row.id, colKey: col.key });
    setEditing({ rowId: row.id, colKey: col.key });
  };

  const handleCellKeyDown = (e: React.KeyboardEvent, row: Row, col: GridColumn<Row>) => {
    if (e.key === "Enter" && isEditableCol(col)) {
      e.preventDefault();
      setSelected({ rowId: row.id, colKey: col.key });
      setEditing({ rowId: row.id, colKey: col.key });
    }
  };

  const pickerColumns = columns.map((c, i) => ({ key: c.key, label: c.label, locked: i === 0 }));
  const handleVisibleChange = (keys: string[]) => {
    const next = normalizeVisibleKeys(columns, keys);
    restoreStoredKeysRef.current = false;
    visibleKeysRef.current = next;
    setVisibleKeys(next);
    writeStoredVisibleKeys(gridId, next);
  };

  const toolbar = (
    <div className="grid-toolbar">
      <ColumnPicker columns={pickerColumns} visibleKeys={visibleKeys} onChange={handleVisibleChange} />
    </div>
  );

  if (loading) {
    return (
      <div className="data-grid" ref={containerRef}>
        {toolbar}
        <div className="grid-skeleton" aria-hidden="true">
          {Array.from({ length: 6 }, (_, r) => (
            <div key={r} className="grid-skeleton-row">
              {visibleCols.slice(0, 8).map((c, i) => (
                <span
                  key={c.key}
                  className="grid-skeleton-bar"
                  style={{ flex: i === 0 ? "1.4" : "1" }}
                />
              ))}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="data-grid" ref={containerRef}>
        {toolbar}
        <div className="empty">
          {emptyText}
          {emptyHint ? <div className="empty-hint">{emptyHint}</div> : null}
        </div>
      </div>
    );
  }

  return (
    <div className="data-grid" ref={containerRef}>
      {toolbar}
      <div className="data-grid-scroll">
        <table className={selectable ? "data-table data-grid-table has-select" : "data-table data-grid-table"}>
          <thead>
            <tr>
              {selectable && (
                <th className="grid-select-cell">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    aria-label="全选当前页"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAll}
                  />
                </th>
              )}
              {visibleCols.map((col) => (
                <th key={col.key} style={col.width ? { width: col.width, minWidth: col.width } : undefined}>
                  {col.label}
                </th>
              ))}
              {renderRowActions && <th>操作</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={isRowDisabled?.(row) ? "row-disabled" : undefined}>
                {selectable && (
                  <td className="grid-select-cell">
                    <input
                      type="checkbox"
                      aria-label={`选择 ${row.id}`}
                      checked={selectedSet.has(row.id)}
                      onChange={() => toggleRow(row.id)}
                    />
                  </td>
                )}
                {visibleCols.map((col) => {
                  const isSel = selected?.rowId === row.id && selected.colKey === col.key;
                  const isEd = editing?.rowId === row.id && editing.colKey === col.key;
                  return (
                    <td
                      key={col.key}
                      data-cell={`${row.id}:${col.key}`}
                      tabIndex={-1}
                      className={isSel ? "cell-selected" : undefined}
                      style={col.width ? { width: col.width, minWidth: col.width } : undefined}
                      onClick={() => handleCellClick(row, col)}
                      onDoubleClick={() => handleCellDoubleClick(row, col)}
                      onKeyDown={(e) => handleCellKeyDown(e, row, col)}
                    >
                      {isEd && isEditableCol(col) ? (
                        <EditableCell
                          row={row}
                          column={col}
                          onDraft={(value) => scheduleTextCommit(row, col, value)}
                          onCommitKey={(dir) => {
                            flushDebounce();
                            move(dir);
                          }}
                          onCommitNow={(value) => commitValue(row, col, value)}
                          onExit={() => setEditing(null)}
                          onCancel={() => {
                            cancelDebounce();
                            setEditing(null);
                          }}
                        />
                      ) : (
                        displayValue(row, col)
                      )}
                    </td>
                  );
                })}
                {renderRowActions && <td>{renderRowActions(row)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export type { GridColumn, GridEditorType, GridRowVersion, RelationOption } from "./types";
export { Pagination, PAGE_SIZE_OPTIONS } from "./Pagination";
