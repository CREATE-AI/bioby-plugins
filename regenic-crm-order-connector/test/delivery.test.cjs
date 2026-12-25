const assert = require("node:assert/strict");
const { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } = require("node:fs");
const { homedir, tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const { conversationId } = require("@regenic/domain");
const { BSON } = require("mongodb");
const { orderInExternalSubmit } = require("../dist/mongo-store");
const {
  deliveryDirectoryState,
  freshDirectoryMemory,
  listDirectoryPage,
  markDeliveryEndWritten,
  pageSelectedHeads,
  rememberDirectoryState,
  resetDeliveryDirectoryCache,
} = require("../dist/directory");
const {
  chooserLabel,
  connectionFromFormValues,
  crmDeliverySyncDriver,
  deliveryPollHint,
  installConfig,
  rememberDeliveryCursor,
  resetDeliveryCursorMemory,
  selectStoredCursor,
  setDeliveryCursorDir,
  goneAction,
  keepInDirectory,
  orderNeedsClose,
  ordersBlockingDirectory,
  ordersToRetain,
  orderBlocksDirectory,
  selectionOf,
  stillOpenOutsideStatus,
} = require("../dist/driver");
const { rememberFurtherHistory } = require("../dist/cursor-store");
const { advanceDelivery, emptyOrderCursor, parseOrderCursor } = require("../dist/sync");
const { formatReviewChange } = require("../dist/review-log");
const { deliveryCursorKey } = require("../dist/cursor-store");
const { settleEndedThread, setThreadFoldClient } = require("../dist/thread-fold");
const { isEndedStatus, statusCode, statusFilterValues } = require("../dist/status");
const { influencerMailScope, pinDatabaseUri } = require("../dist/mongo-store");
const { mailBelongs } = require("../dist/model");
const { decodeDocument, decodeStoredText } = require("../dist/stored-text");
const { compactTime } = require("../dist/time");
const { SOURCE, mongoPoolSize } = require("../dist/locators");
const { brandIdsOf, brandQueryIds, narrowProjectIds, orderMatchesScope, pageChoices, projectIdsOf, projectQueryIds } = require("../dist/brands");
const { allBrandOrderClause, orderScopeClause } = require("../dist/mongo-store");
const { clearPushArmed, forgetPushHost, isPushRunning, kickPush, markPushArmed, pushArmed, pushBatchAdvances, pushRequestAccepted, pushToken, readPushProgress, rememberPushHost, rememberPushedIds, resetPushState, runPushQueues, setPushStateDir, splitPushLanes, startDeliveryPush, stopPush, submitPushBatch } = require("../dist/push");
const { rememberInstallation } = require("../dist/installation-snapshot");
const { resumeArmedPush } = require("../dist/push-resume");

test("a half emoji is kept as the stored code", () => {
  const half = Buffer.from([0xed, 0xa0, 0xbe]);
  assert.equal(decodeStoredText(half).charCodeAt(0), 0xd83e);
  assert.equal(decodeStoredText(half).includes("\uFFFD"), false);
  assert.equal(decodeStoredText(Buffer.from([0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80])), "\u{1F600}");
  assert.equal(decodeStoredText(Buffer.from("前😀后", "utf8")), "前😀后");
  assert.equal(decodeStoredText(Buffer.from([0xff])).charCodeAt(0), 0xff);

  const document = BSON.serialize({
    note: "前中后",
    n: 7,
    when: new Date("2020-01-01T00:00:00.000Z"),
  });
  const mark = Buffer.from("中", "utf8");
  const at = document.indexOf(mark);
  document[at] = 0xed;
  document[at + 1] = 0xa0;
  document[at + 2] = 0xbe;
  const decoded = decodeDocument(document);
  const note = "前" + String.fromCharCode(0xd83e) + "后";
  assert.equal(decoded.note, note);
  assert.equal(decoded.n, 7);
  assert.equal(decoded.when.toISOString(), "2020-01-01T00:00:00.000Z");
  assert.equal(JSON.parse(JSON.stringify({ note })).note.charCodeAt(1), 0xd83e);
});

test("the connection is pinned to the configured database", () => {
  assert.equal(
    pinDatabaseUri("mongodb://localhost:27017/crm", "crm"),
    "mongodb://localhost:27017/crm",
  );
  assert.equal(
    pinDatabaseUri("mongodb://localhost:27017/crm", "prod"),
    "mongodb://localhost:27017/prod?authSource=crm",
  );
  assert.equal(
    pinDatabaseUri("mongodb://localhost:27017/crm?authSource=admin", "prod"),
    "mongodb://localhost:27017/prod?authSource=admin",
  );
  assert.equal(
    pinDatabaseUri("mongodb://localhost:27017", "prod"),
    "mongodb://localhost:27017/prod?authSource=admin",
  );
  assert.throws(() => pinDatabaseUri("mongodb://localhost:27017/crm", "a/b"), /没有配置数据库名/);
});

test("a typed database address is used before a saved one", () => {
  assert.deepEqual(connectionFromFormValues({
    mongo_uri: "mongodb://localhost:27017/crm",
    mongo_db: "prod",
  }), { uri: "mongodb://localhost:27017/crm", db: "prod" });
  assert.equal(connectionFromFormValues({ mongo_uri: "" }), undefined);
  assert.equal(connectionFromFormValues({ mongo_db: "prod" }), undefined);
});

test("brand ids keep one copy and paging can search", () => {
  assert.deepEqual(brandIdsOf({ brand_ids: " a, a, b " }), ["a", "b"]);
  assert.deepEqual(brandIdsOf({ brand_ids: ["*", "b1"] }), ["b1"]);
  assert.equal(brandQueryIds({ brand_ids: ["*"] }), undefined);
  assert.deepEqual(brandQueryIds({ all_brands: true, brand_ids: ["b1"] }), ["b1"]);
  assert.equal(brandQueryIds({ all_brands: false, brand_ids: ["*", "b1"] }), undefined);
  assert.equal(brandQueryIds({ all_brands: false, brand_ids: ["*"] }), undefined);
  assert.equal(brandQueryIds({ all_brands: true, brand_ids: [] }), undefined);
  assert.deepEqual(brandQueryIds({ brand_ids: [] }), []);
  assert.equal(orderMatchesScope({ brandId: "b1", projectId: "p1" }, undefined, [], []), "in");
  assert.equal(orderMatchesScope({ projectId: "p9" }, undefined, [], ["p1"]), "out");
  assert.equal(orderMatchesScope({ brandId: "b1", projectId: "p1" }, [], ["p1"], []), "out");
  assert.equal(orderMatchesScope({ brandId: "b1", projectId: "p9" }, ["b1"], ["p1"], []), "in");
  assert.equal(orderMatchesScope({ brandId: "b2", projectId: "p1" }, ["b1"], ["p1"], []), "in");
  assert.equal(orderMatchesScope({ brandId: "b2", projectId: "p9" }, ["b1"], ["p1"], []), "out");
  assert.equal(orderMatchesScope({ projectId: "p1" }, ["b1"], ["p1", "p2"], ["p2"]), "out");
  assert.equal(orderMatchesScope({ projectId: "p2" }, ["b1"], ["p1", "p2"], ["p2"]), "in");
  assert.deepEqual(projectIdsOf({ project_ids: ["*", "p1"] }), ["p1"]);
  assert.deepEqual(projectQueryIds({ project_ids: ["*"] }), []);
  assert.deepEqual(projectQueryIds({ all_projects: true, project_ids: ["p1"] }), ["p1"]);
  assert.deepEqual(projectQueryIds({ all_projects: false, project_ids: ["*", "p1"] }), []);
  assert.deepEqual(projectQueryIds({ all_projects: true, project_ids: [] }), []);
  assert.equal(allBrandOrderClause(undefined), undefined);
  assert.deepEqual(allBrandOrderClause(["p1"]), { projectId: { $in: ["p1"] } });
  const allBrands = pageChoices([
    { value: "*", label: { key: "option.brands.all" }, title: "全部品牌 all brands" },
    { value: "b1", label: { literal: "甲" } },
  ], "全部", undefined, 50);
  assert.deepEqual(allBrands.options.map((option) => option.value), ["*"]);
  const page = pageChoices([
    { value: "1", label: { literal: "阿尔法" } },
    { value: "2", label: { literal: "贝塔" } },
  ], "贝", undefined, 50);
  assert.deepEqual(page.options.map((option) => option.value), ["2"]);
  const echoed = pageChoices([
    { value: "1", label: { literal: "阿尔法" } },
    { value: "2", label: { literal: "贝塔" } },
    { value: "3", label: { literal: "伽马" } },
  ], undefined, undefined, 2, ["3"]);
  assert.deepEqual(echoed.options.map((option) => option.value), ["3", "1"]);
  assert.equal(echoed.next_cursor, "2");
  const pinnedAll = pageChoices([
    { value: "*", label: { literal: "全部项目" }, kind: "all" },
    { value: "p1", label: { literal: "vivi-261126测试" } },
    { value: "p2", label: { literal: "vivi-测试1211" } },
  ], undefined, undefined, 50, ["p1", "p2"]);
  assert.deepEqual(pinnedAll.options.map((option) => option.value), ["*", "p1", "p2"]);
  const searched = pageChoices([
    { value: "1", label: { literal: "阿尔法" } },
    { value: "2", label: { literal: "贝塔" } },
    { value: "3", label: { literal: "伽马" } },
  ], "贝", undefined, 50, ["3"]);
  assert.deepEqual(searched.options.map((option) => option.value), ["2"]);
});

test("the order chooser shows the delivery owner and can search by that name", () => {
  const rows = [
    { id: "1", nickname: "小明", projectName: "春季", deliveryOwner: "张三", bloggerLink: "https://example.com/a", status: "FOLLOWING", selectedTime: "2026-11-25T16:30:00.000Z" },
    { id: "2", nickname: "小红", projectName: "春季", deliveryOwner: "李四", status: "BARGAINING", selectedTime: "2026-11-20T09:00:00.000Z" },
    { id: "3", nickname: "小刚", projectName: "夏季" },
  ];
  assert.equal(chooserLabel(rows[0]), "小明 · 春季 · 交付：张三 · 跟进中 · 选中：2026-11-25 16:30 · example.com/a");
  assert.equal(chooserLabel(rows[1]), "小红 · 春季 · 交付：李四 · 砍价中 · 选中：2026-11-20 09:00");
  assert.equal(
    chooserLabel({ ...rows[0], awaitingCustomerFeedback: true }),
    "小明 · 春季 · 交付：张三 · 跟进中（待客户反馈） · 选中：2026-11-25 16:30 · example.com/a",
  );
  assert.equal(
    chooserLabel({ ...rows[1], status: "NEGOTIATING", awaitingCustomerFeedback: true }),
    "小红 · 春季 · 交付：李四 · 谈判中（待客户反馈） · 选中：2026-11-20 09:00",
  );
  assert.equal(
    chooserLabel({ ...rows[1], status: "TO_FOLLOW_UP", awaitingCustomerFeedback: true }),
    "小红 · 春季 · 交付：李四 · 待跟进 · 选中：2026-11-20 09:00",
  );
  assert.equal(chooserLabel(rows[2]), "小刚 · 夏季");
  const options = rows.map((row) => ({ value: row.id, label: { literal: chooserLabel(row) } }));
  assert.deepEqual(pageChoices(options, "李四", undefined, 50).options.map((option) => option.value), ["2"]);
  assert.deepEqual(pageChoices(options, "跟进中", undefined, 50).options.map((option) => option.value), ["1"]);
  assert.deepEqual(pageChoices(options, "2026-11-20", undefined, 50).options.map((option) => option.value), ["2"]);
  const crowded = chooserLabel({
    id: "4",
    nickname: "Sans | Software and AI",
    projectName: "Trista1124-合CS",
    deliveryOwner: "TristaLee",
    status: "VIDEO_DRAFT_REVISING",
    selectedTime: "2026-11-03T10:00:00.000Z",
    bloggerLink: "https://instagram.com/npmisans/very/long/profile/path",
  });
  assert.equal(crowded.includes("视频草稿修改中"), true);
  assert.equal(crowded.includes("选中：2026-11-03 10:00"), true);
  assert.equal(crowded.includes("instagram.com/npmisans/very/long/profile/path"), true);
});

test("push progress counts orders that already have a conversation", () => {
  const id = `push-progress-test-${process.pid}`;
  const dir = mkdtempSync(join(tmpdir(), "crm-push-"));
  setPushStateDir(dir);
  resetPushState();
  rememberPushedIds(SOURCE, ["a"]);
  const path = join(dir, `${id}.progress.json`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, JSON.stringify({
    discoveredIds: ["a", "b", "c"],
    steadyIds: ["a", "b", "gone"],
    running: true,
    messages: 12,
    updatedAt: "2026-11-12T00:00:00.000Z",
  }));
  try {
    const progress = readPushProgress(id, SOURCE);
    assert.equal(progress.discovered, 3);
    assert.equal(progress.steady, 1);
    assert.equal(progress.running, true);
    assert.equal(progress.messages, 12);
    assert.equal(crmDeliverySyncDriver.readPushProgress(id).steady, 1);
  } finally {
    resetPushState();
    setPushStateDir();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a quarantined page moves on and an unfinished page stays", () => {
  assert.equal(pushBatchAdvances({
    accepted: 1,
    duplicate: 0,
    quarantined: 1,
    retryable: 0,
    sent: 2,
  }), true);
  assert.equal(pushBatchAdvances({
    accepted: 2,
    duplicate: 0,
    quarantined: 0,
    retryable: 0,
    sent: 2,
  }), true);
  assert.equal(pushBatchAdvances({
    accepted: 2,
    duplicate: 0,
    quarantined: 0,
    retryable: 1,
    sent: 2,
  }), false);
  assert.equal(pushBatchAdvances({
    accepted: 1,
    duplicate: 0,
    quarantined: 0,
    retryable: 0,
    sent: 2,
  }), false);
});

test("a page is pushed through host.push", async () => {
  const installation = {
    id: `push-host-${process.pid}`,
    org_id: "org",
    connector_type: "crm-delivery-sync",
    status: "enabled",
    config: {},
    created_at: "2026-11-17T00:00:00.000Z",
  };
  const record = {
    schema_version: 1,
    source: "crm-delivery",
    external_id: "order:context",
    operation: "create",
    occurred_at: "2026-11-17T00:00:00.000Z",
    actor: { type: "assistant", id: "crm-delivery:assistant:订单" },
    content: [{ type: "text", text: "达人：甲" }],
  };
  const seen = [];
  rememberPushHost(installation.id, {
    push: async (_installation, batch) => {
      seen.push(batch);
      return {
        installation_id: installation.id,
        stream_key: batch.stream_key,
        batch_id: batch.batch_id,
        accepted_count: 1,
        duplicate_count: 0,
        quarantined_count: 0,
        retryable_count: 0,
        records: [],
      };
    },
  });
  try {
    assert.equal(await submitPushBatch(installation, "crm-delivery:order", [record]), true);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].stream_key, "crm-delivery:order");
    assert.equal(seen[0].events.length, 1);
    assert.equal(seen[0].events[0].external_id, "order:context");
    forgetPushHost(installation.id);
    assert.equal(await submitPushBatch(installation, "crm-delivery:order", [record]), false);
  } finally {
    resetPushState();
  }
});

test("new orders and rechecks share one concurrency limit", async () => {
  let current = 0;
  let peak = 0;
  let freshLeft = 3;
  let recheckLeft = 2;
  const run = async (id) => {
    if (id.startsWith("r")) {
      assert.equal(freshLeft, 0);
    }
    if (id === "g1") {
      assert.equal(recheckLeft, 0);
    }
    current += 1;
    peak = Math.max(peak, current);
    await new Promise((resolve) => setTimeout(resolve, 15));
    current -= 1;
    if (id.startsWith("n")) {
      freshLeft -= 1;
    }
    if (id.startsWith("r")) {
      recheckLeft -= 1;
    }
  };
  await runPushQueues({
    fresh: ["n1", "n2", "n3"],
    recheck: ["r1", "r2"],
    gone: ["g1"],
    concurrency: 2,
    signal: new AbortController().signal,
    run,
  });
  assert.equal(peak, 2);
  assert.equal(freshLeft, 0);
  assert.equal(recheckLeft, 0);
});

test("recheck yields when a new order appears between batches", async () => {
  const order = [];
  let polls = 0;
  await runPushQueues({
    fresh: ["n0"],
    recheck: ["r1", "r2", "r3"],
    gone: ["g1"],
    concurrency: 1,
    signal: new AbortController().signal,
    async takeFresh() {
      polls += 1;
      if (polls === 2) {
        return ["n1", "n2"];
      }
      return [];
    },
    async run(id) {
      order.push(id);
    },
  });
  assert.deepEqual(order, ["n0", "r1", "n1", "n2", "r2", "r3", "g1"]);
});

test("new orders and rechecks use separate lanes", () => {
  const lanes = splitPushLanes(
    [{ id: "new" }, { id: "old" }, { id: "another" }],
    new Set(["old"]),
  );
  assert.deepEqual(lanes.fresh.map((row) => row.id), ["new", "another"]);
  assert.deepEqual(lanes.recheck.map((row) => row.id), ["old"]);
});

test("sync stays on after the first click until uninstall", () => {
  const id = `push-armed-test-${process.pid}`;
  clearPushArmed(id);
  assert.equal(pushArmed(id), false);
  markPushArmed(id);
  assert.equal(pushArmed(id), true);
  clearPushArmed(id);
  assert.equal(pushArmed(id), false);
});

test("an enabled installation with a Mongo URI starts pushing without a prior sync click", () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-push-resume-"));
  setPushStateDir(dir);
  const id = `push-resume-${process.pid}`;
  const config = { mongo_uri: "mongodb://localhost:27017/crm", mongo_db: "crm", brand_ids: ["b1"] };
  const installation = {
    id,
    org_id: "local-owner",
    connector_type: "crm-delivery-sync",
    status: "enabled",
    config,
    created_at: "2026-11-13T00:00:00.000Z",
    updated_at: "v1",
  };
  rememberInstallation(installation);
  clearPushArmed(id);
  const calls = [];
  const starters = [{
    connectorType: "crm-delivery-sync",
    start(item) {
      calls.push(item.updated_at);
      startDeliveryPush({
        installation: item,
        intervalMs: 60_000,
        concurrency: 1,
        pageSize: 1,
        listHeads: async () => [],
        readOrder: async () => {
          throw new Error("unused");
        },
      });
    },
  }];
  try {
    resumeArmedPush(starters);
    assert.deepEqual(calls, ["v1"]);
    assert.equal(pushArmed(id), false);
    resumeArmedPush(starters);
    assert.deepEqual(calls, ["v1"]);
    rememberInstallation({ ...installation, updated_at: "v2" });
    resumeArmedPush(starters);
    assert.deepEqual(calls, ["v1", "v2"]);
    rememberInstallation({ ...installation, status: "disabled", updated_at: "v3" });
    resumeArmedPush(starters);
    assert.equal(isPushRunning(id), false);
    rememberInstallation({
      ...installation,
      status: "enabled",
      config: { ...config, mongo_uri: "" },
      updated_at: "v4",
    });
    resumeArmedPush(starters);
    assert.equal(isPushRunning(id), false);
    assert.deepEqual(calls, ["v1", "v2"]);
  } finally {
    stopPush(id);
    clearPushArmed(id);
    resetPushState();
    setPushStateDir();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("push webhook only accepts the token from this process", () => {
  resetPushState();
  const token = pushToken("install-1");
  assert.equal(pushRequestAccepted("install-1", { "x-crm-push-token": token }), true);
  assert.equal(pushRequestAccepted("install-1", { "x-crm-push-token": "nope" }), false);
  assert.equal(pushRequestAccepted("install-2", { "x-crm-push-token": token }), false);
  resetPushState();
});

test("mail without an order id joins only a campaign under the same project", () => {
  const row = order({
    id: "order-a",
    projectId: "p1",
    campaignId: "camp",
    influencerId: "inf",
    projectCampaignIds: ["camp", "sibling"],
  });
  assert.equal(mailBelongs({ id: "1", folder: "INBOX", campaignId: "sibling" }, row), true);
  assert.equal(mailBelongs({ id: "2", folder: "SENT", campaignId: "camp", projectId: "p1" }, row), true);
  assert.equal(mailBelongs({ id: "3", folder: "INBOX" }, row), false);
  assert.equal(mailBelongs({ id: "4", folder: "INBOX", projectId: "p1" }, row), false);
  assert.equal(mailBelongs({ id: "5", folder: "INBOX", campaignId: "other" }, row), false);
  assert.equal(mailBelongs({ id: "6", folder: "INBOX", campaignId: "sibling", projectId: "other" }, row), false);
  assert.equal(mailBelongs({ id: "7", folder: "INBOX", projectFieldId: "order-a" }, row), true);
  assert.equal(mailBelongs({ id: "8", folder: "SENT", projectFieldId: "other-order", campaignId: "camp" }, row), false);

  const json = JSON.stringify(influencerMailScope(row));
  assert.equal(json.includes("sibling"), true);
  assert.equal(json.includes("inf"), true);
  assert.equal(json.includes("order-a"), true);
  assert.equal(json.includes("p1"), true);

  const untagged = JSON.stringify(influencerMailScope(order({
    campaignId: "",
    projectId: "p1",
    influencerId: "inf",
    id: "order-a",
    projectCampaignIds: [],
  })));
  assert.equal(untagged.includes("campaignId"), false);
  assert.equal(untagged.includes("p1"), false);
  assert.equal(untagged.includes("order-a"), true);
});

test("compact time has no colon", () => {
  const compact = compactTime("2026-11-06T17:50:00.123Z");
  assert.equal(compact.includes(":"), false);
  assert.equal(compact, "20261106175000123");
});

test("step id stays on the delivery conversation", () => {
  const external = "order1:notice-20261106175000123-customer";
  assert.equal(conversationId(SOURCE, external), "crm-delivery:order1");
});

test("install rejects a bad Mongo URI and keeps the secret field for the host to move", async () => {
  assert.throws(() => installConfig({ mongo_uri: "http://localhost" }), /连接串/);
  const config = installConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    sync_concurrency: 2,
  });
  assert.equal(config.mongo_uri, "mongodb://localhost:27017/crm");
  assert.equal(config.mongo_db, "crm");
  assert.equal(config.sync_concurrency, 2);
  assert.equal(installConfig({ mongo_uri: "mongodb://localhost:27017/crm" }).sync_concurrency, 16);
  assert.equal(installConfig({ sync_concurrency: 16 }).sync_concurrency, 16);
  assert.equal(installConfig({ sync_concurrency: 200 }).sync_concurrency, 200);
  assert.equal(installConfig({ sync_concurrency: 500 }).sync_concurrency, 200);
  assert.equal(mongoPoolSize(16), 20);
  assert.equal(mongoPoolSize(200), 204);
  assert.equal(mongoPoolSize(500), 204);
  assert.equal(config.selection, "all");
  assert.deepEqual(config.brand_ids, []);
  assert.equal(selectionOf({}), "all");
  assert.equal(selectionOf({ selection: "after_external" }), "after_external");
  assert.equal(installConfig({ selection: "after_external" }).selection, "after_external");
  assert.equal(selectionOf({ selection: "status" }), "status");
  assert.throws(() => installConfig({ selection: "status" }), /至少选一个/);
  const byStatus = installConfig({
    selection: "status",
    status_codes: ["FOLLOWING", "跟进中", "已放弃", "DELETED", "NOPE"],
  });
  assert.deepEqual(byStatus.status_codes, ["FOLLOWING", "ABANDONED"]);
  assert.equal(byStatus.order_ids, undefined);
  assert.deepEqual(statusFilterValues(["FOLLOWING", "已放弃"]), ["FOLLOWING", "跟进中", "ABANDONED", "已放弃"]);
  assert.deepEqual(statusFilterValues([]), []);
  assert.ok(statusFilterValues(["COMPLETED"]).includes("已完结"));
  assert.ok(statusFilterValues(["COMPLETED"]).includes("已完成"));
  assert.ok(statusFilterValues(["SETTLED_COMPLETED"]).includes("已结清"));
  assert.ok(statusFilterValues(["SETTLED_COMPLETED"]).includes("已结清-完结"));
  const branded = installConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    brand_ids: ["b1", "b1", " b2 "],
    brand_names: "甲,乙",
  });
  assert.deepEqual(branded.brand_ids, ["b1", "b2"]);
  assert.deepEqual(branded.brand_names, ["甲", "乙"]);
  assert.deepEqual(branded.project_ids, []);
  const scoped = installConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    brand_ids: ["b1"],
    project_ids: ["p1", "p1", " p2 "],
    project_names: "春季,夏季",
  });
  assert.deepEqual(scoped.project_ids, ["p1", "p2"]);
  assert.deepEqual(scoped.project_names, ["春季", "夏季"]);
  const every = installConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    brand_ids: ["*", "b1"],
    brand_names: "全部品牌,甲",
    project_ids: ["*"],
    project_names: "全部项目",
  });
  assert.equal(every.all_brands, true);
  assert.deepEqual(every.brand_ids, ["*"]);
  assert.deepEqual(every.brand_names, ["全部品牌"]);
  assert.equal(every.all_projects, true);
  assert.deepEqual(every.project_ids, ["*"]);
  assert.deepEqual(every.project_names, ["全部项目"]);
  const switched = installConfig({
    all_brands: true,
    brand_ids: ["b1"],
    all_projects: true,
    project_ids: ["p1"],
  });
  assert.equal(switched.all_brands, undefined);
  assert.deepEqual(switched.brand_ids, ["b1"]);
  assert.equal(switched.all_projects, undefined);
  assert.deepEqual(switched.project_ids, ["p1"]);
  const pickedBesideAll = installConfig({
    all_brands: false,
    brand_ids: ["*", "b1"],
    all_projects: false,
    project_ids: ["*", "p1"],
  });
  assert.equal(pickedBesideAll.all_brands, true);
  assert.deepEqual(pickedBesideAll.brand_ids, ["*"]);
  assert.equal(pickedBesideAll.all_projects, true);
  assert.deepEqual(pickedBesideAll.project_ids, ["*"]);
  const legacyAll = installConfig({
    all_brands: false,
    brand_ids: ["*"],
  });
  assert.equal(legacyAll.all_brands, true);
  assert.deepEqual(legacyAll.brand_ids, ["*"]);
  const rememberedAll = installConfig({
    all_brands: true,
    brand_ids: [],
    all_projects: true,
    project_ids: [],
  });
  assert.equal(rememberedAll.all_brands, true);
  assert.deepEqual(rememberedAll.brand_ids, ["*"]);
  assert.equal(rememberedAll.all_projects, true);
  assert.deepEqual(rememberedAll.project_ids, ["*"]);
  assert.deepEqual(projectIdsOf({ project_ids: "p1, p1, p2" }), ["p1", "p2"]);
  assert.deepEqual(narrowProjectIds(["p1", "p2", "p3"], undefined), {
    restricted: false,
    ids: ["p1", "p2", "p3"],
  });
  assert.deepEqual(narrowProjectIds(["p1", "p2"], ["p2", "other"]), {
    restricted: true,
    ids: ["p2"],
  });
  assert.deepEqual(narrowProjectIds(["p1"], ["other"]), { restricted: true, ids: [] });
  assert.deepEqual(orderScopeClause(["b1"], ["p1", "p2"], []), {
    $or: [{ brandId: { $in: ["b1"] } }, { projectId: { $in: ["p1", "p2"] } }],
  });
  assert.deepEqual(orderScopeClause(["b1"], ["p1", "p2"], ["p2", "other"]), {
    projectId: { $in: ["p2"] },
  });
  assert.deepEqual(orderScopeClause(["b1"], ["p1"], ["other"]), { _id: { $in: [] } });
  assert.throws(() => installConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    selection: "pick",
  }), /至少选一张/);
  const picked = installConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    selection: "pick",
    order_ids: "a,b",
    order_names: "甲,乙",
  });
  assert.deepEqual(picked.order_ids, ["a", "b"]);
  const recent = installConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    selection: "recent",
    recent_limit: "10",
  });
  assert.equal(recent.selection, "recent");
  assert.equal(recent.recent_limit, 10);
  const kept = installConfig({ mongo_db: "crm", selection: "all" });
  assert.equal(kept.mongo_uri, undefined);
  assert.equal(kept.mongo_db, "crm");
  const catalog = crmDeliverySyncDriver.installCatalog();
  assert.equal(catalog.form_version, 2);
  assert.equal(catalog.fields.some((field) => field.key === "all_brands" || field.key === "all_projects"), false);
  assert.deepEqual(catalog.fields.map((field) => field.group), [
    "group.connection",
    "group.connection",
    "group.scope",
    "group.scope",
    "group.scope",
    "group.scope",
    "group.scope",
    "group.scope",
    "group.advanced",
    "group.advanced",
  ]);
  const brands = catalog.fields.find((field) => field.key === "brand_ids");
  assert.deepEqual(brands.options_depends_on, ["mongo_uri", "mongo_db", "brand_ids"]);
  assert.equal(brands.visible_when, undefined);
  const projects = catalog.fields.find((field) => field.key === "project_ids");
  assert.equal(projects.widget, "multi_select");
  assert.deepEqual(projects.options_depends_on, ["mongo_uri", "mongo_db", "brand_ids", "project_ids"]);
  assert.equal(projects.visible_when, undefined);
  assert.equal(projects.required, false);
  const selection = catalog.fields.find((field) => field.key === "selection");
  assert.ok(selection.options.some((option) => option.value === "status"));
  const statuses = catalog.fields.find((field) => field.key === "status_codes");
  assert.equal(statuses.widget, "multi_select");
  assert.equal(statuses.required, true);
  assert.deepEqual(statuses.visible_when, { field: "selection", value: "status" });
  assert.equal(statuses.options.some((option) => option.value === "FOLLOWING"), true);
  assert.equal(statuses.options.some((option) => option.value === "DELETED"), false);
  const orders = catalog.fields.find((field) => field.key === "order_ids");
  assert.deepEqual(orders.options_depends_on, ["mongo_uri", "mongo_db", "brand_ids", "project_ids"]);
  assert.equal(catalog.fields.find((field) => field.key === "mongo_uri").widget, "text");
  assert.equal(catalog.fields.find((field) => field.key === "mongo_uri").secret, undefined);
  assert.equal(catalog.fields.every((field) => field.type), true);
  const options = await crmDeliverySyncDriver.listCatalogFieldOptions({ env: {} });
  assert.deepEqual(options, { order_ids: [] });
});

test("selected orders page in the saved order", () => {
  const heads = ["a", "b", "c"].map((id) => ({ id }));
  assert.deepEqual(pageSelectedHeads(heads, null, 2).map((row) => row.id), ["a", "b"]);
  assert.deepEqual(pageSelectedHeads(heads, "b", 2).map((row) => row.id), ["c"]);
  assert.deepEqual(pageSelectedHeads(heads, "c", 2), []);
  assert.deepEqual(pageSelectedHeads(heads, "missing", 2).map((row) => row.id), ["a", "b"]);
});

test("a stale picked-list cursor restarts instead of finishing empty", async () => {
  const heads = ["a", "b", "c"].map((id) => ({ id, nickname: id, projectName: "春季" }));
  const memory = freshDirectoryMemory(0);
  const stale = JSON.stringify({
    v: 2,
    afterId: "missing",
    seen: [],
    emitted: [],
    scanDone: false,
  });
  const page = await listDirectoryPage({
    cursor: stale,
    concurrency: 2,
    now: 0,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async (afterId, limit) => pageSelectedHeads(heads, afterId, limit),
  });
  assert.equal(page.complete, false);
  assert.deepEqual(page.members.map((member) => member.thread_id), ["crm-delivery:a", "crm-delivery:b"]);
  const cursor = JSON.parse(page.next_cursor);
  assert.equal(cursor.scanDone, false);
  assert.deepEqual(cursor.seen, ["a", "b"]);
});

test("delivery threads do not match the AI review source", () => {
  const installation = {
    id: "inst",
    org_id: "org",
    connector_type: "crm-delivery-sync",
    status: "enabled",
    config: {},
    created_at: "2026-11-06T00:00:00.000Z",
    updated_at: "2026-11-06T00:00:00.000Z",
  };
  assert.equal(
    crmDeliverySyncDriver.matchesThread(installation, { source: "crm", target: "order:1" }),
    false,
  );
  assert.equal(
    crmDeliverySyncDriver.matchesThread(installation, { source: SOURCE, target: "1" }),
    true,
  );
  assert.equal(crmDeliverySyncDriver.resolveStreams().constructor.name, "Promise");
  const fields = crmDeliverySyncDriver.subjectCatalog().conversation_fields;
  assert.deepEqual(
    fields.map((field) => field.key),
    ["delivery_status", "collection_status", "creator_name", "selected_on", "human_review", "regenic_paused", "delivery_human_review_cleared_at", "awaiting_customer_feedback"],
  );
});

test("directory waits until the id scan finishes and the end step is written", async () => {
  const memory = freshDirectoryMemory(0);
  const open = [
    { id: "a", nickname: "小明", projectName: "春季" },
    { id: "b", nickname: "小红", projectName: "夏季" },
  ];
  const first = await listDirectoryPage({
    cursor: null,
    concurrency: 1,
    now: 0,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async (afterId, limit) => open.filter((row) => !afterId || row.id > afterId).slice(0, limit),
  });
  assert.equal(first.complete, false);
  assert.equal(first.members.length, 1);
  assert.equal(first.members[0].stream_key, "crm-delivery:a");
  assert.equal(first.members[0].label, "交付订单-小明 · 春季");

  const second = await listDirectoryPage({
    cursor: first.next_cursor,
    concurrency: 1,
    now: 0,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async (afterId, limit) => open.filter((row) => !afterId || row.id > afterId).slice(0, limit),
  });
  assert.equal(second.complete, false);
  assert.equal(second.members[0].stream_key, "crm-delivery:b");

  memory.previousIds = ["a", "b", "gone"];
  const waiting = await listDirectoryPage({
    cursor: second.next_cursor,
    concurrency: 1,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [],
  });
  assert.equal(waiting.complete, false);
  assert.equal(waiting.members.some((member) => member.stream_key.includes("gone")), false);

  memory.endWritten.add("gone");
  const done = await listDirectoryPage({
    cursor: waiting.next_cursor,
    concurrency: 1,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [],
  });
  assert.equal(done.complete, true);
  assert.deepEqual(memory.previousIds, ["a", "b"]);
});

test("a status change does not hold the directory open", async () => {
  const memory = freshDirectoryMemory(0);
  memory.previousIds = ["stay", "left"];
  const cursor = JSON.stringify({
    v: 2,
    afterId: null,
    seen: [],
    emitted: [],
    scanDone: false,
  });
  const page = await listDirectoryPage({
    cursor,
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    needsEnd: async () => [],
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }, { id: "next", nickname: "小红" }],
  });
  assert.equal(page.complete, true);
  assert.deepEqual(memory.previousIds, ["stay", "next"]);
  assert.equal(memory.endWritten.has("left"), false);
});

test("a deleted order holds the directory until the end step is written", async () => {
  const memory = freshDirectoryMemory(0);
  memory.previousIds = ["stay", "deleted"];
  const cursor = JSON.stringify({
    v: 2,
    afterId: null,
    seen: [],
    emitted: [],
    scanDone: false,
  });
  const waiting = await listDirectoryPage({
    cursor,
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    needsEnd: async (missing) => missing.filter((id) => id === "deleted"),
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
  });
  assert.equal(waiting.complete, false);
  memory.endWritten.add("deleted");
  const done = await listDirectoryPage({
    cursor: waiting.next_cursor,
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    needsEnd: async (missing) => missing.filter((id) => id === "deleted"),
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
  });
  assert.equal(done.complete, true);
  assert.deepEqual(memory.previousIds, ["stay"]);
});

test("a paused order stays in the directory and a finished end can leave", async () => {
  const memory = freshDirectoryMemory(0);
  memory.previousIds = ["stay", "paused", "ended"];
  memory.endWritten.add("stay");
  const cursor = JSON.stringify({
    v: 2,
    afterId: null,
    seen: [],
    emitted: [],
    scanDone: false,
  });
  const held = await listDirectoryPage({
    cursor,
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
    retain: async (missing) => missing.filter((id) => id === "paused" || id === "ended"),
  });
  assert.equal(held.complete, true);
  assert.equal(memory.endWritten.has("stay"), false);
  assert.deepEqual(memory.previousIds, ["stay", "paused", "ended"]);
  const released = await listDirectoryPage({
    cursor: JSON.stringify({
      v: 2,
      afterId: null,
      seen: [],
      emitted: [],
      scanDone: false,
    }),
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
    retain: async (missing) => missing.filter((id) => id === "paused"),
    needsEnd: async () => [],
  });
  assert.equal(released.complete, true);
  assert.deepEqual(memory.previousIds, ["stay", "paused"]);
});

test("an imported open order stays, and a missing order waits for its end", async () => {
  const open = { status: "FOLLOWING", inDeliveryView: true, isDeleted: false };
  const store = {
    async listOrderLeaves(ids) {
      return ids.map((id) => ({
        id,
        scope: "in",
        order: id === "old" ? open : null,
      }));
    },
  };
  assert.deepEqual(await ordersToRetain(store, ["old", "gone"]), ["old"]);
  assert.deepEqual(await ordersBlockingDirectory(store, ["old", "gone"]), ["gone"]);
  const memory = freshDirectoryMemory(0);
  memory.previousIds = ["stay", "old", "gone"];
  const input = {
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
    retain: (missing) => ordersToRetain(store, missing),
    needsEnd: (missing) => ordersBlockingDirectory(store, missing),
  };
  const held = await listDirectoryPage({
    ...input,
    cursor: JSON.stringify({ v: 2, afterId: null, seen: [], emitted: [], scanDone: false }),
  });
  assert.equal(held.complete, false);
  memory.endWritten.add("gone");
  const released = await listDirectoryPage({
    ...input,
    cursor: JSON.stringify({ v: 2, afterId: null, seen: [], emitted: [], scanDone: false }),
  });
  assert.equal(released.complete, true);
  assert.deepEqual(memory.previousIds, ["stay", "old"]);
});

test("an open order leaving the recent list does not hold the directory", async () => {
  const open = { status: "FOLLOWING", inDeliveryView: true, isDeleted: false };
  const ended = { status: "ABANDONED", inDeliveryView: true, isDeleted: false };
  const store = {
    async listOrderLeaves(ids) {
      return ids.map((id) => ({
        id,
        scope: "in",
        order: id === "ended" ? ended : id === "missing" ? null : open,
      }));
    },
  };
  assert.deepEqual(await ordersBlockingDirectory(store, ["open", "ended", "missing"]), ["ended", "missing"]);
  const memory = freshDirectoryMemory(0);
  memory.previousIds = ["stay", "open"];
  const released = await listDirectoryPage({
    cursor: JSON.stringify({ v: 2, afterId: null, seen: [], emitted: [], scanDone: false }),
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
    needsEnd: (missing) => ordersBlockingDirectory(store, missing),
  });
  assert.equal(released.complete, true);
  assert.deepEqual(memory.previousIds, ["stay"]);
  memory.previousIds = ["stay", "ended"];
  const held = await listDirectoryPage({
    cursor: JSON.stringify({ v: 2, afterId: null, seen: [], emitted: [], scanDone: false }),
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
    needsEnd: (missing) => ordersBlockingDirectory(store, missing),
  });
  assert.equal(held.complete, false);
});

test("an order still reviewing in the submit view does not hold the after-external directory", async () => {
  assert.equal(orderInExternalSubmit({
    viewFlags: { inSubmitView: true },
    submitWorkflow: { status: "REVIEWING" },
  }), true);
  assert.equal(orderInExternalSubmit({
    viewFlags: { inSubmitView: true },
    submitWorkflow: { status: "APPROVED" },
  }), false);
  const reviewing = { status: "FOLLOWING", inDeliveryView: false, inExternalSubmit: true, isDeleted: false };
  const endedSubmit = { status: "ABANDONED", inDeliveryView: false, inExternalSubmit: true, isDeleted: false };
  const leftBoth = { status: "FOLLOWING", inDeliveryView: false, inExternalSubmit: false, isDeleted: false };
  const store = {
    async listOrderLeaves(ids) {
      const orders = { reviewing, ended: endedSubmit, left: leftBoth };
      return ids.map((id) => ({ id, scope: "in", order: orders[id] ?? null }));
    },
  };
  assert.equal(orderBlocksDirectory(reviewing, true), false);
  assert.equal(orderBlocksDirectory(endedSubmit, true), true);
  assert.equal(orderBlocksDirectory(leftBoth, true), true);
  assert.equal(orderBlocksDirectory(reviewing, false), true);
  assert.deepEqual(
    await ordersBlockingDirectory(store, ["reviewing", "ended", "left", "missing"], true),
    ["ended", "left", "missing"],
  );
  const memory = freshDirectoryMemory(0);
  memory.previousIds = ["stay", "reviewing"];
  const released = await listDirectoryPage({
    cursor: JSON.stringify({ v: 2, afterId: null, seen: [], emitted: [], scanDone: false }),
    concurrency: 10,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
    needsEnd: (missing) => ordersBlockingDirectory(store, missing, true),
  });
  assert.equal(released.complete, true);
  assert.deepEqual(memory.previousIds, ["stay"]);
  const waiting = freshDirectoryMemory(0);
  waiting.previousIds = ["stay", "left"];
  const held = await listDirectoryPage({
    cursor: JSON.stringify({ v: 2, afterId: null, seen: [], emitted: [], scanDone: false }),
    concurrency: 10,
    now: 5_000,
    memory: waiting,
    restartWaitMs: 1_000,
    listOpenIds: async () => [{ id: "stay", nickname: "小明" }],
    needsEnd: (missing) => ordersBlockingDirectory(store, missing, true),
  });
  assert.equal(held.complete, false);
});

test("a retained order keeps its thread title on the next page", async () => {
  const memory = freshDirectoryMemory(0);
  memory.previousIds = ["stay", "paused", "later"];
  const heads = [{ id: "stay", nickname: "小明", projectName: "春季" }];
  const names = {
    paused: "交付订单-小红 · 夏季",
    later: "交付订单-小刚 · 秋季",
  };
  let labeled = 0;
  const first = await listDirectoryPage({
    cursor: null,
    concurrency: 1,
    now: 0,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async (afterId, limit) => pageSelectedHeads(heads, afterId, limit),
  });
  assert.equal(first.members[0].label, "交付订单-小明 · 春季");
  const second = await listDirectoryPage({
    cursor: first.next_cursor,
    concurrency: 1,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async (afterId, limit) => pageSelectedHeads(heads, afterId, limit),
    retain: async (missing) => missing.filter((id) => id === "paused" || id === "later"),
    labelIds: async (ids) => {
      labeled += 1;
      return Object.fromEntries(ids.map((id) => [id, names[id]]));
    },
  });
  assert.equal(labeled, 1);
  assert.equal(second.members[0].label, names.paused);
  const third = await listDirectoryPage({
    cursor: second.next_cursor,
    concurrency: 1,
    now: 5_000,
    memory,
    restartWaitMs: 1_000,
    listOpenIds: async () => [],
  });
  assert.equal(labeled, 1);
  assert.equal(third.members[0].label, names.later);
  assert.equal(third.complete, true);
  assert.deepEqual(memory.previousIds, ["stay", "paused", "later"]);
});

test("each installation remembers its own directory after a restart", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-directory-"));
  setPushStateDir(dir);
  resetDeliveryDirectoryCache();
  try {
    writeFileSync(join(dir, "inst-a.json"), JSON.stringify(["stay", "paused"]));
    writeFileSync(join(dir, "inst-b.json"), JSON.stringify(["other"]));
    const seeded = deliveryDirectoryState("inst-a", 0);
    assert.deepEqual(seeded.previousIds, ["stay", "paused"]);
    const other = deliveryDirectoryState("inst-b", 0);
    assert.deepEqual(other.previousIds, ["other"]);
    const restarted = await listDirectoryPage({
      cursor: JSON.stringify({ v: 2, afterId: null, seen: [], emitted: [], scanDone: false }),
      concurrency: 10,
      now: 5_000,
      memory: seeded,
      restartWaitMs: 1_000,
      listOpenIds: async () => [{ id: "stay", nickname: "小明", projectName: "春季" }],
      retain: async (missing) => missing.filter((id) => id === "paused"),
      labelIds: async () => ({ paused: "交付订单-小红 · 夏季" }),
      needsEnd: async () => [],
    });
    assert.equal(restarted.complete, true);
    assert.equal(restarted.members.find((member) => member.thread_id === "crm-delivery:paused").label, "交付订单-小红 · 夏季");
    assert.deepEqual(seeded.previousIds, ["stay", "paused"]);
    assert.deepEqual(other.previousIds, ["other"]);
    rememberDirectoryState("inst-a");
    markDeliveryEndWritten("inst-b", "ended");
    writeFileSync(join(dir, "inst-a.json"), JSON.stringify(["replaced"]));
    resetDeliveryDirectoryCache();
    const restored = deliveryDirectoryState("inst-a", 0);
    const otherRestored = deliveryDirectoryState("inst-b", 0);
    assert.deepEqual(restored.previousIds, ["stay", "paused"]);
    assert.equal(restored.endWritten.has("ended"), false);
    assert.deepEqual(otherRestored.previousIds, ["other"]);
    assert.equal(otherRestored.endWritten.has("ended"), true);
  } finally {
    resetDeliveryDirectoryCache();
    setPushStateDir();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an externally submitted order stays open only for that scope", async () => {
  const submitted = order({
    inDeliveryView: false,
    inExternalSubmit: true,
    status: "REVIEWING",
  });
  const kept = await advanceDelivery({
    orderId: "a",
    order: submitted,
    project: null,
    store: emptyStore(),
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
    keepExternalSubmit: true,
  });
  assert.equal(kept.wroteEnd, false);
  assert.equal(kept.records.some((record) => String(record.external_id).includes(":end-")), false);

  const closed = await advanceDelivery({
    orderId: "a",
    order: submitted,
    project: null,
    store: emptyStore(),
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  assert.equal(closed.wroteEnd, true);
  assert.match(closed.records[0].external_id, /^a:end-NOT_IN_DELIVERY_VIEW-/);

  const leftSubmit = await advanceDelivery({
    orderId: "a",
    order: order({ inDeliveryView: false, inExternalSubmit: false }),
    project: null,
    store: emptyStore(),
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
    keepExternalSubmit: true,
  });
  assert.equal(leftSubmit.wroteEnd, true);
});

test("a missing order writes one end step even when it is read again", async () => {
  const first = await advanceDelivery({
    orderId: "a",
    order: null,
    project: null,
    store: emptyStore(),
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  assert.equal(first.wroteEnd, true);
  const end = first.records.find((record) => String(record.external_id).includes(":end-"));
  assert.equal(end.external_id, "a:end-missing");
  assert.match(recordText(end), /不在库里/);
  const second = await advanceDelivery({
    orderId: "a",
    order: null,
    project: null,
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(second.records.some((record) => String(record.external_id).includes(":end-")), false);
  assert.equal(second.records.some((record) => record.operation === "create"), false);
});

test("an order that left the delivery view writes one end step and can be marked finished", async () => {
  const store = emptyStore();
  const advanced = await advanceDelivery({
    orderId: "a",
    order: order({ status: "CANCELLED", inDeliveryView: false }),
    project: null,
    store,
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  assert.equal(advanced.wroteEnd, true);
  assert.equal(advanced.records.length, 2);
  assert.match(advanced.records[0].external_id, /^a:end-NOT_IN_DELIVERY_VIEW-/);
  assert.match(recordText(advanced.records[0]), /已经不在交付视图/);
  assert.equal(advanced.records[0].external_id.includes(":"), true);
  assert.equal(advanced.records[0].external_id.split(":").length, 2);
  assert.equal(advanced.records[1].external_id, "a:current-status");
  assert.equal(recordText(advanced.records[1]), "当前状态: 已取消");
  assert.equal(advanced.records[1].occurred_at > advanced.records[0].occurred_at, true);
});

test("an ended order still in the delivery view is marked done and then stays quiet", async () => {
  for (const status of [
    "COMPLETED",
    "SETTLED_COMPLETED",
    "ABANDONED",
    "CANCELLED",
    "CUSTOMER_CANCELLED",
    "ABNORMAL_HANDLING",
    "PROJECT_DELAYED_OR_PAUSED",
    "已完成",
    "已结清-完结",
  ]) {
    assert.equal(isEndedStatus(status), true, status);
  }
  assert.equal(isEndedStatus("FOLLOWING"), false);
  assert.equal(isEndedStatus("CUSTOMER_HOLD"), false);

  const advanced = await advanceUntilSettled(order({ status: "ABANDONED", inDeliveryView: true }));
  assert.equal(advanced.records.some((record) => String(record.external_id).endsWith(":end-done")), false);
  assert.equal(advanced.cursor.ended, true);
  assert.equal(advanced.wroteEnd, true);
  assert.equal(advanced.hasMore, false);

  const quiet = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store: emptyStore(),
    cursor: advanced.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(quiet.records.length, 0);
  assert.equal(quiet.wroteEnd, true);
  assert.equal(quiet.hasMore, false);
  assert.equal(quiet.cursor.ended, true);

  const reopened = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", inDeliveryView: true }),
    project: null,
    store: emptyStore(),
    cursor: quiet.cursor,
    pageSize: 20,
    now: "2026-11-06T12:00:00.000Z",
  });
  assert.equal(reopened.cursor.ended, false);
  assert.equal(reopened.records.some((record) => String(record.external_id).endsWith(":end-done")), false);
});

test("an ended order still writes later influencer replies and sent mail", async () => {
  const ended = await advanceUntilSettled(order({ status: "ABANDONED", inDeliveryView: true }));
  assert.equal(ended.cursor.ended, true);
  const reply = {
    id: "m-reply",
    folder: "INBOX",
    subject: "档期",
    content: "这周可以拍",
    sentDate: "2026-11-06T12:00:00.000Z",
    updatedTime: "2026-11-06T12:00:00.000Z",
    campaignId: "camp",
    projectFieldId: "a",
  };
  const sent = {
    id: "m-sent",
    folder: "SENT",
    subject: "回复档期",
    content: "收到",
    sentDate: "2026-11-06T12:10:00.000Z",
    updatedTime: "2026-11-06T12:10:00.000Z",
    campaignId: "camp",
    projectFieldId: "a",
    messageId: "m-sent@x.com",
  };
  const later = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store: emptyStore({ mails: [reply, sent] }),
    cursor: ended.cursor,
    pageSize: 20,
    now: "2026-11-06T12:20:00.000Z",
  });
  const replyRecord = later.records.find((record) => record.external_id === "a:mail-m-reply");
  const sentRecord = later.records.find((record) => record.external_id === "a:mail-m-sent");
  assert.equal(replyRecord?.operation, "create");
  assert.equal(recordSpeaker(replyRecord), "小明");
  assert.match(recordText(replyRecord), /这周可以拍/);
  assert.equal(sentRecord?.operation, "create");
  assert.match(recordText(sentRecord), /收到/);
  assert.equal(later.cursor.ended, true);
  assert.equal(later.wroteEnd, true);
  assert.equal(later.records.some((record) => String(record.external_id).includes(":note-")), false);

  const again = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store: emptyStore({ mails: [reply, sent] }),
    cursor: later.cursor,
    pageSize: 20,
    now: "2026-11-06T12:30:00.000Z",
  });
  assert.equal(again.records.length, 0);
  assert.equal(again.cursor.ended, true);

  const left = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: false }),
    project: null,
    store: emptyStore({
      mails: [{
        ...reply,
        id: "m-after-leave",
        sentDate: "2026-11-06T13:00:00.000Z",
        updatedTime: "2026-11-06T13:00:00.000Z",
      }],
    }),
    cursor: again.cursor,
    pageSize: 20,
    now: "2026-11-06T13:10:00.000Z",
  });
  assert.equal(left.records.some((record) => record.external_id === "a:mail-m-after-leave"), false);
});

test("an ended order still writes mail that arrived before a later collection", async () => {
  const ended = await advanceUntilSettled(order({ status: "ABANDONED", inDeliveryView: true }));
  assert.equal(ended.cursor.ended, true);
  const reply = {
    id: "m-before-collect",
    folder: "INBOX",
    subject: "档期",
    content: "下周可以拍",
    sentDate: "2026-11-07T12:00:00.000Z",
    updatedTime: "2026-11-07T12:00:00.000Z",
    campaignId: "camp",
    projectFieldId: "a",
  };
  const synced = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "ABANDONED",
      inDeliveryView: true,
      collections: [{
        customerRecordId: "cust-after-end",
        date: "2026-11-08T00:00:00.000Z",
        amount: 3000,
        status: "COLLECTED",
      }],
    }),
    project: null,
    store: emptyStore({ mails: [reply] }),
    cursor: ended.cursor,
    pageSize: 20,
    now: "2026-11-08T10:00:00.000Z",
  });
  const replyRecord = synced.records.find((record) => record.external_id === "a:mail-m-before-collect");
  assert.equal(replyRecord?.operation, "create");
  assert.match(recordText(replyRecord), /下周可以拍/);
  assert.equal(synced.records.some((record) => String(record.external_id).includes(":collect-")), true);
  assert.equal(synced.cursor.ended, true);

  const again = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "ABANDONED",
      inDeliveryView: true,
      collections: [{
        customerRecordId: "cust-after-end",
        date: "2026-11-08T00:00:00.000Z",
        amount: 3000,
        status: "COLLECTED",
      }],
    }),
    project: null,
    store: emptyStore({ mails: [reply] }),
    cursor: synced.cursor,
    pageSize: 20,
    now: "2026-11-08T11:00:00.000Z",
  });
  assert.equal(again.records.some((record) => record.external_id === "a:mail-m-before-collect"), false);
});

test("an ended abnormal order still writes mail that arrived before awaiting-feedback", async () => {
  const ended = await advanceUntilSettled(order({ status: "ABNORMAL_HANDLING", inDeliveryView: true }));
  assert.equal(ended.cursor.ended, true);
  const reply = {
    id: "m-before-awaiting",
    folder: "INBOX",
    subject: "修改",
    content: "脚本已改",
    sentDate: "2026-11-06T11:30:00.000Z",
    updatedTime: "2026-11-06T11:30:00.000Z",
    campaignId: "camp",
    projectFieldId: "a",
  };
  const marked = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "ABNORMAL_HANDLING",
      inDeliveryView: true,
      awaitingCustomerFeedback: true,
      awaitingCustomerFeedbackAt: "2026-11-06T12:00:00.000Z",
      awaitingCustomerFeedbackBy: "张三",
      updatedTime: "2026-11-06T12:00:00.000Z",
    }),
    project: null,
    store: emptyStore({ mails: [reply] }),
    cursor: ended.cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  const replyRecord = marked.records.find((record) => record.external_id === "a:mail-m-before-awaiting");
  assert.equal(replyRecord?.operation, "create");
  assert.match(recordText(replyRecord), /脚本已改/);
  assert.equal(marked.records.filter((record) => String(record.external_id).includes(":awaiting-on-")).length, 1);
  assert.equal(marked.cursor.ended, true);
});

test("removing an old end sentence does not skip mail that arrived before the order update", async () => {
  const ended = await advanceUntilSettled(order({ status: "ABANDONED", inDeliveryView: true }));
  const cursor = parseOrderCursor(JSON.stringify({
    ...ended.cursor,
    fp: { ...ended.cursor.fp, "end-done": "old" },
  }));
  const reply = {
    id: "m-before-end-drop",
    folder: "INBOX",
    subject: "补充",
    content: "素材已发",
    sentDate: "2026-11-06T11:00:00.000Z",
    updatedTime: "2026-11-06T11:00:00.000Z",
    campaignId: "camp",
    projectFieldId: "a",
  };
  const first = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "ABANDONED",
      inDeliveryView: true,
      updatedTime: "2026-11-06T12:00:00.000Z",
    }),
    project: null,
    store: emptyStore({ mails: [reply] }),
    cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  const replyRecord = first.records.find((record) => record.external_id === "a:mail-m-before-end-drop");
  assert.equal(replyRecord?.operation, "create");
  assert.match(recordText(replyRecord), /素材已发/);
  assert.equal(first.records.find((record) => record.external_id === "a:end-done")?.operation, "tombstone");
  assert.equal(first.cursor.fp["end-done"], undefined);
});

test("an ended order drops auto follow notes when the first real mail arrives", async () => {
  const ended = await advanceUntilSettled(order({
    status: "ABANDONED",
    inDeliveryView: true,
    follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "系统", followContent: "发送跟进邮件：你好" }],
  }));
  assert.equal(ended.cursor.ended, true);
  assert.equal(Object.keys(ended.cursor.fp).some((suffix) => suffix.startsWith("note-auto-")), true);
  const later = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "ABANDONED",
      inDeliveryView: true,
      follows: [
        { followTime: "2026-11-06T08:00:00.000Z", followerName: "系统", followContent: "发送跟进邮件：你好" },
        { followTime: "2026-11-06T12:10:00.000Z", followerName: "运营", followContent: "结束后又记了一条" },
      ],
    }),
    project: null,
    store: emptyStore({
      mails: [{
        id: "m-first-after-end",
        folder: "SENT",
        subject: "你好",
        content: "正文",
        sentDate: "2026-11-06T12:00:00.000Z",
        campaignId: "camp",
        projectFieldId: "a",
      }],
    }),
    cursor: ended.cursor,
    pageSize: 20,
    now: "2026-11-06T12:30:00.000Z",
  });
  assert.equal(later.records.some((record) => record.external_id === "a:mail-m-first-after-end"), true);
  assert.equal(later.records.some((record) => record.operation === "tombstone" && record.external_id.includes(":note-auto-")), true);
  assert.equal(later.records.some((record) => String(record.external_id).includes(":note-") && !String(record.external_id).includes(":note-auto-")), false);
  assert.equal(later.cursor.ended, true);
});

test("an already ended order rereads mail that the old watermark skipped", async () => {
  const ended = await advanceUntilSettled(order({ status: "ABANDONED", inDeliveryView: true }));
  const cursor = parseOrderCursor(JSON.stringify({
    ...ended.cursor,
    endedMailCatchup: false,
    watermark: "2026-11-08T00:00:00.000Z",
  }));
  const reply = {
    id: "m-behind-watermark",
    folder: "INBOX",
    subject: "档期",
    content: "结束之后回的",
    sentDate: "2026-11-07T12:00:00.000Z",
    updatedTime: "2026-11-07T12:00:00.000Z",
    campaignId: "camp",
    projectFieldId: "a",
  };
  const caught = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store: emptyStore({ mails: [reply] }),
    cursor,
    pageSize: 20,
    now: "2026-11-08T10:00:00.000Z",
  });
  const replyRecord = caught.records.find((record) => record.external_id === "a:mail-m-behind-watermark");
  assert.equal(replyRecord?.operation, "create");
  assert.match(recordText(replyRecord), /结束之后回的/);
  assert.equal(caught.cursor.endedMailCatchup, true);
  assert.equal(caught.cursor.ended, true);

  const again = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store: emptyStore({ mails: [reply] }),
    cursor: caught.cursor,
    pageSize: 20,
    now: "2026-11-08T11:00:00.000Z",
  });
  assert.equal(again.records.some((record) => record.external_id === "a:mail-m-behind-watermark"), false);
});

test("an ended order finishes later mail pages before a newer collection moves the watermark", async () => {
  const ended = await advanceUntilSettled(order({ status: "ABANDONED", inDeliveryView: true }));
  assert.equal(ended.cursor.endedMailCatchup, true);
  const mail = (id, sentDate) => ({
    id,
    folder: "INBOX",
    subject: id,
    content: id,
    sentDate,
    updatedTime: sentDate,
    campaignId: "camp",
    projectFieldId: "a",
  });
  const mails = [
    mail("m-page-1", "2026-11-07T10:00:00.000Z"),
    mail("m-page-2", "2026-11-07T11:00:00.000Z"),
    mail("m-page-3", "2026-11-07T12:00:00.000Z"),
  ];
  const row = {
    customerRecordId: "cust-page",
    date: "2026-11-08T00:00:00.000Z",
    amount: 3000,
    status: "COLLECTED",
  };
  const seen = [];
  let cursor = ended.cursor;
  let last = null;
  for (let i = 0; i < 6; i += 1) {
    last = await advanceDelivery({
      orderId: "a",
      order: order({ status: "ABANDONED", inDeliveryView: true, collections: [row] }),
      project: null,
      store: emptyStore({ mails }),
      cursor,
      pageSize: 2,
      now: "2026-11-08T10:00:00.000Z",
    });
    seen.push(...last.records);
    cursor = last.cursor;
    if (i === 0) {
      assert.equal(last.hasMore, true);
      assert.equal(last.wroteEnd, false);
      assert.equal(last.records.some((record) => String(record.external_id).includes(":collect-")), false);
    }
    if (!last.hasMore) {
      break;
    }
  }
  assert.equal(last.hasMore, false);
  assert.equal(last.wroteEnd, true);
  assert.equal(seen.some((record) => record.external_id === "a:mail-m-page-1"), true);
  assert.equal(seen.some((record) => record.external_id === "a:mail-m-page-2"), true);
  assert.equal(seen.some((record) => record.external_id === "a:mail-m-page-3"), true);
  assert.equal(seen.some((record) => String(record.external_id).includes(":collect-")), true);
});

test("an already ended order still rereads skipped mail when the log text is old", async () => {
  const ended = await advanceUntilSettled(order({ status: "ABANDONED", inDeliveryView: true }));
  const cursor = parseOrderCursor(JSON.stringify({
    ...ended.cursor,
    endedMailCatchup: false,
    logText: 0,
    watermark: "2026-11-08T00:00:00.000Z",
  }));
  const reply = {
    id: "m-old-log-text",
    folder: "INBOX",
    subject: "档期",
    content: "旧写法期间回的",
    sentDate: "2026-11-07T12:00:00.000Z",
    updatedTime: "2026-11-07T12:00:00.000Z",
    campaignId: "camp",
    projectFieldId: "a",
  };
  const caught = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store: emptyStore({ mails: [reply] }),
    cursor,
    pageSize: 20,
    now: "2026-11-08T10:00:00.000Z",
  });
  const replyRecord = caught.records.find((record) => record.external_id === "a:mail-m-old-log-text");
  assert.equal(replyRecord?.operation, "create");
  assert.match(recordText(replyRecord), /旧写法期间回的/);
  assert.equal(caught.cursor.endedMailCatchup, true);
});

test("an already ended order still rereads skipped mail when the ended status changes", async () => {
  const ended = await advanceUntilSettled(order({ status: "COMPLETED", inDeliveryView: true }));
  const cursor = parseOrderCursor(JSON.stringify({
    ...ended.cursor,
    endedMailCatchup: false,
    watermark: "2026-11-08T00:00:00.000Z",
  }));
  const reply = {
    id: "m-status-changed",
    folder: "INBOX",
    subject: "结算",
    content: "状态改完后才看到",
    sentDate: "2026-11-07T12:00:00.000Z",
    updatedTime: "2026-11-07T12:00:00.000Z",
    campaignId: "camp",
    projectFieldId: "a",
  };
  const caught = await advanceDelivery({
    orderId: "a",
    order: order({ status: "SETTLED_COMPLETED", inDeliveryView: true }),
    project: null,
    store: emptyStore({ mails: [reply] }),
    cursor,
    pageSize: 20,
    now: "2026-11-08T10:00:00.000Z",
  });
  const replyRecord = caught.records.find((record) => record.external_id === "a:mail-m-status-changed");
  assert.equal(replyRecord?.operation, "create");
  assert.match(recordText(replyRecord), /状态改完后才看到/);
  assert.equal(caught.cursor.endedMailCatchup, true);
  assert.equal(caught.cursor.status, "SETTLED_COMPLETED");
});

test("abandoning a live order syncs the new log before the conversation ends", async () => {
  const following = await runUntilLive(order({ status: "FOLLOWING" }));
  assert.equal(following.cursor.stage, "live");
  assert.equal(following.cursor.ended, undefined);
  const store = emptyStore({
    logs: [{
      id: "log-abandon",
      logTime: "2026-11-06T12:00:00.000Z",
      changeType: "UPDATE",
      operatorName: "运营",
      changes: [{ fieldName: "selectedWorkflow.status", oldValue: "FOLLOWING", newValue: "ABANDONED" }],
    }],
  });
  const advanced = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", updatedTime: "2026-11-06T12:00:00.000Z" }),
    project: project(),
    store,
    cursor: following.cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  assert.equal(advanced.records.some((record) => record.external_id === "a:log-log-abandon"), true);
  assert.equal(advanced.records.some((record) => record.external_id.includes(":status-")), false);
  assert.equal(advanced.cursor.ended, true);
  assert.equal(advanced.wroteEnd, true);

  const quiet = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", updatedTime: "2026-11-06T12:00:00.000Z" }),
    project: project(),
    store,
    cursor: advanced.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  assert.equal(quiet.records.some((record) => record.external_id === "a:log-log-abandon"), false);
  assert.equal(quiet.records.some((record) => record.external_id === "a:current-status"), false);
});

test("every delivery order ends with the current status", async () => {
  const following = await runUntilLive(order({ status: "FOLLOWING", updatedTime: "2026-11-06T09:00:00.000Z" }));
  const current = following.records.filter((record) => record.external_id === "a:current-status");
  assert.equal(current.length, 1);
  assert.equal(recordText(current[0]), "当前状态: 跟进中");
  const latestOther = following.records
    .filter((record) => record.external_id !== "a:current-status")
    .reduce((max, record) => (record.occurred_at > max ? record.occurred_at : max), "");
  assert.equal(current[0].occurred_at > latestOther, true);

  const store = emptyStore({
    mails: [{
      id: "m1",
      folder: "INBOX",
      sentDate: "2026-11-06T11:00:00.000Z",
      updatedTime: "2026-11-06T11:00:00.000Z",
      matchedInfluencerId: "inf",
      projectFieldId: "a",
      subject: "hi",
      bodyText: "hello",
    }],
  });
  const again = await advanceDelivery({
    orderId: "a",
    order: order({ status: "BARGAINING", updatedTime: "2026-11-06T11:30:00.000Z" }),
    project: project(),
    store,
    cursor: following.cursor,
    pageSize: 20,
    now: "2026-11-06T12:00:00.000Z",
  });
  const status = again.records.find((record) => record.external_id === "a:current-status");
  assert.equal(recordText(status), "当前状态: 砍价中");
  const mail = again.records.find((record) => record.external_id === "a:mail-m1");
  assert.equal(Boolean(mail), true);
  assert.equal(status.occurred_at > mail.occurred_at, true);
});

test("awaiting customer feedback is written on the delivery order and can be cleared", async () => {
  const markedOrder = order({
    status: "FOLLOWING",
    awaitingCustomerFeedback: true,
    awaitingCustomerFeedbackAt: "2026-11-06T08:00:00.000Z",
    awaitingCustomerFeedbackBy: "张三",
  });
  const store = emptyStore({
    logs: [{
      id: "log-wait",
      logTime: "2026-11-06T08:30:00.000Z",
      changeType: "UPDATE",
      operatorName: "张三",
      changes: [{ fieldName: "selectedWorkflow.awaitingCustomerFeedback", oldValue: "false", newValue: "true" }],
    }],
  });
  const marked = await runUntilLive(markedOrder, project(), store);
  assert.equal(
    recordText(marked.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 跟进中（待客户反馈）",
  );
  assert.match(
    recordText(marked.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：是/,
  );
  assert.match(
    recordText(marked.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：已回复客户，等客户确认是否推进。张三 2026-11-06T08:00:00.000Z/,
  );
  assert.equal(
    recordSurface(marked.records.find((record) => record.external_id === "a:context")).conversation_attributes.awaiting_customer_feedback,
    "YES",
  );
  assert.match(
    recordText(marked.records.find((record) => String(record.external_id).includes(":awaiting-on-"))),
    /待客户反馈：已回复客户，等客户确认是否推进。张三 2026-11-06T08:00:00.000Z/,
  );
  assert.match(
    recordText(marked.records.find((record) => record.external_id === "a:log-log-wait")),
    /待客户反馈：已取消 → 已标记/,
  );
  assert.equal(marked.cursor.awaitingFeedback, true);

  const quiet = await advanceDelivery({
    orderId: "a",
    order: markedOrder,
    project: project(),
    store,
    cursor: marked.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(quiet.records.some((record) => String(record.external_id).includes(":awaiting-")), false);

  const cleared = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", updatedTime: "2026-11-06T12:00:00.000Z" }),
    project: project(),
    store,
    cursor: quiet.cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  assert.equal(
    recordText(cleared.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 跟进中",
  );
  assert.match(
    recordText(cleared.records.find((record) => String(record.external_id).includes(":awaiting-off-"))),
    /待客户反馈：已取消/,
  );
  const clearedContext = cleared.records.find((record) => record.external_id === "a:context");
  assert.equal(clearedContext.operation, "revise");
  assert.match(recordText(clearedContext), /待客户反馈：否/);
  assert.doesNotMatch(recordText(clearedContext), /待客户反馈：已回复客户/);
  assert.equal(recordSurface(clearedContext).conversation_attributes.awaiting_customer_feedback, "NO");
  assert.equal(cleared.cursor.awaitingFeedback, false);
});

test("awaiting customer feedback badge follows the CRM delivery list", async () => {
  const negotiating = await runUntilLive(order({
    status: "NEGOTIATING",
    awaitingCustomerFeedback: true,
  }));
  assert.equal(
    recordText(negotiating.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 谈判中（待客户反馈）",
  );
  assert.equal(negotiating.records.some((record) => String(record.external_id).includes(":awaiting-on-")), true);
  assert.match(
    recordText(negotiating.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：是/,
  );
  assert.match(
    recordText(negotiating.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：已回复客户，等客户确认是否推进。/,
  );
  assert.equal(
    recordSurface(negotiating.records.find((record) => record.external_id === "a:context")).conversation_attributes.awaiting_customer_feedback,
    "YES",
  );
  assert.equal(negotiating.cursor.awaitingFeedback, true);
  assert.equal(negotiating.cursor.awaitingAnnounced, true);

  const waiting = await runUntilLive(order({
    status: "WAITING_SCRIPT",
    awaitingCustomerFeedback: true,
  }));
  assert.equal(
    recordText(waiting.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 等待脚本（待客户反馈）",
  );
  assert.match(
    recordText(waiting.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：等客户反馈。客户可能直接提供脚本、草稿或发布视频。/,
  );

  const pending = await runUntilLive(order({
    status: "TO_FOLLOW_UP",
    awaitingCustomerFeedback: true,
  }));
  assert.equal(
    recordText(pending.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 待跟进",
  );
  assert.equal(pending.records.some((record) => String(record.external_id).includes(":awaiting-")), false);
  assert.match(
    recordText(pending.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：是/,
  );
  assert.doesNotMatch(
    recordText(pending.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：已回复客户/,
  );
  assert.equal(pending.cursor.awaitingFeedback, true);
  assert.equal(pending.cursor.awaitingAnnounced, false);

  const bargaining = await runUntilLive(order({ status: "BARGAINING", awaitingCustomerFeedback: true }));
  assert.equal(
    recordText(bargaining.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 砍价中（待客户反馈）",
  );

  const chinese = await runUntilLive(order({ status: "跟进中", awaitingCustomerFeedback: true }));
  assert.equal(
    recordText(chinese.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 跟进中（待客户反馈）",
  );
});

test("leaving the badge status does not cancel a mark that is still on", async () => {
  const marked = await runUntilLive(order({
    status: "FOLLOWING",
    awaitingCustomerFeedback: true,
    awaitingCustomerFeedbackAt: "2026-11-06T08:00:00.000Z",
  }));
  const pending = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "TO_FOLLOW_UP",
      awaitingCustomerFeedback: true,
      awaitingCustomerFeedbackAt: "2026-11-06T08:00:00.000Z",
      updatedTime: "2026-11-06T12:00:00.000Z",
    }),
    project: project(),
    store: emptyStore(),
    cursor: marked.cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  assert.equal(pending.records.some((record) => String(record.external_id).includes(":awaiting-off-")), false);
  assert.equal(
    recordText(pending.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 待跟进",
  );
  assert.equal(pending.cursor.awaitingFeedback, true);
  assert.equal(pending.cursor.awaitingAnnounced, true);

  const back = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "FOLLOWING",
      awaitingCustomerFeedback: true,
      awaitingCustomerFeedbackAt: "2026-11-06T08:00:00.000Z",
      updatedTime: "2026-11-06T13:00:00.000Z",
    }),
    project: project(),
    store: emptyStore(),
    cursor: pending.cursor,
    pageSize: 20,
    now: "2026-11-06T13:05:00.000Z",
  });
  assert.equal(
    recordText(back.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 跟进中（待客户反馈）",
  );
  assert.equal(back.records.filter((record) => String(record.external_id).includes(":awaiting-on-")).length, 0);
  assert.equal(back.records.some((record) => String(record.external_id).includes(":awaiting-off-")), false);
});

test("a hidden mark is announced once the badge status comes back", async () => {
  const pending = await runUntilLive(order({
    status: "TO_FOLLOW_UP",
    awaitingCustomerFeedback: true,
    awaitingCustomerFeedbackAt: "2026-11-06T08:00:00.000Z",
  }));
  const following = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "FOLLOWING",
      awaitingCustomerFeedback: true,
      awaitingCustomerFeedbackAt: "2026-11-06T08:00:00.000Z",
      updatedTime: "2026-11-06T12:00:00.000Z",
    }),
    project: project(),
    store: emptyStore(),
    cursor: pending.cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  assert.equal(following.records.filter((record) => String(record.external_id).includes(":awaiting-on-")).length, 1);
  assert.equal(
    recordText(following.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 跟进中（待客户反馈）",
  );
  assert.equal(following.cursor.awaitingAnnounced, true);
});

test("an already synced delivery order picks up awaiting customer feedback on the next check", async () => {
  const following = await runUntilLive(order({ status: "FOLLOWING" }));
  assert.equal(following.cursor.awaitingFeedback, false);
  assert.equal(following.records.some((record) => String(record.external_id).includes(":awaiting-")), false);
  const marked = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "FOLLOWING",
      awaitingCustomerFeedback: true,
      updatedTime: "2026-11-06T12:00:00.000Z",
    }),
    project: project(),
    store: emptyStore(),
    cursor: following.cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  assert.equal(
    recordText(marked.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 跟进中（待客户反馈）",
  );
  assert.equal(marked.records.filter((record) => String(record.external_id).includes(":awaiting-on-")).length, 1);
  assert.match(
    recordText(marked.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：是/,
  );
  assert.match(
    recordText(marked.records.find((record) => record.external_id === "a:context")),
    /待客户反馈：已回复客户，等客户确认是否推进。/,
  );
  assert.equal(
    recordSurface(marked.records.find((record) => record.external_id === "a:context")).conversation_attributes.awaiting_customer_feedback,
    "YES",
  );
});

test("abandoning without a status log writes the status line before ending", async () => {
  const following = await runUntilLive(order({ status: "FOLLOWING" }));
  const advanced = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", updatedTime: "2026-11-06T12:00:00.000Z" }),
    project: project(),
    store: emptyStore(),
    cursor: following.cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  const status = advanced.records.find((record) => record.external_id.includes(":status-"));
  assert.match(recordText(status), /交付状态：已放弃/);
  assert.equal(advanced.cursor.ended, true);
  assert.equal(advanced.wroteEnd, true);
});

test("an old end sentence is removed once", async () => {
  const cursor = parseOrderCursor(JSON.stringify({
    ...emptyOrderCursor(),
    stage: "live",
    ended: true,
    status: "ABANDONED",
    face: 4,
    seq: 2,
    logText: 1,
    fp: { "end-done": "old" },
  }));
  const first = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const removed = first.records.find((record) => record.external_id === "a:end-done");
  assert.equal(removed?.operation, "tombstone");
  assert.equal(first.cursor.fp["end-done"], undefined);

  const second = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(second.records.length, 0);
});

test("status log is kept and a second status step is not added", async () => {
  const store = emptyStore({
    logs: [{
      id: "log1",
      logTime: "2026-11-06T09:00:00.000Z",
      changeType: "UPDATE",
      operatorName: "运营",
      changes: [{ fieldName: "selectedWorkflow.status", oldValue: "FOLLOWING", newValue: "BARGAINING" }],
    }],
  });
  let cursor = emptyOrderCursor();
  const records = [];
  for (let i = 0; i < 6; i += 1) {
    const advanced = await advanceDelivery({
      orderId: "a",
      order: order({ status: "BARGAINING" }),
      project: project(),
      store,
      cursor,
      pageSize: 20,
      now: "2026-11-06T10:00:00.000Z",
    });
    records.push(...advanced.records);
    cursor = advanced.cursor;
    if (!advanced.hasMore) {
      break;
    }
  }
  const statusSteps = records.filter((record) => record.external_id.includes(":status-"));
  const logs = records.filter((record) => record.external_id.includes(":log-"));
  assert.equal(logs.length, 1);
  assert.equal(statusSteps.length, 0);
});

test("human review writes an ops notice, and a scene code alone does not write to the customer", async () => {
  const quiet = await runUntilLive(order({ status: "BARGAINING", sharedScene: "TOO_LOW" }), project());
  assert.equal(quiet.records.some((record) => recordText(record).startsWith("[给客户]")), false);

  const handed = await runUntilLive(order({
    status: "BARGAINING",
    sharedScene: "TOO_LOW",
    reviewNeeded: true,
    reviewAt: "2026-11-06T09:30:00.000Z",
    reviewReason: "价格要客户看",
    externalQuote: 100,
    nickname: "小明",
    bloggerLink: "https://example/xiaoming",
  }), project());
  const notices = handed.records.filter((record) => record.external_id.includes(":notice-"));
  assert.equal(notices.some((record) => recordText(record).startsWith("[给客户]")), true);
  assert.equal(notices.some((record) => recordText(record).startsWith("[给运营]")), true);
  assert.match(recordText(notices.find((record) => recordText(record).startsWith("[给运营]"))), /服务费/);
  assert.equal(recordText(notices.find((record) => recordText(record).startsWith("[给客户]"))).includes("服务费"), false);
});

test("a changed follow-up tombs the old step, and a real mail removes the auto note", async () => {
  const first = await runUntilLive(order({
    follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "运营", followContent: "先问档期" }],
  }), project());
  const note = first.records.find((record) => record.external_id.includes(":note-"));
  assert.ok(note);
  assert.equal(recordKind(note), "assistant");
  assert.equal(recordSpeaker(note), "运营");
  assert.match(recordText(note), /先问档期/);
  const second = await advanceDelivery({
    orderId: "a",
    order: order({
      follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "运营", followContent: "先问档期，改过" }],
    }),
    project: project(),
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(second.records.some((record) => record.operation === "tombstone" && record.external_id === note.external_id), true);
  assert.equal(second.records.some((record) => record.operation === "create" && record.external_id.includes(":note-")), true);

  const kept = await runUntilLive(order({
    follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "运营", followContent: "先问档期" }],
  }), project());
  const repaired = await advanceDelivery({
    orderId: "a",
    order: order({
      follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "运营", followContent: "先问档期" }],
    }),
    project: project(),
    store: emptyStore(),
    cursor: kept.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(repaired.records.some((record) => record.operation === "revise" && record.external_id.includes("20261106160000000")), true);
  const edited = await advanceDelivery({
    orderId: "a",
    order: order({
      follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "运营", followContent: "先问档期，改过" }],
    }),
    project: project(),
    store: emptyStore(),
    cursor: kept.cursor,
    pageSize: 20,
    now: "2026-11-06T12:00:00.000Z",
  });
  const withdrawn = edited.records.filter((record) => record.operation === "tombstone" && record.external_id.includes(":note-"));
  assert.equal(withdrawn.some((record) => record.external_id.includes("20261106080000000")), true);
  assert.equal(withdrawn.some((record) => record.external_id.includes("20261106160000000")), true);

  const auto = await runUntilLive(order({
    follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "系统", followContent: "发送跟进邮件：你好" }],
  }), project());
  assert.equal(auto.records.some((record) => record.external_id.includes(":note-auto-")), true);
  const withMail = await advanceDelivery({
    orderId: "a",
    order: order({
      follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "系统", followContent: "发送跟进邮件：你好" }],
    }),
    project: project(),
    store: emptyStore({
      mails: [{
        id: "m1",
        folder: "SENT",
        subject: "你好",
        content: "正文",
        sentDate: "2026-11-06T12:00:00.000Z",
        campaignId: "camp",
      }],
    }),
    cursor: auto.cursor,
    pageSize: 20,
    now: "2026-11-06T12:30:00.000Z",
  });
  assert.equal(withMail.records.some((record) => record.operation === "tombstone" && record.external_id.includes(":note-auto-")), true);
  assert.equal(withMail.records.some((record) => record.external_id.includes(":mail-m1")), true);
  const mail = withMail.records.find((record) => record.external_id.includes(":mail-m1"));
  assert.equal(recordKind(mail), "assistant");
  assert.equal(recordSpeaker(mail), "我们");
  assert.match(recordText(mail), /主题：你好/);
  assert.match(recordText(mail), /正文/);
});

test("sent mail says who sent it: operator on the order page, the engine, an operator, or unknown", async () => {
  const sent = (id, extra) => ({
    id,
    folder: "SENT",
    subject: id,
    content: "正文",
    sentDate: "2026-11-06T08:00:00.000Z",
    campaignId: "camp",
    ...extra,
  });
  const page = await runUntilLive(order({
    follows: [
      { followTime: "2026-11-06T08:00:01.000Z", followerId: "system:order_page", followerName: "小王", followContent: "发了砍价信", sent: true, sentMessageId: "page@x.com" },
      { followTime: "2026-11-06T08:00:02.000Z", followerId: "system:delivery_decision", followerName: "交付决策", followContent: "引擎发信", sent: true, sentMessageId: "engine@x.com" },
    ],
  }), project(), emptyStore({
    mails: [
      sent("m-page", { messageId: "page@x.com", sentBy: { name: "交付引擎", automatic: true } }),
      sent("m-engine", { messageId: "engine@x.com", sentBy: { name: "交付引擎", automatic: true } }),
      sent("m-ops", { messageId: "ops@x.com", sentBy: { name: "小李", automatic: false } }),
      sent("m-old", { messageId: "old@x.com" }),
    ],
  }));
  const mail = (id) => page.records.find((record) => record.external_id.includes(`:mail-${id}`));
  assert.equal(recordSpeaker(mail("m-page")), "运营·小王");
  assert.match(recordText(mail("m-page")), /^发送方：运营·小王（人工发送）/);
  assert.equal(recordSpeaker(mail("m-engine")), "交付引擎");
  assert.match(recordText(mail("m-engine")), /^发送方：交付引擎（自动发送）/);
  assert.equal(recordSpeaker(mail("m-ops")), "运营·小李");
  assert.match(recordText(mail("m-ops")), /^发送方：运营·小李（人工发送）/);
  assert.equal(recordSpeaker(mail("m-old")), "我们");
  assert.doesNotMatch(recordText(mail("m-old")), /发送方：/);
});

test("a mail re-read cut short by an upgrade reads again so the early pages get the new sender", async () => {
  const sent = (id, sentBy) => ({
    id,
    folder: "SENT",
    subject: id,
    content: "正文",
    sentDate: "2026-11-06T08:00:00.000Z",
    campaignId: "camp",
    messageId: `${id}@x.com`,
    sentBy,
  });
  const before = await runUntilLive(order(), project(), emptyStore({ mails: [sent("m1"), sent("m2")] }));
  const cursor = parseOrderCursor(JSON.stringify(before.cursor));
  cursor.mailText = 2;
  cursor.mailRewind = "started";
  cursor.mailAfter = "m1";
  delete cursor.mailRewindText;
  const store = emptyStore({
    mails: [sent("m1", { name: "交付引擎", automatic: true }), sent("m2", { name: "交付引擎", automatic: true })],
  });
  const step = (current) => advanceDelivery({
    orderId: "a",
    order: order(),
    project: project(),
    store,
    cursor: current,
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const finishOld = await step(cursor);
  const touched = (result, id) => result.records.some((record) => record.external_id.includes(`:mail-${id}`));
  assert.equal(touched(finishOld, "m1"), false);
  assert.equal(touched(finishOld, "m2"), true);
  const again = await step(parseOrderCursor(JSON.stringify(finishOld.cursor)));
  const m1 = again.records.find((record) => record.external_id.includes(":mail-m1"));
  assert.equal(m1?.operation, "revise");
  assert.equal(recordSpeaker(m1), "交付引擎");
  assert.equal(touched(again, "m2"), false);
});

test("mail keeps the new text and drops the quoted history", async () => {
  const page = await runUntilLive(order(), project(), emptyStore({
    mails: [
      {
        id: "m-quote",
        folder: "INBOX",
        from: "a@b.com",
        subject: "Re: 合作",
        content: "可以，按 200 做。\n\nOn Mon, Nov 2, 2026 at 10:00 AM Sans <sans@gmail.com> wrote:\n请报价",
        sentDate: "2026-11-06T08:00:00.000Z",
        campaignId: "camp",
      },
      {
        id: "m-html",
        folder: "INBOX",
        from: "a@b.com",
        subject: "html",
        htmlContent: "<p>新的一段</p><blockquote>旧的一段</blockquote>",
        sentDate: "2026-11-06T08:01:00.000Z",
        campaignId: "camp",
      },
    ],
  }));
  const quoted = page.records.find((record) => record.external_id.includes(":mail-m-quote"));
  assert.match(recordText(quoted), /按 200 做/);
  assert.equal(recordText(quoted).includes("请报价"), false);
  assert.equal(recordText(quoted).includes("wrote:"), false);
  const html = page.records.find((record) => record.external_id.includes(":mail-m-html"));
  assert.match(recordText(html), /新的一段/);
  assert.equal(recordText(html).includes("旧的一段"), false);
});

test("a multi-line follow-up becomes one message per line", async () => {
  const diary = await runUntilLive(order({
    follows: [{
      followTime: "2026-02-04T00:00:00.000Z",
      followerName: "罗瑶",
      followContent: "3.4达人回复3天内给草稿\n2.28客户说删除一个小点可以拍摄",
    }],
  }), project());
  const notes = diary.records.filter((record) => record.external_id.includes(":note-") && record.operation === "create");
  assert.equal(notes.length, 2);
  assert.equal(recordSpeaker(notes[0]), "罗瑶");
  assert.match(recordText(notes.find((record) => recordText(record).startsWith("3.4"))), /3天内给草稿/);
  assert.match(recordText(notes.find((record) => recordText(record).startsWith("2.28"))), /可以拍摄/);

  const one = await runUntilLive(order({
    follows: [{ followTime: "2026-11-06T08:00:00.000Z", followerName: "运营", followContent: "只有一句" }],
  }), project());
  const single = one.records.filter((record) => record.external_id.includes(":note-") && record.operation === "create");
  assert.equal(single.length, 1);
  assert.match(recordText(single[0]), /只有一句/);
});

test("a follow note imported 8 hours late is rewritten onto the follow time", async () => {
  const followTime = "2026-11-12T06:02:11.298Z";
  const synced = await runUntilLive(order({
    updatedTime: "2026-12-02T00:48:03.000Z",
    follows: [{
      followTime,
      followerName: "交付引擎",
      followContent: "已发送人工提醒\n达人回邮：确定合作\n摘录：Yes, I accept!",
    }],
  }), project());
  const repairedPass = await advanceDelivery({
    orderId: "a",
    order: order({
      updatedTime: "2026-12-02T00:48:03.000Z",
      follows: [{
        followTime,
        followerName: "交付引擎",
        followContent: "已发送人工提醒\n达人回邮：确定合作\n摘录：Yes, I accept!",
      }],
    }),
    project: project(),
    store: emptyStore(),
    cursor: synced.cursor,
    pageSize: 20,
    now: "2026-12-03T06:00:00.000Z",
  });
  const repaired = repairedPass.records.filter((record) => record.operation === "revise" && record.external_id.includes(":note-"));
  assert.equal(repaired.length, 3);
  for (const record of repaired) {
    assert.equal(record.external_id.includes("20261112140211"), true);
    assert.equal(record.occurred_at.startsWith("2026-11-12T06:02:11"), true);
    assert.equal(record.occurred_at.startsWith("2026-12-02"), false);
  }
  const again = await advanceDelivery({
    orderId: "a",
    order: order({
      updatedTime: "2026-12-02T00:48:03.000Z",
      follows: [{
        followTime,
        followerName: "交付引擎",
        followContent: "已发送人工提醒\n达人回邮：确定合作\n摘录：Yes, I accept!",
      }],
    }),
    project: project(),
    store: emptyStore(),
    cursor: synced.cursor,
    pageSize: 20,
    now: "2026-12-03T06:00:00.000Z",
  });
  assert.equal(again.records.some((record) => record.operation === "revise" && record.external_id.includes(":note-")), false);

  const removed = await advanceDelivery({
    orderId: "a",
    order: order({ follows: [], updatedTime: "2026-12-02T00:48:03.000Z" }),
    project: project(),
    store: emptyStore(),
    cursor: synced.cursor,
    pageSize: 20,
    now: "2026-12-03T06:00:00.000Z",
  });
  const tombstones = removed.records.filter((record) => record.operation === "tombstone" && record.external_id.includes(":note-20261112060211"));
  const legacy = removed.records.filter((record) => record.operation === "tombstone" && record.external_id.includes(":note-20261112140211"));
  assert.equal(tombstones.length, 3);
  assert.equal(legacy.length, 3);
  for (const record of [...tombstones, ...legacy]) {
    assert.equal(record.occurred_at.startsWith("2026-11-12T06:02:11"), true);
  }
});

test("stored system steps are rewritten with a readable speaker", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.fp.context = "old";
  cursor.fp["notice-20261106093000000-ops"] = "old";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ reviewNeeded: true, reviewAt: "2026-11-06T09:30:00.000Z", reviewReason: "要看" }),
    project: project(),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  const context = page.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(context.operation, "revise");
  assert.equal(recordSpeaker(context), "订单");
  assert.match(recordText(context), /小明/);
  assert.match(recordText(context), /结算方式：未记录/);
  assert.doesNotMatch(recordText(context), /交付跟进人：/);
  assert.doesNotMatch(recordText(context), /发布时间：/);
  assert.match(recordText(context), /要和达人谈的条件（交付填写，不代表达人已同意）：\n合作权益：权益/);
  assert.doesNotMatch(recordText(context), /交付物：/);
  const prepaid = await advanceDelivery({
    orderId: "a",
    order: order({ settlementMethod: "PREPAID" }),
    project: project(),
    store: emptyStore(),
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  const prepaidContext = prepaid.records.find((record) => record.external_id.endsWith(":context"));
  assert.match(recordText(prepaidContext), /结算方式：预充值/);
  const ops = page.records.find((record) => record.external_id.endsWith("-ops"));
  assert.equal(ops.operation, "revise");
  assert.equal(recordSpeaker(ops), "给运营");
  assert.equal(page.cursor.face, 13);
});

test("an order card with status names is rewritten once with status codes", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 6;
  cursor.status = "FOLLOWING";
  cursor.fp.context = "old";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", selectedTime: "2026-11-01T08:00:00.000Z" }),
    project: project(),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-07T03:00:00.000Z",
  });
  const context = page.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(context.operation, "revise");
  assert.equal(recordSurface(context).conversation_attributes.delivery_status, "FOLLOWING");
  assert.equal(recordSurface(context).conversation_attributes.selected_on, "2026-11-01");
  assert.equal(recordSurface(context).conversation_attributes.human_review, "NO");
  assert.equal(recordSurface(context).conversation_attributes.regenic_paused, "NO");
  assert.match(recordText(context), /是否暂停 regenic：否/);
  assert.equal("project_status" in recordSurface(context).conversation_attributes, false);
  assert.equal("require_sample" in recordSurface(context).conversation_attributes, false);
  assert.equal("creator_url" in recordSurface(context).conversation_attributes, false);
  assert.equal(recordSurface(context).conversation_attributes.awaiting_customer_feedback, "NO");
  assert.match(recordText(context), /待客户反馈：否/);
  assert.equal(page.cursor.face, 13);
  const again = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", selectedTime: "2026-11-01T08:00:00.000Z" }),
    project: project(),
    store: emptyStore(),
    cursor: parseOrderCursor(JSON.stringify(page.cursor)),
    pageSize: 20,
    now: "2026-11-07T04:00:00.000Z",
  });
  assert.equal(again.records.some((record) => record.external_id.endsWith(":context")), false);
});

test("an already synced order card picks up the waiting-for-person mark", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 8;
  cursor.status = "FOLLOWING";
  cursor.fp.context = "old";
  cursor.projectFp = "old";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", reviewNeeded: true }),
    project: project({ status: "PAUSED", requireSample: true }),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-07T03:00:00.000Z",
  });
  const context = page.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(context.operation, "revise");
  assert.match(recordText(context), /待人工：是/);
  assert.equal(recordSurface(context).conversation_attributes.human_review, "YES");
  assert.equal("project_status" in recordSurface(context).conversation_attributes, false);
  assert.equal("require_sample" in recordSurface(context).conversation_attributes, false);
  assert.equal(page.cursor.face, 13);
});

test("an already synced order card picks up the regenic pause mark", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 9;
  cursor.status = "FOLLOWING";
  cursor.fp.context = "old";
  cursor.projectFp = "old";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", regenicPaused: true }),
    project: project(),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-07T03:00:00.000Z",
  });
  const context = page.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(context.operation, "revise");
  assert.match(recordText(context), /是否暂停 regenic：是/);
  assert.equal(recordSurface(context).conversation_attributes.regenic_paused, "YES");
  assert.equal(page.cursor.face, 13);
});

test("an already synced order card picks up the human-review clear time", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 10;
  cursor.status = "FOLLOWING";
  cursor.fp.context = "old";
  cursor.projectFp = "old";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", reviewClearedAt: "2026-11-06T10:15:30.000Z" }),
    project: project(),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-07T03:00:00.000Z",
  });
  const context = page.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(context.operation, "revise");
  assert.match(recordText(context), /待人工清标时间：2026-11-06 10:15:30/);
  assert.equal(recordSurface(context).conversation_attributes.delivery_human_review_cleared_at, "2026-11-06T10:15:30.000Z");
  assert.equal(page.cursor.face, 13);
});

test("an already synced order card picks up the awaiting-customer-feedback mark", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 11;
  cursor.status = "FOLLOWING";
  cursor.fp.context = "old";
  cursor.projectFp = "old";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", awaitingCustomerFeedback: true }),
    project: project(),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-07T03:00:00.000Z",
  });
  const context = page.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(context.operation, "revise");
  assert.match(recordText(context), /待客户反馈：是/);
  assert.equal(recordSurface(context).conversation_attributes.awaiting_customer_feedback, "YES");
  assert.equal("creator_url" in recordSurface(context).conversation_attributes, false);
  assert.equal(page.cursor.face, 13);
});

test("an already synced negotiating order picks up the awaiting-customer-feedback badge", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 12;
  cursor.status = "NEGOTIATING";
  cursor.awaitingFeedback = true;
  cursor.awaitingAnnounced = false;
  cursor.fp.context = "old";
  cursor.projectFp = "old";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ status: "NEGOTIATING", awaitingCustomerFeedback: true }),
    project: project(),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-07T03:00:00.000Z",
  });
  const context = page.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(context.operation, "revise");
  assert.match(recordText(context), /待客户反馈：是/);
  assert.match(recordText(context), /待客户反馈：已回复客户，等客户确认是否推进。/);
  assert.equal(
    recordText(page.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 谈判中（待客户反馈）",
  );
  assert.equal(page.records.filter((record) => String(record.external_id).includes(":awaiting-on-")).length, 1);
  assert.equal(page.cursor.face, 13);
  assert.equal(page.cursor.awaitingAnnounced, true);
});

test("an ended abnormal-handling order still syncs awaiting customer feedback", async () => {
  const ended = await advanceUntilSettled(order({ status: "ABNORMAL_HANDLING", inDeliveryView: true }));
  assert.equal(ended.cursor.ended, true);

  const quiet = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABNORMAL_HANDLING", inDeliveryView: true }),
    project: null,
    store: emptyStore(),
    cursor: ended.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(quiet.records.length, 0);

  const marked = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "ABNORMAL_HANDLING",
      inDeliveryView: true,
      awaitingCustomerFeedback: true,
      awaitingCustomerFeedbackAt: "2026-11-06T12:00:00.000Z",
      awaitingCustomerFeedbackBy: "张三",
      updatedTime: "2026-11-06T12:00:00.000Z",
    }),
    project: null,
    store: emptyStore(),
    cursor: quiet.cursor,
    pageSize: 20,
    now: "2026-11-06T12:05:00.000Z",
  });
  const markedContext = marked.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(markedContext.operation, "revise");
  assert.match(recordText(markedContext), /待客户反馈：是/);
  assert.match(recordText(markedContext), /待客户反馈：等客户反馈。张三 2026-11-06T12:00:00.000Z/);
  assert.equal(recordSurface(markedContext).conversation_attributes.awaiting_customer_feedback, "YES");
  assert.equal(
    recordText(marked.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 异常处理（待客户反馈）",
  );
  assert.equal(marked.records.filter((record) => String(record.external_id).includes(":awaiting-on-")).length, 1);
  assert.equal(marked.cursor.ended, true);
  assert.equal(marked.cursor.awaitingFeedback, true);

  const cleared = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "ABNORMAL_HANDLING",
      inDeliveryView: true,
      updatedTime: "2026-11-06T13:00:00.000Z",
    }),
    project: null,
    store: emptyStore(),
    cursor: marked.cursor,
    pageSize: 20,
    now: "2026-11-06T13:05:00.000Z",
  });
  const clearedContext = cleared.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal(clearedContext.operation, "revise");
  assert.match(recordText(clearedContext), /待客户反馈：否/);
  assert.doesNotMatch(recordText(clearedContext), /待客户反馈：等客户反馈。/);
  assert.equal(recordSurface(clearedContext).conversation_attributes.awaiting_customer_feedback, "NO");
  assert.equal(
    recordText(cleared.records.find((record) => record.external_id === "a:current-status")),
    "当前状态: 异常处理",
  );
  assert.match(
    recordText(cleared.records.find((record) => String(record.external_id).includes(":awaiting-off-"))),
    /待客户反馈：已取消/,
  );
  assert.equal(cleared.cursor.ended, true);
  assert.equal(cleared.cursor.awaitingFeedback, false);
});

test("clearing the waiting-for-person mark writes the clear time on the order card", async () => {
  const first = await runUntilLive(order({ reviewNeeded: true, reviewAt: "2026-11-06T09:30:00.000Z" }), project());
  const card = first.records.find((record) => record.external_id.endsWith(":context"));
  assert.equal("delivery_human_review_cleared_at" in recordSurface(card).conversation_attributes, false);
  assert.doesNotMatch(recordText(card), /待人工清标时间：/);
  const cleared = await advanceDelivery({
    orderId: "a",
    order: order({ reviewNeeded: false, reviewClearedAt: "2026-11-06T12:00:00.000Z" }),
    project: project(),
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  const revised = cleared.records.find((record) => record.operation === "revise" && record.external_id.endsWith(":context"));
  assert.match(recordText(revised), /待人工：否/);
  assert.match(recordText(revised), /待人工清标时间：2026-11-06 12:00:00/);
  assert.equal(recordSurface(revised).conversation_attributes.human_review, "NO");
  assert.equal(recordSurface(revised).conversation_attributes.delivery_human_review_cleared_at, "2026-11-06T12:00:00.000Z");
});

test("clearing the regenic pause mark revises the order card", async () => {
  const first = await runUntilLive(order({ regenicPaused: true }), project());
  const card = first.records.find((record) => record.external_id.endsWith(":context"));
  assert.match(recordText(card), /是否暂停 regenic：是/);
  assert.equal(recordSurface(card).conversation_attributes.regenic_paused, "YES");
  const cleared = await advanceDelivery({
    orderId: "a",
    order: order({ regenicPaused: false }),
    project: project(),
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  const revised = cleared.records.find((record) => record.operation === "revise" && record.external_id.endsWith(":context"));
  assert.match(recordText(revised), /是否暂停 regenic：否/);
  assert.equal(recordSurface(revised).conversation_attributes.regenic_paused, "NO");
});

test("clearing the waiting-for-person mark revises the order card", async () => {
  const first = await runUntilLive(order({ reviewNeeded: true, reviewAt: "2026-11-06T09:30:00.000Z" }), project());
  const card = first.records.find((record) => record.external_id.endsWith(":context"));
  assert.match(recordText(card), /待人工：是/);
  assert.equal(recordSurface(card).conversation_attributes.human_review, "YES");
  const cleared = await advanceDelivery({
    orderId: "a",
    order: order({ reviewNeeded: false }),
    project: project(),
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  const revised = cleared.records.find((record) => record.operation === "revise" && record.external_id.endsWith(":context"));
  assert.match(recordText(revised), /待人工：否/);
  assert.equal(recordSurface(revised).conversation_attributes.human_review, "NO");
});

test("a status stored as its Chinese name is written as its code", () => {
  assert.equal(statusCode("已放弃"), "ABANDONED");
  assert.equal(statusCode(" FOLLOWING "), "FOLLOWING");
  assert.equal(statusCode("某个新状态"), "某个新状态");
  assert.equal(statusCode(""), undefined);
});

test("an old summary is removed and a later round does not add one", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 1;
  cursor.status = "FOLLOWING";
  cursor.fp["summary-20261107021100000"] = "old";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING" }),
    project: project(),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-07T03:00:00.000Z",
  });
  const summaries = page.records.filter((record) => record.external_id.includes(":summary-"));
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].operation, "tombstone");
  assert.equal(page.cursor.fp["summary-20261107021100000"], undefined);
  const again = await advanceDelivery({
    orderId: "a",
    order: order({ status: "FOLLOWING", updatedTime: "2026-11-07T04:00:00.000Z" }),
    project: project(),
    store: emptyStore(),
    cursor: page.cursor,
    pageSize: 20,
    now: "2026-11-07T04:00:00.000Z",
  });
  assert.equal(again.records.some((record) => record.external_id.includes(":summary-")), false);
});

test("a customer script found after the handoff still writes a customer notice", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 1;
  cursor.reviewAt = "2026-11-06T09:30:00.000Z";
  cursor.decisionRewind = "done";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ reviewNeeded: true, reviewAt: "2026-11-06T09:30:00.000Z", reviewReason: "要客户确认" }),
    project: project(),
    store: emptyStore({
      decisions: [{
        id: "d1",
        updatedAt: "2026-11-01T00:00:00.000Z",
        ask: { party: "CUSTOMER", scriptTemplate: "请确认报价" },
      }],
    }),
    cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  const customer = page.records.find((record) => recordText(record).startsWith("[给客户]"));
  assert.ok(customer);
  assert.equal(recordSpeaker(customer), "给客户");
  assert.equal(recordKind(customer), "user");
  assert.match(recordText(customer), /请确认报价/);
});

test("an ops handoff with a script template writes the customer sentence", async () => {
  const handed = await runUntilLive(order({
    status: "FOLLOWING",
    reviewNeeded: true,
    reviewAt: "2026-11-06T09:30:00.000Z",
    reviewReason: "达人确认合作",
  }), project(), emptyStore({
    decisions: [{
      id: "d-ops",
      updatedAt: "2026-11-06T09:30:00.000Z",
      reason: "FOLLOWING_CONFIRM",
      waitingOn: "OPS",
      ask: {
        party: "OPS",
        lead: "待人工，达人确认合作",
        scriptTemplate: "达人确认{price}合作，请问是否确认推进。",
        facts: [{ kind: "EXTERNAL_PRICE", value: "100" }],
      },
    }],
  }));
  const customer = handed.records.find((record) => recordText(record).startsWith("[给客户]"));
  assert.ok(customer);
  assert.match(recordText(customer), /达人确认100合作/);
  assert.equal(recordText(customer).includes("待人工"), false);

  const opsOnly = await runUntilLive(order({
    status: "FOLLOWING",
    reviewNeeded: true,
    reviewAt: "2026-11-06T09:30:00.000Z",
    reviewReason: "CAMPAIGN_MISSING",
    reviewHint: "缺项目",
  }), project(), emptyStore({
    decisions: [{
      id: "d-missing",
      updatedAt: "2026-11-06T09:30:00.000Z",
      reason: "CAMPAIGN_MISSING",
      waitingOn: "OPS",
      ask: { party: "OPS", lead: "请运营补项目" },
    }],
  }));
  assert.equal(opsOnly.records.some((record) => recordText(record).startsWith("[给客户]")), false);
  assert.equal(opsOnly.records.some((record) => recordText(record).startsWith("[给运营]")), true);
});

test("a handoff notice stays after the flag is cleared or the quote changes", async () => {
  const handed = await runUntilLive(order({
    status: "BARGAINING",
    sharedScene: "TOO_LOW",
    reviewNeeded: true,
    reviewAt: "2026-11-06T09:30:00.000Z",
    reviewReason: "价格要客户看",
    externalQuote: 100,
  }), project());
  const customerId = handed.records.find((record) => recordText(record).startsWith("[给客户]")).external_id;
  const cleared = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "BARGAINING",
      sharedScene: "REJECT",
      reviewNeeded: false,
      externalQuote: 999,
    }),
    project: project(),
    store: emptyStore(),
    cursor: handed.cursor,
    pageSize: 20,
    now: "2026-11-06T12:00:00.000Z",
  });
  assert.equal(cleared.records.some((record) => record.external_id === customerId), false);
  assert.equal(cleared.records.some((record) => record.operation === "tombstone" && record.external_id.includes(":notice-")), false);

  const again = await runUntilLive(order({
    status: "FOLLOWING",
    reviewNeeded: true,
    reviewAt: "2026-11-06T09:30:00.000Z",
    reviewReason: "缺项目",
  }), project());
  assert.equal(again.records.some((record) => recordText(record).startsWith("[给客户]")), false);
  const filled = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "FOLLOWING",
      reviewNeeded: false,
      externalQuote: 100,
    }),
    project: project(),
    store: emptyStore({
      decisions: [{
        id: "d-late",
        updatedAt: "2026-11-06T12:00:00.000Z",
        ask: {
          party: "OPS",
          scriptTemplate: "达人确认{price}合作，请问是否确认推进。",
          facts: [{ kind: "EXTERNAL_PRICE", value: "100" }],
        },
      }],
    }),
    cursor: again.cursor,
    pageSize: 20,
    now: "2026-11-06T12:00:00.000Z",
  });
  const added = filled.records.filter((record) => recordText(record).startsWith("[给客户]"));
  assert.equal(added.length, 1);
  assert.match(recordText(added[0]), /达人确认100合作/);
  const rewritten = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "FOLLOWING",
      reviewNeeded: true,
      reviewAt: "2026-11-06T09:30:00.000Z",
      externalQuote: 100,
    }),
    project: project(),
    store: emptyStore({
      decisions: [{
        id: "d-late",
        updatedAt: "2026-11-06T13:00:00.000Z",
        ask: {
          party: "OPS",
          scriptTemplate: "达人改口了，请问是否继续。",
        },
      }],
    }),
    cursor: filled.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  assert.equal(rewritten.records.some((record) => record.external_id.includes(":notice-")), false);

  const nextRound = await advanceDelivery({
    orderId: "a",
    order: order({
      status: "FOLLOWING",
      reviewNeeded: true,
      reviewAt: "2026-11-07T01:00:00.000Z",
      reviewReason: "又一次转人工",
      sharedScene: "SCHEDULE",
    }),
    project: project(),
    store: emptyStore(),
    cursor: filled.cursor,
    pageSize: 20,
    now: "2026-11-07T01:00:00.000Z",
  });
  const freshNotices = nextRound.records.filter((record) => record.external_id.includes(":notice-") && record.operation !== "tombstone");
  assert.equal(freshNotices.some((record) => record.external_id.endsWith("-ops")), true);
  assert.equal(freshNotices.some((record) => record.external_id.endsWith("-customer")), true);
  assert.equal(nextRound.records.some((record) => record.operation === "tombstone"), false);
});

test("older influencer mail is read once even when the live watermark is already ahead", async () => {
  const cursor = emptyOrderCursor();
  cursor.stage = "live";
  cursor.face = 1;
  cursor.watermark = "2026-11-06T12:00:00.000Z";
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ campaignId: "" }),
    project: project(),
    store: emptyStore({
      mails: [{
        id: "m-old",
        folder: "INBOX",
        from: "达人",
        subject: "旧邮件",
        content: "还在",
        sentDate: "2026-01-01T00:00:00.000Z",
        projectFieldId: "a",
      }],
    }),
    cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  assert.equal(page.records.some((record) => record.external_id.includes(":mail-m-old")), true);
  assert.equal(page.cursor.mailRewind, "done");
});

test("a tracking number is written on the order card and revised when it changes", async () => {
  const first = await runUntilLive(order({ trackingNumber: "SF1234567890" }), project());
  const card = first.records.find((record) => record.external_id.endsWith(":context"));
  assert.match(recordText(card), /物流单号：SF1234567890/);
  const quiet = await advanceDelivery({
    orderId: "a",
    order: order({ trackingNumber: "SF1234567890" }),
    project: project(),
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T12:00:00.000Z",
  });
  assert.equal(quiet.records.some((record) => record.external_id.endsWith(":context")), false);
  const changed = await advanceDelivery({
    orderId: "a",
    order: order({ trackingNumber: "YT998877" }),
    project: project(),
    store: emptyStore(),
    cursor: quiet.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  const revised = changed.records.find((record) => record.operation === "revise" && record.external_id.endsWith(":context"));
  assert.match(recordText(revised), /物流单号：YT998877/);
});

test("a changed project brief revises the one order context card", async () => {
  const first = await runUntilLive(order(), project({ briefText: "旧 brief" }));
  assert.equal(first.records.some((record) => record.external_id.endsWith(":context")), true);
  const second = await advanceDelivery({
    orderId: "a",
    order: order(),
    project: project({ briefText: "新 brief", updatedTime: "2026-11-06T13:00:00.000Z" }),
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  const revised = second.records.find((record) => record.operation === "revise" && record.external_id.endsWith(":context"));
  assert.ok(revised);
  assert.match(recordText(revised), /brief：新 brief/);
  assert.equal(second.records.some((record) => record.external_id.includes(":context-")), false);
});

test("whether the project requires a sample is written on the order card and revised when it changes", async () => {
  const first = await runUntilLive(order(), project({ requireSample: false }));
  const card = first.records.find((record) => record.external_id.endsWith(":context"));
  assert.match(recordText(card), /是否寄样：否/);
  const quiet = await advanceDelivery({
    orderId: "a",
    order: order(),
    project: project({ requireSample: false }),
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T12:00:00.000Z",
  });
  assert.equal(quiet.records.some((record) => record.external_id.endsWith(":context")), false);
  const changed = await advanceDelivery({
    orderId: "a",
    order: order(),
    project: project({ requireSample: true, updatedTime: "2026-11-06T13:00:00.000Z" }),
    store: emptyStore(),
    cursor: quiet.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  const revised = changed.records.find((record) => record.operation === "revise" && record.external_id.endsWith(":context"));
  assert.match(recordText(revised), /是否寄样：是/);
  assert.equal("require_sample" in recordSurface(revised).conversation_attributes, false);
});

test("an extra order context card is removed and folded back into the original", async () => {
  const cursor = {
    ...emptyOrderCursor(),
    stage: "live",
    face: 4,
    status: "FOLLOWING",
    projectFp: "stale",
    fp: {
      context: "old",
      "context-20261124060538298": "old-extra",
    },
  };
  const page = await advanceDelivery({
    orderId: "a",
    order: order({ selectedRemark: "直接推进", targetBargainPrice: "250 USD" }),
    project: project(),
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-07T10:00:00.000Z",
  });
  const dropped = page.records.find((record) => record.external_id.includes(":context-"));
  assert.equal(dropped.operation, "tombstone");
  const card = page.records.find((record) => record.external_id.endsWith(":context") && record.operation !== "tombstone");
  assert.equal(card.operation, "revise");
  assert.match(recordText(card), /选中备注：直接推进/);
  assert.match(recordText(card), /内部砍价价格：250 USD/);
  assert.equal(page.cursor.fp["context-20261124060538298"], undefined);
  assert.equal(page.records.filter((record) => String(record.external_id).includes(":context") && record.operation !== "tombstone").length, 1);

  const again = await advanceDelivery({
    orderId: "a",
    order: order({ selectedRemark: "直接推进", targetBargainPrice: "250 USD" }),
    project: project(),
    store: emptyStore(),
    cursor: page.cursor,
    pageSize: 20,
    now: "2026-11-07T11:00:00.000Z",
  });
  assert.equal(again.records.some((record) => String(record.external_id).includes(":context")), false);
});

test("poll hint stays in backfill until the order page is finished", () => {
  assert.deepEqual(deliveryPollHint(true), { live_seeded: true, history_pending: true });
  assert.deepEqual(deliveryPollHint(false), { live_seeded: true, history_pending: false });
});

test("a later live poll keeps the further history cursor", () => {
  resetDeliveryCursorMemory();
  setDeliveryCursorDir(mkdtempSync(join(tmpdir(), "crm-cursors-")));
  const key = "inst:a";
  const early = JSON.stringify({ ...emptyOrderCursor(), seq: 1, stage: "mails" });
  const later = JSON.stringify({ ...emptyOrderCursor(), seq: 4, stage: "live" });
  rememberDeliveryCursor(key, later);
  assert.equal(parseOrderCursor(selectStoredCursor(key, early)).seq, 4);
  assert.equal(parseOrderCursor(selectStoredCursor(key, early)).stage, "live");
  assert.equal(parseOrderCursor(selectStoredCursor(key, later)).seq, 4);

  resetDeliveryCursorMemory();
  assert.equal(parseOrderCursor(selectStoredCursor(key, early)).stage, "live");
  rememberDeliveryCursor(key, early);
  assert.equal(parseOrderCursor(selectStoredCursor(key, early)).stage, "live");
});

test("a finished history cursor is kept when the live cursor is still on mails", () => {
  resetDeliveryCursorMemory();
  setDeliveryCursorDir(mkdtempSync(join(tmpdir(), "crm-cursors-")));
  const early = JSON.stringify({ ...emptyOrderCursor(), seq: 2, stage: "mails" });
  const later = JSON.stringify({ ...emptyOrderCursor(), seq: 9, stage: "live" });
  rememberFurtherHistory({
    installationId: "inst",
    streamKey: "crm-delivery:order-a",
    streamPrefix: "crm-delivery:",
    liveCursor: early,
    historyCursor: later,
  });
  resetDeliveryCursorMemory();
  assert.equal(parseOrderCursor(selectStoredCursor("inst:order-a", early)).stage, "live");

  rememberFurtherHistory({
    installationId: "inst",
    streamKey: "crm-delivery:order-b",
    streamPrefix: "crm-delivery:",
    liveCursor: later,
    historyCursor: early,
  });
  assert.equal(selectStoredCursor("inst:order-b", undefined), undefined);
});

async function advanceUntilSettled(row) {
  let cursor = emptyOrderCursor();
  let last = null;
  for (let i = 0; i < 12; i += 1) {
    last = await advanceDelivery({
      orderId: "a",
      order: row,
      project: null,
      store: emptyStore(),
      cursor,
      pageSize: 20,
      now: "2026-11-06T10:00:00.000Z",
    });
    cursor = last.cursor;
    if (last.wroteEnd || last.cursor.ended) {
      return last;
    }
  }
  return last;
}

test("an AI review change log is written as result, score, request, and response", async () => {
  const fit = formatReviewChange({
    fieldName: "influencerFitAutoInternalReview",
    newValue: JSON.stringify({
      decision: "REJECTED",
      reviewComment: "报价偏高",
      token: "secret-token",
      userMessage: JSON.stringify({
        clientRequirement: "要美妆",
        influencerInfo: {
          platform: "小红书",
          nickname: "甲",
          email: "hidden@example.com",
          follower: 1000,
          externalQuote: 80,
          currency: "USD",
          inputUrl: "https://example/video",
        },
      }),
      agentResponse: JSON.stringify({
        confidence: 0.82,
        summary: "不匹配",
        recommendation: "换人",
        evaluations: [{
          overallScore: 41,
          dimensionScores: { price: { analysis: "报价高于预算" } },
        }],
      }),
    }),
  });
  assert.match(fit, /结果：不通过/);
  assert.match(fit, /评分：41/);
  assert.match(fit, /置信度：0.82/);
  assert.match(fit, /请求/);
  assert.match(fit, /项目需求：要美妆/);
  assert.match(fit, /返回/);
  assert.match(fit, /价格：报价高于预算/);
  assert.equal(fit.includes("hidden@example.com"), false);
  assert.equal(fit.includes("secret-token"), false);

  const orderReview = formatReviewChange({
    fieldName: "regenicOrderInternalReview",
    newValue: JSON.stringify({
      reviewResult: "REJECTED",
      reviewComment: "脚本不符合",
      previousStatus: "FOLLOWING",
      token: "secret-token",
      reportingOperationsUserId: "user-1",
    }),
  });
  assert.match(orderReview, /结果：不通过/);
  assert.match(orderReview, /之前状态：跟进中/);
  assert.match(orderReview, /说明：脚本不符合/);
  assert.equal(orderReview.includes("评分"), false);
  assert.equal(orderReview.includes("secret-token"), false);
  assert.equal(orderReview.includes("user-1"), false);

  const synced = await runUntilLive(
    order({ status: "BARGAINING" }),
    project(),
    emptyStore({
      logs: [{
        id: "log1",
        logTime: "2026-11-06T09:00:00.000Z",
        operatorName: "内审",
        changes: [{
          fieldName: "influencerFitAutoInternalReview",
          newValue: JSON.stringify({
            decision: "APPROVED",
            agentResponse: JSON.stringify({
              evaluations: [{ overallScore: 88 }],
            }),
          }),
        }],
      }],
    }),
  );
  const written = synced.records.find((record) => record.external_id === "a:log-log1");
  assert.ok(written);
  assert.match(recordText(written), /结果：通过/);
  assert.match(recordText(written), /评分：88/);
});

test("an ended order rewrites an old AI review once", async () => {
  const store = emptyStore({
    logs: [{
      id: "log1",
      logTime: "2026-11-06T09:00:00.000Z",
      operatorName: "内审",
      changes: [{
        fieldName: "influencerFitAutoInternalReview",
        newValue: JSON.stringify({
          decision: "REJECTED",
          agentResponse: JSON.stringify({
            evaluations: [{ overallScore: 41 }],
          }),
        }),
      }],
    }],
  });
  const cursor = parseOrderCursor(JSON.stringify({
    ...emptyOrderCursor(),
    stage: "live",
    ended: true,
    status: "ABANDONED",
    face: 4,
    seq: 3,
    fp: { "log-log1": "old" },
  }));
  const first = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store,
    cursor,
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const rewritten = first.records.find((record) => record.external_id === "a:log-log1");
  assert.equal(rewritten?.operation, "revise");
  assert.match(recordText(rewritten), /评分：41/);
  assert.equal(first.cursor.logText, 1);

  const second = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true }),
    project: null,
    store,
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(second.records.length, 0);
});

test("an ended delivery thread is hidden once and shown again when it reopens", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-fold-"));
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  const key = deliveryCursorKey("fold-install", "order-1");
  rememberDeliveryCursor(key, JSON.stringify({
    ...emptyOrderCursor(),
    stage: "live",
    ended: true,
    status: "ABANDONED",
    seq: 4,
    logText: 1,
  }));
  const writes = [];
  setThreadFoldClient({
    async read() {
      return { found: true, hidden: writes.at(-1)?.hidden === true, version: writes.length };
    },
    async write(_threadId, hidden, version) {
      writes.push({ hidden, version });
      return "ok";
    },
  });
  try {
    await settleEndedThread("fold-install", "order-1", "ABANDONED");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].hidden, true);
    assert.equal(parseOrderCursor(selectStoredCursor(key, undefined)).folded, true);
    await settleEndedThread("fold-install", "order-1", undefined);
    assert.equal(writes.length, 1);
    assert.equal(parseOrderCursor(selectStoredCursor(key, undefined)).folded, true);
    await settleEndedThread("fold-install", "order-1", "ABANDONED");
    assert.equal(writes.length, 1);
    await settleEndedThread("fold-install", "order-1", "FOLLOWING");
    assert.equal(writes.length, 1);
    assert.equal(parseOrderCursor(selectStoredCursor(key, undefined)).folded, true);
    rememberDeliveryCursor(key, JSON.stringify({
      ...parseOrderCursor(selectStoredCursor(key, undefined)),
      ended: false,
      status: "FOLLOWING",
    }));

    await settleEndedThread("fold-install", "order-1", "FOLLOWING");
    assert.equal(writes.length, 2);
    assert.equal(writes[1].hidden, false);
    assert.equal(parseOrderCursor(selectStoredCursor(key, undefined)).folded, false);
  } finally {
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("leaving the delivery view stays hidden even when the workflow status is still open", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-fold-left-"));
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  const key = deliveryCursorKey("fold-left", "order-1");
  rememberDeliveryCursor(key, JSON.stringify({
    ...emptyOrderCursor(),
    stage: "live",
    ended: true,
    status: "NOT_IN_DELIVERY_VIEW",
    folded: true,
    seq: 4,
  }));
  const writes = [];
  setThreadFoldClient({
    async read() {
      return { found: true, hidden: writes.at(-1)?.hidden === true, version: writes.length };
    },
    async write(_threadId, hidden, version) {
      writes.push({ hidden, version });
      return "ok";
    },
  });
  try {
    await settleEndedThread("fold-left", "order-1", "FOLLOWING");
    assert.equal(writes.length, 0);
    assert.equal(parseOrderCursor(selectStoredCursor(key, undefined)).folded, true);
    rememberDeliveryCursor(key, JSON.stringify({
      ...parseOrderCursor(selectStoredCursor(key, undefined)),
      folded: false,
    }));
    await settleEndedThread("fold-left", "order-1", "FOLLOWING");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].hidden, true);
    assert.equal(parseOrderCursor(selectStoredCursor(key, undefined)).folded, true);
    rememberDeliveryCursor(key, JSON.stringify({
      ...parseOrderCursor(selectStoredCursor(key, undefined)),
      ended: true,
      status: "ABANDONED",
      folded: true,
    }));
    await settleEndedThread("fold-left", "order-1", "FOLLOWING");
    assert.equal(writes.length, 1);
    assert.equal(parseOrderCursor(selectStoredCursor(key, undefined)).folded, true);
  } finally {
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing thread is left alone and a failed hide is tried again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-fold-retry-"));
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  const key = deliveryCursorKey("fold-retry", "order-1");
  rememberDeliveryCursor(key, JSON.stringify({
    ...emptyOrderCursor(),
    stage: "live",
    ended: true,
    status: "DELETED",
    seq: 2,
  }));
  setThreadFoldClient({
    async read() {
      return { found: false, hidden: false, version: 0 };
    },
    async write() {
      return "failed";
    },
  });
  try {
    await settleEndedThread("fold-retry", "order-1", undefined);
    assert.equal(parseOrderCursor(selectStoredCursor(key, undefined)).folded, undefined);
    setThreadFoldClient({
      async read() {
        return { found: true, hidden: false, version: 1 };
      },
      async write() {
        return "failed";
      },
    });
    await assert.rejects(() => settleEndedThread("fold-retry", "order-1", undefined), /会话显示没有改成/);
    assert.notEqual(parseOrderCursor(selectStoredCursor(key, undefined)).folded, true);
  } finally {
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an order still in the delivery view is outside the selected statuses only when its status is not selected", () => {
  const selected = ["FOLLOWING", "NEGOTIATING", "BARGAINING"];
  assert.equal(stillOpenOutsideStatus(order({ status: "等待地址" }), selected), true);
  assert.equal(stillOpenOutsideStatus(order({ status: "BARGAINING" }), selected), false);
  assert.equal(stillOpenOutsideStatus(order({ status: "ABANDONED" }), selected), false);
  assert.equal(stillOpenOutsideStatus(order({ status: "已放弃" }), selected), false);
  assert.equal(stillOpenOutsideStatus(order({ status: "已完结" }), selected), false);
  assert.equal(stillOpenOutsideStatus(order({ status: "WAITING_ADDRESS", inDeliveryView: false }), selected), false);
  assert.equal(stillOpenOutsideStatus(order({ status: "WAITING_ADDRESS", isDeleted: true }), selected), false);
  assert.equal(stillOpenOutsideStatus(null, selected), false);
  const open = order({ status: "等待地址" });
  const following = order({ status: "FOLLOWING" });
  assert.equal(goneAction({ selection: "status", brandIds: ["b1"], scope: "in", order: open, selected }), "watch");
  assert.equal(goneAction({ selection: "status", brandIds: ["b1"], scope: "in", order: order({ status: "ABANDONED" }), selected }), "sync");
  assert.equal(goneAction({ selection: "status", brandIds: ["b1"], scope: "out", order: following, selected }), "drop");
  assert.equal(goneAction({ selection: "status", brandIds: ["b1"], scope: "out", order: open, selected }), "drop");
  assert.equal(goneAction({ selection: "status", brandIds: [], scope: "in", order: following, selected }), "drop");
  assert.equal(goneAction({ selection: "status", brandIds: ["b1"], scope: "missing", order: null, selected }), "sync");
  assert.equal(goneAction({ selection: "all", brandIds: ["b1"], scope: "out", order: following, selected }), "sync");
  assert.equal(orderNeedsClose(order({ status: "ABANDONED" })), true);
  assert.equal(orderNeedsClose(order({ status: "等待地址" })), false);
  assert.equal(orderNeedsClose(null), true);
  assert.equal(keepInDirectory({ action: "watch", order: open, endWritten: false }), true);
  assert.equal(keepInDirectory({ action: "watch", order: open, endWritten: true }), true);
  assert.equal(keepInDirectory({ action: "sync", order: order({ status: "ABANDONED" }), endWritten: false }), true);
  assert.equal(keepInDirectory({ action: "sync", order: order({ status: "ABANDONED" }), endWritten: true }), false);
  assert.equal(keepInDirectory({ action: "drop", order: following, endWritten: false }), false);
  assert.equal(keepInDirectory({ action: "sync", order: following, endWritten: false }), false);
});

test("collection records are written, revised, and removed with the order", async () => {
  const row = {
    customerRecordId: "cust-1",
    date: "2026-11-02T00:00:00.000Z",
    amount: 10000,
    status: "COLLECTED",
    method: "银行",
    operatorName: "李四",
    remark: "第一笔",
  };
  const cursor = { ...emptyOrderCursor(), stage: "live", face: 4, status: "FOLLOWING" };
  const first = await advanceDelivery({
    orderId: "a",
    order: order({ collections: [row] }),
    project: null,
    store: emptyStore(),
    cursor,
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const created = first.records.find((record) => String(record.external_id).includes(":collect-"));
  assert.equal(created.operation, "create");
  assert.equal(recordSpeaker(created), "回款");
  assert.match(recordText(created), /回款日期：2026-11-02/);
  assert.match(recordText(created), /回款金额：10000/);
  assert.match(recordText(created), /回款状态：已回款/);
  assert.match(recordText(created), /回款方式：银行/);
  assert.match(recordText(created), /操作人：李四/);

  const quiet = await advanceDelivery({
    orderId: "a",
    order: order({ collections: [row] }),
    project: null,
    store: emptyStore(),
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(quiet.records.some((record) => String(record.external_id).includes(":collect-")), false);

  const changed = await advanceDelivery({
    orderId: "a",
    order: order({ collections: [{ ...row, amount: 8000, status: "COLLECTING" }] }),
    project: null,
    store: emptyStore(),
    cursor: quiet.cursor,
    pageSize: 20,
    now: "2026-11-06T12:00:00.000Z",
  });
  const revised = changed.records.find((record) => String(record.external_id).includes(":collect-"));
  assert.equal(revised.operation, "revise");
  assert.equal(revised.external_id, created.external_id);
  assert.match(recordText(revised), /回款金额：8000/);
  assert.match(recordText(revised), /回款状态：回款中/);

  const removed = await advanceDelivery({
    orderId: "a",
    order: order({ collections: [] }),
    project: null,
    store: emptyStore(),
    cursor: changed.cursor,
    pageSize: 20,
    now: "2026-11-06T13:00:00.000Z",
  });
  const tomb = removed.records.find((record) => String(record.external_id).includes(":collect-"));
  assert.equal(tomb.operation, "tombstone");
  assert.equal(tomb.external_id, created.external_id);
});

test("an already ended order still writes collection records", async () => {
  const settled = await advanceUntilSettled(order({ status: "ABANDONED", inDeliveryView: true }));
  assert.equal(settled.cursor.ended, true);
  const row = {
    customerRecordId: "cust-ended",
    date: "2026-11-02T00:00:00.000Z",
    amount: 3000,
    status: "COLLECTED",
  };
  const synced = await advanceDelivery({
    orderId: "a",
    order: order({ status: "ABANDONED", inDeliveryView: true, collections: [row] }),
    project: null,
    store: emptyStore(),
    cursor: settled.cursor,
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  const created = synced.records.find((record) => String(record.external_id).includes(":collect-"));
  assert.equal(created.operation, "create");
  assert.match(recordText(created), /回款金额：3000/);
});

test("a new order found during recheck is pushed before the rest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-push-yield-"));
  setPushStateDir(dir);
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  resetPushState();
  const id = `push-yield-${process.pid}`;
  rememberPushedIds("crm-delivery", ["r1", "r2"]);
  const read = [];
  let lists = 0;
  setThreadFoldClient({
    async read() {
      return { found: false, hidden: false, version: 0 };
    },
    async write() {
      return "ok";
    },
  });
  rememberPushHost(id, {
    push: async (_installation, batch) => ({
      installation_id: id,
      stream_key: batch.stream_key,
      batch_id: batch.batch_id,
      accepted_count: batch.events.length,
      duplicate_count: 0,
      quarantined_count: 0,
      retryable_count: 0,
      records: [],
    }),
  });
  startDeliveryPush({
    installation: {
      id,
      org_id: "local-owner",
      connector_type: "crm-delivery-sync",
      status: "enabled",
      config: {},
      created_at: "2026-11-20T00:00:00.000Z",
      updated_at: "v1",
    },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 1,
    listHeads: async () => {
      lists += 1;
      const rows = [
        { id: "r1", status: "FOLLOWING" },
        { id: "r2", status: "FOLLOWING" },
      ];
      if (lists >= 3) {
        rows.push({ id: "n1", status: "FOLLOWING" });
      }
      return rows;
    },
    readOrder: async (orderId) => {
      read.push(orderId);
      return { order: null, project: null, store: emptyStore() };
    },
  });
  try {
    const started = Date.now();
    while (!read.includes("r2") && Date.now() - started < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.deepEqual(read, ["r1", "n1", "r2"]);
  } finally {
    stopPush(id);
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    setPushStateDir();
    resetPushState();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a status leave stays on the seen list and keeps syncing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-push-gone-"));
  setPushStateDir(dir);
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  const leaveId = `push-leave-${process.pid}`;
  const hideId = `push-hide-${process.pid}`;
  const leavePath = join(dir, `${leaveId}.json`);
  writeFileSync(leavePath, JSON.stringify(["order-leave"]));
  const leaveStamp = statSync(leavePath).mtimeMs;
  writeFileSync(join(dir, `${hideId}.json`), JSON.stringify(["order-hide"]));
  rememberDeliveryCursor(deliveryCursorKey(hideId, "order-hide"), JSON.stringify({
    ...emptyOrderCursor(),
    stage: "live",
    ended: true,
    status: "DELETED",
    seq: 1,
  }));
  let leaveReads = 0;
  setThreadFoldClient({
    async read() {
      return { found: true, hidden: false, version: 1 };
    },
    async write() {
      return "failed";
    },
  });
  rememberPushHost(hideId, {
    push: async (_installation, batch) => ({
      installation_id: hideId,
      stream_key: batch.stream_key,
      batch_id: batch.batch_id,
      accepted_count: batch.events.length,
      duplicate_count: 0,
      quarantined_count: 0,
      retryable_count: 0,
      records: [],
    }),
  });
  const installation = {
    org_id: "local-owner",
    connector_type: "crm-delivery-sync",
    status: "enabled",
    config: {},
    created_at: "2026-11-20T00:00:00.000Z",
  };
  startDeliveryPush({
    installation: { ...installation, id: leaveId },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 1,
    listHeads: async () => [],
    readOrder: async () => {
      leaveReads += 1;
      return { order: null, project: null, store: emptyStore() };
    },
    skipGone: async () => "watch",
  });
  startDeliveryPush({
    installation: { ...installation, id: hideId },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 1,
    listHeads: async () => [],
    readOrder: async () => ({ order: null, project: null, store: emptyStore() }),
  });
  try {
    const started = Date.now();
    let left = "";
    let hidden = "";
    while (Date.now() - started < 2500 && (statSync(leavePath).mtimeMs === leaveStamp || hidden !== "[\"order-hide\"]")) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      left = readFileSync(leavePath, "utf8");
      hidden = readFileSync(join(dir, `${hideId}.json`), "utf8");
    }
    assert.equal(left, "[\"order-leave\"]");
    assert.ok(leaveReads > 0);
    assert.equal(hidden, "[\"order-hide\"]");
    assert.notEqual(parseOrderCursor(selectStoredCursor(deliveryCursorKey(hideId, "order-hide"), undefined)).folded, true);
  } finally {
    stopPush(leaveId);
    stopPush(hideId);
    forgetPushHost(hideId);
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    setPushStateDir();
    resetPushState();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an interrupted round keeps paused orders, and a brand miss is dropped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-push-abort-"));
  setPushStateDir(dir);
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  const dropId = `push-drop-${process.pid}`;
  const abortId = `push-abort-${process.pid}`;
  const dropPath = join(dir, `${dropId}.json`);
  const abortPath = join(dir, `${abortId}.json`);
  writeFileSync(dropPath, JSON.stringify(["order-drop"]));
  writeFileSync(abortPath, JSON.stringify(["paused", "active"]));
  const abortStamp = statSync(abortPath).mtimeMs;
  let dropReads = 0;
  let activeStarted = false;
  let releaseActive = () => {};
  const activeGate = new Promise((resolve) => {
    releaseActive = resolve;
  });
  const installation = {
    org_id: "local-owner",
    connector_type: "crm-delivery-sync",
    status: "enabled",
    config: {},
    created_at: "2026-11-20T00:00:00.000Z",
  };
  setThreadFoldClient({
    async read() {
      return { found: false, hidden: false, version: 0 };
    },
    async write() {
      return "ok";
    },
  });
  startDeliveryPush({
    installation: { ...installation, id: dropId },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 1,
    listHeads: async () => [],
    readOrder: async () => {
      dropReads += 1;
      return { order: null, project: null, store: emptyStore() };
    },
    skipGone: async () => "drop",
  });
  startDeliveryPush({
    installation: { ...installation, id: abortId },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 1,
    listHeads: async () => [{ id: "active", status: "FOLLOWING" }],
    readOrder: async () => {
      activeStarted = true;
      await activeGate;
      return { order: null, project: null, store: emptyStore() };
    },
    skipGone: async () => "watch",
  });
  try {
    const started = Date.now();
    while (Date.now() - started < 2500 && (!activeStarted || readFileSync(dropPath, "utf8") !== "[]")) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.equal(readFileSync(dropPath, "utf8"), "[]");
    assert.equal(dropReads, 0);
    stopPush(abortId);
    releaseActive();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(readFileSync(abortPath, "utf8"), JSON.stringify(["paused", "active"]));
    assert.equal(statSync(abortPath).mtimeMs, abortStamp);
  } finally {
    releaseActive();
    stopPush(dropId);
    stopPush(abortId);
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    setPushStateDir();
    resetPushState();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ended orders stay in the push loop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-push-ended-"));
  setPushStateDir(dir);
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  const id = `push-ended-${process.pid}`;
  const read = [];
  setThreadFoldClient({
    async read() {
      return { found: false, hidden: false, version: 0 };
    },
    async write() {
      return "ok";
    },
  });
  startDeliveryPush({
    installation: {
      id,
      org_id: "local-owner",
      connector_type: "crm-delivery-sync",
      status: "enabled",
      config: {},
      created_at: "2026-11-20T00:00:00.000Z",
      updated_at: "v1",
    },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 1,
    listHeads: async () => [{ id: "order-ended", status: "ABANDONED" }],
    readOrder: async (orderId) => {
      read.push(orderId);
      return { order: null, project: null, store: emptyStore() };
    },
  });
  try {
    const started = Date.now();
    while (read.length === 0 && Date.now() - started < 2000) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.deepEqual(read, ["order-ended"]);
  } finally {
    stopPush(id);
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    setPushStateDir();
    resetPushState();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("critical kernel pressure pauses the push loop until memory recovers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-push-pressure-"));
  setPushStateDir(dir);
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  resetPushState();
  const id = `push-pressure-${process.pid}`;
  const read = [];
  let level = "critical";
  setThreadFoldClient({
    async read() {
      return { found: false, hidden: false, version: 0 };
    },
    async write() {
      return "ok";
    },
  });
  rememberPushHost(id, {
    pushPressure: () => level,
    push: async (_installation, batch) => ({
      installation_id: id,
      stream_key: batch.stream_key,
      batch_id: batch.batch_id,
      accepted_count: batch.events.length,
      duplicate_count: 0,
      quarantined_count: 0,
      retryable_count: 0,
      records: [],
    }),
  });
  startDeliveryPush({
    installation: {
      id,
      org_id: "local-owner",
      connector_type: "crm-delivery-sync",
      status: "enabled",
      config: {},
      created_at: "2026-11-20T00:00:00.000Z",
      updated_at: "v1",
    },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 1,
    listHeads: async () => [{ id: "order-pressure", status: "FOLLOWING" }],
    readOrder: async (orderId) => {
      read.push(orderId);
      return { order: null, project: null, store: emptyStore() };
    },
  });
  try {
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.deepEqual(read, []);
    level = "ok";
    const started = Date.now();
    while (read.length === 0 && Date.now() - started < 2500) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.deepEqual(read, ["order-pressure"]);
  } finally {
    stopPush(id);
    forgetPushHost(id);
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    setPushStateDir();
    resetPushState();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("eight failed writes stop the rest of the round", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-push-halt-"));
  setPushStateDir(dir);
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  resetPushState();
  const id = `push-halt-${process.pid}`;
  const read = [];
  const heads = Array.from({ length: 12 }, (_, index) => ({ id: `order-${index}`, status: "FOLLOWING" }));
  setThreadFoldClient({
    async read() {
      return { found: false, hidden: false, version: 0 };
    },
    async write() {
      return "ok";
    },
  });
  rememberPushHost(id, {
    push: async (_installation, batch) => ({
      installation_id: id,
      stream_key: batch.stream_key,
      batch_id: batch.batch_id,
      accepted_count: 0,
      duplicate_count: 0,
      quarantined_count: 0,
      retryable_count: batch.events.length,
      records: [],
    }),
  });
  startDeliveryPush({
    installation: {
      id,
      org_id: "local-owner",
      connector_type: "crm-delivery-sync",
      status: "enabled",
      config: {},
      created_at: "2026-11-20T00:00:00.000Z",
      updated_at: "v1",
    },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 1,
    listHeads: async () => heads,
    readOrder: async (orderId) => {
      read.push(orderId);
      return { order: null, project: null, store: emptyStore() };
    },
  });
  try {
    const started = Date.now();
    while (read.length < 8 && Date.now() - started < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(read.length, 8);
    assert.deepEqual(read, heads.slice(0, 8).map((row) => row.id));
  } finally {
    stopPush(id);
    forgetPushHost(id);
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    setPushStateDir();
    resetPushState();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("empty successful checks do not reset the write-failure streak", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crm-push-streak-"));
  setPushStateDir(dir);
  setDeliveryCursorDir(dir);
  resetDeliveryCursorMemory();
  resetPushState();
  const id = `push-streak-${process.pid}`;
  const heads = [];
  const orders = new Map();
  for (let index = 0; index < 8; index += 1) {
    heads.push({ id: `fail-${index}`, status: "FOLLOWING" });
    heads.push({ id: `idle-${index}`, status: "FOLLOWING" });
    orders.set(`fail-${index}`, order({ id: `fail-${index}`, nickname: `败${index}` }));
    orders.set(`idle-${index}`, order({ id: `idle-${index}`, nickname: `闲${index}` }));
  }
  const read = [];
  let writesFail = false;
  setThreadFoldClient({
    async read() {
      return { found: false, hidden: false, version: 0 };
    },
    async write() {
      return "ok";
    },
  });
  rememberPushHost(id, {
    push: async (_installation, batch) => ({
      installation_id: id,
      stream_key: batch.stream_key,
      batch_id: batch.batch_id,
      accepted_count: writesFail ? 0 : batch.events.length,
      duplicate_count: 0,
      quarantined_count: 0,
      retryable_count: writesFail ? batch.events.length : 0,
      records: [],
    }),
  });
  startDeliveryPush({
    installation: {
      id,
      org_id: "local-owner",
      connector_type: "crm-delivery-sync",
      status: "enabled",
      config: {},
      created_at: "2026-11-20T00:00:00.000Z",
      updated_at: "v1",
    },
    intervalMs: 60_000,
    concurrency: 1,
    pageSize: 100,
    listHeads: async () => heads,
    readOrder: async (orderId) => {
      if (writesFail) {
        read.push(orderId);
      }
      const current = orders.get(orderId);
      const next = writesFail && orderId.startsWith("fail-")
        ? { ...current, nickname: `${current.nickname}改`, updatedTime: "2026-11-06T10:00:00.000Z" }
        : current;
      return { order: next, project: null, store: emptyStore() };
    },
  });
  try {
    const synced = Date.now();
    while (Date.now() - synced < 4000) {
      const done = heads.every((row) => selectStoredCursor(deliveryCursorKey(id, row.id), undefined));
      if (done) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(heads.every((row) => Boolean(selectStoredCursor(deliveryCursorKey(id, row.id), undefined))), true);
    writesFail = true;
    kickPush(id);
    const started = Date.now();
    while (!read.includes("fail-7") && Date.now() - started < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(read.includes("fail-7"), true);
    assert.equal(read.includes("idle-7"), false);
    assert.equal(read.filter((orderId) => orderId.startsWith("fail-")).length, 8);
  } finally {
    stopPush(id);
    forgetPushHost(id);
    setThreadFoldClient();
    resetDeliveryCursorMemory();
    setDeliveryCursorDir(join(homedir(), ".regenic", "crm-delivery-cursors"));
    setPushStateDir();
    resetPushState();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("push failures are logged at most once every few seconds", async () => {
  resetPushState();
  const installation = {
    id: "install-log",
    org_id: "local-owner",
    connector_type: "crm-delivery-sync",
    status: "enabled",
    config: {},
    created_at: "2026-11-17T00:00:00.000Z",
    updated_at: "2026-11-17T00:00:00.000Z",
  };
  const record = {
    schema_version: 1,
    source: "crm-delivery",
    external_id: "order:context",
    operation: "create",
    occurred_at: "2026-11-17T00:00:00.000Z",
    actor: { type: "assistant", id: "crm-delivery:assistant:订单" },
    content: [{ type: "text", text: "达人：甲" }],
  };
  const lines = [];
  const original = console.error;
  console.error = (...args) => {
    lines.push(args.map(String).join(" "));
  };
  rememberPushHost(installation.id, {
    push: async (_installation, batch) => ({
      installation_id: installation.id,
      stream_key: batch.stream_key,
      batch_id: batch.batch_id,
      accepted_count: 0,
      duplicate_count: 0,
      quarantined_count: 0,
      retryable_count: 1,
      records: [],
    }),
  });
  try {
    assert.equal(await submitPushBatch(installation, "crm-delivery:order", [record]), false);
    assert.equal(await submitPushBatch(installation, "crm-delivery:order", [record]), false);
    assert.equal(await submitPushBatch(installation, "crm-delivery:order", [record]), false);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /推送没有写完/);
    assert.match(lines[0], /retryable=1/);
  } finally {
    console.error = original;
    resetPushState();
  }
});

function order(extra = {}) {
  return {
    id: "a",
    projectId: "p1",
    campaignId: "camp",
    influencerId: "inf",
    nickname: "小明",
    platform: "小红书",
    bloggerLink: "https://example/xiaoming",
    externalQuote: 80,
    influencerQuote: 50,
    cooperationBenefits: "一条视频",
    bargainServiceFeeUsd: 12,
    status: "FOLLOWING",
    inDeliveryView: true,
    createdTime: "2026-11-01T00:00:00.000Z",
    updatedTime: "2026-11-06T09:00:00.000Z",
    follows: [],
    ...extra,
  };
}

function project(extra = {}) {
  return {
    id: "p1",
    name: "春季",
    briefText: "brief",
    benefits: "权益",
    demands: "需求",
    updatedTime: "2026-11-01T00:00:00.000Z",
    ...extra,
  };
}

function emptyStore(seed = {}) {
  const mails = seed.mails ?? [];
  const logs = seed.logs ?? [];
  const decisions = seed.decisions ?? [];
  return {
    async listOpenIds() {
      return [];
    },
    async readOrder() {
      return null;
    },
    async readProject() {
      return null;
    },
    async listMails(_order, query, limit) {
      return slicePage(mails, query, limit);
    },
    async listLogs(_orderId, query, limit) {
      return slicePage(logs, query, limit);
    },
    async listDecisions(_orderId, query, limit) {
      return slicePage(decisions, query, limit);
    },
  };
}

function slicePage(items, query, limit) {
  const filtered = items.filter((item) => {
    if (query.afterId && item.id <= query.afterId) {
      return false;
    }
    if (!query.since) {
      return true;
    }
    const time = item.sentDate || item.updatedTime || item.logTime || item.updatedAt || "";
    return time > query.since;
  });
  return { items: filtered.slice(0, limit), full: filtered.length > limit };
}

async function runUntilLive(orderDoc, projectDoc, store = emptyStore()) {
  let cursor = emptyOrderCursor();
  const records = [];
  for (let i = 0; i < 8; i += 1) {
    const advanced = await advanceDelivery({
      orderId: "a",
      order: orderDoc,
      project: projectDoc,
      store,
      cursor,
      pageSize: 20,
      now: "2026-11-06T10:00:00.000Z",
    });
    records.push(...advanced.records);
    cursor = parseOrderCursor(JSON.stringify(advanced.cursor));
    if (!advanced.hasMore) {
      return { records, cursor };
    }
  }
  throw new Error("poll did not finish");
}

function recordText(record) {
  const body = record?.content?.find((part) => part.role === "body");
  return body?.text ?? "";
}

function recordSurface(record) {
  const meta = record?.content?.find((part) => part.role === "metadata");
  return meta?.text ? JSON.parse(meta.text) : {};
}

function recordKind(record) {
  return recordSurface(record).kind;
}

function recordSpeaker(record) {
  return recordSurface(record).actor_label;
}
