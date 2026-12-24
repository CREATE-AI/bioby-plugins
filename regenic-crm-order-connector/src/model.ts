export interface FollowDoc {
  followTime?: string;
  followerName?: string;
  followContent?: string;
  followType?: string;
  followResult?: string;
  selectedStatus?: string;
  /** 跟进里贴的文件链接。 */
  attachmentUrls?: string[];
  /** 品牌端交付审核：SCRIPT 脚本，VIDEO 视频草稿。 */
  reviewType?: string;
  /** 这次审核当时用的材料链接。 */
  materialLinks?: string[];
  /** 写跟进的账号。system:order_page 是运营在订单页操作，名字在 followerName；其他 system: 开头的是自动流程。 */
  followerId?: string;
  /** true 表示这条跟进真的发了信，sentMessageId 是那封信的 messageId（去掉尖括号）。 */
  sent?: boolean;
  sentMessageId?: string;
}

export interface CollectionDoc {
  /** 关联的客户回款记录。没有时用回款 ID 区分。 */
  customerRecordId?: string;
  /** paymentWorkflow.collectionRecords.collectionDate。 */
  date?: string;
  /** paymentWorkflow.collectionRecords.collectionAmount。 */
  amount?: number | null;
  method?: string;
  collectionId?: string;
  voucher?: string;
  remark?: string;
  operatorName?: string;
  /** COLLECTING 回款中，COLLECTED 已回款。 */
  status?: string;
}

export interface OrderDoc {
  id: string;
  projectId?: string;
  campaignId?: string;
  /** 这张订单所属项目下的活动。没加载时只用订单自己的 campaignId。 */
  projectCampaignIds?: string[];
  influencerId?: string;
  nickname?: string;
  platform?: string;
  bloggerLink?: string;
  externalQuote?: number | null;
  influencerQuote?: number | null;
  /** 账期 ACCOUNT_PERIOD，或预充值 PREPAID。空着表示订单没记。 */
  settlementMethod?: string;
  cooperationBenefits?: string;
  /** true 时合作权益以订单为准；否则用项目 benefits，项目没有再用订单值。 */
  cooperationBenefitsManual?: boolean;
  /** 内部砍价价格，直接发给达人的砍价价，例如 600 USD。 */
  targetBargainPrice?: string;
  /** 客户其他需求，例如时长要求。 */
  customerOtherRequirements?: string;
  bargainServiceFeeUsd?: number | null;
  bargainValueAddedFeeUsd?: number | null;
  status?: string;
  /**
   * selectedWorkflow.awaitingCustomerFeedback。
   * 不是交付状态。只有 true 算已标记。跟进中、谈判中、砍价中、等待脚本、等待草稿、待发布、异常处理时，交付列表在状态旁边显示「待客户反馈」。
   */
  awaitingCustomerFeedback?: boolean;
  /** selectedWorkflow.awaitingCustomerFeedbackAt。 */
  awaitingCustomerFeedbackAt?: string;
  /** selectedWorkflow.awaitingCustomerFeedbackByUserName。 */
  awaitingCustomerFeedbackBy?: string;
  /** viewFlags.inDeliveryView。交付视图里的订单继续同步。 */
  inDeliveryView?: boolean;
  /** 提报视图里、提报状态是审核中（REVIEWING）。已外提之后会变成这个状态。 */
  inExternalSubmit?: boolean;
  /** selectedWorkflow.finalScriptLink，最终脚本链接。 */
  scriptLink?: string;
  /** selectedWorkflow.publishLinks，没有列表时用 publishLink。 */
  publishLinks?: string[];
  /** deliveryOperationsUserName，没有时用 selectedWorkflow.currentFollowerName。 */
  deliveryOwner?: string;
  /** selectedWorkflow.selectedRemark。客户怎么选的：直接下单还是砍价，合作平台和形式。 */
  selectedRemark?: string;
  /** selectedWorkflow.selectedTime。选中日期。 */
  selectedTime?: string;
  /** selectedWorkflow.publishTime。 */
  publishTime?: string;
  /** selectedWorkflow.trackingNumber。公司或客户寄给达人的物流单号。 */
  trackingNumber?: string;
  isDeleted?: boolean;
  createdTime?: string;
  updatedTime?: string;
  sharedScene?: string;
  reviewNeeded?: boolean;
  reviewReason?: string;
  reviewHint?: string;
  reviewHandler?: string;
  reviewAt?: string;
  /** project_fields.deliveryHumanReviewClearedAt。最近一次运营清掉待人工的时间。再打上待人工也不清掉。 */
  reviewClearedAt?: string;
  /** project_fields.regenicPaused。只有 true 才是运营暂停了这张订单的回邮和巡检。 */
  regenicPaused?: boolean;
  follows: FollowDoc[];
  /** paymentWorkflow.collectionRecords。没有回款时是空数组。 */
  collections?: CollectionDoc[];
}

export interface ProjectDoc {
  id: string;
  name?: string;
  briefUrl?: string;
  briefType?: string;
  briefText?: string;
  benefits?: string;
  brandProjectInfo?: string;
  brandProjectInfoEnglish?: string;
  demands?: string;
  /** projects.requireSample。只有 true 才要给达人寄样。 */
  requireSample?: boolean;
  /** 项目状态。DRAFT / IN_PROGRESS / PAUSED / ENDED。 */
  status?: string;
  updatedTime?: string;
}

/** CRM 项目页上的「是否寄样」。空和 false 都写成否。 */
export function requireSampleLabel(value: boolean | undefined): string {
  return value === true ? "是" : "否";
}

/** 会话属性里的是否寄样。打开是 YES，否则是 NO。 */
export function requireSampleCode(value: boolean | undefined): "YES" | "NO" {
  return value === true ? "YES" : "NO";
}

export interface MailDoc {
  id: string;
  projectFieldId?: string;
  projectId?: string;
  campaignId?: string;
  folder?: string;
  from?: string;
  to?: string[];
  subject?: string;
  content?: string;
  htmlContent?: string;
  sentDate?: string;
  updatedTime?: string;
  /** 去掉尖括号的 messageId。 */
  messageId?: string;
  /** CRM 发信时在 outbound_email_sender 记下的发信人。改造前发的信、直接在邮箱网页发的信没有。 */
  sentBy?: MailSender;
}

export interface MailSender {
  name?: string;
  /** 发信账号是 system: 开头的，表示自动发信。 */
  automatic: boolean;
}

export function bareMessageId(value: string | undefined): string | undefined {
  const bare = value?.replace(/[<>]/g, "").trim();
  return bare || undefined;
}

export interface FieldChangeDoc {
  fieldName?: string;
  oldValue?: string;
  newValue?: string;
}

export interface LogDoc {
  id: string;
  logTime?: string;
  changeType?: string;
  operatorName?: string;
  reason?: string;
  changes: FieldChangeDoc[];
}

export interface FactDoc {
  kind?: string;
  value?: string;
}

export interface AskDoc {
  party?: string;
  lead?: string;
  scriptTemplate?: string;
  facts?: FactDoc[];
}

export interface DecisionDoc {
  id: string;
  updatedAt?: string;
  reason?: string;
  hint?: string;
  questionText?: string;
  waitingOn?: string;
  ask?: AskDoc;
}

/** delivery 只含交付视图。after_external 再加提报视图里审核中的订单。 */
export type OrderListScope = "delivery" | "after_external";

export interface OpenOrderHead {
  id: string;
  nickname?: string;
  projectName?: string;
  bloggerLink?: string;
  status?: string;
  /** 交付列表会挂徽章的状态下，并且标了待客户反馈。 */
  awaitingCustomerFeedback?: boolean;
  /** 选中时间。Mongo 里是日期，这里收成 ISO。 */
  selectedTime?: string;
  /** 和 OrderDoc.deliveryOwner 取法一样。 */
  deliveryOwner?: string;
}

export interface IdPage<T> {
  items: T[];
  full: boolean;
}

export interface PageQuery {
  afterId: string | null;
  since: string | null;
}

export interface DeliveryStore {
  /**
   * brandIds 不传表示不按品牌收。传入（含空数组）就只收这些品牌下的订单。
   * projectIds 不传或空数组表示品牌下的项目都收。传入就只收这些项目的订单。
   */
  listOpenIds(
    afterId: string | null,
    limit: number,
    brandIds?: string[],
    scope?: OrderListScope,
    projectIds?: string[],
    /** 只收这些交付状态。不传表示不按状态收。空数组是一张都不收。 */
    statuses?: string[],
  ): Promise<OpenOrderHead[]>;
  listRecentHeads(limit: number, brandIds?: string[], projectIds?: string[]): Promise<OpenOrderHead[]>;
  listHeadsByIds(ids: string[], brandIds?: string[], projectIds?: string[]): Promise<OpenOrderHead[]>;
  /** 这些编号里，已经删除或不在交付视图的。还在视图里、只是状态变了的不算。 */
  listOrdersNeedingEnd(ids: string[]): Promise<string[]>;
  /**
   * 一次读出这些订单的范围和是否还开着。库里没有的是 missing。
   * brandIds 不传表示不按品牌收。
   */
  listOrderLeaves(
    ids: string[],
    brandIds: string[] | undefined,
    projectIds: string[],
  ): Promise<Array<{
    id: string;
    scope: "missing" | "in" | "out";
    order: {
      status?: string;
      isDeleted?: boolean;
      inDeliveryView?: boolean;
      inExternalSubmit?: boolean;
    } | null;
  }>>;
  /** 这张订单还在不在所选品牌和项目里。库里没有这张单是 missing。不看交付状态，也不看是否还在交付视图。 */
  orderBrandProject(id: string, brandIds: string[] | undefined, projectIds: string[]): Promise<"missing" | "in" | "out">;
  readOrder(id: string): Promise<OrderDoc | null>;
  readProject(id: string): Promise<ProjectDoc | null>;
  listMails(order: OrderDoc, query: PageQuery, limit: number): Promise<IdPage<MailDoc>>;
  listLogs(orderId: string, query: PageQuery, limit: number): Promise<IdPage<LogDoc>>;
  listDecisions(orderId: string, query: PageQuery, limit: number): Promise<IdPage<DecisionDoc>>;
}

export interface ProjectHead {
  id: string;
  name?: string;
}

export interface ProjectInfoDoc extends ProjectDoc {
  status?: string;
  level?: string;
  /** 达人响应度偏好。EXTREME_HIGH / HIGH / MEDIUM / LOW。 */
  responseLevels?: string[];
  isDeleted?: boolean;
  description?: string;
  descriptionExtra?: string;
  quoteMethod?: string;
  contactGroupApp?: string;
  contactGroupName?: string;
  productUrl?: string;
  platforms?: string[];
  targetCountries?: string[];
  targetLanguages?: string[];
  currency?: string;
  totalBudget?: number | null;
  campaignNames?: string[];
  businessManager?: string;
  operationsManager?: string;
  pmManager?: string;
  startTime?: string;
  endTime?: string;
  deadline?: string;
  createdTime?: string;
}

export interface ProjectOrderRow {
  id: string;
  nickname?: string;
  platform?: string;
  bloggerLink?: string;
  externalQuote?: number | null;
  status?: string;
  inDeliveryView?: boolean;
  isDeleted?: boolean;
  selectedTime?: string;
  createdTime?: string;
}

export interface ProjectStore {
  /**
   * 没删除的项目，创建时间从新到旧。limit 为 null 时取全部。brandIds 不传表示不按品牌收。
   * projectIds 不传或空数组表示品牌下的项目都按 limit 收。传入就只收这些项目，不再截成最新的若干个。
   */
  listProjects(limit: number | null, brandIds?: string[], projectIds?: string[]): Promise<ProjectHead[]>;
  /** 给出的项目里，已经删除或者库里没有了的那些。 */
  listGoneProjects(ids: string[]): Promise<string[]>;
  readProjectInfo(id: string): Promise<ProjectInfoDoc | null>;
  /** 这个项目里还在交付视图中的全部订单，不截断。 */
  listProjectOrders(projectId: string): Promise<ProjectOrderRow[]>;
  readOrderRows(ids: string[]): Promise<ProjectOrderRow[]>;
}

/** 订单自己的活动，再加上所属项目下已经加载的活动。 */
export function campaignIdsOf(order: OrderDoc): string[] {
  const ids = new Set<string>();
  for (const id of order.projectCampaignIds ?? []) {
    const trimmed = id.trim();
    if (trimmed) {
      ids.add(trimmed);
    }
  }
  const own = order.campaignId?.trim();
  if (own) {
    ids.add(own);
  }
  return [...ids];
}

/**
 * 邮件写了订单号就必须是这张。没写订单号时，活动号必须是这张订单所属项目下的活动。
 * 项目号或活动号为空的信不算这张订单的往来。达人是否同一个由查询条件保证。
 */
export function mailBelongs(mail: MailDoc, order: OrderDoc): boolean {
  const folder = (mail.folder ?? "").toUpperCase();
  if (folder !== "INBOX" && folder !== "SPAM" && folder !== "SENT") {
    return false;
  }
  const orderOnMail = mail.projectFieldId?.trim();
  if (orderOnMail) {
    return orderOnMail === order.id;
  }
  const campaign = mail.campaignId?.trim();
  if (!campaign || !campaignIdsOf(order).includes(campaign)) {
    return false;
  }
  if (order.projectId && mail.projectId && mail.projectId !== order.projectId) {
    return false;
  }
  return true;
}

export function isAutoNote(content: string | undefined): boolean {
  const text = content?.trim() ?? "";
  return text.startsWith("发送跟进邮件") || text.startsWith("已发送下单邮件");
}

export function logChangesStatus(log: LogDoc): boolean {
  return log.changes.some((change) => change.fieldName === "selectedWorkflow.status");
}
