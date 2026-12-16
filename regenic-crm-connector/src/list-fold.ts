import type {
  ConversationPolicyFoldResult,
  ConversationPref,
} from "@regenic/domain";
import type { Host } from "@regenic/plugin-host";

export type HideThread = (threadId: string) => Promise<void>;

type ConversationPrefStore = {
  getConversationPref(
    orgId: string,
    threadId: string,
  ): Promise<ConversationPref | null>;
  setConversationPolicyHidden(input: {
    org_id: string;
    thread_id: string;
    expected_visibility_version: number;
    updated_at: string;
  }): Promise<ConversationPolicyFoldResult>;
  setConversationPolicyVisibility(input: {
    org_id: string;
    thread_id: string;
    hidden: boolean;
    expected_visibility_version: number;
    updated_at: string;
  }): Promise<ConversationPolicyFoldResult>;
};

export class CrmListFoldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrmListFoldError";
  }
}

/**
 * Policy-fold a thread onto the Hidden list (`conversation_prefs.hidden`).
 * Tombstone is for retracting an event, not for leaving the shown list.
 * Missing authority is a setup failure: do not pretend the fold succeeded.
 */
export function hideThreadFromHost(
  host: Host,
  orgId: string,
  now: () => string,
): HideThread {
  return async (threadId) => {
    const store = conversationPrefStore(host);
    if (!store) {
      throw new CrmListFoldError(
        `cannot fold ${threadId}: host has no conversation pref store`,
      );
    }
    await applyPolicyVisibility(store, orgId, threadId, true, now());
  };
}

export function unhideThreadFromHost(
  host: Host,
  orgId: string,
  now: () => string,
): HideThread {
  return async (threadId) => {
    const store = conversationPrefStore(host);
    if (!store) {
      throw new CrmListFoldError(
        `cannot unhide ${threadId}: host has no conversation pref store`,
      );
    }
    await applyPolicyVisibility(store, orgId, threadId, false, now());
  };
}

/**
 * Fold confirmed-gone ids. Only successfully folded ids may leave `seen`
 * when a hide hook is wired. ConnectorHost has no `authority`, so production
 * poll omits hide and drops membership; the kernel folds on job done.
 * Setup errors fail the poll; a single transient write keeps that id for retry.
 */
export async function foldGoneIds(
  ids: string[],
  hide: HideThread | undefined,
  threadIdOf: (id: string) => string,
): Promise<string[]> {
  if (ids.length === 0) {
    return [];
  }
  if (!hide) {
    return ids;
  }
  const folded: string[] = [];
  for (const id of ids) {
    try {
      await hide(threadIdOf(id));
      folded.push(id);
    } catch (error) {
      if (error instanceof CrmListFoldError) {
        throw error;
      }
    }
  }
  return folded;
}

export async function unhideReleasedIds(
  ids: string[],
  unhide: HideThread | undefined,
  threadIdOf: (id: string) => string,
): Promise<string[]> {
  if (ids.length === 0) {
    return [];
  }
  if (!unhide) {
    return ids;
  }
  const released: string[] = [];
  for (const id of ids) {
    try {
      await unhide(threadIdOf(id));
      released.push(id);
    } catch (error) {
      if (error instanceof CrmListFoldError) {
        throw error;
      }
    }
  }
  return released;
}

function conversationPrefStore(host: Host): ConversationPrefStore | undefined {
  try {
    const authority = host.get("authority") as Partial<ConversationPrefStore>;
    if (
      !authority.getConversationPref ||
      !authority.setConversationPolicyHidden ||
      !authority.setConversationPolicyVisibility
    ) {
      return undefined;
    }
    return authority as ConversationPrefStore;
  } catch {
    return undefined;
  }
}

async function applyPolicyVisibility(
  store: ConversationPrefStore,
  orgId: string,
  threadId: string,
  hidden: boolean,
  now: string,
): Promise<void> {
  const write = async (expected: number) => {
    const input = {
      org_id: orgId,
      thread_id: threadId,
      hidden,
      expected_visibility_version: expected,
      updated_at: now,
    };
    return hidden
      ? store.setConversationPolicyHidden(input)
      : store.setConversationPolicyVisibility(input);
  };
  const current = await store.getConversationPref(orgId, threadId);
  const first = await write(current?.visibility_version ?? 0);
  if (first.outcome !== "conflict") {
    return;
  }
  const second = await write(first.current_version);
  if (second.outcome === "conflict") {
    throw new CrmListFoldError(
      `cannot ${hidden ? "fold" : "unhide"} ${threadId}: visibility version conflict`,
    );
  }
}
