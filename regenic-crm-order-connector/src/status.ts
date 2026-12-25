export const OPEN_STATUSES = [
  "TO_FOLLOW_UP",
  "FOLLOWING",
  "NEGOTIATING",
  "BARGAINING",
  "WAITING_DRAFT",
  "WAITING_ADDRESS",
  "WAITING_SCRIPT",
  "WAITING_TRACKING_NUMBER",
  "WAITING_LOGISTICS_DELIVERY",
  "SCRIPT_REVIEWING",
  "SCRIPT_REVISING",
  "VIDEO_DRAFT_REVIEWING",
  "VIDEO_DRAFT_REVISING",
  "LONG_TERM_NO_REPLY",
  "PENDING_PUBLISH",
  "PUBLISHED",
] as const;

/** 这些交付状态表示订单已结束。会话写成 done。之后仍补这张单的新邮件，跟进、变更日志和决策不再追加。 */
export const ENDED_STATUSES = [
  "COMPLETED",
  "SETTLED_COMPLETED",
  "ABANDONED",
  "CANCELLED",
  "CUSTOMER_CANCELLED",
  "ABNORMAL_HANDLING",
  "PROJECT_DELAYED_OR_PAUSED",
] as const;

const ENDED = new Set<string>(ENDED_STATUSES);
/** 库里的旧写法。结束判断认这些名字，按状态筛选时也要能对上。 */
const QUERY_ALIASES: Record<string, readonly string[]> = {
  COMPLETED: ["已完成"],
  SETTLED_COMPLETED: ["已结清-完结"],
};
const ENDED_LABELS = new Set([
  "已完成",
  "已完结",
  "已结清",
  "已结清-完结",
  "已放弃",
  "已取消",
  "客户取消",
  "异常处理",
  "项目延期/暂停",
]);

const LABELS: Record<string, string> = {
  TO_FOLLOW_UP: "待跟进",
  FOLLOWING: "跟进中",
  NEGOTIATING: "谈判中",
  BARGAINING: "砍价中",
  WAITING_DRAFT: "等待草稿",
  WAITING_ADDRESS: "等待地址",
  WAITING_SCRIPT: "等待脚本",
  WAITING_TRACKING_NUMBER: "等待快递单号",
  WAITING_LOGISTICS_DELIVERY: "等待物流送达",
  SCRIPT_REVIEWING: "脚本审核中",
  SCRIPT_REVISING: "脚本修改中",
  VIDEO_DRAFT_REVIEWING: "视频草稿审核",
  VIDEO_DRAFT_REVISING: "视频草稿修改中",
  LONG_TERM_NO_REPLY: "长期不回邮件",
  PENDING_PUBLISH: "待发布",
  PUBLISHED: "已发布",
  ABNORMAL_HANDLING: "异常处理",
  SETTLED_COMPLETED: "已结清",
  COMPLETED: "已完结",
  CANCELLED: "已取消",
  CUSTOMER_CANCELLED: "客户取消",
  ABANDONED: "已放弃",
  PROJECT_DELAYED_OR_PAUSED: "项目延期/暂停",
  CUSTOMER_HOLD: "客户 Hold",
  DELETED: "已删除",
};

const EN_LABELS: Record<string, string> = {
  TO_FOLLOW_UP: "To follow up",
  FOLLOWING: "Following up",
  NEGOTIATING: "Negotiating",
  BARGAINING: "Bargaining",
  WAITING_DRAFT: "Waiting for draft",
  WAITING_ADDRESS: "Waiting for address",
  WAITING_SCRIPT: "Waiting for script",
  WAITING_TRACKING_NUMBER: "Waiting for tracking number",
  WAITING_LOGISTICS_DELIVERY: "Waiting for delivery",
  SCRIPT_REVIEWING: "Script in review",
  SCRIPT_REVISING: "Script being revised",
  VIDEO_DRAFT_REVIEWING: "Video draft in review",
  VIDEO_DRAFT_REVISING: "Video draft being revised",
  LONG_TERM_NO_REPLY: "No reply for a long time",
  PENDING_PUBLISH: "Ready to publish",
  PUBLISHED: "Published",
  ABNORMAL_HANDLING: "Exception handling",
  SETTLED_COMPLETED: "Settled",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  CUSTOMER_CANCELLED: "Cancelled by customer",
  ABANDONED: "Abandoned",
  PROJECT_DELAYED_OR_PAUSED: "Project delayed or paused",
  CUSTOMER_HOLD: "Customer hold",
  DELETED: "Deleted",
};

const OPEN = new Set<string>(OPEN_STATUSES);
const CODE_BY_LABEL = new Map(Object.entries(LABELS).map(([code, label]) => [label, code]));

/**
 * CRM 在这些交付状态下回显「待客户反馈」。
 * 待跟进可以标记，列表里不挂徽章。离开能标的状态时 CRM 会清掉标记。
 */
const AWAITING_FEEDBACK_STATUSES = new Set([
  "FOLLOWING",
  "NEGOTIATING",
  "BARGAINING",
  "WAITING_SCRIPT",
  "WAITING_DRAFT",
  "PENDING_PUBLISH",
  "ABNORMAL_HANDLING",
]);

export function statusLabel(status: string | undefined): string {
  if (!status) {
    return "（无状态）";
  }
  return LABELS[status] ?? status;
}

/** 交付列表会挂徽章，并且订单上标了待客户反馈。中文状态先换成编码再比。 */
export function showsAwaitingCustomerFeedback(
  status: string | undefined,
  marked: boolean | undefined,
): boolean {
  const code = statusCode(status);
  return marked === true && Boolean(code && AWAITING_FEEDBACK_STATUSES.has(code));
}

/** 交付状态名。徽章会显示时，后面加上「（待客户反馈）」。 */
export function deliveryStatusText(
  status: string | undefined,
  awaitingCustomerFeedback?: boolean,
): string {
  const label = statusLabel(status);
  if (!showsAwaitingCustomerFeedback(status, awaitingCustomerFeedback)) {
    return label;
  }
  return `${label}（待客户反馈）`;
}

/** 写进会话属性的交付状态编码。旧数据里直接存了中文状态的，换回编码；认不出的原样保留。 */
export function statusCode(status: string | undefined): string | undefined {
  const raw = status?.trim();
  if (!raw) return undefined;
  return LABELS[raw] ? raw : CODE_BY_LABEL.get(raw) ?? raw;
}

/** 交付状态的全部编码，按状态表的顺序。 */
export const DELIVERY_STATUS_CODES = Object.keys(LABELS);

/**
 * 查询用的状态值。配置里存编码，库里可能是编码，也可能是中文名。
 * 已删除不参与：删除的订单本来就不在同步范围里。
 */
export function statusFilterValues(codes: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of codes) {
    const code = statusCode(raw);
    if (!code || code === "DELETED" || !LABELS[code]) {
      continue;
    }
    for (const value of [code, LABELS[code], ...(QUERY_ALIASES[code] ?? [])]) {
      if (value && !seen.has(value)) {
        seen.add(value);
        out.push(value);
      }
    }
  }
  return out;
}

/** 选项名的文案键，`status.<编码>`。 */
export function statusCopyKey(code: string): string {
  return `status.${code}`;
}

export function statusCopy(locale: "en" | "zh"): Record<string, string> {
  const labels = locale === "en" ? EN_LABELS : LABELS;
  return Object.fromEntries(DELIVERY_STATUS_CODES.map((code) => [statusCopyKey(code), labels[code] ?? code]));
}

export function isOpenStatus(status: string | undefined): boolean {
  return Boolean(status && OPEN.has(status));
}

export function isEndedStatus(status: string | undefined): boolean {
  if (!status) {
    return false;
  }
  const raw = status.trim();
  return ENDED.has(raw) || ENDED_LABELS.has(raw) || ENDED_LABELS.has(statusLabel(raw));
}
