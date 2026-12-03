// K70 客户列表内部身份快捷筛选条（复用在 /customers 与 /my/customers）：
// - 族群胶囊（带在期/历史人数，如「在期私董 (12)」「历史私董 (5)」）一键切换；
// - 细分身份下拉（小私董 / 女商私董 / 创始私董 / 年度幕僚…）+ 在期/历史/全部切换。
import { useQuery } from "@tanstack/react-query";
import { can, identityStatusFilterLabels, type IdentityStatusFilter } from "@gb-crm/shared";

import { api } from "../api/client";
import type { IdentitiesSummaryDto } from "../api/types";
import { useAuth } from "../auth/AuthProvider";

export interface IdentityFilterValue {
  identityGroup?: string;
  identity?: string;
  identityStatus?: IdentityStatusFilter;
}

interface IdentityFilterBarProps {
  value: IdentityFilterValue;
  onChange: (next: IdentityFilterValue) => void;
}

export function IdentityFilterBar({ value, onChange }: IdentityFilterBarProps) {
  const { me } = useAuth();
  const canListCustomers = can(me?.systemRole ?? null, "customers", "list");

  const { data: summary } = useQuery({
    queryKey: ["identities", "summary"],
    enabled: canListCustomers,
    queryFn: async () => (await api.get<{ data: IdentitiesSummaryDto }>("/identities/summary"))?.data ?? null,
  });

  if (!summary || (summary.groups.length === 0 && summary.identities.length === 0)) {
    return null;
  }

  const isAll = !value.identityGroup && !value.identity;
  const activeStatus: IdentityStatusFilter = value.identityStatus ?? "active";

  return (
    <div className="identity-filter-bar" role="region" aria-label="内部身份筛选">
      <div className="identity-pills">
        <button
          type="button"
          className={isAll ? "identity-pill active" : "identity-pill"}
          onClick={() => onChange({})}
        >
          全部客户
        </button>
        {summary.groups.map((g) => {
          const activeSelected =
            !value.identity && value.identityGroup === g.groupCode && activeStatus === "active";
          const expiredSelected =
            !value.identity && value.identityGroup === g.groupCode && activeStatus === "expired";
          return (
            <span key={g.groupCode} className="identity-group-pair">
              <button
                type="button"
                className={activeSelected ? "identity-pill active" : "identity-pill"}
                onClick={() =>
                  onChange(
                    activeSelected
                      ? {}
                      : { identityGroup: g.groupCode, identityStatus: "active" },
                  )
                }
              >
                在期{g.groupName}
                <span className="identity-pill-count">{g.activeCount}</span>
              </button>
              <button
                type="button"
                className={expiredSelected ? "identity-pill active" : "identity-pill"}
                onClick={() =>
                  onChange(
                    expiredSelected
                      ? {}
                      : { identityGroup: g.groupCode, identityStatus: "expired" },
                  )
                }
              >
                历史{g.groupName}
                <span className="identity-pill-count">{g.expiredCount}</span>
              </button>
            </span>
          );
        })}
      </div>

      <div className="identity-selects">
        <select
          aria-label="细分身份筛选"
          value={value.identity ?? ""}
          onChange={(e) => {
            const code = e.target.value;
            if (!code) {
              onChange(
                value.identityGroup
                  ? { identityGroup: value.identityGroup, identityStatus: activeStatus }
                  : {},
              );
            } else {
              onChange({ identity: code, identityStatus: activeStatus });
            }
          }}
        >
          <option value="">全部细分身份</option>
          {summary.identities.map((it) => (
            <option key={it.id} value={it.code}>
              {it.groupName} · {it.name}（在期 {it.activeCount} / 历史 {it.expiredCount}）
            </option>
          ))}
        </select>

        {(value.identity || value.identityGroup) && (
          <select
            aria-label="身份在期状态"
            value={activeStatus}
            onChange={(e) =>
              onChange({
                ...(value.identity ? { identity: value.identity } : {}),
                ...(value.identityGroup ? { identityGroup: value.identityGroup } : {}),
                identityStatus: e.target.value as IdentityStatusFilter,
              })
            }
          >
            {(["active", "expired", "all"] as const).map((s) => (
              <option key={s} value={s}>
                {identityStatusFilterLabels[s]}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}
