const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { describe, it, after } = require("node:test");
const { finalizeOpenWindowPoll, formatSeenCursor, parseSeenCursorState } = require("../dist");
const { OpenWindowLedger } = require("../dist/open-window");
const {
  beginCursorPoll,
  CursorWatermarkError,
  forgetSeenCursorMemory,
  PUSH_WATERMARK_MAX,
} = require("../dist/cursor-watermark");

const previousDir = process.env.REGENIC_CRM_CURSOR_DIR;
const directory = mkdtempSync(path.join(tmpdir(), "crm-cursor-"));
process.env.REGENIC_CRM_CURSOR_DIR = directory;

after(() => {
  if (previousDir === undefined) {
    delete process.env.REGENIC_CRM_CURSOR_DIR;
  } else {
    process.env.REGENIC_CRM_CURSOR_DIR = previousDir;
  }
  rmSync(directory, { recursive: true, force: true });
});

describe("push watermark cursor", () => {
  it("keeps a short seen set inline", () => {
    const cursor = formatSeenCursor("all", { "task-1": "rev-1" }, [], 0, "ops-1:ops:all");
    assert.ok(cursor.length <= PUSH_WATERMARK_MAX);
    assert.match(cursor, /"task-1"/);
    assert.equal(parseSeenCursorState({ value: cursor }, "all").seen["task-1"], "rev-1");
  });

  it("stores an oversized seen set behind a pointer that survives restart", () => {
    const seen = {};
    for (let index = 0; index < 100; index += 1) {
      const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      seen[id] = "a".repeat(32);
    }
    const cursor = formatSeenCursor("all", seen, ["task-held"], 2, "ops-1:ops:all");
    assert.ok(cursor.length <= PUSH_WATERMARK_MAX);
    assert.equal(cursor.includes("00000000-0000-4000-8000-"), false);
    const parsed = JSON.parse(cursor);
    assert.equal(parsed.v, 4);
    assert.equal(parsed.owner, "ops-1:ops:all");

    const restored = parseSeenCursorState({ value: cursor }, "all");
    assert.equal(Object.keys(restored.seen).length, 100);
    assert.equal(restored.seen["00000000-0000-4000-8000-000000000000"], "a".repeat(32));
    assert.deepEqual(restored.pendingRelease, ["task-held"]);
    assert.equal(restored.listPage, 2);

    forgetSeenCursorMemory();
    const fromDisk = parseSeenCursorState({ value: cursor }, "all");
    assert.equal(fromDisk.seen["00000000-0000-4000-8000-000000000099"], "a".repeat(32));
    assert.equal(parseSeenCursorState({ value: cursor }, "scoped").seen["00000000-0000-4000-8000-000000000000"], undefined);
  });

  it("keeps the acked cursor body when a later snapshot is written", () => {
    const first = formatSeenCursor("all", largeSeen("a"), [], 0, "ops-keep:ops:all");
    forgetSeenCursorMemory();
    parseSeenCursorState({ value: first }, "all");
    formatSeenCursor("all", largeSeen("b"), [], 0, "ops-keep:ops:all");
    forgetSeenCursorMemory();
    const restored = parseSeenCursorState({ value: first }, "all");
    assert.equal(Object.keys(restored.seen).length, 100);
    assert.equal(Object.values(restored.seen)[0], "a".repeat(32));
  });

  it("refuses to clear seen when the cursor body is gone", () => {
    const cursor = formatSeenCursor("all", largeSeen("c"), [], 0, "ops-missing:ops:all");
    const pointer = JSON.parse(cursor);
    rmSync(path.join(directory, "ops-missing_ops_all", `${pointer.ref}.json`), { force: true });
    forgetSeenCursorMemory();
    assert.throws(
      () => parseSeenCursorState({ value: cursor }, "all"),
      (error) => error instanceof CursorWatermarkError,
    );
  });

  it("does not let a late poll delete a watermark already published", () => {
    const owner = "ops-race:ops:all";
    const resumed = beginCursorPoll(owner);
    const kernel = formatSeenCursor("all", largeSeen("a"), [], 0, owner, resumed);
    const first = beginCursorPoll(owner);
    parseSeenCursorState({ value: kernel }, "all");
    const published = formatSeenCursor("all", largeSeen("b"), [], 0, owner, first);
    const second = beginCursorPoll(owner);
    parseSeenCursorState({ value: kernel }, "all");
    const latest = formatSeenCursor("all", largeSeen("c"), [], 0, owner, second);
    assert.throws(
      () => formatSeenCursor("all", largeSeen("d"), [], 0, owner, first),
      (error) => error instanceof CursorWatermarkError,
    );
    forgetSeenCursorMemory();
    assert.equal(Object.keys(parseSeenCursorState({ value: published }, "all").seen).length, 100);
    assert.equal(Object.keys(parseSeenCursorState({ value: latest }, "all").seen).length, 100);
    assert.equal(Object.keys(parseSeenCursorState({ value: kernel }, "all").seen).length, 100);
  });

  it("leaves the cursor untouched when the poll was already aborted", async () => {
    const owner = "ops-abort:ops:all";
    const cursor = formatSeenCursor("all", largeSeen("a"), [], 0, owner);
    const ledger = new OpenWindowLedger();
    ledger.release("task-done");
    const signal = AbortSignal.abort();
    const result = await finalizeOpenWindowPoll({
      cursor: { value: cursor },
      scope: "all",
      storeKey: "ops-abort:ops:all",
      cursorOwner: owner,
      seen: largeSeen("a"),
      ledger,
      preDrop: [],
      listed: [],
      listOk: true,
      listPage: 0,
      pageSize: 100,
      occupies: () => true,
      skipOccupying: new Set(),
      confirmMaybeGone: async () => [],
      toLiveItems: () => [],
      foldThreadId: (id) => id,
      connectorId: "ops-1",
      orgId: "local",
      receivedAt: "2026-08-26T00:00:00.000Z",
      signal,
      selectListedLive: (listed) => ({
        live: listed,
        maybeGone: [],
        releaseFromSeen: [],
      }),
      toPollResult: (input) => ({
        batch: { records: input.records, next_cursor: input.nextCursor },
        next_cursor: input.nextCursor,
      }),
    });
    assert.equal(result.next_cursor, cursor);
    assert.equal(ledger.peek().has("task-done"), true);
    forgetSeenCursorMemory();
    assert.equal(Object.keys(parseSeenCursorState({ value: cursor }, "all").seen).length, 100);
  });

  it("drops snapshots that are neither the resumed cursor nor the latest write", () => {
    const owner = "ops-bound:ops:all";
    const first = formatSeenCursor("all", largeSeen("a"), [], 0, owner);
    const second = formatSeenCursor("all", largeSeen("b"), [], 0, owner);
    forgetSeenCursorMemory();
    parseSeenCursorState({ value: second }, "all");
    const third = formatSeenCursor("all", largeSeen("c"), [], 0, owner);
    forgetSeenCursorMemory();
    assert.equal(Object.keys(parseSeenCursorState({ value: second }, "all").seen).length, 100);
    assert.throws(
      () => parseSeenCursorState({ value: first }, "all"),
      (error) => error instanceof CursorWatermarkError,
    );
    assert.equal(Object.keys(parseSeenCursorState({ value: third }, "all").seen).length, 100);
  });

  it("keeps a ledger release when the cursor body cannot be stored", async () => {
    const blocked = path.join(directory, "blocked-release");
    writeFileSync(blocked, "not-a-directory");
    const previous = process.env.REGENIC_CRM_CURSOR_DIR;
    process.env.REGENIC_CRM_CURSOR_DIR = blocked;
    const ledger = new OpenWindowLedger();
    ledger.release("task-done");
    try {
      await assert.rejects(
        () =>
          finalizeOpenWindowPoll({
            cursor: null,
            scope: "all",
            storeKey: "ops-release:ops:all",
            seen: largeSeen("e"),
            ledger,
            preDrop: [],
            listed: [],
            listOk: true,
            listPage: 0,
            pageSize: 100,
            occupies: () => true,
            skipOccupying: new Set(),
            confirmMaybeGone: async () => [],
            toLiveItems: () => [],
            foldThreadId: (id) => id,
            connectorId: "ops-1",
            orgId: "local",
            receivedAt: "2026-08-26T00:00:00.000Z",
            selectListedLive: (listed) => ({
              live: listed,
              maybeGone: [],
              releaseFromSeen: [],
            }),
            toPollResult: (input) => ({
              batch: { records: input.records, next_cursor: input.nextCursor },
              next_cursor: input.nextCursor,
            }),
          }),
        (error) => error instanceof CursorWatermarkError,
      );
      assert.equal(ledger.peek().has("task-done"), true);
    } finally {
      process.env.REGENIC_CRM_CURSOR_DIR = previous;
    }
  });

  it("does not publish a pointer when the body cannot be stored", () => {
    const blocked = path.join(directory, "blocked");
    writeFileSync(blocked, "not-a-directory");
    const previous = process.env.REGENIC_CRM_CURSOR_DIR;
    process.env.REGENIC_CRM_CURSOR_DIR = blocked;
    try {
      assert.throws(
        () => formatSeenCursor("all", largeSeen("d"), [], 0, "ops-1:ops:all"),
        (error) => error instanceof CursorWatermarkError,
      );
    } finally {
      process.env.REGENIC_CRM_CURSOR_DIR = previous;
    }
  });
});

function largeSeen(fill) {
  const seen = {};
  for (let index = 0; index < 100; index += 1) {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    seen[id] = fill.repeat(32);
  }
  return seen;
}
