import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Core rejects a push watermark longer than this. Zod max is inclusive. */
export const PUSH_WATERMARK_MAX = 4096;

const REF = /^[a-f0-9]{32}$/;
const OWNER = /^[A-Za-z0-9._:-]{1,200}$/;

const memory = new Map<string, string>();
const recentByOwner = new Map<string, string[]>();

/**
 * The live tail stores `next_cursor` as the push watermark. A pending-queue
 * seen set does not fit in 4096 characters, so the watermark keeps a short
 * pointer and the body stays beside it.
 */
export function watermarkCursor(owner: string | undefined, body: string): string {
  if (body.length <= PUSH_WATERMARK_MAX) {
    return body;
  }
  const safeOwner = ownerKey(owner);
  const ref = createHash("sha256").update(`${safeOwner}\0${body}`).digest("hex").slice(0, 32);
  remember(safeOwner, ref, body);
  return JSON.stringify({ v: 4, owner: safeOwner, ref });
}

export function resolveWatermarkCursor(cursor: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(cursor);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  if (record.v !== 4 || typeof record.ref !== "string" || !REF.test(record.ref)) {
    return undefined;
  }
  const owner = typeof record.owner === "string" ? ownerKey(record.owner) : "";
  return load(owner, record.ref);
}

/** Drop the in-process copy so the next read has to use the stored body. */
export function forgetSeenCursorMemory(): void {
  memory.clear();
  recentByOwner.clear();
}

function remember(owner: string, ref: string, body: string): void {
  memory.set(cacheKey(owner, ref), body);
  const recent = recentByOwner.get(owner) ?? [];
  const next = [ref, ...recent.filter((item) => item !== ref)].slice(0, 2);
  for (const old of recent) {
    if (!next.includes(old)) {
      memory.delete(cacheKey(owner, old));
    }
  }
  recentByOwner.set(owner, next);
  try {
    const dir = path.join(cursorDirectory(), directoryName(owner));
    mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${ref}.json`);
    const temporary = path.join(dir, `.${ref}.${process.pid}.tmp`);
    writeFileSync(temporary, body, "utf8");
    renameSync(temporary, target);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json") || name === `${ref}.json`) {
        continue;
      }
      const kept = next.some((item) => name === `${item}.json`);
      if (kept) {
        continue;
      }
      rmSync(path.join(dir, name), { force: true });
    }
  } catch {
    // This process can still resolve the pointer from memory.
  }
}

function load(owner: string, ref: string): string | undefined {
  const cached = memory.get(cacheKey(owner, ref));
  if (cached) {
    return cached;
  }
  try {
    const file = path.join(cursorDirectory(), directoryName(owner), `${ref}.json`);
    const body = readFileSync(file, "utf8");
    if (!body.trim()) {
      return undefined;
    }
    memory.set(cacheKey(owner, ref), body);
    return body;
  } catch {
    return undefined;
  }
}

function cacheKey(owner: string, ref: string): string {
  return `${owner}\0${ref}`;
}

function ownerKey(owner: string | undefined): string {
  const trimmed = owner?.trim() ?? "";
  return OWNER.test(trimmed) ? trimmed : "shared";
}

function directoryName(owner: string): string {
  return owner.replace(/:/g, "_");
}

function cursorDirectory(): string {
  const override = process.env.REGENIC_CRM_CURSOR_DIR?.trim();
  if (override) {
    return override;
  }
  return path.join(tmpdir(), "regenic-crm-connector", "cursors");
}
