import {
  ADDITIVE,
  DIMENSIONS,
  ENUMS,
  FAILED_NOTE,
  LIST_ITEM_STATUSES,
  LIST_MEASURE,
  LIST_RUN_STATUSES,
  LIST_SORTS,
  MEASURES,
} from "./catalog.mjs";

const LIST_PAGE = 20;

const TERMINAL = new Set(["completed", "failed", "cancelled"]);

export class BoardError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function validateBoard(input) {
  if (!input || typeof input.id !== "string" || !input.id.trim()) throw new BoardError("看板缺少 id");
  if (typeof input.title !== "string" || !input.title.trim()) throw new BoardError("看板缺少标题");
  if (!Array.isArray(input.components) || !Array.isArray(input.layout)) throw new BoardError("看板缺少组件或布局");
  if (input.components.length > 12) throw new BoardError("一块看板最多 12 个组件");
  const seen = new Set();
  for (const component of input.components) validateComponent(component, seen);
  const placed = new Set();
  for (const cell of input.layout) {
    if (!seen.has(cell.component_id)) throw new BoardError("布局指向了不存在的组件");
    if (placed.has(cell.component_id)) throw new BoardError("组件不能重复摆放");
    placed.add(cell.component_id);
    for (const name of ["x", "y", "w", "h"]) {
      if (!Number.isInteger(cell[name])) throw new BoardError("布局坐标必须是整数");
    }
    if (cell.x < 0 || cell.y < 0 || cell.w < 3 || cell.h < 2 || cell.x + cell.w > 12) {
      throw new BoardError("组件超出 12 列网格，或小于最小尺寸");
    }
  }
  if (placed.size !== input.components.length) throw new BoardError("每个组件都要有布局");
  for (let left = 0; left < input.layout.length; left += 1) {
    for (let right = left + 1; right < input.layout.length; right += 1) {
      if (overlaps(input.layout[left], input.layout[right])) throw new BoardError("组件重叠");
    }
  }
  const filter = input.filter ?? {};
  const range = filter.range;
  if (!range || (range.kind === "relative" && !["today", "last_7_days", "last_30_days"].includes(range.preset))) {
    if (!(range?.kind === "absolute" && range.from && range.to)) throw new BoardError("筛选时间不合法");
  }
  if (range.kind === "absolute" && !(range.from < range.to)) throw new BoardError("绝对时间必须左早于右");
  if (filter.timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: filter.timezone });
    } catch {
      throw new BoardError("时区不合法");
    }
  }
  return {
    id: input.id,
    title: input.title.trim(),
    builtin: input.builtin === true,
    filter: {
      range: range.kind === "absolute"
        ? { kind: "absolute", from: range.from, to: range.to }
        : { kind: "relative", preset: range.preset },
      timezone: filter.timezone || "",
      ...(filter.channel ? { channel: filter.channel } : {}),
      ...(filter.recipe_id ? { recipe_id: filter.recipe_id } : {}),
    },
    components: input.components.map(normalizeComponent),
    layout: input.layout.map((cell) => ({
      component_id: cell.component_id,
      x: cell.x,
      y: cell.y,
      w: cell.w,
      h: cell.h,
    })),
  };
}

export function queryBoard(database, board, now = new Date()) {
  const views = board.list_views && typeof board.list_views === "object" && !Array.isArray(board.list_views)
    ? board.list_views
    : {};
  const valid = validateBoard(board);
  const range = resolveRange(valid.filter, now);
  return {
    from: range.from,
    to: range.to,
    timezone: range.timezone,
    components: valid.components.map((component) => ({
      id: component.id,
      result: queryComponent(database, component, valid.filter, now, views[component.id]),
    })),
  };
}

export function queryDetail(database, board, body, now = new Date()) {
  const valid = validateBoard(board);
  const component = valid.components.find((item) => item.id === body.component_id);
  if (!component) throw new BoardError("组件不存在", 404);
  const records = locate(database, component, valid.filter, body.key, body.series_key, now);
  const offset = Math.max(0, Number(body.offset) || 0);
  const limit = Math.min(100, Math.max(1, Number(body.limit) || 50));
  const items = records.map((row) => toDetail(row, component.dataset));
  return { items: items.slice(offset, offset + limit), total: items.length };
}

export function recipeSummary(database, recipeId, timezone, now = new Date()) {
  const result = queryBoard(database, {
    id: "summary",
    title: "摘要",
    builtin: false,
    filter: {
      range: { kind: "relative", preset: "last_7_days" },
      timezone: timezone || "UTC",
      recipe_id: recipeId,
    },
    components: [
      { id: "runs", title: "近 7 天运行", dataset: "work_runs", measure: "run_count", presentation: "number" },
      { id: "rate", title: "失败率", dataset: "work_runs", measure: "failure_rate", presentation: "number" },
    ],
    layout: [
      { component_id: "runs", x: 0, y: 0, w: 6, h: 2 },
      { component_id: "rate", x: 6, y: 0, w: 6, h: 2 },
    ],
  }, now);
  const runs = result.components.find((item) => item.id === "runs").result;
  const rate = result.components.find((item) => item.id === "rate").result;
  return {
    ratio: rate.value,
    items: [
      { label: "近 7 天运行", value: String(runs.value ?? 0) },
      { label: "失败率", value: rate.value == null ? "—" : `${Math.round(rate.value * 1000) / 10}%` },
    ].slice(0, 4),
    page: {
      page_id: "main",
      query: `board=automation&recipe_id=${encodeURIComponent(recipeId)}`,
    },
  };
}

export function queryList(database, board, body, now = new Date()) {
  const valid = validateBoard(board);
  const component = valid.components.find((item) => item.id === body.component_id);
  if (!component) throw new BoardError("组件不存在", 404);
  if (component.presentation !== "list") throw new BoardError("这个组件不是分页列表");
  return listPage(database, component, valid.filter, now, body.offset, columnFilters(body.filters));
}

function columnFilters(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const text = (value) => (typeof value === "string" ? value.trim().slice(0, 100) : "");
  const activity = text(raw.activity_on);
  return {
    title: text(raw.title),
    source: text(raw.source),
    item_status: LIST_ITEM_STATUSES.includes(raw.item_status) ? raw.item_status : "",
    run_status: LIST_RUN_STATUSES.includes(raw.run_status) ? raw.run_status : "",
    activity_on: /^\d{4}-\d{2}-\d{2}$/.test(activity) ? activity : "",
  };
}

function listPage(database, component, filter, now, offset, filters = {}) {
  const rows = listRows(database, component, filter, now, filters);
  const total = rows.length;
  const last = Math.max(0, Math.floor((total - 1) / LIST_PAGE) * LIST_PAGE);
  const start = Math.min(last, Math.max(0, Math.floor((Number(offset) || 0) / LIST_PAGE) * LIST_PAGE));
  return {
    presentation: "list",
    style: total === 0 ? "zero" : "value",
    total,
    offset: start,
    limit: LIST_PAGE,
    rows: rows.slice(start, start + LIST_PAGE),
  };
}

function listRows(database, component, filter, now, filters = {}) {
  const range = resolveRange(filter, now);
  const includes = (value, needle) => String(value ?? "").toLocaleLowerCase().includes(needle.toLocaleLowerCase());
  const items = new Map();
  for (const item of database.prepare(`SELECT id, thread_id, recipe_id, status, updated_at FROM work_items`).all()) {
    if (!item.thread_id || (filter.recipe_id && item.recipe_id !== filter.recipe_id)) continue;
    const known = items.get(item.thread_id);
    if (!known || String(item.updated_at) > String(known.updated_at)) items.set(item.thread_id, item);
  }
  const runs = new Map();
  for (const run of database.prepare(`SELECT id, work_item_id, status, created_at FROM work_runs`).all()) {
    const known = runs.get(run.work_item_id);
    if (!known || String(run.created_at) > String(known.created_at)) runs.set(run.work_item_id, run);
  }
  const rows = database.prepare(`
    SELECT thread_id, display_name, source, last_activity_at, is_unreplied FROM conversations
  `).all().flatMap((row) => {
    const source = row.source ?? "";
    if (filter.channel && source !== filter.channel) return [];
    if (component.source && source !== component.source) return [];
    if (component.in_range && !(row.last_activity_at >= range.from && row.last_activity_at < range.to)) return [];
    if (component.unreplied_only && row.is_unreplied !== 1) return [];
    const item = items.get(row.thread_id);
    if (filter.recipe_id && !item) return [];
    const run = item ? runs.get(item.id) : undefined;
    if (component.item_statuses && !component.item_statuses.includes(item?.status ?? "none")) return [];
    if (component.run_statuses && !component.run_statuses.includes(run?.status ?? "none")) return [];
    const title = row.display_name || row.thread_id;
    if (filters.title && !includes(title, filters.title)) return [];
    if (filters.source && source !== filters.source) return [];
    if (filters.item_status && (item?.status ?? "none") !== filters.item_status) return [];
    if (filters.run_status && (run?.status ?? "none") !== filters.run_status) return [];
    if (filters.activity_on) {
      if (!row.last_activity_at) return [];
      const parts = zonedParts(new Date(row.last_activity_at), range.timezone);
      if (`${parts.year}-${parts.month}-${parts.day}` !== filters.activity_on) return [];
    }
    return [{
      key: row.thread_id,
      target: "thread",
      record_id: row.thread_id,
      label: row.display_name || row.thread_id,
      source,
      last_activity_at: row.last_activity_at ?? null,
      unreplied: row.is_unreplied === 1,
      item_status: item?.status ?? null,
      run_id: run?.id ?? null,
      run_status: run?.status ?? null,
      run_at: run?.created_at ?? null,
    }];
  });
  const byActivity = (left, right) =>
    String(right.last_activity_at ?? "").localeCompare(String(left.last_activity_at ?? "")) ||
    String(left.key).localeCompare(String(right.key));
  if (component.sort === "last_run") {
    return rows.sort((left, right) =>
      String(right.run_at ?? "").localeCompare(String(left.run_at ?? "")) || byActivity(left, right));
  }
  return rows.sort(byActivity);
}

function queryComponent(database, component, filter, now, listView) {
  if (component.presentation === "list") {
    const view = listView && typeof listView === "object" ? listView : {};
    return listPage(database, component, filter, now, view.offset, columnFilters(view.filters));
  }
  const selected = selectCohort(database, component, filter, now);
  const note = selected.notes.join(" ");
  if (component.presentation === "number") {
    const measured = measureValue(component.measure, selected.rows);
    return finish(component, measured.style, measured.value, note);
  }
  if (component.list_records) {
    const measured = measureValue(component.measure, selected.rows);
    const ordered = orderRecords(component.measure, measured.records).slice(0, 20);
    return {
      presentation: "table",
      style: measured.style,
      note: note || undefined,
      rows: ordered.map((row) => ({
        ...toDetail(row, component.dataset),
        value: component.measure.startsWith("first_response") ? row.first_response_ms : 1,
      })),
    };
  }
  if (component.grain && component.split) {
    const groups = capGroups(groupRows(selected.rows, component.split), component.measure);
    const buckets = enumerateBuckets(selected.range, component.grain);
    return {
      presentation: "line",
      style: "value",
      note: note || undefined,
      series: groups.map((group) => ({
        key: group.key,
        label: group.label,
        points: buckets.map((bucket) => point(component.measure, group.records.filter((row) => inBucket(row, bucket)), bucket)),
      })),
    };
  }
  if (component.grain) {
    const buckets = enumerateBuckets(selected.range, component.grain).map((bucket) => {
      const measured = measureValue(component.measure, selected.rows.filter((row) => inBucket(row, bucket)));
      return { key: bucket.key, label: bucket.label, value: measured.value, style: measured.style };
    });
    if (component.presentation === "line") {
      return {
        presentation: "line",
        style: "value",
        note: note || undefined,
        series: [{ key: "all", label: component.title, points: buckets }],
      };
    }
    return { presentation: "bar", style: "value", note: note || undefined, buckets };
  }
  const groups = capGroups(groupRows(selected.rows, component.split), component.measure, groupLimit(component));
  const buckets = groups.map((group) => {
    const measured = measureValue(component.measure, group.records);
    return { key: group.key, label: group.label, value: measured.value, style: measured.style };
  });
  if (component.presentation === "table") {
    return { presentation: "table", style: "value", note: note || undefined, rows: buckets };
  }
  return { presentation: component.presentation, style: "value", note: note || undefined, buckets };
}

function locate(database, component, filter, key, seriesKey, now) {
  if (component.presentation === "list") return [];
  const selected = selectCohort(database, component, filter, now);
  if (component.presentation === "number") return measureValue(component.measure, selected.rows).records;
  if (component.list_records) {
    const measured = measureValue(component.measure, selected.rows);
    return orderRecords(component.measure, measured.records).filter((row) => recordId(row, component.dataset) === key);
  }
  if (component.grain && component.split) {
    const group = capGroups(groupRows(selected.rows, component.split), component.measure).find((item) => item.key === seriesKey);
    const bucket = enumerateBuckets(selected.range, component.grain).find((item) => item.key === key);
    if (!group || !bucket) return [];
    return measureValue(component.measure, group.records.filter((row) => inBucket(row, bucket))).records;
  }
  if (component.grain) {
    const bucket = enumerateBuckets(selected.range, component.grain).find((item) => item.key === key);
    if (!bucket) return [];
    return measureValue(component.measure, selected.rows.filter((row) => inBucket(row, bucket))).records;
  }
  const group = capGroups(groupRows(selected.rows, component.split), component.measure, groupLimit(component)).find((item) => item.key === key);
  return group ? measureValue(component.measure, group.records).records : [];
}

function groupLimit(component) {
  return component.presentation === "table" ? 20 : 8;
}

function selectCohort(database, component, filter, now) {
  const range = resolveRange(filter, now);
  const notes = [];
  if (component.measure === "failed_count") notes.push(FAILED_NOTE);
  if (component.measure === "unreplied_count") notes.push("不按时间筛选");
  if (filter.recipe_id && component.dataset !== "work_runs") notes.push("链路筛选不作用在这个组件上");
  const rows = loadRows(database, component.dataset).filter((row) => {
    if (component.measure !== "unreplied_count") {
      if (!(row.time >= range.from && row.time < range.to)) return false;
    }
    if (filter.channel && row.channel !== filter.channel) return false;
    if (component.dataset === "work_runs" && filter.recipe_id && row.recipe_id !== filter.recipe_id) return false;
    if (component.measure === "inbound_count" && row.direction !== "inbound") return false;
    if (component.measure === "unreplied_count" && row.is_unreplied !== 1) return false;
    return true;
  });
  return { rows, range, notes };
}

function loadRows(database, dataset) {
  if (dataset === "work_runs") {
    return database.prepare(`
      SELECT r.id, r.recipe_id, r.executor_type, r.trigger_kind, r.status, r.created_at, c.source AS channel
      FROM work_runs r
      LEFT JOIN work_items i ON i.id = r.work_item_id
      LEFT JOIN conversations c ON c.thread_id = i.thread_id
    `).all().map((row) => ({ ...row, time: row.created_at, channel: row.channel ?? "" }));
  }
  if (dataset === "conversations") {
    return database.prepare(`
      SELECT thread_id, display_name, source, first_inbound_at, first_response_ms, is_unreplied
      FROM conversations
    `).all().map((row) => ({
      ...row,
      time: row.first_inbound_at,
      channel: row.source ?? "",
    }));
  }
  return database.prepare(`
    SELECT m.record_id, m.thread_id, m.occurred_at, m.direction, c.source AS channel
    FROM messages m
    LEFT JOIN conversations c ON c.thread_id = m.thread_id
    WHERE m.record_class = 'utterance'
  `).all().map((row) => ({ ...row, time: row.occurred_at, channel: row.channel ?? "" }));
}

function measureValue(measure, rows) {
  if (measure === "run_count" || measure === "inbound_count" || measure === "unreplied_count") {
    return counted(rows);
  }
  if (measure === "failed_count") return counted(rows.filter((row) => row.status === "failed"));
  if (measure === "unanswered_count") {
    return counted(rows.filter((row) => row.first_response_ms == null));
  }
  if (measure === "failure_rate") {
    const terminal = rows.filter((row) => TERMINAL.has(row.status));
    if (terminal.length === 0) return { value: null, style: "empty", records: [] };
    const failed = terminal.filter((row) => row.status === "failed").length;
    return { value: failed / terminal.length, style: "value", records: terminal };
  }
  const sample = rows.filter((row) => row.first_response_ms != null);
  const value = nearestRank(sample.map((row) => row.first_response_ms), measure.endsWith("p90") ? 90 : 50);
  return { value, style: value == null ? "empty" : "value", records: sample };
}

function counted(rows) {
  return { value: rows.length, style: rows.length === 0 ? "zero" : "value", records: rows };
}

function groupRows(rows, dimension) {
  const groups = new Map();
  for (const row of rows) {
    const key = dimensionKey(row, dimension);
    const current = groups.get(key) ?? [];
    current.push(row);
    groups.set(key, current);
  }
  return [...groups.entries()].map(([key, records]) => ({ key, label: key === "other" ? "其他" : key, records }));
}

function dimensionKey(row, dimension) {
  const raw = row[dimension];
  const value = raw == null || raw === "" ? "" : String(raw);
  const known = ENUMS[dimension];
  if (known && !known.includes(value)) return "other";
  return value || "(空)";
}

function capGroups(groups, measure, limit = 8) {
  const additive = ADDITIVE.has(measure);
  if (!additive) {
    return groups
      .map((group) => ({ ...group, score: measureValue(measure, group.records).value }))
      .sort(byScore)
      .filter((group) => group.score != null)
      .slice(0, limit);
  }
  const named = groups.filter((group) => group.key !== "other");
  const folded = groups.filter((group) => group.key === "other").flatMap((group) => group.records);
  const scored = named
    .map((group) => ({ ...group, score: measureValue(measure, group.records).value ?? 0 }))
    .sort(byScore);
  const keep = scored.length + (folded.length > 0 ? 1 : 0) > limit ? limit - 1 : scored.length;
  const rest = scored.slice(keep).flatMap((group) => group.records).concat(folded);
  const kept = scored.slice(0, keep).map(({ score: _score, ...group }) => group);
  if (rest.length > 0) kept.push({ key: "other", label: "其他", records: rest });
  return kept;
}

function byScore(left, right) {
  return (right.score ?? -Infinity) - (left.score ?? -Infinity) || String(left.key).localeCompare(String(right.key));
}

function point(measure, rows, bucket) {
  const measured = measureValue(measure, rows);
  return { key: bucket.key, label: bucket.label, value: measured.value, style: measured.style };
}

function finish(component, style, value, note) {
  return {
    presentation: component.presentation,
    style,
    value,
    ...(note ? { note } : {}),
  };
}

function orderRecords(measure, rows) {
  const copy = [...rows];
  if (measure === "unreplied_count") {
    return copy.sort((left, right) => String(left.first_inbound_at).localeCompare(String(right.first_inbound_at)));
  }
  if (measure.startsWith("first_response")) {
    return copy.sort((left, right) => left.first_response_ms - right.first_response_ms);
  }
  return copy.sort((left, right) => String(right.time).localeCompare(String(left.time)));
}

function toDetail(row, dataset) {
  if (dataset === "work_runs") {
    return { key: row.id, target: "run", record_id: row.id, label: row.status ?? row.id, at: row.created_at, value: null };
  }
  if (dataset === "conversations") {
    return {
      key: row.thread_id,
      target: "thread",
      record_id: row.thread_id,
      label: row.display_name || row.thread_id,
      at: row.first_inbound_at,
      value: row.first_response_ms ?? null,
    };
  }
  return {
    key: row.record_id,
    target: "message",
    record_id: row.record_id,
    thread_id: row.thread_id,
    label: row.thread_id,
    at: row.occurred_at,
    value: null,
  };
}

function recordId(row, dataset) {
  if (dataset === "work_runs") return row.id;
  if (dataset === "conversations") return row.thread_id;
  return row.record_id;
}

function inBucket(row, bucket) {
  return row.time >= bucket.start && row.time < bucket.end;
}

export function resolveRange(filter, now = new Date()) {
  const timezone = filter.timezone || "UTC";
  if (filter.range.kind === "absolute") {
    return { from: filter.range.from, to: filter.range.to, timezone };
  }
  const today = zonedParts(now, timezone);
  const days = filter.range.preset === "today" ? 0 : filter.range.preset === "last_30_days" ? 29 : 6;
  const start = addDays(Number(today.year), Number(today.month), Number(today.day), -days);
  const end = addDays(Number(today.year), Number(today.month), Number(today.day), 1);
  return {
    from: utcFromZoned(start.year, start.month, start.day, timezone),
    to: utcFromZoned(end.year, end.month, end.day, timezone),
    timezone,
  };
}

const MAX_BUCKETS = 400;

function enumerateBuckets(range, grain) {
  let cursor = bucketStart(zonedParts(new Date(range.from), range.timezone), grain);
  const buckets = [];
  for (;;) {
    const start = utcFromZoned(cursor.year, cursor.month, cursor.day, range.timezone);
    if (start >= range.to) break;
    if (buckets.length >= MAX_BUCKETS) {
      throw new BoardError(`时间范围太长，按这个粒度会超过 ${MAX_BUCKETS} 个分组，请缩短范围或换更粗的粒度`);
    }
    const next = addGrain(cursor, grain);
    const end = utcFromZoned(next.year, next.month, next.day, range.timezone);
    if (end > range.from) {
      buckets.push({
        key: grain === "month" ? `${cursor.year}-${pad(cursor.month)}` : isoDate(cursor),
        label: grain === "month" ? `${cursor.year}-${pad(cursor.month)}` : isoDate(cursor),
        start,
        end,
      });
    }
    cursor = next;
  }
  return buckets;
}

function bucketStart(parts, grain) {
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  if (grain === "month") return { year, month, day: 1 };
  if (grain === "day") return { year, month, day };
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const back = weekday === 0 ? 6 : weekday - 1;
  return addDays(year, month, day, -back);
}

function addGrain(cursor, grain) {
  if (grain === "month") {
    const date = new Date(Date.UTC(cursor.year, cursor.month - 1 + 1, 1));
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: 1 };
  }
  if (grain === "week") return addDays(cursor.year, cursor.month, cursor.day, 7);
  return addDays(cursor.year, cursor.month, cursor.day, 1);
}

function validateComponent(component, seen) {
  if (!component?.id || seen.has(component.id)) throw new BoardError("组件 id 重复或缺失");
  seen.add(component.id);
  if (component.presentation === "list" || component.measure === LIST_MEASURE) {
    if (component.presentation !== "list" || component.dataset !== "conversations" || component.measure !== LIST_MEASURE) {
      throw new BoardError("分页列表只能列会话和它的编排状态");
    }
    if (component.split || component.grain || component.list_records) throw new BoardError("分页列表不能拆分或分桶");
    if (component.sort && !LIST_SORTS.includes(component.sort)) throw new BoardError("分页列表的排序不存在");
    if (component.source != null && typeof component.source !== "string") throw new BoardError("分页列表的渠道不合法");
    checkStatuses(component.item_statuses, LIST_ITEM_STATUSES, "编排状态");
    checkStatuses(component.run_statuses, LIST_RUN_STATUSES, "最近运行状态");
    return;
  }
  if (!MEASURES[component.dataset]?.includes(component.measure)) throw new BoardError("指标不属于这个数据集");
  if (component.split && !DIMENSIONS[component.dataset]?.includes(component.split)) throw new BoardError("拆分维度不存在");
  if (component.list_records && component.presentation !== "table") throw new BoardError("只有表可以列出记录");
  if (component.list_records && component.split) throw new BoardError("列出记录时不能再拆分");
  if (component.presentation === "number" && (component.split || component.grain || component.list_records)) {
    throw new BoardError("数字组件不能拆分或分桶");
  }
  if (component.presentation === "bar" && Boolean(component.split) === Boolean(component.grain)) {
    throw new BoardError("柱必须在拆分和粒度里选一个");
  }
  if (component.presentation === "line" && !component.grain) throw new BoardError("折线必须有时间粒度");
  if (component.presentation === "pie") {
    if (!component.split || component.grain) throw new BoardError("饼图必须按维度拆分，不能按时间");
    if (!ADDITIVE.has(component.measure)) throw new BoardError("饼图只能用于能加总的次数");
  }
  if (component.presentation === "table" && component.grain) throw new BoardError("表不能按时间粒度");
  if (component.presentation === "table" && !component.split && !component.list_records) {
    throw new BoardError("表要有拆分，或列出记录");
  }
}

function checkStatuses(value, known, label) {
  if (value == null) return;
  if (!Array.isArray(value) || value.some((status) => !known.includes(status))) {
    throw new BoardError(`分页列表的${label}筛选不合法`);
  }
}

function pickStatuses(value, known) {
  return known.filter((status) => value?.includes(status));
}

function normalizeComponent(component) {
  return {
    id: component.id,
    title: component.title || component.measure,
    dataset: component.dataset,
    measure: component.measure,
    presentation: component.presentation,
    ...(component.split ? { split: component.split } : {}),
    ...(component.grain ? { grain: component.grain } : {}),
    ...(component.list_records ? { list_records: true } : {}),
    ...(component.presentation === "list"
      ? {
          sort: component.sort || "last_activity",
          ...(component.source ? { source: component.source } : {}),
          ...(component.in_range ? { in_range: true } : {}),
          ...(component.item_statuses?.length ? { item_statuses: pickStatuses(component.item_statuses, LIST_ITEM_STATUSES) } : {}),
          ...(component.run_statuses?.length ? { run_statuses: pickStatuses(component.run_statuses, LIST_RUN_STATUSES) } : {}),
          ...(component.unreplied_only ? { unreplied_only: true } : {}),
        }
      : {}),
  };
}

function overlaps(left, right) {
  return left.x < right.x + right.w && right.x < left.x + left.w && left.y < right.y + right.h && right.y < left.y + left.h;
}

export function nearestRank(values, percentile) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.max(1, Math.round((percentile / 100) * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1];
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

function utcFromZoned(year, month, day, timeZone) {
  let utc = Date.UTC(year, month - 1, day);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = zonedParts(new Date(utc), timeZone);
    const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
    utc += Date.UTC(year, month - 1, day) - wall;
  }
  return new Date(utc).toISOString();
}

function addDays(year, month, day, delta) {
  const date = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function isoDate(cursor) {
  return `${cursor.year}-${pad(cursor.month)}-${pad(cursor.day)}`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}
