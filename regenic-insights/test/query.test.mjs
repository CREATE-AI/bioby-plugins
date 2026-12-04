import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openBoards } from "../src/boards.mjs";
import { builtinBoards } from "../src/boards.mjs";
import { BoardError, queryBoard, queryDetail, queryList, recipeSummary } from "../src/query.mjs";
import { openStore } from "../src/store.mjs";

const now = new Date("2026-12-03T12:00:00.000Z");

test("failure rate excludes running runs and daily bars stay dense", () => {
  const { store, root } = tempStore();
  try {
    store.apply(run("r1", "failed", "2026-12-01T00:00:00.000Z", "1"));
    store.apply(run("r2", "running", "2026-12-01T01:00:00.000Z", "2"));
    store.apply(run("r3", "completed", "2026-12-02T02:00:00.000Z", "3"));
    const board = automationDraft();
    const result = queryBoard(store.database, board, now);
    const rate = component(result, "rate");
    const daily = component(result, "daily_runs");
    const failed = component(result, "daily_failed");
    assert.equal(rate.value, 0.5);
    assert.equal(daily.buckets.find((bucket) => bucket.key === "2026-12-01").value, 2);
    assert.equal(daily.buckets.find((bucket) => bucket.key === "2026-12-02").value, 1);
    assert.ok(daily.buckets.some((bucket) => bucket.key === "2026-11-27" && bucket.value === 0));
    assert.equal(failed.buckets.find((bucket) => bucket.key === "2026-12-01").value, 1);
    assert.match(failed.note, /不等于失败率/);
    const summary = recipeSummary(store.database, "recipe-1", "UTC", now);
    const compared = queryBoard(store.database, {
      ...board,
      filter: { ...board.filter, timezone: "UTC", recipe_id: "recipe-1" },
    }, now);
    assert.equal(summary.items[0].value, String(component(compared, "runs").value));
    assert.equal(summary.ratio, component(compared, "rate").value);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("moving a message recomputes both conversations and medians are per day", () => {
  const { store, root } = tempStore();
  try {
    store.apply(message("m1", "thread-a", "2026-12-01T01:00:00.000Z", "inbound", "1"));
    store.apply(message("m2", "thread-a", "2026-12-01T01:00:10.000Z", "outbound", "2"));
    store.apply(message("m1", "thread-b", "2026-12-01T01:00:00.000Z", "inbound", "3"));
    store.apply(message("m3", "thread-b", "2026-12-02T03:00:00.000Z", "outbound", "4"));
    store.apply(message("m4", "thread-c", "2026-12-01T00:00:00.000Z", "inbound", "5"));
    store.apply(message("m5", "thread-c", "2026-12-01T00:00:10.000Z", "outbound", "6"));
    const result = queryBoard(store.database, {
      id: "days",
      title: "按日",
      builtin: false,
      filter: {
        range: { kind: "absolute", from: "2026-12-01T00:00:00.000Z", to: "2026-12-03T00:00:00.000Z" },
        timezone: "UTC",
      },
      components: [
        { id: "median", title: "中位数", dataset: "conversations", measure: "first_response_median", presentation: "bar", grain: "day" },
        { id: "threads", title: "按会话", dataset: "conversations", measure: "first_response_median", presentation: "table", list_records: true },
      ],
      layout: [
        { component_id: "median", x: 0, y: 0, w: 6, h: 4 },
        { component_id: "threads", x: 6, y: 0, w: 6, h: 4 },
      ],
    }, now);
    const buckets = component(result, "median").buckets;
    assert.equal(buckets.find((bucket) => bucket.key === "2026-12-01").value, 10_000);
    assert.equal(buckets.find((bucket) => bucket.key === "2026-12-02").value, null);
    const threads = component(result, "threads").rows.map((row) => row.record_id);
    assert.deepEqual(threads, ["thread-c", "thread-b"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects a pie of failure rate, keeps boards outside the analytics file, and drills the other bucket", () => {
  const { store, root } = tempStore();
  const saved = openBoards(join(root, "boards.json"));
  try {
    assert.throws(() => saved.save({
      ...builtinBoards().automation,
      components: [
        ...builtinBoards().automation.components,
        { id: "pie", title: "饼", dataset: "work_runs", measure: "failure_rate", presentation: "pie", split: "status" },
      ],
      layout: [
        ...builtinBoards().automation.layout,
        { component_id: "pie", x: 0, y: 10, w: 4, h: 4 },
      ],
    }), (error) => error instanceof BoardError);
    for (let index = 0; index < 9; index += 1) {
      store.apply(run(`r${index}`, "completed", "2026-12-01T00:00:00.000Z", String(index + 1), `recipe-${index}`));
    }
    const board = {
      id: "split",
      title: "拆分",
      builtin: false,
      filter: {
        range: { kind: "absolute", from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z" },
        timezone: "UTC",
      },
      components: [
        { id: "by", title: "按链路", dataset: "work_runs", measure: "run_count", presentation: "bar", split: "recipe_id" },
      ],
      layout: [{ component_id: "by", x: 0, y: 0, w: 6, h: 4 }],
    };
    const result = queryBoard(store.database, board, now);
    const buckets = component(result, "by").buckets;
    assert.equal(buckets.length, 8);
    assert.equal(buckets.at(-1).key, "other");
    const detail = queryDetail(store.database, board, { component_id: "by", key: "other" }, now);
    assert.equal(detail.total, 2);
    store.reset();
    assert.equal(saved.get("automation").title, "自动化效果");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("deleting a conversation drops its messages", () => {
  const { store, root } = tempStore();
  try {
    store.apply(message("m1", "thread-a", "2026-12-01T01:00:00.000Z", "inbound", "1"));
    store.apply(message("m2", "thread-b", "2026-12-01T02:00:00.000Z", "inbound", "2"));
    store.apply({ seq: "3", kind: "conversation", op: "delete", record_id: "thread-a", at: "2026-12-01T03:00:00.000Z" });
    const left = store.database.prepare("SELECT record_id FROM messages ORDER BY record_id").all();
    assert.deepEqual(left.map((row) => row.record_id), ["m2"]);
    const conversations = store.database.prepare("SELECT thread_id FROM conversations").all();
    assert.deepEqual(conversations.map((row) => row.thread_id), ["thread-b"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ranges that need too many buckets are rejected, not truncated", () => {
  const { store, root } = tempStore();
  try {
    const board = {
      id: "long",
      title: "长区间",
      builtin: false,
      filter: {
        range: { kind: "absolute", from: "2024-01-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" },
        timezone: "UTC",
      },
      components: [{ id: "daily", title: "每日", dataset: "work_runs", measure: "run_count", presentation: "bar", grain: "day" }],
      layout: [{ component_id: "daily", x: 0, y: 0, w: 6, h: 4 }],
    };
    assert.throws(() => queryBoard(store.database, board, now), BoardError);
    const monthly = { ...board, components: [{ ...board.components[0], grain: "month" }] };
    assert.equal(component(queryBoard(store.database, monthly, now), "daily").buckets.length, 24);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the orchestration list pages conversations with their latest work item and run", () => {
  const { store, root } = tempStore();
  try {
    let seq = 1;
    for (let index = 0; index < 25; index += 1) {
      const at = new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString();
      store.apply({
        seq: String(seq++),
        kind: "conversation",
        op: "upsert",
        record_id: `crm-delivery:${index}`,
        at,
        record: { display_name: `订单 ${index}`, source: index < 22 ? "crm-delivery" : "feishu", last_activity_at: at },
      });
    }
    store.apply({
      seq: String(seq++),
      kind: "work_item",
      op: "upsert",
      record_id: "item-a",
      at: "2026-12-01T01:00:00.000Z",
      record: { thread_id: "crm-delivery:3", recipe_id: "recipe-1", status: "running", created_at: "2026-12-01T01:00:00.000Z", updated_at: "2026-12-01T01:00:00.000Z" },
    });
    store.apply({ ...run("run-old", "failed", "2026-12-01T01:01:00.000Z", String(seq++)), record_id: "run-old", record: { ...run("x", "failed", "2026-12-01T01:01:00.000Z", "0").record, work_item_id: "item-a" } });
    store.apply({ ...run("run-new", "completed", "2026-12-01T01:02:00.000Z", String(seq++)), record_id: "run-new", record: { ...run("x", "completed", "2026-12-01T01:02:00.000Z", "0").record, work_item_id: "item-a" } });
    const board = {
      id: "orders",
      title: "订单",
      builtin: false,
      filter: { range: { kind: "relative", preset: "today" }, timezone: "UTC" },
      components: [{ id: "list", title: "订单", dataset: "conversations", measure: "orchestration", presentation: "list", source: "crm-delivery" }],
      layout: [{ component_id: "list", x: 0, y: 0, w: 12, h: 8 }],
    };
    const first = component(queryBoard(store.database, board, now), "list");
    assert.equal(first.total, 22);
    assert.equal(first.rows.length, 20);
    assert.equal(first.rows[0].key, "crm-delivery:21");
    const viewed = component(queryBoard(store.database, {
      ...board,
      list_views: { list: { offset: 20, filters: { title: "订单 0" } } },
    }, now), "list");
    assert.deepEqual(viewed.rows.map((row) => row.key), ["crm-delivery:0"]);
    assert.equal(viewed.offset, 0);
    const second = queryList(store.database, board, { component_id: "list", offset: 20 }, now);
    assert.deepEqual(second.rows.map((row) => row.key), ["crm-delivery:1", "crm-delivery:0"]);
    assert.equal(queryList(store.database, board, { component_id: "list", offset: 999 }, now).offset, 20);
    const byRun = queryList(store.database, {
      ...board,
      components: [{ ...board.components[0], sort: "last_run" }],
    }, { component_id: "list", offset: 0 }, now);
    assert.equal(byRun.rows[0].key, "crm-delivery:3");
    assert.equal(byRun.rows[0].item_status, "running");
    assert.equal(byRun.rows[0].run_status, "completed");
    const inRecipe = queryList(store.database, {
      ...board,
      filter: { ...board.filter, recipe_id: "recipe-1" },
    }, { component_id: "list" }, now);
    assert.equal(inRecipe.total, 1);
    assert.equal(component(queryBoard(store.database, { ...board, components: [{ ...board.components[0], in_range: true }] }, now), "list").total, 0);
    const filtered = (extra, filters) => queryList(store.database, {
      ...board,
      components: [{ ...board.components[0], ...extra }],
    }, { component_id: "list", filters }, now);
    assert.deepEqual(filtered({ item_statuses: ["running"] }).rows.map((row) => row.key), ["crm-delivery:3"]);
    assert.equal(filtered({ item_statuses: ["none"] }).total, 21);
    assert.deepEqual(filtered({ run_statuses: ["completed"] }).rows.map((row) => row.key), ["crm-delivery:3"]);
    assert.equal(filtered({ run_statuses: ["failed"] }).total, 0);
    assert.equal(filtered({ unreplied_only: true }).total, 0);
    assert.deepEqual(filtered({}, { title: "订单 1" }).rows.map((row) => row.key).sort(), [
      "crm-delivery:1", "crm-delivery:10", "crm-delivery:11", "crm-delivery:12", "crm-delivery:13",
      "crm-delivery:14", "crm-delivery:15", "crm-delivery:16", "crm-delivery:17", "crm-delivery:18", "crm-delivery:19",
    ]);
    assert.equal(filtered({}, { title: "crm-delivery" }).total, 0);
    assert.deepEqual(filtered({}, { item_status: "running" }).rows.map((row) => row.key), ["crm-delivery:3"]);
    assert.equal(filtered({}, { activity_on: "2026-12-01" }).total, 22);
    assert.equal(filtered({}, { activity_on: "2026-12-02" }).total, 0);
    assert.throws(() => filtered({ item_statuses: ["bogus"] }), BoardError);
    assert.throws(() => queryBoard(store.database, { ...board, components: [{ ...board.components[0], presentation: "table" }] }, now), BoardError);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function tempStore() {
  const root = mkdtempSync(join(tmpdir(), "insights-"));
  return { root, store: openStore(join(root, "insights.sqlite")) };
}

function component(result, id) {
  return result.components.find((item) => item.id === id).result;
}

function automationDraft() {
  const board = builtinBoards().automation;
  return {
    ...board,
    filter: {
      range: { kind: "relative", preset: "last_7_days" },
      timezone: "UTC",
      recipe_id: "recipe-1",
    },
  };
}

function message(id, threadId, occurredAt, direction, seq) {
  return {
    seq,
    kind: "message",
    op: "upsert",
    record_id: id,
    at: occurredAt,
    record: {
      thread_id: threadId,
      source: "feishu",
      occurred_at: occurredAt,
      direction,
      record_class: "utterance",
    },
  };
}

function run(id, status, createdAt, seq, recipeId = "recipe-1") {
  return {
    seq,
    kind: "work_run",
    op: "upsert",
    record_id: id,
    at: createdAt,
    record: {
      work_item_id: "item-1",
      recipe_id: recipeId,
      executor_type: "agent",
      trigger_kind: "push",
      status,
      created_at: createdAt,
      updated_at: createdAt,
    },
  };
}
