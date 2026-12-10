// K73 客户 × 权益矩阵：格子显示 active 剩余次数，双击直接调整授予额度。
// 调整 ≠ 核销；实际交付仍从原台账进入 RedeemModal，避免只改数字却伪造交付流水。
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { can, entitlementStatusFilterLabels } from "@gb-crm/shared";
import { useNavigate } from "react-router-dom";

import { api, buildQuery } from "../api/client";
import type {
  EntitlementMatrixCellDto,
  EntitlementMatrixColumnDto,
  EntitlementMatrixRowDto,
} from "../api/types";
import { useAuth } from "../auth/AuthProvider";
import { epochMsToDate } from "../columns/common";
import { customerLabelCache, customerOptionsLoader } from "../columns/relation";
import {
  DataGrid,
  Pagination,
  type DataGridHandle,
  type GridColumn,
} from "./DataGrid/DataGrid";
import { EntityPicker } from "./EntityPicker";
import { SearchBar } from "./SearchBar";

interface EntitlementMatrixProps {
  presetCustomerId?: number | null;
  onOpenLedger: (customerId: number) => void;
}

type MatrixResponse = {
  data: EntitlementMatrixRowDto[];
  columns: EntitlementMatrixColumnDto[];
  meta: { page: number; pageSize: number; total: number };
};

const MATRIX_ROW_VERSION = {
  get: (row: EntitlementMatrixRowDto) => row.version,
  apply: (body: Record<string, unknown>, version: string | number) => ({ ...body, version }),
};

function parseRemainingCount(value: unknown): number {
  const text = String(value ?? "").trim();
  const count = Number(text);
  if (text === "" || !Number.isInteger(count) || count < 0 || count > 999_999) {
    throw new Error("剩余次数须为 0 到 999999 的整数");
  }
  return count;
}

function emptyCell(title: string, remainingCount: number): EntitlementMatrixCellDto {
  return {
    title,
    remainingCount,
    memberCount: 0,
    totalCount: 0,
    usedCount: 0,
    inactiveRemainingCount: 0,
    nearestExpiresAt: null,
    statuses: [],
    members: [],
  };
}

function cellTooltip(cell: EntitlementMatrixCellDto): string {
  const parts = [
    `可用剩余 ${cell.remainingCount} 次`,
    `总次数 ${cell.totalCount}，已核销 ${cell.usedCount}`,
    `${cell.memberCount} 笔权益记录`,
  ];
  if (cell.nearestExpiresAt !== null) parts.push(`最近到期 ${epochMsToDate(cell.nearestExpiresAt)}`);
  if (cell.inactiveRemainingCount > 0) {
    parts.push(`另有 ${cell.inactiveRemainingCount} 次已过期或作废，不计入可用剩余`);
  }
  return parts.join("\n");
}

export function EntitlementMatrix({ presetCustomerId, onOpenLedger }: EntitlementMatrixProps) {
  const { me } = useAuth();
  const role = me?.systemRole ?? null;
  const canWrite = can(role, "entitlements", "update");
  const canListCustomers = can(role, "customers", "list");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const gridRef = useRef<DataGridHandle>(null);
  const [q, setQ] = useState("");
  const [customerId, setCustomerId] = useState<number | null>(presetCustomerId ?? null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const query = useMemo(() => {
    const value: Record<string, string | number | undefined> = { page, pageSize };
    if (q.trim()) value.q = q.trim();
    if (customerId) value.customerId = customerId;
    return value;
  }, [customerId, page, pageSize, q]);
  const { data: matrix, isLoading } = useQuery({
    queryKey: ["entitlements", "matrix", query],
    queryFn: async () =>
      (await api.get<MatrixResponse>(`/entitlements/matrix${buildQuery(query)}`)) ?? {
        data: [],
        columns: [],
        meta: { page, pageSize, total: 0 },
      },
  });

  const columns = useMemo<GridColumn<EntitlementMatrixRowDto>[]>(() => {
    const customerColumn: GridColumn<EntitlementMatrixRowDto> = {
      key: "customer",
      label: "客户",
      width: 220,
      render: (row) => (
        <div className="cell-stack">
          <button type="button" className="link-button" onClick={() => navigate(`/customers/${row.id}`)}>
            {row.customer.nickname}
          </button>
          {row.customer.ownerName && <span className="cell-sub">{row.customer.ownerName}</span>}
        </div>
      ),
    };
    const dynamic = (matrix?.columns ?? []).map((column): GridColumn<EntitlementMatrixRowDto> => ({
      key: column.key,
      label: column.title,
      width: 156,
      editor: "text",
      editable: canWrite,
      patchKey: column.key,
      getValue: (row) => row.cells[column.key]?.remainingCount ?? "",
      parseValue: parseRemainingCount,
      applyOptimistic: (row, value) => {
        const remainingCount = value as number;
        const current = row.cells[column.key];
        return {
          ...row,
          cells: {
            ...row.cells,
            [column.key]: current
              ? { ...current, remainingCount }
              : emptyCell(column.title, remainingCount),
          },
        };
      },
      render: (row) => {
        const cell = row.cells[column.key];
        if (!cell) return <span className="entitlement-matrix-empty">—</span>;
        const statusText = cell.statuses
          .filter((status) => status !== "active")
          .map((status) => entitlementStatusFilterLabels[status])
          .join(" / ");
        return (
          <div className="entitlement-matrix-cell" title={cellTooltip(cell)}>
            <span className="entitlement-matrix-count">{cell.remainingCount}</span>
            {cell.inactiveRemainingCount > 0 && (
              <span className="cell-sub badge-warn-text">失效 {cell.inactiveRemainingCount}</span>
            )}
            {cell.inactiveRemainingCount === 0 && statusText && (
              <span className="cell-sub">{statusText}</span>
            )}
            {cell.nearestExpiresAt !== null && (
              <span className="cell-sub">{epochMsToDate(cell.nearestExpiresAt)} 到期</span>
            )}
          </div>
        );
      },
    }));
    return [customerColumn, ...dynamic];
  }, [canWrite, matrix?.columns, navigate]);

  const flushThen = (fn: () => void) => {
    void (async () => {
      await gridRef.current?.flushAll();
      fn();
    })();
  };

  const patchRow = async (customerIdValue: number, body: Record<string, unknown>) => {
    const { version, ...patch } = body;
    const entries = Object.entries(patch);
    if (entries.length === 0) throw new Error("矩阵单元格参数无效");
    let nextVersion = version;
    let latestRow: EntitlementMatrixRowDto | null = null;
    try {
      // DataGrid 会把在途期间的不同列合并成一个 pending；逐格提交并续接版本，不能只取第一键。
      for (const [key, remainingCount] of entries) {
        if (!key.startsWith("entitlement:")) throw new Error("矩阵单元格参数无效");
        const title = decodeURIComponent(key.slice("entitlement:".length));
        const response = await api.patch<{ data: EntitlementMatrixRowDto }>(
          `/entitlements/matrix/${customerIdValue}`,
          { title, remainingCount, version: nextVersion },
        );
        latestRow = response!.data;
        nextVersion = latestRow.version;
      }
      return latestRow!;
    } finally {
      // 当前矩阵行由 DataGrid 队列合并；其它关联视图失效，但不在在途保存期间重取整个矩阵。
      void queryClient.invalidateQueries({ queryKey: ["entitlements", "list"] });
      void queryClient.invalidateQueries({ queryKey: ["entitlements", "summary"] });
      void queryClient.invalidateQueries({ queryKey: ["entitlements", "events"] });
      void queryClient.invalidateQueries({ queryKey: ["customers"] });
      void queryClient.invalidateQueries({ queryKey: ["deals"] });
    }
  };

  return (
    <div className="card">
      <div className="card-body">
        <div className="search-bar">
          <SearchBar
            onSearch={(value) => flushThen(() => { setPage(1); setQ(value); })}
            placeholder="搜索客户昵称 / 手机 / 微信 / 标签…"
          />
          {canListCustomers && (
            <div className="customer-picker">
              <EntityPicker
                loader={customerOptionsLoader}
                cache={customerLabelCache}
                selectedIds={customerId ? [customerId] : []}
                onChange={(ids) => flushThen(() => { setPage(1); setCustomerId(ids[0] ?? null); })}
                multiple={false}
                placeholder="按客户筛选…"
                ariaLabel="按客户筛选权益矩阵"
              />
            </div>
          )}
          <span className="form-hint entitlement-matrix-hint">
            双击格子修改剩余次数；这里只调整额度，实际交付请去台账核销。
          </span>
        </div>
      </div>
      <div className="card-body-flush">
        <DataGrid
          ref={gridRef}
          gridId="entitlements-matrix"
          columns={columns}
          rows={matrix?.data ?? []}
          loading={isLoading}
          queryKey={["entitlements", "matrix"]}
          rowVersion={MATRIX_ROW_VERSION}
          patchRow={patchRow}
          renderRowActions={(row) => (
            <button type="button" onClick={() => onOpenLedger(row.id)}>
              台账明细
            </button>
          )}
          emptyText="暂无客户"
          emptyHint="先在客户信息中录入客户，再回来维护权益"
        />
      </div>
      <div className="card-footer">
        <Pagination
          page={page}
          pageSize={pageSize}
          total={matrix?.meta.total ?? 0}
          onChange={(nextPage, nextPageSize) => flushThen(() => {
            setPage(nextPage);
            setPageSize(nextPageSize);
          })}
        />
      </div>
    </div>
  );
}
