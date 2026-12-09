import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SyncDirectoryMember, SyncDirectoryPage } from "@regenic/domain";
import { RESTART_WAIT_MS, streamKey, taggedThreadName, threadId } from "./locators";
import type { OpenOrderHead } from "./model";
import { pushStatePath } from "./push-paths";

export interface DirectoryCursor {
  /** 2：按交付视图重扫。旧游标按状态名单翻到一半，接着用会漏掉排在前面的订单。 */
  v: 2;
  afterId: string | null;
  seen: string[];
  emitted: string[];
  scanDone: boolean;
  /** 这一轮留在目录里、但当前页没有订单行的标题。下一页还要用。 */
  labels?: Record<string, string>;
}

export interface DirectoryMemory {
  previousIds: string[] | null;
  endWritten: Set<string>;
  startedAt: number;
}

export function freshDirectoryMemory(now = Date.now()): DirectoryMemory {
  return { previousIds: null, endWritten: new Set(), startedAt: now };
}

let memory = freshDirectoryMemory();

export function directoryMemory(): DirectoryMemory {
  return memory;
}

export function resetDirectoryMemory(now = Date.now()): void {
  memory = freshDirectoryMemory(now);
}

const deliveryDirectories = new Map<string, DirectoryMemory>();

/** 测试清掉进程里的目录记忆。磁盘上的文件还在。 */
export function resetDeliveryDirectoryCache(): void {
  deliveryDirectories.clear();
}

/**
 * 每个交付安装一份。上一轮名单和结束标记写在磁盘上，重启后还在。
 * 还没有这份文件时，用推送的已见名单当上一轮，这样暂停中的订单不会在第一次扫完时被丢掉。
 */
export function deliveryDirectoryState(installationId: string, now = Date.now()): DirectoryMemory {
  const existing = deliveryDirectories.get(installationId);
  if (existing) {
    return existing;
  }
  const state = freshDirectoryMemory(now);
  const stored = readDirectoryFile(installationId);
  if (stored) {
    state.previousIds = stored.previousIds;
    state.endWritten = new Set(stored.endWritten);
  }
  if (state.previousIds == null) {
    const seen = readSeenIds(installationId);
    if (seen) {
      state.previousIds = seen;
    }
  }
  deliveryDirectories.set(installationId, state);
  return state;
}

/** 把这份安装现在的名单和结束标记写回磁盘。 */
export function rememberDirectoryState(installationId: string): void {
  const state = deliveryDirectories.get(installationId);
  if (!state) {
    return;
  }
  const path = directoryPath(installationId);
  mkdirSync(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({
    previousIds: state.previousIds,
    endWritten: [...state.endWritten],
  }));
  renameSync(tmp, path);
}

export function markDeliveryEndWritten(installationId: string, orderId: string): void {
  const state = deliveryDirectoryState(installationId);
  state.endWritten.add(orderId);
  rememberDirectoryState(installationId);
}

function directoryPath(installationId: string): string {
  return pushStatePath(`directory-${installationId}.json`);
}

function readDirectoryFile(installationId: string): { previousIds: string[] | null; endWritten: string[] } | undefined {
  try {
    const parsed = JSON.parse(readFileSync(directoryPath(installationId), "utf8")) as {
      previousIds?: unknown;
      endWritten?: unknown;
    };
    return {
      previousIds: stringListOrNull(parsed.previousIds),
      endWritten: stringList(parsed.endWritten),
    };
  } catch {
    return undefined;
  }
}

function readSeenIds(installationId: string): string[] | undefined {
  try {
    const parsed = JSON.parse(readFileSync(pushStatePath(`${installationId}.json`), "utf8")) as unknown;
    return Array.isArray(parsed) ? stringList(parsed) : undefined;
  } catch {
    return undefined;
  }
}

function stringListOrNull(value: unknown): string[] | null {
  if (value == null) {
    return null;
  }
  return Array.isArray(value) ? stringList(value) : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
}

export function parseDirectoryCursor(raw: string | null): DirectoryCursor {
  if (!raw) {
    return { v: 2, afterId: null, seen: [], emitted: [], scanDone: false };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<DirectoryCursor>;
    if (parsed.v !== 2 || !Array.isArray(parsed.seen) || !Array.isArray(parsed.emitted)) {
      return { v: 2, afterId: null, seen: [], emitted: [], scanDone: false };
    }
    return {
      v: 2,
      afterId: typeof parsed.afterId === "string" ? parsed.afterId : null,
      seen: parsed.seen.filter((id) => typeof id === "string"),
      emitted: parsed.emitted.filter((id) => typeof id === "string"),
      scanDone: parsed.scanDone === true,
      labels: labelRecord(parsed.labels),
    };
  } catch {
    return { v: 2, afterId: null, seen: [], emitted: [], scanDone: false };
  }
}

export interface DirectoryHead {
  id: string;
}

export async function listDirectoryPage<T extends DirectoryHead = OpenOrderHead>(input: {
  cursor: string | null;
  concurrency: number;
  now: number;
  memory?: DirectoryMemory;
  restartWaitMs?: number;
  listOpenIds: (afterId: string | null, limit: number) => Promise<T[]>;
  /** 默认是订单会话。项目会话传自己的 stream_key、名字和 kind。 */
  member?: (id: string) => { stream_key: string; thread_id: string };
  labelOf?: (row: T) => string;
  kind?: string;
  /** 掉出名单的会话里，哪些要先写结束再放手。默认全部都要。 */
  needsEnd?: (missing: string[]) => Promise<string[]>;
  /** 扫描结束后，这些离开名单的会话仍留在目录里，避免内核清掉游标。 */
  retain?: (missing: string[]) => Promise<string[]>;
  /** 留下来的订单不在当前页里，用这个补标题。 */
  labelIds?: (ids: string[]) => Promise<Record<string, string>>;
}): Promise<SyncDirectoryPage> {
  const state = input.memory ?? memory;
  const waitMs = input.restartWaitMs ?? RESTART_WAIT_MS;
  const opening = input.cursor == null;
  const cursor = parseDirectoryCursor(input.cursor);
  const limit = Math.max(1, input.concurrency);
  const labels = new Map<string, string>();
  const labelOf = input.labelOf ?? ((row: T) => headLabel(row as unknown as OpenOrderHead));
  const member = input.member ?? ((id: string) => ({ stream_key: streamKey(id), thread_id: threadId(id) }));

  if (!cursor.scanDone) {
    const page = await input.listOpenIds(cursor.afterId, limit);
    for (const row of page) {
      if (!cursor.seen.includes(row.id)) {
        cursor.seen.push(row.id);
      }
      state.endWritten.delete(row.id);
      labels.set(row.id, labelOf(row));
    }
    const last = page[page.length - 1];
    cursor.afterId = last ? last.id : cursor.afterId;
    cursor.scanDone = page.length < limit;
    if (cursor.scanDone && input.retain && state.previousIds) {
      const absent = state.previousIds.filter((id) => !cursor.seen.includes(id));
      const retained: string[] = [];
      for (const id of await input.retain(absent)) {
        if (!cursor.seen.includes(id)) {
          cursor.seen.push(id);
          retained.push(id);
        }
      }
      if (retained.length > 0 && input.labelIds) {
        const named = await input.labelIds(retained);
        const labels = cursor.labels ?? {};
        for (const id of retained) {
          const label = named[id];
          if (label) {
            labels[id] = label;
          }
        }
        cursor.labels = labels;
      }
    }
  }

  const members: SyncDirectoryMember[] = [];
  for (const id of cursor.seen) {
    if (cursor.emitted.includes(id)) {
      continue;
    }
    if (members.length >= limit) {
      break;
    }
    cursor.emitted.push(id);
    members.push({
      ...member(id),
      label: labels.get(id) || cursor.labels?.[id] || id,
      kind: input.kind ?? "order",
    });
  }

  const pendingEmit = cursor.seen.some((id) => !cursor.emitted.includes(id));
  const missing =
    state.previousIds == null
      ? []
      : state.previousIds.filter((id) => !cursor.seen.includes(id));
  const restartReady = state.previousIds != null || input.now - state.startedAt >= waitMs;
  const ready = cursor.scanDone && !pendingEmit && restartReady &&
    await endsWritten(missing.filter((id) => !state.endWritten.has(id)), input.needsEnd);
  const complete = ready && !opening;
  if (complete) {
    state.previousIds = [...cursor.seen];
  }
  return {
    members,
    ...(complete ? {} : { next_cursor: JSON.stringify(cursor) }),
    complete,
  };
}

async function endsWritten(
  waiting: string[],
  needsEnd: ((missing: string[]) => Promise<string[]>) | undefined,
): Promise<boolean> {
  if (waiting.length === 0) {
    return true;
  }
  if (!needsEnd) {
    return false;
  }
  return (await needsEnd(waiting)).length === 0;
}

export function pageSelectedHeads<T extends DirectoryHead>(
  heads: T[],
  afterId: string | null,
  limit: number,
): T[] {
  if (limit <= 0) {
    return [];
  }
  if (!afterId) {
    return heads.slice(0, limit);
  }
  const index = heads.findIndex((row) => row.id === afterId);
  // 锚点不在这份名单里时从头再扫。名单换过、或游标是上一轮留下的，不能把空页当成已经扫完。
  // 锚点是最后一条时，下一页才是空的。
  if (index < 0) {
    return heads.slice(0, limit);
  }
  return heads.slice(index + 1, index + 1 + limit);
}

function labelRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const labels: Record<string, string> = {};
  for (const [id, label] of Object.entries(value)) {
    if (id && typeof label === "string" && label.trim()) {
      labels[id] = label;
    }
  }
  return Object.keys(labels).length > 0 ? labels : undefined;
}

export function deliveryMemberLabel(row: { id: string; nickname?: string; projectName?: string }): string {
  return headLabel(row as OpenOrderHead);
}

function headLabel(row: OpenOrderHead): string {
  const nick = row.nickname?.trim();
  const project = row.projectName?.trim();
  const name = nick && project ? `${nick} · ${project}` : nick || project || row.id;
  return taggedThreadName("交付订单", name);
}
