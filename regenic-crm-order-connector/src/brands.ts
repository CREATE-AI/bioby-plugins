import type { CopyRef } from "@regenic/domain";

/** 表单里「全部品牌」「全部项目」用的编号。不是数据库里的 id。 */
export const ALL_SCOPE = "*";

/** 品牌列表第一项。勾上以后包含每一个品牌。 */
export function allBrandChoice(): {
  value: string;
  label: { key: string };
  title: string;
  kind: "all";
} {
  return { value: ALL_SCOPE, label: { key: "option.brands.all" }, title: "全部品牌 all brands", kind: "all" };
}

/** 安装表单里选中的品牌 id。可以一个，也可以多个。空着表示还没选。「全部」不放在这份名单里。 */
export function brandIdsOf(config: Record<string, unknown>): string[] {
  return concreteIds(config.brand_ids);
}

/** 安装表单里选中的项目 id。空着表示不按项目收，品牌下的项目都要。「全部」不放在这份名单里。 */
export function projectIdsOf(config: Record<string, unknown>): string[] {
  return concreteIds(config.project_ids);
}

/** 选了「全部」。具体编号不再参与收窄。 */
export function selectsAll(value: unknown): boolean {
  return uniqueStrings(value).includes(ALL_SCOPE);
}

/**
 * 品牌列表里勾了「全部」就是全部品牌。同时勾了具体品牌也按全部记，保存后只留下这一项。
 * 只勾了具体品牌时，旧配置里的 all_brands 不再把它们清掉。
 * 名单是空的、但以前存过 all_brands，仍算全部，避免一打开就丢掉同步范围。
 */
export function wantsEveryBrand(config: Record<string, unknown>): boolean {
  if (selectsAll(config.brand_ids)) {
    return true;
  }
  if (brandIdsOf(config).length > 0) {
    return false;
  }
  return config.all_brands === true;
}

/**
 * 项目列表里勾了「全部」就是这些品牌下的每一个项目。
 * 只勾了具体项目时，旧配置里的 all_projects 不再把它们清掉。
 * 名单是空的、但以前存过 all_projects，仍算全部。什么都没选时，查询本身也不按项目收窄。
 */
export function wantsEveryProject(config: Record<string, unknown>): boolean {
  if (selectsAll(config.project_ids)) {
    return true;
  }
  if (projectIdsOf(config).length > 0) {
    return false;
  }
  return config.all_projects === true;
}

/**
 * 查订单用的品牌范围。undefined 是全部品牌，空数组是还没选。
 * 开关优先于还留在表单里的具体品牌。
 */
export function brandQueryIds(config: Record<string, unknown>): string[] | undefined {
  if (wantsEveryBrand(config)) {
    return undefined;
  }
  return brandIdsOf(config);
}

/** 查订单用的项目范围。选了「全部」或没选，都是不按项目收窄。 */
export function projectQueryIds(config: Record<string, unknown>): string[] {
  if (wantsEveryProject(config)) {
    return [];
  }
  return projectIdsOf(config);
}

function concreteIds(value: unknown): string[] {
  return uniqueStrings(value).filter((id) => id !== ALL_SCOPE);
}

/**
 * 这张订单在不在当前品牌和项目里。不看交付状态。
 * brandIds 不传是全部品牌。空数组是还没选品牌，一张都不算在内。
 */
export function orderMatchesScope(
  row: { brandId?: string; projectId?: string },
  brandIds: string[] | undefined,
  brandProjectIds: readonly string[],
  selectedProjectIds: readonly string[],
): "in" | "out" {
  if (!brandIds) {
    const picked = uniqueStrings(selectedProjectIds);
    if (picked.length === 0) {
      return "in";
    }
    return row.projectId && picked.includes(row.projectId) ? "in" : "out";
  }
  if (brandIds.length === 0) {
    return "out";
  }
  const narrowed = narrowProjectIds(brandProjectIds, selectedProjectIds);
  if (narrowed.restricted) {
    return row.projectId && narrowed.ids.includes(row.projectId) ? "in" : "out";
  }
  const inBrand = Boolean(row.brandId && brandIds.includes(row.brandId));
  const inProject = Boolean(row.projectId && brandProjectIds.includes(row.projectId));
  return inBrand || inProject ? "in" : "out";
}

/**
 * 没选项目时 restricted 为 false，订单仍按整个品牌收。
 * 选了项目就只留这些品牌下的项目；不在品牌里的编号丢掉，避免换品牌后把别的项目带进来。
 */
export function narrowProjectIds(
  brandProjectIds: readonly string[],
  selected: readonly string[] | undefined,
): { restricted: boolean; ids: string[] } {
  const picked = uniqueStrings(selected);
  if (picked.length === 0) {
    return { restricted: false, ids: [...brandProjectIds] };
  }
  const allowed = new Set(brandProjectIds);
  return { restricted: true, ids: picked.filter((id) => allowed.has(id)) };
}

export function uniqueStrings(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const text = typeof item === "string" ? item.trim() : "";
    if (!text || seen.has(text)) {
      continue;
    }
    seen.add(text);
    out.push(text);
  }
  return out;
}

export function pageChoices<T extends { value: string; label: CopyRef; title?: string; kind?: string }>(
  options: T[],
  query: string | undefined,
  cursor: string | undefined,
  limit: number | undefined,
  selected?: readonly string[],
): { options: T[]; next_cursor?: string } {
  const size = limit && limit > 0 ? limit : 50;
  const needle = query?.trim().toLowerCase() ?? "";
  const filtered = needle
    ? options.filter((option) => option.kind === "all" || choiceText(option).toLowerCase().includes(needle))
    : options;
  const ordered = needle ? filtered : echoSelected(filtered, selected);
  const offset = cursor && /^(0|[1-9]\d*)$/.test(cursor) ? Number(cursor) : 0;
  const slice = ordered.slice(offset, offset + size);
  const next = offset + slice.length;
  return {
    options: slice,
    ...(next < ordered.length ? { next_cursor: String(next) } : {}),
  };
}

function choiceText(option: { value: string; label: CopyRef; title?: string }): string {
  const label = typeof option.label === "string"
    ? option.label
    : "literal" in option.label
      ? option.label.literal
      : "";
  return `${label}\n${option.title ?? ""}\n${option.value}`;
}

/** 已保存的编号紧跟在「全部」后面，名称仍用数据库里的那条。搜索时不打乱结果。 */
function echoSelected<T extends { value: string; kind?: string }>(
  options: T[],
  selected: readonly string[] | undefined,
): T[] {
  const all = options.filter((option) => option.kind === "all");
  const wanted = uniqueStrings(selected).filter((id) => !all.some((option) => option.value === id));
  if (wanted.length === 0) {
    return options;
  }
  const byValue = new Map(options.map((option) => [option.value, option]));
  const pinned = wanted.flatMap((id) => {
    const option = byValue.get(id);
    return option ? [option] : [];
  });
  if (pinned.length === 0) {
    return options;
  }
  const pinnedIds = new Set(pinned.map((option) => option.value));
  const rest = options.filter((option) => option.kind !== "all" && !pinnedIds.has(option.value));
  return [...all, ...pinned, ...rest];
}
