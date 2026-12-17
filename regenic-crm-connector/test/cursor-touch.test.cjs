const assert = require("node:assert/strict");
const fs = require("node:fs");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { describe, it, after } = require("node:test");

const originalUtimes = fs.utimesSync;
fs.utimesSync = () => {
  throw Object.assign(new Error("timestamp refused"), { code: "EROFS" });
};

const { formatSeenCursor, parseSeenCursorState } = require("../dist");
const { forgetSeenCursorMemory } = require("../dist/cursor-watermark");

const previousDir = process.env.REGENIC_CRM_CURSOR_DIR;
const directory = mkdtempSync(path.join(tmpdir(), "crm-cursor-touch-"));
process.env.REGENIC_CRM_CURSOR_DIR = directory;

after(() => {
  fs.utimesSync = originalUtimes;
  if (previousDir === undefined) {
    delete process.env.REGENIC_CRM_CURSOR_DIR;
  } else {
    process.env.REGENIC_CRM_CURSOR_DIR = previousDir;
  }
  rmSync(directory, { recursive: true, force: true });
});

describe("cursor timestamp", () => {
  it("keeps a cursor body when refreshing its timestamp fails", () => {
    const seen = {};
    for (let index = 0; index < 100; index += 1) {
      const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      seen[id] = "d".repeat(32);
    }
    const cursor = formatSeenCursor("all", seen, [], 0, "ops-touch:ops:all");
    forgetSeenCursorMemory();
    const restored = parseSeenCursorState({ value: cursor }, "all");
    assert.equal(Object.keys(restored.seen).length, 100);
    assert.equal(restored.seen["00000000-0000-4000-8000-000000000000"], "d".repeat(32));
  });
});
