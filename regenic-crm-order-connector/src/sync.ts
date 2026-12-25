import type { IngestRecord } from "@regenic/domain";
import { deliveryStatusText, isEndedStatus, showsAwaitingCustomerFeedback, statusCode, statusLabel } from "./status";
import { customerScriptFromAsk, customerScriptFromScene } from "./sentences";
import { stepRecord, type StepDraft } from "./records";
import { latestMailText } from "./mail-text";
import { formatReviewChange } from "./review-log";
import { compactTime, shortHash, stepToken, withOffsets } from "./time";
import { projectThreadId, taggedThreadName } from "./locators";
import {
  isAutoNote,
  logChangesStatus,
  mailBelongs,
  requireSampleLabel,
  type CollectionDoc,
  type DecisionDoc,
  type DeliveryStore,
  type FollowDoc,
  type LogDoc,
  type MailDoc,
  type OrderDoc,
  type ProjectDoc,
} from "./model";

export interface OrderCursor {
  v: 1;
  stage: "context" | "mails" | "notes" | "logs" | "decisions" | "tail" | "live";
  fp: Record<string, string>;
  status?: string;
  reviewAt?: string;
  script?: string;
  projectFp?: string;
  follows: Record<string, string>;
  auto: string[];
  notices: { customer?: string; ops?: string };
  asks: DecisionDoc[];
  mailAfter: string | null;
  logAfter: string | null;
  decisionAfter: string | null;
  noteSkip: number;
  sawStatusLog: boolean;
  watermark: string | null;
  ended?: boolean;
  /** 每拉一页加一。内核的 live / history 两条游标可能落后，用它判断哪份更新。 */
  seq?: number;
  /** 旧消息曾被标成系统，界面会折起正文。补写过一次就不再补。 */
  face?: number;
  mailRewind?: "started" | "done";
  /** 邮件正文去掉历史引用后，已同步过的旧邮件要再读一遍。 */
  mailText?: number;
  /** 这一轮从头读邮件开始时的写法版本。读到一半换了版本，前面几页是旧写法，读完要再读一遍。 */
  mailRewindText?: number;
  decisionRewind?: "started" | "done";
  /** 变更记录改成可读的 AI 内审之后，旧记录要再读一遍。 */
  logRewind?: "started" | "done";
  logText?: number;
  /** 已结束的会话已经移到不显示。人再拖回来就不再移。 */
  folded?: boolean;
  /** 已经写进会话的回款记录编号。记录被删掉时用来作废旧消息。 */
  collects?: string[];
  /** 当前状态那条用的时间。比会话里其他消息更晚，所以它留在最后。 */
  statusAt?: string;
  /**
   * 上次看到的待客户反馈标记本身，不是徽章是否正在显示。没见过是 undefined。
   * 第一次见到没标的订单只记下来，不补一条「已取消」。
   */
  awaitingFeedback?: boolean;
  /** 这一轮标记已经在会话里写过「待客户反馈」。状态暂时离开徽章范围时仍留着。 */
  awaitingAnnounced?: boolean;
  /**
   * 结束期间旧代码只推水位、不读信。已经结束的订单要把邮件从头再读一遍，补上被水位跳过的信。
   * 这版之后才结束的订单，结束时邮件已经拉完，直接记成做过。
   */
  endedMailCatchup?: boolean;
}

/** 变更记录的写法版本。旧游标低于这个数时，会把 AI 内审再写一遍。 */
export const DELIVERY_LOG_TEXT_VERSION = 1;

export function emptyOrderCursor(): OrderCursor {
  return {
    v: 1,
    stage: "context",
    fp: {},
    follows: {},
    auto: [],
    notices: {},
    asks: [],
    mailAfter: null,
    logAfter: null,
    decisionAfter: null,
    noteSkip: 0,
    sawStatusLog: false,
    watermark: null,
  };
}

export function parseOrderCursor(raw: string | null | undefined): OrderCursor {
  if (!raw) {
    return emptyOrderCursor();
  }
  try {
    const parsed = JSON.parse(raw) as Partial<OrderCursor>;
    if (parsed.v !== 1 || !parsed.fp || typeof parsed.fp !== "object") {
      return emptyOrderCursor();
    }
    return {
      ...emptyOrderCursor(),
      ...parsed,
      v: 1,
      fp: parsed.fp,
      follows: parsed.follows ?? {},
      auto: parsed.auto ?? [],
      notices: parsed.notices ?? {},
      asks: parsed.asks ?? [],
      noteSkip: parsed.noteSkip ?? 0,
      sawStatusLog: parsed.sawStatusLog === true,
    };
  } catch {
    return emptyOrderCursor();
  }
}

const NEXT_STAGE = {
  context: "mails",
  mails: "notes",
  notes: "logs",
  logs: "decisions",
  decisions: "tail",
  tail: "live",
  live: "live",
} as const;

export async function advanceDelivery(input: {
  orderId: string;
  order: OrderDoc | null;
  project: ProjectDoc | null;
  store: DeliveryStore;
  cursor: OrderCursor;
  pageSize: number;
  now: string;
  /** 选了「已外提以后」时，提报视图里审核中的订单也继续同步。已外提之后状态会变成审核中。 */
  keepExternalSubmit?: boolean;
}): Promise<{ records: IngestRecord[]; cursor: OrderCursor; hasMore: boolean; wroteEnd: boolean }> {
  const cursor = input.cursor;
  cursor.seq = (cursor.seq ?? 0) + 1;
  if (!orderStaysOpen(input.order, input.keepExternalSubmit === true) || !input.order) {
    return finishClosed(input.orderId, input.order, input.project, cursor, input.now);
  }
  const order = input.order;
  if (cursor.ended && !isEndedStatus(order.status)) {
    cursor.ended = false;
  }
  const label = conversationLabel(order, input.project);
  const records: IngestRecord[] = [];
  // 已经结束的旧会话先把邮件重读完。状态又变了，或变更记录还要改写法，也不能先走普通增量，否则漏掉的信会被标成已经补过。
  if (isEndedStatus(order.status) && cursor.ended && !cursor.endedMailCatchup) {
    startEndedMailCatchup(cursor);
    const mailsMore = await pullMails(input, cursor, label, records, input.pageSize, true);
    if (mailsMore) {
      placeCurrentStatus(order, input.orderId, label, cursor, records, input.now);
      return { records, cursor, hasMore: true, wroteEnd: false };
    }
    cursor.endedMailCatchup = true;
  }
  if (
    isEndedStatus(order.status) &&
    cursor.ended &&
    cursor.status === order.status &&
    (cursor.logText ?? 0) >= DELIVERY_LOG_TEXT_VERSION
  ) {
    startEndedMailCatchup(cursor);
    // 先按旧水位拉信。回款、待客户反馈和结束句作废都会把水位往后推，邮件没拉完就写这些步骤，下一页会把更早到的新邮件跳过。
    const mailsMore = await pullMails(input, cursor, label, records, input.pageSize, true);
    if (mailsMore) {
      placeCurrentStatus(order, input.orderId, label, cursor, records, input.now);
      return { records, cursor, hasMore: true, wroteEnd: false };
    }
    emit(order, label, cursor, records, dropAutoNotes(order, cursor));
    upgradeContextCard(order, input.project, cursor, records);
    // 异常处理算结束，CRM 仍允许打上或取消待客户反馈。卡片、属性和标记步骤继续跟上。
    if (statusCode(order.status) === "ABNORMAL_HANDLING") {
      emit(order, label, cursor, records, contextSteps(order, input.project, cursor, true));
      emit(order, label, cursor, records, awaitingFeedbackSteps(order, cursor, input.now));
    }
    emit(order, label, cursor, records, collectionSteps(order, cursor));
    dropEndNote(order, input.project, cursor, records, input.now);
    // 会话已经结束，跟进、变更日志和决策不再追加。达人来信和这张单后来发出的信仍按水位补上。
    placeCurrentStatus(order, input.orderId, label, cursor, records, input.now);
    return { records, cursor, hasMore: false, wroteEnd: true };
  }
  if ((cursor.face ?? 0) < 1) {
    emit(order, label, cursor, records, storedFaceSteps(order, input.project, cursor));
    cursor.face = 1;
  }
  if ((cursor.face ?? 0) < 2) {
    emit(order, label, cursor, records, summaryDrops(order, cursor));
    cursor.face = 2;
  }
  if ((cursor.face ?? 0) < 3) {
    emit(order, label, cursor, records, contextRewrite(order, input.project, cursor));
    cursor.face = 3;
  }
  if ((cursor.face ?? 0) < 4) {
    const rewrite = contextRewrite(order, input.project, cursor);
    if (rewrite.length > 0) {
      emit(order, label, cursor, records, rewrite);
      cursor.projectFp = shortHash(JSON.stringify(contextFingerprint(order, input.project)));
    }
    cursor.face = 4;
  }
  upgradeContextCard(order, input.project, cursor, records);
  let hasMore = false;
  let wroteEnd = false;
  let guard = 0;
  while (records.length < input.pageSize && guard < 8) {
    guard += 1;
    if (cursor.stage === "live") {
      hasMore = await pullLive(input, cursor, label, records);
      if (!hasMore && isEndedStatus(order.status)) {
        finishEnded(order, input.project, cursor, records, input.now);
        wroteEnd = true;
      }
      break;
    }
    const more = await pullHistoryStage(input, cursor, label, records, input.pageSize - records.length);
    if (more) {
      hasMore = true;
      break;
    }
    if (cursor.stage === "tail") {
      cursor.stage = "live";
      cursor.sawStatusLog = false;
      if (isEndedStatus(order.status)) {
        finishEnded(order, input.project, cursor, records, input.now);
        wroteEnd = true;
      }
      break;
    }
    cursor.stage = NEXT_STAGE[cursor.stage];
  }
  placeCurrentStatus(order, input.orderId, label, cursor, records, input.now);
  return {
    records,
    cursor,
    hasMore: hasMore || cursor.stage !== "live",
    wroteEnd,
  };
}

async function pullHistoryStage(
  input: Parameters<typeof advanceDelivery>[0],
  cursor: OrderCursor,
  label: string,
  records: IngestRecord[],
  budget: number,
): Promise<boolean> {
  const order = input.order!;
  if (cursor.stage === "context") {
    emit(order, label, cursor, records, contextSteps(order, input.project, cursor, false));
    return false;
  }
  if (cursor.stage === "mails") {
    return pullMails(input, cursor, label, records, budget, false);
  }
  if (cursor.stage === "notes") {
    const notes = noteSteps(order, cursor, hasRealMail(cursor));
    const slice = notes.slice(cursor.noteSkip, cursor.noteSkip + budget);
    cursor.noteSkip += slice.length;
    emit(order, label, cursor, records, slice);
    return cursor.noteSkip < notes.length;
  }
  if (cursor.stage === "logs") {
    return pullLogs(input, cursor, label, records, budget, false);
  }
  if (cursor.stage === "decisions") {
    return pullDecisions(input, cursor, label, records, budget, false);
  }
  emit(order, label, cursor, records, tailSteps(order, input.project, cursor, input.now));
  emit(order, label, cursor, records, collectionSteps(order, cursor));
  return false;
}

async function pullLive(
  input: Parameters<typeof advanceDelivery>[0],
  cursor: OrderCursor,
  label: string,
  records: IngestRecord[],
  ): Promise<boolean> {
  const order = input.order!;
  const budget = input.pageSize;
  emit(order, label, cursor, records, contextSteps(order, input.project, cursor, true));
  const mailsMore = await pullMails(input, cursor, label, records, budget, true);
  const notes = noteSteps(order, cursor, hasRealMail(cursor));
  emit(order, label, cursor, records, notes);
  emit(order, label, cursor, records, collectionSteps(order, cursor));
  const logsMore = await pullLogs(input, cursor, label, records, budget, true);
  const decisionsMore = await pullDecisions(input, cursor, label, records, budget, true);
  const more = mailsMore || logsMore || decisionsMore;
  if (!more) {
    emit(order, label, cursor, records, tailSteps(order, input.project, cursor, input.now));
    cursor.sawStatusLog = false;
    cursor.mailAfter = null;
    cursor.logAfter = null;
    cursor.decisionAfter = null;
  }
  return more;
}

async function pullMails(
  input: Parameters<typeof advanceDelivery>[0],
  cursor: OrderCursor,
  label: string,
  records: IngestRecord[],
  budget: number,
  live: boolean,
): Promise<boolean> {
  const order = input.order!;
  if (!order.influencerId) {
    cursor.mailAfter = null;
    return false;
  }
  if (((cursor.mailText ?? 0) < MAIL_TEXT_VERSION && cursor.mailRewind === "done") || !cursor.mailRewind) {
    cursor.mailAfter = null;
    cursor.mailRewind = "started";
    cursor.mailRewindText = MAIL_TEXT_VERSION;
  }
  const page = await input.store.listMails(
    order,
    {
      afterId: cursor.mailAfter,
      since: cursor.mailRewind === "done" && live ? cursor.watermark : null,
    },
    budget,
  );
  if (!page.full) {
    cursor.mailRewind = "done";
    cursor.mailText = cursor.mailRewindText ?? 0;
    delete cursor.mailRewindText;
  }
  const steps = page.items.filter((mail) => mailBelongs(mail, order)).map((mail) => mailStep(mail, order));
  emit(order, label, cursor, records, steps);
  const last = page.items[page.items.length - 1];
  cursor.mailAfter = page.full && last ? last.id : null;
  bumpWatermark(cursor, last?.updatedTime ?? last?.sentDate);
  return page.full;
}

async function pullLogs(
  input: Parameters<typeof advanceDelivery>[0],
  cursor: OrderCursor,
  label: string,
  records: IngestRecord[],
  budget: number,
  live: boolean,
): Promise<boolean> {
  if (budget <= 0) {
    return true;
  }
  if ((cursor.logText ?? 0) < DELIVERY_LOG_TEXT_VERSION && cursor.logRewind !== "started") {
    cursor.logAfter = null;
    cursor.logRewind = "started";
  }
  const rewriting = (cursor.logText ?? 0) < DELIVERY_LOG_TEXT_VERSION;
  const page = await input.store.listLogs(
    input.order!.id,
    { afterId: cursor.logAfter, since: rewriting || !live ? null : cursor.watermark },
    budget,
  );
  if (!page.full) {
    cursor.logRewind = "done";
    cursor.logText = DELIVERY_LOG_TEXT_VERSION;
  }
  if (page.items.some(logChangesStatus)) {
    cursor.sawStatusLog = true;
    cursor.status = input.order!.status;
  }
  emit(input.order!, label, cursor, records, page.items.map(logStep));
  const last = page.items[page.items.length - 1];
  cursor.logAfter = page.full && last ? last.id : null;
  bumpWatermark(cursor, last?.logTime);
  return page.full;
}

async function pullDecisions(
  input: Parameters<typeof advanceDelivery>[0],
  cursor: OrderCursor,
  label: string,
  records: IngestRecord[],
  budget: number,
  live: boolean,
): Promise<boolean> {
  if (!cursor.decisionRewind) {
    cursor.decisionAfter = null;
    cursor.decisionRewind = "started";
  }
  const page = await input.store.listDecisions(
    input.order!.id,
    {
      afterId: cursor.decisionAfter,
      since: cursor.decisionRewind === "done" && live ? cursor.watermark : null,
    },
    budget,
  );
  if (!page.full) {
    cursor.decisionRewind = "done";
  }
  cursor.asks = [...cursor.asks, ...page.items].slice(-30);
  const last = page.items[page.items.length - 1];
  cursor.decisionAfter = page.full && last ? last.id : null;
  bumpWatermark(cursor, last?.updatedAt);
  return page.full;
}

function orderStaysOpen(order: OrderDoc | null, keepExternalSubmit: boolean): boolean {
  if (!order || order.isDeleted) {
    return false;
  }
  if (order.inDeliveryView === true) {
    return true;
  }
  return keepExternalSubmit && order.inExternalSubmit === true;
}

function finishClosed(
  orderId: string,
  order: OrderDoc | null,
  project: ProjectDoc | null,
  cursor: OrderCursor,
  now: string,
): { records: IngestRecord[]; cursor: OrderCursor; hasMore: boolean; wroteEnd: boolean } {
  const leftView = Boolean(order) && order?.isDeleted !== true;
  const status = leftView ? "NOT_IN_DELIVERY_VIEW" : "DELETED";
  // 库里没有这条订单时没有更新时间。结束步骤的编号必须固定，否则每一轮刷新都会再写一条。
  const at = order?.updatedTime || (cursor.ended ? cursor.watermark : undefined) || now;
  const suffix = order ? `end-${stepToken(status)}-${compactTime(at)}` : "end-missing";
  const text = !order
    ? "订单已经不在库里，按删除结束。"
    : order.isDeleted
      ? "订单结束：已删除"
      : "订单已经不在交付视图，这个会话不再更新。";
  const label = order ? conversationLabel(order, project) : orderId;
  const records: IngestRecord[] = [];
  if (order && order.isDeleted !== true) {
    upgradeContextCard(order, project, cursor, records);
  }
  emit(
    { id: orderId },
    label,
    cursor,
    records,
    [{ suffix, at, kind: "end", text, actor: "assistant", speaker: "系统" }],
  );
  placeCurrentStatus(order, orderId, label, cursor, records, now);
  cursor.ended = true;
  cursor.stage = "live";
  cursor.status = status;
  return { records, cursor, hasMore: false, wroteEnd: true };
}

function finishEnded(
  order: OrderDoc,
  project: ProjectDoc | null,
  cursor: OrderCursor,
  records: IngestRecord[],
  now: string,
): void {
  dropEndNote(order, project, cursor, records, now);
  // 这版之后才结束的订单，结束前邮件一直在拉。已经结束的旧会话要等重读做完，不能在这里标成做过。
  if (!cursor.ended) {
    cursor.endedMailCatchup = true;
  }
  cursor.ended = true;
  cursor.stage = "live";
  cursor.status = order.status;
}

/** 旧游标结束时没有继续读信。第一次再检查时从头读邮件，已经写过的信按原编号跳过。 */
function startEndedMailCatchup(cursor: OrderCursor): void {
  if (cursor.endedMailCatchup || cursor.mailRewind === "started") {
    return;
  }
  cursor.mailAfter = null;
  cursor.mailRewind = "started";
  cursor.mailRewindText = MAIL_TEXT_VERSION;
}

/** 以前写过的结束句删掉。交付状态那条还在，这句是重复的。 */
function dropEndNote(
  order: OrderDoc,
  project: ProjectDoc | null,
  cursor: OrderCursor,
  records: IngestRecord[],
  now: string,
): void {
  if (!cursor.fp["end-done"]) {
    return;
  }
  emit(order, conversationLabel(order, project), cursor, records, [{
    suffix: "end-done",
    at: order.updatedTime || now,
    kind: "end",
    actor: "assistant",
    speaker: "系统",
    text: "",
    tombstone: true,
  }]);
}

function emit(
  order: { id: string },
  label: string,
  cursor: OrderCursor,
  records: IngestRecord[],
  steps: StepDraft[],
): IngestRecord[] {
  const stamped = withOffsets(steps);
  for (const step of stamped) {
    const face = step.attributes && Object.keys(step.attributes).length
      ? `\n${JSON.stringify(step.attributes)}`
      : "";
    const hash = shortHash(
      step.tombstone
        ? `tombstone:${step.suffix}`
        : step.meta
          ? `${label}\n${step.actor}\n${step.speaker}\n${step.text}\n${step.meta}${face}`
          : `${label}\n${step.actor}\n${step.speaker}\n${step.text}${face}`,
    );
    const previous = cursor.fp[step.suffix];
    if (!step.tombstone && !step.force && previous === hash) {
      continue;
    }
    if (step.tombstone && !previous) {
      continue;
    }
    const operation = step.tombstone ? "tombstone" : step.revise || step.force || previous ? "revise" : "create";
    records.push(stepRecord({ orderId: order.id, label, step, occurredAt: step.occurredAt, operation }));
    if (step.tombstone) {
      delete cursor.fp[step.suffix];
    } else {
      cursor.fp[step.suffix] = hash;
    }
    if (step.suffix !== CURRENT_STATUS_SUFFIX) {
      bumpWatermark(cursor, step.at);
    }
  }
  return records;
}

const CURRENT_STATUS_SUFFIX = "current-status";

function currentStatusText(order: OrderDoc | null): string {
  if (!order || order.isDeleted) {
    return "当前状态: 已删除";
  }
  return `当前状态: ${deliveryStatusText(order.status, order.awaitingCustomerFeedback)}`;
}

/** 每张订单固定一条。正文只写当前状态，时间排在已有消息后面。 */
function placeCurrentStatus(
  order: OrderDoc | null,
  orderId: string,
  label: string,
  cursor: OrderCursor,
  records: IngestRecord[],
  now: string,
): void {
  const latest = laterThan([
    ...records
      .filter((record) => !record.external_id.endsWith(`:${CURRENT_STATUS_SUFFIX}`))
      .map((record) => record.occurred_at),
    cursor.watermark ?? undefined,
    order?.updatedTime,
    order?.createdTime,
  ]);
  const after = latest ? plusOneMs(latest) : now;
  const at = cursor.statusAt && cursor.statusAt >= after ? cursor.statusAt : after;
  emit({ id: order?.id ?? orderId }, label, cursor, records, [{
    suffix: CURRENT_STATUS_SUFFIX,
    at,
    kind: "status",
    actor: "assistant",
    speaker: "状态",
    text: currentStatusText(order),
    meta: at,
  }]);
  cursor.statusAt = at;
}

function laterThan(values: Array<string | undefined>): string | undefined {
  let latest: string | undefined;
  for (const value of values) {
    if (!value) {
      continue;
    }
    if (!latest || value > latest) {
      latest = value;
    }
  }
  return latest;
}

function plusOneMs(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return new Date(parsed.getTime() + 1).toISOString();
}

function tailSteps(
  order: OrderDoc,
  project: ProjectDoc | null,
  cursor: OrderCursor,
  now: string,
): StepDraft[] {
  const steps: StepDraft[] = [];
  if (cursor.status !== order.status && !cursor.sawStatusLog) {
    const at = order.updatedTime || now;
    steps.push({
      suffix: `status-${compactTime(at)}-${stepToken(order.status ?? "UNKNOWN")}`,
      at,
      kind: "status",
      actor: "assistant",
      speaker: "状态",
      text: `交付状态：${statusLabel(order.status)}`,
    });
    cursor.status = order.status;
  }
  steps.push(...awaitingFeedbackSteps(order, cursor, now));
  steps.push(...noticeSteps(order, cursor, now));
  void project;
  return steps;
}

/**
 * 只跟标记本身走。交付列表会挂徽章的状态才把标记写出来。
 * 状态离开徽章范围、标记还在时，不写「已取消」。真正清掉标记才写。
 */
function awaitingFeedbackSteps(order: OrderDoc, cursor: OrderCursor, now: string): StepDraft[] {
  const flagged = order.awaitingCustomerFeedback === true;
  const shown = showsAwaitingCustomerFeedback(order.status, flagged);
  const previous = cursor.awaitingFeedback;
  const announced = cursor.awaitingAnnounced === true;
  if (previous === undefined) {
    cursor.awaitingFeedback = flagged;
    cursor.awaitingAnnounced = shown;
    return shown ? [awaitingFeedbackStep(order, cursor, true, now)] : [];
  }
  if (previous && !flagged) {
    cursor.awaitingFeedback = false;
    cursor.awaitingAnnounced = false;
    return announced ? [awaitingFeedbackStep(order, cursor, false, now)] : [];
  }
  if (flagged && shown && !announced) {
    cursor.awaitingFeedback = true;
    cursor.awaitingAnnounced = true;
    return [awaitingFeedbackStep(order, cursor, true, now)];
  }
  cursor.awaitingFeedback = flagged;
  return [];
}

function awaitingFeedbackStep(
  order: OrderDoc,
  cursor: OrderCursor,
  marked: boolean,
  now: string,
): StepDraft {
  const at = marked
    ? order.awaitingCustomerFeedbackAt || order.updatedTime || now
    : order.updatedTime || now;
  const suffix = freshStepSuffix(cursor, `awaiting-${marked ? "on" : "off"}-${compactTime(at)}`);
  return {
    suffix,
    at,
    kind: "status",
    actor: "assistant",
    speaker: "状态",
    text: marked ? `待客户反馈：${awaitingFeedbackNote(order)}` : "待客户反馈：已取消",
  };
}

function freshStepSuffix(cursor: OrderCursor, suffix: string): string {
  if (!cursor.fp[suffix]) {
    return suffix;
  }
  let n = 2;
  while (cursor.fp[`${suffix}-${n}`]) {
    n += 1;
  }
  return `${suffix}-${n}`;
}

function awaitingFeedbackNote(order: OrderDoc): string {
  const extra = [order.awaitingCustomerFeedbackBy?.trim(), order.awaitingCustomerFeedbackAt?.trim()]
    .filter((item): item is string => Boolean(item))
    .join(" ");
  const code = statusCode(order.status);
  const sentence = code === "WAITING_SCRIPT" || code === "WAITING_DRAFT" || code === "PENDING_PUBLISH"
    ? "等客户反馈。客户可能直接提供脚本、草稿或发布视频。"
    : code === "ABNORMAL_HANDLING"
      ? "等客户反馈。"
      : "已回复客户，等客户确认是否推进。";
  return extra ? `${sentence}${extra}` : sentence;
}

function summaryDrops(order: OrderDoc, cursor: OrderCursor): StepDraft[] {
  const at = order.updatedTime || order.createdTime || new Date(0).toISOString();
  return Object.keys(cursor.fp)
    .filter((suffix) => suffix.startsWith("summary-"))
    .map((suffix) => ({
      suffix,
      at,
      kind: "summary" as const,
      actor: "assistant" as const,
      speaker: "小结",
      text: "",
      tombstone: true,
    }));
}

function noticeSteps(order: OrderDoc, cursor: OrderCursor, now: string): StepDraft[] {
  const steps: StepDraft[] = [];
  const decisions = cursor.asks;
  if (!order.reviewNeeded) {
    // 清标或改状态只去掉订单上的待人工标记。已经写下的通知留着。
    // 这一轮还没写上给客户、句子后来才出现时，允许补一次。
    steps.push(...fillCustomerOnce(order, decisions, cursor, cursor.reviewAt));
    void now;
    return steps;
  }
  const reviewAt = order.reviewAt || order.updatedTime || now;
  if (cursor.reviewAt !== reviewAt) {
    cursor.reviewAt = reviewAt;
    const script = customerText(order, decisions);
    cursor.script = script ? shortHash(script) : undefined;
    if (script) {
      const suffix = `notice-${compactTime(reviewAt)}-customer`;
      cursor.notices.customer = suffix;
      steps.push(customerNotice(suffix, reviewAt, script));
    } else {
      delete cursor.notices.customer;
    }
    const suffix = `notice-${compactTime(reviewAt)}-ops`;
    cursor.notices.ops = suffix;
    steps.push({
      suffix,
      at: reviewAt,
      kind: "notice",
      actor: "assistant",
      speaker: "给运营",
      text: opsNotice(order, decisions),
    });
    return steps;
  }
  steps.push(...fillCustomerOnce(order, decisions, cursor, reviewAt));
  return steps;
}

function fillCustomerOnce(
  order: OrderDoc,
  decisions: DecisionDoc[],
  cursor: OrderCursor,
  reviewAt: string | undefined,
): StepDraft[] {
  if (!reviewAt || cursor.notices.customer) {
    return [];
  }
  const script = customerText(order, decisions);
  if (!script) {
    return [];
  }
  const suffix = `notice-${compactTime(reviewAt)}-customer`;
  cursor.notices.customer = suffix;
  cursor.script = shortHash(script);
  return [customerNotice(suffix, reviewAt, script)];
}

function customerNotice(suffix: string, at: string, script: string): StepDraft {
  return {
    suffix,
    at,
    kind: "notice",
    // 用进来的消息，规则才能在新通知出现时被叫醒。助手消息会被当成自己发出的，不会触发规则。
    actor: "user",
    speaker: "给客户",
    text: `[给客户]\n${script}`,
  };
}

function customerText(order: OrderDoc, decisions: DecisionDoc[]): string {
  const ranked = [...decisions].sort((left, right) => partyRank(left) - partyRank(right));
  for (const item of ranked) {
    const text = customerScriptFromAsk(order, item.ask);
    if (text) {
      return text;
    }
  }
  if (order.sharedScene) {
    return customerScriptFromScene(order);
  }
  return "";
}

function partyRank(item: DecisionDoc): number {
  return item.ask?.party === "CUSTOMER" ? 0 : 1;
}

function opsNotice(order: OrderDoc, decisions: DecisionDoc[]): string {
  const lines = ["[给运营]"];
  const item = decisions.find((row) => row.ask?.party === "OPS" || row.waitingOn === "OPS" || row.waitingOn === "OPS_REVIEW");
  const reason = item?.reason || order.reviewReason;
  const hint = item?.hint || order.reviewHint;
  if (reason) {
    lines.push(`原因：${reason}`);
  }
  if (hint) {
    lines.push(hint);
  }
  if (item?.questionText) {
    lines.push(item.questionText);
  }
  if (order.reviewHandler) {
    lines.push(`处理人：${order.reviewHandler}`);
  }
  const fee = [order.bargainServiceFeeUsd, order.bargainValueAddedFeeUsd].filter((value) => value != null);
  if (fee.length > 0) {
    lines.push(`服务费：${fee.join(" + ")}`);
  }
  lines.push(
    `订单详情: https://agency.bioby.ai/zh/dashboard/projects/progress?view=delivery&followUpProjectFieldId=${order.id}`,
  );
  if (lines.length === 2) {
    lines.splice(1, 0, "这张订单转人工了。");
  }
  return lines.join("\n");
}

function contextSteps(
  order: OrderDoc,
  project: ProjectDoc | null,
  cursor: OrderCursor,
  laterOnly: boolean,
): StepDraft[] {
  const fp = shortHash(JSON.stringify(contextFingerprint(order, project)));
  const at = order.createdTime || order.updatedTime || new Date(0).toISOString();
  if (!cursor.projectFp) {
    cursor.projectFp = fp;
    if (laterOnly) {
      return [];
    }
    return [contextCard(order, project, at)];
  }
  if (cursor.projectFp === fp) {
    return [];
  }
  cursor.projectFp = fp;
  return [contextCard(order, project, at)];
}

/** 完整订单卡片只有 :context。以前按更新时间另起的卡片作废，内容收回这一条。 */
function upgradeContextCard(
  order: OrderDoc,
  project: ProjectDoc | null,
  cursor: OrderCursor,
  records: IngestRecord[],
): void {
  // 第 5 版只收过订单卡片，字段是后来加的。第 6 版的状态写的是中文名，第 7 版改成编码。
  // 第 8 版曾把项目状态和是否寄样写进订单会话。第 9 版拿掉这两项，改成待人工。
  // 第 10 版加上是否暂停 regenic。第 11 版加上待人工清标时间。
  // 第 12 版加上待客户反馈。动态属性最多 8 个，链接改回只写在卡片正文里。
  // 第 13 版按 CRM 现在的徽章范围显示待客户反馈。
  // 停在旧版的订单再写一次，已经结束、不再变化的订单也会换过来。
  if ((cursor.face ?? 0) === 5 || cursor.face === 6) {
    const rewrite = contextRewrite(order, project, cursor).map((step) => (
      step.attributes && Object.keys(step.attributes).length > 0 ? { ...step, force: true } : step
    ));
    if (rewrite.length > 0) {
      emit(order, conversationLabel(order, project), cursor, records, rewrite);
      cursor.projectFp = shortHash(JSON.stringify(contextFingerprint(order, project)));
    }
    cursor.face = 13;
    return;
  }
  if ((cursor.face ?? 0) >= 13) {
    return;
  }
  const steps = collapseExtraContext(order, project, cursor);
  if ((cursor.face ?? 0) >= 7) {
    steps.push(...contextRewrite(order, project, cursor).map((step) => (
      step.attributes && Object.keys(step.attributes).length > 0 ? { ...step, force: true } : step
    )));
  }
  if (steps.length > 0) {
    emit(order, conversationLabel(order, project), cursor, records, steps);
    cursor.projectFp = shortHash(JSON.stringify(contextFingerprint(order, project)));
  }
  // 这一版已经按现在的徽章范围写过。新游标直接记到第 13 版，避免下一轮把同一张卡片再写一遍。
  cursor.face = 13;
}

function collapseExtraContext(
  order: OrderDoc,
  project: ProjectDoc | null,
  cursor: OrderCursor,
): StepDraft[] {
  const at = order.createdTime || order.updatedTime || new Date(0).toISOString();
  const steps: StepDraft[] = [];
  for (const suffix of Object.keys(cursor.fp)) {
    if (suffix.startsWith("context-")) {
      steps.push({
        suffix,
        at,
        kind: "context",
        actor: "assistant",
        speaker: "订单",
        text: "",
        tombstone: true,
      });
    }
  }
  if (cursor.fp.context || steps.length > 0) {
    steps.push(contextCard(order, project, at));
  }
  return steps;
}

function contextCard(order: OrderDoc, project: ProjectDoc | null, at: string): StepDraft {
  const attributes = orderFace(order);
  return {
    suffix: "context",
    at,
    kind: "context",
    actor: "assistant",
    speaker: "订单",
    text: contextText(order, project),
    ...(attributes ? { attributes } : {}),
  };
}

/** 订单上下文加了所属项目。已经写过的上下文重写一次，规则才能顺着它找到项目会话。 */
function contextRewrite(order: OrderDoc, project: ProjectDoc | null, cursor: OrderCursor): StepDraft[] {
  if (!cursor.fp.context) {
    return [];
  }
  return [contextCard(order, project, order.createdTime || order.updatedTime || new Date(0).toISOString())];
}

function storedFaceSteps(order: OrderDoc, project: ProjectDoc | null, cursor: OrderCursor): StepDraft[] {
  const steps: StepDraft[] = [];
  const at = order.updatedTime || order.createdTime || new Date(0).toISOString();
  if (cursor.fp.context) {
    steps.push(contextCard(order, project, order.createdTime || at));
  }
  for (const suffix of Object.keys(cursor.fp)) {
    if (suffix.startsWith("status-")) {
      steps.push({
        suffix,
        at,
        kind: "status",
        actor: "assistant",
        speaker: "状态",
        text: `交付状态：${statusLabel(order.status)}`,
      });
    } else if (suffix.startsWith("summary-")) {
      steps.push({
        suffix,
        at,
        kind: "summary",
        actor: "assistant",
        speaker: "小结",
        text: "",
        tombstone: true,
      });
    } else if (suffix.startsWith("notice-") && suffix.endsWith("-ops")) {
      steps.push({
        suffix,
        at: order.reviewAt || at,
        kind: "notice",
        actor: "assistant",
        speaker: "给运营",
        text: opsNotice(order, cursor.asks),
      });
    } else if (suffix.startsWith("notice-") && suffix.endsWith("-customer")) {
      const script = customerText(order, cursor.asks);
      steps.push({
        suffix,
        at: order.reviewAt || at,
        kind: "notice",
        actor: "user",
        speaker: "给客户",
        text: script ? `[给客户]\n${script}` : "",
        tombstone: !script,
      });
    }
  }
  return steps;
}

function collectionSteps(order: OrderDoc, cursor: OrderCursor): StepDraft[] {
  const steps: StepDraft[] = [];
  const seen = new Set<string>();
  for (const [index, row] of (order.collections ?? []).entries()) {
    let suffix = collectionSuffix(row, index);
    if (seen.has(suffix)) {
      suffix = `${suffix}-${index}`;
    }
    seen.add(suffix);
    steps.push({
      suffix,
      at: row.date || order.updatedTime || new Date(0).toISOString(),
      kind: "note",
      actor: "assistant",
      speaker: "回款",
      text: collectionText(row),
    });
  }
  for (const suffix of cursor.collects ?? []) {
    if (!seen.has(suffix) && cursor.fp[suffix]) {
      steps.push({
        suffix,
        at: order.updatedTime || new Date(0).toISOString(),
        kind: "note",
        actor: "assistant",
        speaker: "回款",
        text: "",
        tombstone: true,
      });
    }
  }
  cursor.collects = [...seen];
  return steps;
}

function collectionSuffix(row: CollectionDoc, index: number): string {
  const id = row.customerRecordId?.trim() || row.collectionId?.trim();
  if (id) {
    return `collect-${stepToken(id)}`;
  }
  return `collect-${index}-${shortHash(`${row.date ?? ""}|${row.amount ?? ""}|${row.status ?? ""}|${row.method ?? ""}`)}`;
}

function collectionText(row: CollectionDoc): string {
  const lines = [
    `回款日期：${collectionDay(row.date)}`,
    `回款金额：${row.amount ?? ""}`,
    `回款状态：${collectionStatusLabel(row.status)}`,
  ];
  if (row.method?.trim()) {
    lines.push(`回款方式：${row.method.trim()}`);
  }
  if (row.collectionId?.trim()) {
    lines.push(`回款ID：${row.collectionId.trim()}`);
  }
  if (row.operatorName?.trim()) {
    lines.push(`操作人：${row.operatorName.trim()}`);
  }
  if (row.remark?.trim()) {
    lines.push(`备注：${row.remark.trim()}`);
  }
  if (row.voucher?.trim()) {
    lines.push(`凭证：${row.voucher.trim()}`);
  }
  return lines.join("\n");
}

function collectionDay(value: string | undefined): string {
  const matched = value?.match(/^(\d{4}-\d{2}-\d{2})/);
  return matched?.[1] ?? "";
}

/** 会话属性里的时刻。只要 UTC、以 Z 结尾的 ISO 时间。 */
function attributeInstant(value: string | undefined): string | undefined {
  const raw = value?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(raw)) {
    return undefined;
  }
  return raw;
}

/** 订单卡片上的清标时间。数字和库里的墙上时钟一致，不另换时区。 */
function clearedClock(value: string | undefined): string {
  const instant = attributeInstant(value);
  if (!instant) {
    return "";
  }
  const parsed = new Date(instant);
  if (Number.isNaN(parsed.getTime())) {
    return "";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${parsed.getUTCFullYear()}-${pad(parsed.getUTCMonth() + 1)}-${pad(parsed.getUTCDate())} ${pad(parsed.getUTCHours())}:${pad(parsed.getUTCMinutes())}:${pad(parsed.getUTCSeconds())}`;
}

function orderFace(order: OrderDoc): Record<string, string> | undefined {
  const face: Record<string, string> = {};
  const status = statusCode(order.status);
  if (status) face.delivery_status = status;
  const collection = collectionRollup(order.collections);
  if (collection) face.collection_status = collection;
  if (order.nickname?.trim()) face.creator_name = order.nickname.trim();
  const selected = collectionDay(order.selectedTime);
  if (selected) face.selected_on = selected;
  face.human_review = order.reviewNeeded === true ? "YES" : "NO";
  face.regenic_paused = order.regenicPaused === true ? "YES" : "NO";
  const cleared = attributeInstant(order.reviewClearedAt);
  if (cleared) face.delivery_human_review_cleared_at = cleared;
  face.awaiting_customer_feedback = order.awaitingCustomerFeedback === true ? "YES" : "NO";
  return Object.keys(face).length > 0 ? face : undefined;
}

function collectionRollup(rows: CollectionDoc[] | undefined): string | undefined {
  if (!rows?.length) return undefined;
  if (rows.some((row) => row.status === "COLLECTING")) return "COLLECTING";
  if (rows.some((row) => row.status === "COLLECTED")) return "COLLECTED";
  return rows[rows.length - 1]?.status?.trim() || undefined;
}

function collectionStatusLabel(status: string | undefined): string {
  const mapped: Record<string, string> = {
    COLLECTING: "回款中",
    COLLECTED: "已回款",
  };
  const raw = status?.trim() ?? "";
  return raw ? mapped[raw] ?? raw : "未记录";
}

/** 真邮件出现后，已经写下的「发送跟进邮件」「已发送下单邮件」从会话里拿掉。 */
function dropAutoNotes(order: OrderDoc, cursor: OrderCursor): StepDraft[] {
  if (!hasRealMail(cursor)) {
    return [];
  }
  const steps: StepDraft[] = [];
  for (const suffix of cursor.auto) {
    if (cursor.fp[suffix]) {
      steps.push({ suffix, at: order.updatedTime || new Date(0).toISOString(), kind: "note", actor: "assistant", speaker: "跟进", text: "", tombstone: true });
    }
  }
  cursor.auto = [];
  return steps;
}

function noteSteps(order: OrderDoc, cursor: OrderCursor, realMail: boolean): StepDraft[] {
  const steps: StepDraft[] = [];
  if (realMail) {
    steps.push(...dropAutoNotes(order, cursor));
  }
  const seen = new Set<string>();
  for (const follow of order.follows) {
    const content = follow.followContent?.trim() ?? "";
    if (!content && linkList(follow.attachmentUrls).length === 0) {
      continue;
    }
    const at = follow.followTime || order.updatedTime || new Date(0).toISOString();
    const who = stepToken(follow.followerName || "unknown");
    const speaker = follow.followerName?.trim() || "跟进";
    const auto = isAutoNote(content);
    const pieces = auto ? [{ at, text: noteText(follow) }] : followPieces(follow);
    if (!auto && pieces.length > 1) {
      const combinedKey = `${compactTime(at)}-${who}`;
      const previous = cursor.follows[combinedKey];
      if (previous && cursor.fp[previous]) {
        steps.push({ suffix: previous, at, kind: "note", actor: "assistant", speaker, text: "", tombstone: true });
      }
      delete cursor.follows[combinedKey];
    }
    for (const piece of pieces) {
      const hash = shortHash(piece.text);
      const suffix = auto
        ? `note-auto-${shortHash(content)}`
        : noteSuffix(piece.at, who, piece.text);
      const key = auto || pieces.length === 1
        ? (auto ? suffix : `${compactTime(at)}-${who}`)
        : `${compactTime(piece.at)}-${who}-${hash}`;
      seen.add(key);
      if (!auto) {
        const previous = cursor.follows[key];
        if (previous && previous !== suffix && cursor.fp[previous]) {
          steps.push({ suffix: previous, at: piece.at, kind: "note", actor: "assistant", speaker, text: "", tombstone: true });
          const shiftedPrevious = legacySuffixFromCorrected(previous);
          if (shiftedPrevious && shiftedPrevious !== previous && cursor.fp[shiftedPrevious]) {
            steps.push({ suffix: shiftedPrevious, at: piece.at, kind: "note", actor: "assistant", speaker, text: "", tombstone: true });
          }
        }
        cursor.follows[key] = suffix;
        const shifted = legacyClockSuffix(piece.at, who, piece.text);
        if (shifted && shifted !== suffix && cursor.fp[suffix]) {
          steps.push({
            suffix: shifted,
            at: piece.at,
            kind: "note",
            actor: "assistant",
            speaker,
            text: piece.text,
            meta: piece.at,
            revise: true,
          });
        }
      } else if (!realMail && !cursor.auto.includes(suffix)) {
        cursor.auto.push(suffix);
      }
      if (auto && realMail) {
        continue;
      }
      steps.push({
        suffix,
        at: piece.at,
        kind: "note",
        actor: "assistant",
        speaker,
        text: piece.text,
      });
    }
  }
  for (const [key, suffix] of Object.entries(cursor.follows)) {
    if (!seen.has(key) && cursor.fp[suffix]) {
      const at = instantFromNoteSuffix(suffix) || order.updatedTime || new Date(0).toISOString();
      steps.push({
        suffix,
        at,
        kind: "note",
        actor: "assistant",
        speaker: "跟进",
        text: "",
        tombstone: true,
      });
      const shifted = legacySuffixFromCorrected(suffix);
      if (shifted && shifted !== suffix && cursor.fp[shifted]) {
        steps.push({
          suffix: shifted,
          at,
          kind: "note",
          actor: "assistant",
          speaker: "跟进",
          text: "",
          tombstone: true,
        });
      }
      delete cursor.follows[key];
    }
  }
  return steps;
}

function mailStep(mail: MailDoc, order: OrderDoc): StepDraft {
  const sent = (mail.folder ?? "").toUpperCase() === "SENT";
  const at = mail.sentDate || mail.updatedTime || new Date(0).toISOString();
  const sender = sent ? mailSender(mail, order.follows) : undefined;
  const who = sent ? (sender?.label ?? "我们") : (order.nickname?.trim() || mail.from?.trim() || "达人");
  return {
    suffix: `mail-${stepToken(mail.id)}`,
    at,
    kind: "mail",
    actor: sent ? "assistant" : "user",
    speaker: who,
    text: mailText(mail, sender),
  };
}

interface SenderLabel {
  label: string;
  automatic: boolean;
}

const ORDER_PAGE_FOLLOWER = "system:order_page";

/** 运营在订单页操作发的信以跟进记录为准，其余看 CRM 发信时记的发信人。都没有时不标。 */
function mailSender(mail: MailDoc, follows: FollowDoc[]): SenderLabel | undefined {
  const operator = mail.messageId ? operatorOf(mail.messageId, follows) : undefined;
  if (operator) {
    return { label: `运营·${operator}`, automatic: false };
  }
  const recorded = mail.sentBy;
  if (!recorded) {
    return undefined;
  }
  const name = recorded.name?.trim();
  if (recorded.automatic) {
    return { label: name || "系统自动", automatic: true };
  }
  return { label: name ? `运营·${name}` : "运营", automatic: false };
}

function operatorOf(messageId: string, follows: FollowDoc[]): string | undefined {
  for (const follow of follows) {
    if (!follow.sent || follow.sentMessageId !== messageId) {
      continue;
    }
    const followerId = follow.followerId?.trim().toLowerCase() ?? "";
    const name = follow.followerName?.trim();
    if (name && (followerId === ORDER_PAGE_FOLLOWER || !followerId.startsWith("system:"))) {
      return name;
    }
  }
  return undefined;
}

function mailText(mail: MailDoc, sender?: SenderLabel): string {
  const lines: string[] = [];
  if (sender) {
    lines.push(`发送方：${sender.label}（${sender.automatic ? "自动发送" : "人工发送"}）`);
  }
  if (mail.from) {
    lines.push(`发件人：${mail.from}`);
  }
  if (mail.to && mail.to.length > 0) {
    lines.push(`收件人：${mail.to.join("，")}`);
  }
  if (mail.subject?.trim()) {
    lines.push(`主题：${mail.subject.trim()}`);
  }
  const body = readableMailBody(mail);
  if (body) {
    lines.push("", body);
  }
  return lines.join("\n").trim() || "（空邮件）";
}

const MAIL_TEXT_VERSION = 3;

function readableMailBody(mail: MailDoc): string {
  const plain = latestMailText(mail.content);
  const html = latestMailText(mail.htmlContent);
  if (plain && html && html.length > plain.length + 40) {
    return html;
  }
  return plain || html;
}

const LEGACY_CLOCK_SHIFT_MS = 8 * 60 * 60 * 1000;

function noteSuffix(at: string, who: string, text: string): string {
  return `note-${compactTime(at)}-${who}-${shortHash(text)}`;
}

/** 旧导入把跟进瞬间加了 8 小时再写进编号。同一条正文沿用那个编号改时间，不再另开一条。 */
function legacyClockSuffix(at: string, who: string, text: string): string | undefined {
  const parsed = new Date(at);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  return noteSuffix(new Date(parsed.getTime() + LEGACY_CLOCK_SHIFT_MS).toISOString(), who, text);
}

function legacySuffixFromCorrected(suffix: string): string | undefined {
  const matched = suffix.match(/^note-(\d{17})-(.+)-([0-9a-f]{12})$/);
  const instant = instantFromNoteSuffix(suffix);
  if (!matched || !instant) {
    return undefined;
  }
  const parsed = new Date(instant);
  if (Number.isNaN(parsed.getTime())) {
    return undefined;
  }
  const shifted = new Date(parsed.getTime() + LEGACY_CLOCK_SHIFT_MS).toISOString();
  return `note-${compactTime(shifted)}-${matched[2]}-${matched[3]}`;
}

function instantFromNoteSuffix(suffix: string): string | undefined {
  const matched = suffix.match(/^note-(\d{17})-/);
  if (!matched) {
    return undefined;
  }
  const digits = matched[1];
  const iso = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}T${digits.slice(8, 10)}:${digits.slice(10, 12)}:${digits.slice(12, 14)}.${digits.slice(14)}Z`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function followPieces(follow: FollowDoc): Array<{ at: string; text: string }> {
  const content = follow.followContent?.trim() ?? "";
  if (linkList(follow.attachmentUrls).length > 0) {
    return [{ at: follow.followTime || new Date(0).toISOString(), text: noteText(follow) }];
  }
  const lines = content.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const base = follow.followTime || new Date(0).toISOString();
  if (lines.length < 2) {
    return [{ at: base, text: noteText(follow) }];
  }
  return lines.map((line, index) => ({
    at: lineTime(line, base, index),
    text: line,
  }));
}

function lineTime(line: string, followTime: string, index: number): string {
  const match = line.match(/^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/);
  const base = new Date(followTime);
  if (!match || Number.isNaN(base.getTime())) {
    return shifted(base, followTime, index);
  }
  const month = Number(match[1]);
  const day = Number(match[2]);
  let year = match[3] ? Number(match[3]) : base.getUTCFullYear();
  if (match[3] && year < 100) {
    year += 2000;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return shifted(base, followTime, index);
  }
  return new Date(Date.UTC(year, month - 1, day, 4, 0, 0, index)).toISOString();
}

function shifted(base: Date, followTime: string, index: number): string {
  if (Number.isNaN(base.getTime())) {
    return followTime;
  }
  return new Date(base.getTime() + index).toISOString();
}

function noteText(follow: FollowDoc): string {
  const lines: string[] = [];
  const type = followTypeLabel(follow.followType);
  const result = followResultLabel(follow.followResult);
  const status = follow.selectedStatus ? statusLabel(follow.selectedStatus) : "";
  if (type) {
    lines.push(`跟进方式：${type}`);
  }
  if (result) {
    lines.push(`跟进结果：${result}`);
  }
  if (status && status !== "（无状态）") {
    lines.push(`当时状态：${status}`);
  }
  const content = follow.followContent?.trim();
  if (content) {
    lines.push(content);
  }
  for (const url of linkList(follow.attachmentUrls)) {
    lines.push(`附件：${url}`);
  }
  return lines.join("\n");
}

function followTypeLabel(value: string | undefined): string {
  const raw = value?.trim() ?? "";
  if (!raw) {
    return "";
  }
  const mapped: Record<string, string> = {
    EMAIL: "邮件",
    WHATSAPP: "WhatsApp",
    DM: "私信",
    BRAND_CUSTOMER_REVIEW: "品牌客户审核",
  };
  return mapped[raw.toUpperCase()] ?? raw;
}

function followResultLabel(value: string | undefined): string {
  const raw = value?.trim() ?? "";
  if (!raw) {
    return "";
  }
  const mapped: Record<string, string> = {
    APPROVED: "已通过",
    REJECTED: "已拒绝",
    HOLD: "暂缓",
    PENDING: "待处理",
    CANCELLED: "已取消",
    COMPLETED: "已完成",
    SUBMITTED: "已提交",
    SKIPPED: "已跳过",
  };
  return mapped[raw.toUpperCase()] ?? statusLabel(raw);
}

function logStep(log: LogDoc): StepDraft {
  const lines = [
    log.reason?.trim() ?? "",
    ...log.changes.map((change) => formatReviewChange(change) ?? changeLine(change)),
  ].filter(Boolean);
  return {
    suffix: `log-${stepToken(log.id)}`,
    at: log.logTime || new Date(0).toISOString(),
    kind: "log",
    actor: "assistant",
    speaker: log.operatorName?.trim() || "变更",
    text: lines.join("\n") || "有一条变更",
  };
}

function changeLine(change: { fieldName?: string; oldValue?: string; newValue?: string }): string {
  const name = fieldLabel(change.fieldName);
  return `${name}：${showChange(change.fieldName, change.oldValue)} → ${showChange(change.fieldName, change.newValue)}`;
}

function fieldLabel(name: string | undefined): string {
  const raw = name?.trim() ?? "";
  const mapped: Record<string, string> = {
    "selectedWorkflow.status": "交付状态",
    "selectedWorkflow.awaitingCustomerFeedback": "待客户反馈",
    nickname: "达人昵称",
    externalQuote: "对外报价",
    influencerQuote: "达人报价",
    settlementMethod: "结算方式",
    cooperationBenefits: "合作权益",
    bloggerLink: "主页链接",
    platform: "平台",
    "selectedWorkflow.trackingNumber": "物流单号",
  };
  return mapped[raw] || raw || "字段";
}

function showChange(field: string | undefined, value: string | undefined): string {
  if (!value?.trim()) {
    return "空";
  }
  if (field === "selectedWorkflow.awaitingCustomerFeedback") {
    return value.trim().toLowerCase() === "true" ? "已标记" : "已取消";
  }
  if ((field ?? "").toLowerCase().includes("status")) {
    return statusLabel(value);
  }
  if (field === "settlementMethod") {
    return settlementLabel(value);
  }
  return value;
}

function settlementLabel(value: string | undefined): string {
  const raw = value?.trim().toUpperCase() ?? "";
  if (raw === "ACCOUNT_PERIOD" || raw === "账期") {
    return "账期";
  }
  if (raw === "PREPAID" || raw === "预充值") {
    return "预充值";
  }
  return "未记录";
}

function contextText(order: OrderDoc, project: ProjectDoc | null): string {
  const lines = [
    `达人：${order.nickname ?? ""}`,
    `项目：${project?.name ?? ""}`,
    `平台：${order.platform ?? ""}`,
    `链接：${order.bloggerLink ?? ""}`,
    `对外报价：${order.externalQuote ?? ""}`,
    `达人报价：${order.influencerQuote ?? ""}`,
    `结算方式：${settlementLabel(order.settlementMethod)}`,
    `交付状态：${statusLabel(order.status)}`,
    `待人工：${order.reviewNeeded === true ? "是" : "否"}`,
    `是否暂停 regenic：${order.regenicPaused === true ? "是" : "否"}`,
    `待客户反馈：${order.awaitingCustomerFeedback === true ? "是" : "否"}`,
  ];
  const cleared = clearedClock(order.reviewClearedAt);
  if (cleared) {
    lines.push(`待人工清标时间：${cleared}`);
  }
  if (showsAwaitingCustomerFeedback(order.status, order.awaitingCustomerFeedback)) {
    lines.push(`待客户反馈：${awaitingFeedbackNote(order)}`);
  }
  if (order.deliveryOwner?.trim()) {
    lines.push(`交付跟进人：${order.deliveryOwner.trim()}`);
  }
  const terms = dealTerms(order, project);
  if (terms.remark) {
    lines.push(`选中备注：${terms.remark}`);
  }
  if (terms.bargain || terms.benefits || terms.needs) {
    // 这几项是我们发信时带的条件。写明不代表达人已同意，免得审核规则当成已经谈妥。
    lines.push("要和达人谈的条件（交付填写，不代表达人已同意）：");
  }
  if (terms.bargain) {
    lines.push(`内部砍价价格：${terms.bargain}`);
  }
  if (terms.benefits) {
    lines.push(`合作权益：${terms.benefits}`);
  }
  if (terms.needs) {
    lines.push(`客户其他需求：${terms.needs}`);
  }
  if (order.publishTime?.trim()) {
    lines.push(`发布时间：${order.publishTime.trim()}`);
  }
  if (order.trackingNumber?.trim()) {
    lines.push(`物流单号：${order.trackingNumber.trim()}`);
  }
  if (order.projectId) {
    lines.push(`项目 ID：${order.projectId}`, `项目会话：${projectThreadId(order.projectId)}`);
  }
  if (project) {
    lines.push(
      `是否寄样：${requireSampleLabel(project.requireSample)}`,
      `brief：${project.briefText ?? ""}`,
      `brief 链接：${project.briefUrl ?? ""}`,
      `产品信息：${project.brandProjectInfo ?? ""}`,
      `需求：${project.demands ?? ""}`,
    );
  }
  addLinks(lines, "脚本链接", scriptLinks(order));
  addLinks(lines, "视频草稿链接", draftLinks(order));
  addLinks(lines, "发布链接", linkList(order.publishLinks));
  return lines.join("\n");
}

const LINK_LIMIT = 20;
const DRAFT_STATUSES = new Set(["VIDEO_DRAFT_REVIEWING", "VIDEO_DRAFT_REVISING"]);
const SCRIPT_STATUSES = new Set(["SCRIPT_REVIEWING", "SCRIPT_REVISING", "WAITING_SCRIPT"]);

function contextFingerprint(order: OrderDoc, project: ProjectDoc | null): unknown {
  const terms = dealTerms(order, project);
  return {
    project: projectFingerprint(project),
    script: scriptLinks(order),
    draft: draftLinks(order),
    publish: linkList(order.publishLinks),
    owner: order.deliveryOwner ?? "",
    published: order.publishTime ?? "",
    ...(order.trackingNumber?.trim() ? { tracking: order.trackingNumber.trim() } : {}),
    awaiting: order.awaitingCustomerFeedback === true,
    // 没显示徽章时不放说明。标记本身已经写在待客户反馈是/否里。
    ...(showsAwaitingCustomerFeedback(order.status, order.awaitingCustomerFeedback)
      ? { awaitingNote: awaitingFeedbackNote(order) }
      : {}),
    ...(orderFace(order) ? { face: orderFace(order) } : {}),
    // 空的项不放键。否则已同步过、这几项都没填的订单，会因为多了空键全部再写一条订单消息。
    ...(terms.remark ? { remark: terms.remark } : {}),
    ...(terms.bargain ? { bargain: terms.bargain } : {}),
    ...(terms.benefits ? { benefits: terms.benefits } : {}),
    ...(terms.needs ? { needs: terms.needs } : {}),
  };
}

/** 跟进弹窗里交付填的几项。DSH 砍价和谈判时要看。 */
function dealTerms(order: OrderDoc, project: ProjectDoc | null): {
  remark: string;
  bargain: string;
  benefits: string;
  needs: string;
} {
  const benefits = order.cooperationBenefitsManual
    ? order.cooperationBenefits
    : project?.benefits?.trim() || order.cooperationBenefits;
  return {
    remark: oneLine(order.selectedRemark),
    bargain: oneLine(order.targetBargainPrice),
    benefits: oneLine(benefits),
    needs: oneLine(order.customerOtherRequirements),
  };
}

/** 订单消息一行一项，换行合成空格。 */
function oneLine(value: string | undefined): string {
  return value?.replace(/\s*\n\s*/g, " ").trim() ?? "";
}

function scriptLinks(order: OrderDoc): string[] {
  return linkList([
    order.scriptLink,
    ...withoutPublish(order, order.follows.flatMap((follow) => (
      SCRIPT_STATUSES.has(follow.selectedStatus ?? "") || follow.reviewType === "SCRIPT"
        ? [...linkList(follow.attachmentUrls), ...linkList(follow.materialLinks)]
        : []
    ))),
  ]);
}

function draftLinks(order: OrderDoc): string[] {
  return withoutPublish(order, linkList(order.follows.flatMap((follow) => (
    DRAFT_STATUSES.has(follow.selectedStatus ?? "") || follow.reviewType === "VIDEO"
      ? [...linkList(follow.attachmentUrls), ...linkList(follow.materialLinks)]
      : []
  ))));
}

function withoutPublish(order: OrderDoc, links: string[]): string[] {
  const publish = new Set(linkList(order.publishLinks));
  return links.filter((link) => !publish.has(link));
}

function addLinks(lines: string[], label: string, links: string[]): void {
  for (const link of links) {
    lines.push(`${label}：${link}`);
  }
}

function linkList(value: string | Array<string | undefined> | undefined): string[] {
  const raw = Array.isArray(value) ? value : value ? [value] : [];
  const seen = new Set<string>();
  const links: string[] = [];
  for (const item of raw) {
    const text = item?.trim() ?? "";
    if (text && !seen.has(text) && links.length < LINK_LIMIT) {
      seen.add(text);
      links.push(text);
    }
  }
  return links;
}

function projectFingerprint(project: ProjectDoc | null): unknown {
  if (!project) {
    return null;
  }
  return {
    name: project.name ?? "",
    briefUrl: project.briefUrl ?? "",
    briefType: project.briefType ?? "",
    briefText: project.briefText ?? "",
    benefits: project.benefits ?? "",
    brandProjectInfo: project.brandProjectInfo ?? "",
    brandProjectInfoEnglish: project.brandProjectInfoEnglish ?? "",
    demands: project.demands ?? "",
    requireSample: project.requireSample === true,
  };
}

function conversationLabel(order: OrderDoc, project: ProjectDoc | null): string {
  const nick = order.nickname?.trim();
  const name = project?.name?.trim();
  const base = nick && name ? `${nick} · ${name}` : nick || name || order.id;
  return taggedThreadName("交付订单", base);
}

function hasRealMail(cursor: OrderCursor): boolean {
  return Object.keys(cursor.fp).some((suffix) => suffix.startsWith("mail-"));
}

function bumpWatermark(cursor: OrderCursor, value: string | undefined): void {
  if (!value) {
    return;
  }
  if (!cursor.watermark || value > cursor.watermark) {
    cursor.watermark = value;
  }
}
