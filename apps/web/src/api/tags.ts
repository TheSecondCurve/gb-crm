// 拉取完整标签词表（分页扫全，修复词表 >100 条时下拉被截断的问题）。
import type { ListEnvelope } from "@gb-crm/shared";

import { api } from "./client";
import type { TagDto } from "./types";

const PAGE_SIZE = 100;
const MAX_PAGES = 10;

export async function fetchAllTags(domain: "customer" | "material" = "customer"): Promise<TagDto[]> {
  const queryPrefix =
    domain === "material"
      ? `/tags?domain=material&pageSize=${PAGE_SIZE}`
      : `/tags?pageSize=${PAGE_SIZE}`;
  const first = await api.get<ListEnvelope<TagDto>>(queryPrefix);
  const all = [...(first?.data ?? [])];
  const total = first?.meta?.total ?? all.length;
  for (let page = 2; all.length < total && page <= MAX_PAGES; page += 1) {
    const next = await api.get<ListEnvelope<TagDto>>(`${queryPrefix}&page=${page}`);
    const items = next?.data ?? [];
    if (items.length === 0) break;
    all.push(...items);
  }
  return all;
}
