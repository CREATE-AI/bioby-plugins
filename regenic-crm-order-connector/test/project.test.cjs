const assert = require("node:assert/strict");
const test = require("node:test");
const { conversationId } = require("@regenic/domain");
const { freshDirectoryMemory, listDirectoryPage, pageSelectedHeads } = require("../dist/directory");
const { crmProjectSyncDriver, projectInstallConfig, projectSelectionOf } = require("../dist/project-driver");
const { advanceProject, emptyProjectCursor, orderLine, parseProjectCursor } = require("../dist/project-sync");
const { advanceDelivery, emptyOrderCursor } = require("../dist/sync");
const { PROJECT_SOURCE, projectStreamKey } = require("../dist/locators");

test("project steps stay on the project conversation", () => {
  assert.equal(conversationId(PROJECT_SOURCE, "p1:order-a"), "crm-project:p1");
  assert.equal(conversationId(PROJECT_SOURCE, "p1:context"), "crm-project:p1");
});

test("project install keeps newest by default and only offers newest or all", () => {
  const config = projectInstallConfig({ mongo_uri: "mongodb://localhost:27017/crm" });
  assert.equal(config.selection, "recent");
  assert.deepEqual(config.brand_ids, []);
  assert.deepEqual(config.project_ids, []);
  assert.equal(config.recent_limit, 30);
  assert.equal(config.mongo_db, "crm");
  const all = projectInstallConfig({ mongo_db: "crm", selection: "all" });
  assert.equal(all.selection, "all");
  assert.equal(all.recent_limit, undefined);
  assert.equal(projectSelectionOf({ selection: "pick" }), "pick");
  assert.equal(projectSelectionOf({ selection: "nope" }), "recent");
  assert.throws(() => projectInstallConfig({ mongo_uri: "http://x" }), /连接串/);
  const catalog = crmProjectSyncDriver.installCatalog();
  assert.equal(catalog.form_version, 2);
  const selection = catalog.fields.find((field) => field.key === "selection");
  assert.deepEqual(selection.options.map((option) => option.value), ["pick", "recent", "all"]);
  assert.equal(selection.default, "recent");
  assert.equal(catalog.fields.find((field) => field.key === "mongo_uri").widget, "text");
  assert.equal(catalog.fields.find((field) => field.key === "mongo_uri").secret, undefined);
  const brands = catalog.fields.find((field) => field.key === "brand_ids");
  assert.equal(brands.multiple, true);
  assert.equal(brands.widget, "multi_select");
  assert.equal(catalog.fields.some((field) => field.key === "all_brands"), false);
  assert.deepEqual(brands.options_depends_on, ["mongo_uri", "mongo_db"]);
  assert.equal(brands.visible_when, undefined);
  const everyBrand = projectInstallConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    brand_ids: ["*", "b1"],
    brand_names: "全部品牌,甲",
  });
  assert.equal(everyBrand.all_brands, true);
  assert.deepEqual(everyBrand.brand_ids, ["*"]);
  assert.deepEqual(everyBrand.brand_names, ["全部品牌"]);
  const switched = projectInstallConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    all_brands: true,
    brand_ids: ["b1"],
  });
  assert.equal(switched.all_brands, undefined);
  assert.deepEqual(switched.brand_ids, ["b1"]);
  const pickedBesideAll = projectInstallConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    all_brands: false,
    brand_ids: ["*", "b1"],
  });
  assert.equal(pickedBesideAll.all_brands, true);
  assert.deepEqual(pickedBesideAll.brand_ids, ["*"]);
  const rememberedAll = projectInstallConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    all_brands: true,
    brand_ids: [],
  });
  assert.equal(rememberedAll.all_brands, true);
  assert.deepEqual(rememberedAll.brand_ids, ["*"]);
  const projects = catalog.fields.find((field) => field.key === "project_ids");
  assert.equal(projects.widget, "multi_select");
  assert.equal(projects.required, true);
  assert.deepEqual(projects.visible_when, { field: "selection", value: "pick" });
  assert.deepEqual(projects.options_depends_on, ["mongo_uri", "mongo_db", "brand_ids"]);
  assert.throws(() => projectInstallConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    selection: "pick",
  }), /至少选一个项目/);
  const scoped = projectInstallConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    selection: "pick",
    brand_ids: ["b1"],
    project_ids: ["p1", "p1", " p2 "],
    project_names: "春季,夏季",
    recent_limit: 20,
  });
  assert.equal(scoped.selection, "pick");
  assert.deepEqual(scoped.project_ids, ["p1", "p2"]);
  assert.deepEqual(scoped.project_names, ["春季", "夏季"]);
  assert.equal(scoped.recent_limit, undefined);
  const recent = projectInstallConfig({
    mongo_uri: "mongodb://localhost:27017/crm",
    selection: "recent",
    project_ids: ["p1"],
  });
  assert.deepEqual(recent.project_ids, []);
  assert.equal(catalog.install_confirm.when.value, "all");
});

test("project driver only owns project conversations", () => {
  const installation = { id: "i", org_id: "o", connector_type: "crm-project-sync", status: "enabled", config: {} };
  assert.equal(crmProjectSyncDriver.matchesThread(installation, { source: "crm-project", target: "p1" }), true);
  assert.equal(crmProjectSyncDriver.matchesThread(installation, { source: "crm-delivery", target: "a" }), false);
  const fields = crmProjectSyncDriver.subjectCatalog().conversation_fields;
  assert.deepEqual(
    fields.map((field) => [field.key, field.type ?? "text"]),
    [["project_name", "text"], ["project_level", "enum"], ["response_level", "text"], ["project_status", "enum"], ["require_sample", "enum"]],
  );
  assert.deepEqual(
    fields.find((field) => field.key === "project_status").options.map((option) => option.value),
    ["DRAFT", "IN_PROGRESS", "PAUSED", "ENDED"],
  );
  assert.deepEqual(
    fields.find((field) => field.key === "require_sample").options.map((option) => option.value),
    ["YES", "NO"],
  );
});

test("a new project writes info, status and its in-delivery orders, not project logs", async () => {
  const store = projectStore({
    orders: [orderRow("a", { status: "VIDEO_DRAFT_REVIEWING" }), orderRow("b", { nickname: "小红", status: "FOLLOWING" })],
  });
  const { records, cursor } = await runUntilLive(projectInfo(), store);
  const byStep = new Map(records.map((record) => [record.external_id.split(":")[1], record]));
  const context = recordText(byStep.get("context"));
  assert.equal(recordSurface(byStep.get("context")).conversation_label, "项目-春季");
  assert.deepEqual(recordSurface(byStep.get("context")).conversation_attributes, {
    project_name: "春季",
    project_level: "MEDIUM",
    response_level: "极高响应、高响应",
    project_status: "IN_PROGRESS",
    require_sample: "NO",
  });
  assert.match(context, /项目：春季/);
  assert.match(context, /项目 ID：p1/);
  assert.match(context, /是否寄样：否/);
  assert.match(context, /平台：Instagram、TikTok/);
  assert.match(context, /总预算：1000 USD/);
  assert.match(context, /对接群：飞书 · 春季客户群/);
  assert.match(context, /项目权益：一条视频/);
  assert.doesNotMatch(context, /截止日期/);
  assert.match(recordText([...byStep.entries()].find(([key]) => key.startsWith("status-"))[1]), /项目状态：进行中/);
  assert.equal(records.some((record) => record.external_id.includes(":log-")), false);
  const orderA = recordText(byStep.get("order-a"));
  assert.match(orderA, /交付状态：视频草稿审核/);
  assert.match(orderA, /订单会话：crm-delivery:a/);
  assert.doesNotMatch(orderA, /达人报价/);
  assert.deepEqual(cursor.orders, ["a", "b"]);
  assert.equal(records.every((record) => recordSurface(record).actor_label !== "系统"), true);
  const inbox = records.find((record) => record.external_id === "p1:inbox");
  assert.equal(recordSurface(inbox).kind, "user");
  assert.match(recordText(inbox), /收件箱/);
});

test("a project order line keeps the delivery status and skips awaiting customer feedback", () => {
  const line = orderLine(orderRow("a", { status: "FOLLOWING", awaitingCustomerFeedback: true }));
  assert.match(line, /交付状态：跟进中/);
  assert.doesNotMatch(line, /待客户反馈/);
  assert.match(line, /订单会话：crm-delivery:a/);
});

test("later polls add a status message and update order lines, not project logs", async () => {
  const store = projectStore({ orders: [orderRow("a"), orderRow("b")] });
  const first = await runUntilLive(projectInfo(), store);
  store.orders = [orderRow("a", { status: "PENDING_PUBLISH" }), orderRow("c", { nickname: "小刚" })];
  store.rows.set("b", orderRow("b", { status: "SETTLED_COMPLETED", inDeliveryView: false }));
  const next = await advanceProject({
    projectId: "p1",
    project: projectInfo({ status: "PAUSED", demands: "新需求", updatedTime: "2026-11-08T00:00:00.000Z" }),
    store,
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-08T00:00:00.000Z",
  });
  const steps = next.records.map((record) => [record.external_id.split(":")[1], record]);
  const find = (prefix) => steps.find(([key]) => key.startsWith(prefix))?.[1];
  assert.match(recordText(find("context-")), /项目信息有更新[\s\S]*需求：新需求/);
  assert.equal("conversation_attributes" in recordSurface(find("context-")), false);
  const card = steps.find(([key]) => key === "context")?.[1];
  assert.equal(card.operation, "revise");
  assert.equal(card.occurred_at, first.records.find((record) => record.external_id === "p1:context").occurred_at);
  assert.equal(recordSurface(card).conversation_attributes.project_status, "PAUSED");
  assert.equal(recordText(find("status-")), "项目状态：进行中 → 暂停");
  assert.equal(next.records.some((record) => record.external_id.includes(":log-")), false);
  assert.equal(find("order-a").operation, "revise");
  assert.match(recordText(find("order-a")), /待发布/);
  assert.equal(find("order-b").operation, "revise");
  assert.match(recordText(find("order-b")), /已结清（已不在交付视图）/);
  assert.equal(find("order-c").operation, "create");
  assert.deepEqual(next.cursor.orders, ["a", "c"]);

  const quiet = await advanceProject({
    projectId: "p1",
    project: projectInfo({ status: "PAUSED", demands: "新需求", updatedTime: "2026-11-08T00:00:00.000Z" }),
    store,
    cursor: parseProjectCursor(JSON.stringify(next.cursor)),
    pageSize: 20,
    now: "2026-11-08T01:00:00.000Z",
  });
  assert.equal(quiet.records.length, 0);
});

test("a project card already in the conversation is rewritten once with its fields", async () => {
  const store = projectStore({ orders: [orderRow("a")] });
  const first = await runUntilLive(projectInfo(), store);
  delete first.cursor.attrFp;
  const filled = await advanceProject({
    projectId: "p1",
    project: projectInfo(),
    store,
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-07T00:00:00.000Z",
  });
  const context = filled.records.find((record) => record.external_id === "p1:context");
  assert.equal(context.operation, "revise");
  assert.equal(context.occurred_at, first.records.find((record) => record.external_id === "p1:context").occurred_at);
  assert.equal(recordSurface(context).conversation_attributes.project_name, "春季");
  assert.equal(filled.records.some((record) => record.external_id.includes(":context-")), false);
  const quiet = await advanceProject({
    projectId: "p1",
    project: projectInfo(),
    store,
    cursor: parseProjectCursor(JSON.stringify(filled.cursor)),
    pageSize: 20,
    now: "2026-11-07T01:00:00.000Z",
  });
  assert.equal(quiet.records.length, 0);
});

test("turning sample shipping on appends the updated project info", async () => {
  const store = projectStore({ orders: [orderRow("a")] });
  const first = await runUntilLive(projectInfo(), store);
  const next = await advanceProject({
    projectId: "p1",
    project: projectInfo({ requireSample: true, updatedTime: "2026-11-08T00:00:00.000Z" }),
    store,
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-08T00:00:00.000Z",
  });
  const updated = next.records.find((record) => record.external_id.includes(":context-"));
  assert.match(recordText(updated), /项目信息有更新[\s\S]*是否寄样：是/);
  const card = next.records.find((record) => record.external_id === "p1:context");
  assert.equal(card.operation, "revise");
  assert.equal(card.occurred_at, first.records.find((record) => record.external_id === "p1:context").occurred_at);
  assert.equal(recordSurface(card).conversation_attributes.require_sample, "YES");
});

test("changing only the response level rewrites the project card", async () => {
  const store = projectStore({ orders: [orderRow("a")] });
  const first = await runUntilLive(projectInfo(), store);
  const next = await advanceProject({
    projectId: "p1",
    project: projectInfo({ responseLevels: ["LOW"] }),
    store,
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-07T00:00:00.000Z",
  });
  const context = next.records.find((record) => record.external_id === "p1:context");
  assert.equal(context.operation, "revise");
  assert.equal(context.occurred_at, first.records.find((record) => record.external_id === "p1:context").occurred_at);
  assert.equal(recordSurface(context).conversation_attributes.response_level, "低响应");
  assert.equal(next.records.some((record) => record.external_id.includes(":context-")), false);
});

test("logs remembered on the cursor are taken out and not copied again", async () => {
  const store = projectStore({ orders: [orderRow("a")] });
  const cursor = parseProjectCursor(JSON.stringify({
    ...emptyProjectCursor(),
    stage: "logs",
    fp: { "log-l1": "kept", context: "stay" },
  }));
  assert.equal(cursor.stage, "orders");
  const first = await advanceProject({
    projectId: "p1",
    project: projectInfo(),
    store,
    cursor,
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const gone = first.records.find((record) => record.external_id === "p1:log-l1");
  assert.equal(gone.operation, "tombstone");
  assert.equal(first.cursor.fp["log-l1"], undefined);
  assert.equal(first.records.some((record) => record.operation !== "tombstone" && record.external_id.includes(":log-")), false);
  const again = await advanceProject({
    projectId: "p1",
    project: projectInfo(),
    store,
    cursor: parseProjectCursor(JSON.stringify(first.cursor)),
    pageSize: 20,
    now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(again.records.some((record) => record.external_id.includes(":log-")), false);
});

test("a deleted project writes one end message", async () => {
  const store = projectStore({});
  const first = await runUntilLive(projectInfo(), store);
  const ended = await advanceProject({
    projectId: "p1",
    project: projectInfo({ isDeleted: true }),
    store,
    cursor: first.cursor,
    pageSize: 20,
    now: "2026-11-09T00:00:00.000Z",
  });
  assert.equal(ended.wroteEnd, true);
  assert.equal(ended.records.length, 1);
  assert.match(ended.records[0].external_id, /^p1:end-deleted-/);
  const again = await advanceProject({
    projectId: "p1",
    project: null,
    store,
    cursor: ended.cursor,
    pageSize: 20,
    now: "2026-11-09T01:00:00.000Z",
  });
  assert.equal(again.records.length, 0);
  assert.equal(again.wroteEnd, true);
});

test("one directory page can hand over every project in the list", async () => {
  const memory = freshDirectoryMemory(0);
  const heads = Array.from({ length: 40 }, (_, index) => ({ id: `p${index}`, name: `项目${index}` }));
  const page = (cursor) => listDirectoryPage({
    cursor,
    concurrency: 5000,
    now: 0,
    memory,
    restartWaitMs: 0,
    kind: "project",
    member: (id) => ({ stream_key: projectStreamKey(id), thread_id: projectStreamKey(id) }),
    labelOf: (row) => row.name,
    listOpenIds: async (afterId, limit) => pageSelectedHeads(heads, afterId, limit),
  });
  const first = await page(null);
  assert.equal(first.members.length, 40);
  assert.equal(first.complete, false);
  const done = await page(first.next_cursor);
  assert.equal(done.complete, true);
  assert.equal(done.members.length, 0);
});

test("a project pushed out of the newest list is let go, a deleted one waits for its end", async () => {
  const memory = freshDirectoryMemory(0);
  memory.previousIds = ["old", "gone"];
  const heads = [{ id: "new", name: "新项目" }];
  const page = (cursor) => listDirectoryPage({
    cursor,
    concurrency: 5,
    now: 0,
    memory,
    kind: "project",
    member: (id) => ({ stream_key: projectStreamKey(id), thread_id: projectStreamKey(id) }),
    labelOf: (row) => row.name,
    listOpenIds: async (afterId, limit) => pageSelectedHeads(heads, afterId, limit),
    needsEnd: async (missing) => missing.filter((id) => id === "gone"),
  });
  const first = await page(JSON.stringify({ v: 1, afterId: null, seen: [], emitted: [], scanDone: false }));
  assert.equal(first.members[0].stream_key, "crm-project:new");
  assert.equal(first.members[0].kind, "project");
  assert.equal(first.members[0].label, "新项目");
  assert.equal(first.complete, false);
  memory.endWritten.add("gone");
  const done = await page(first.next_cursor);
  assert.equal(done.complete, true);
});

test("order context points to its project conversation", async () => {
  const advanced = await advanceDelivery({
    orderId: "a",
    order: {
      id: "a",
      projectId: "p1",
      nickname: "小明",
      status: "FOLLOWING",
      inDeliveryView: true,
      createdTime: "2026-11-01T00:00:00.000Z",
      updatedTime: "2026-11-06T09:00:00.000Z",
      follows: [],
    },
    project: null,
    store: {
      async listMails() { return { items: [], full: false }; },
      async listLogs() { return { items: [], full: false }; },
      async listDecisions() { return { items: [], full: false }; },
    },
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const context = advanced.records.find((record) => record.external_id === "a:context");
  assert.match(recordText(context), /项目 ID：p1\n项目会话：crm-project:p1/);
  assert.doesNotMatch(recordText(context), /是否寄样/);
  assert.equal(recordSurface(context).conversation_label, "交付订单-小明");
});

test("order context writes whether the project requires a sample", async () => {
  const advanced = await advanceDelivery({
    orderId: "a",
    order: {
      id: "a",
      projectId: "p1",
      nickname: "小明",
      status: "FOLLOWING",
      inDeliveryView: true,
      createdTime: "2026-11-01T00:00:00.000Z",
      updatedTime: "2026-11-06T09:00:00.000Z",
      follows: [],
    },
    project: { id: "p1", name: "春季", requireSample: true },
    store: {
      async listMails() { return { items: [], full: false }; },
      async listLogs() { return { items: [], full: false }; },
      async listDecisions() { return { items: [], full: false }; },
    },
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const context = advanced.records.find((record) => record.external_id === "a:context");
  assert.match(recordText(context), /是否寄样：是/);
  assert.equal("require_sample" in (recordSurface(context).conversation_attributes ?? {}), false);
  assert.equal("project_status" in (recordSurface(context).conversation_attributes ?? {}), false);
});

test("an order conversation written before the project link gets its context rewritten once", async () => {
  const order = {
    id: "a",
    projectId: "p1",
    nickname: "小明",
    status: "FOLLOWING",
    inDeliveryView: true,
    createdTime: "2026-11-01T00:00:00.000Z",
    updatedTime: "2026-11-06T09:00:00.000Z",
    follows: [],
  };
  const cursor = { ...emptyOrderCursor(), stage: "live", face: 2, projectFp: "x", status: "FOLLOWING", fp: { context: "old" } };
  const advanced = await advanceDelivery({
    orderId: "a",
    order,
    project: null,
    store: {
      async listMails() { return { items: [], full: false }; },
      async listLogs() { return { items: [], full: false }; },
      async listDecisions() { return { items: [], full: false }; },
    },
    cursor,
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const context = advanced.records.find((record) => record.external_id === "a:context");
  assert.equal(context.operation, "revise");
  assert.match(recordText(context), /项目会话：crm-project:p1/);
  assert.equal(advanced.cursor.face, 10);
});

test("order context includes script, draft and publish links", async () => {
  const advanced = await advanceDelivery({
    orderId: "a",
    order: {
      id: "a",
      nickname: "小明",
      status: "VIDEO_DRAFT_REVIEWING",
      inDeliveryView: true,
      scriptLink: "https://example.com/script",
      publishLinks: ["https://example.com/post"],
      deliveryOwner: "周宁",
      publishTime: "2026-11-08T02:00:00.000Z",
      createdTime: "2026-11-01T00:00:00.000Z",
      updatedTime: "2026-11-06T09:00:00.000Z",
      follows: [{
        followTime: "2026-11-06T08:00:00.000Z",
        followContent: "草稿在这里",
        selectedStatus: "VIDEO_DRAFT_REVIEWING",
        attachmentUrls: ["https://example.com/draft"],
      }],
    },
    project: null,
    store: {
      async listMails() { return { items: [], full: false }; },
      async listLogs() { return { items: [], full: false }; },
      async listDecisions() { return { items: [], full: false }; },
    },
    cursor: emptyOrderCursor(),
    pageSize: 20,
    now: "2026-11-06T10:00:00.000Z",
  });
  const context = advanced.records.find((record) => record.external_id === "a:context");
  assert.match(recordText(context), /脚本链接：https:\/\/example.com\/script/);
  assert.match(recordText(context), /视频草稿链接：https:\/\/example.com\/draft/);
  assert.match(recordText(context), /发布链接：https:\/\/example.com\/post/);
  assert.match(recordText(context), /交付跟进人：周宁/);
  assert.match(recordText(context), /发布时间：2026-11-08T02:00:00.000Z/);
  const note = advanced.records.find((record) => record.external_id.includes(":note-"));
  assert.match(recordText(note), /附件：https:\/\/example.com\/draft/);
});

test("order context shows the selected remark and revises the same card when it changes", async () => {
  const store = {
    async listMails() { return { items: [], full: false }; },
    async listLogs() { return { items: [], full: false }; },
    async listDecisions() { return { items: [], full: false }; },
  };
  const order = {
    id: "a",
    nickname: "小明",
    status: "FOLLOWING",
    inDeliveryView: true,
    createdTime: "2026-11-01T00:00:00.000Z",
    updatedTime: "2026-11-06T09:00:00.000Z",
    follows: [],
  };
  const first = await advanceDelivery({
    orderId: "a", order, project: null, store, cursor: emptyOrderCursor(), pageSize: 20, now: "2026-11-06T10:00:00.000Z",
  });
  const plain = first.records.find((record) => record.external_id === "a:context");
  assert.doesNotMatch(recordText(plain), /选中备注/);

  const again = await advanceDelivery({
    orderId: "a", order, project: null, store, cursor: first.cursor, pageSize: 20, now: "2026-11-06T11:00:00.000Z",
  });
  assert.equal(again.records.some((record) => record.external_id.startsWith("a:context")), false);

  const remarked = { ...order, selectedRemark: "推进\ntt+ig", updatedTime: "2026-11-07T09:00:00.000Z" };
  const later = await advanceDelivery({
    orderId: "a", order: remarked, project: null, store, cursor: again.cursor, pageSize: 20, now: "2026-11-07T10:00:00.000Z",
  });
  const changed = later.records.find((record) => record.external_id === "a:context");
  assert.equal(changed.operation, "revise");
  assert.match(recordText(changed), /选中备注：推进 tt\+ig/);
  assert.equal(later.records.some((record) => record.external_id.includes(":context-")), false);
});

test("order context carries the bargain price, benefits and other needs for DSH", async () => {
  const store = {
    async listMails() { return { items: [], full: false }; },
    async listLogs() { return { items: [], full: false }; },
    async listDecisions() { return { items: [], full: false }; },
  };
  const project = { id: "p1", name: "春季", benefits: "90-day bio link\nfull copyright" };
  const order = {
    id: "a",
    projectId: "p1",
    nickname: "小明",
    status: "FOLLOWING",
    inDeliveryView: true,
    createdTime: "2026-11-01T00:00:00.000Z",
    updatedTime: "2026-11-06T09:00:00.000Z",
    follows: [],
  };
  const run = (input, cursor = emptyOrderCursor()) => advanceDelivery({
    orderId: "a", order: input, project, store, cursor, pageSize: 20, now: "2026-11-06T10:00:00.000Z",
  });

  const filled = await run({
    ...order,
    targetBargainPrice: "600 USD",
    cooperationBenefits: "旧的订单权益",
    customerOtherRequirements: "视频 60 秒以上",
  });
  const text = recordText(filled.records.find((record) => record.external_id === "a:context"));
  assert.match(text, /内部砍价价格：600 USD/);
  assert.match(text, /合作权益：90-day bio link full copyright/);
  assert.match(text, /客户其他需求：视频 60 秒以上/);

  const manual = await run({ ...order, cooperationBenefits: "1 条 TikTok", cooperationBenefitsManual: true });
  assert.match(recordText(manual.records.find((record) => record.external_id === "a:context")), /合作权益：1 条 TikTok/);

  const bare = await run(order, emptyOrderCursor());
  const bareText = recordText(bare.records.find((record) => record.external_id === "a:context"));
  assert.doesNotMatch(bareText, /内部砍价价格|客户其他需求/);
  const repeat = await run(order, bare.cursor);
  assert.equal(repeat.records.some((record) => record.external_id.startsWith("a:context")), false);
});

function projectInfo(extra = {}) {
  return {
    id: "p1",
    name: "春季",
    status: "IN_PROGRESS",
    level: "MEDIUM",
    responseLevels: ["HIGH", "EXTREME_HIGH"],
    platforms: ["Instagram", "TikTok"],
    totalBudget: 1000,
    currency: "USD",
    contactGroupApp: "飞书",
    contactGroupName: "春季客户群",
    briefText: "brief",
    benefits: "一条视频",
    demands: "需求",
    createdTime: "2026-11-01T00:00:00.000Z",
    updatedTime: "2026-11-02T00:00:00.000Z",
    ...extra,
  };
}

function orderRow(id, extra = {}) {
  return {
    id,
    nickname: "小明",
    platform: "Instagram",
    bloggerLink: `https://example/${id}`,
    externalQuote: 80,
    status: "FOLLOWING",
    inDeliveryView: true,
    selectedTime: "2026-11-03T00:00:00.000Z",
    ...extra,
  };
}

function projectStore(seed) {
  const store = {
    orders: seed.orders ?? [],
    rows: new Map(),
    async listProjects() {
      return [];
    },
    async listGoneProjects() {
      return [];
    },
    async readProjectInfo() {
      return null;
    },
    async listProjectOrders() {
      return store.orders;
    },
    async readOrderRows(ids) {
      return ids.flatMap((id) => {
        const row = store.rows.get(id) ?? store.orders.find((item) => item.id === id);
        return row ? [row] : [];
      });
    },
  };
  return store;
}

async function runUntilLive(project, store) {
  let cursor = emptyProjectCursor();
  const records = [];
  for (let i = 0; i < 8; i += 1) {
    const advanced = await advanceProject({
      projectId: "p1",
      project,
      store,
      cursor,
      pageSize: 20,
      now: "2026-11-06T10:00:00.000Z",
    });
    records.push(...advanced.records);
    cursor = parseProjectCursor(JSON.stringify(advanced.cursor));
    if (!advanced.hasMore && cursor.stage === "live") {
      return { records, cursor };
    }
  }
  throw new Error("project poll did not finish");
}

function recordText(record) {
  const body = record?.content?.find((part) => part.role === "body");
  return body?.text ?? "";
}

function recordSurface(record) {
  const meta = record?.content?.find((part) => part.role === "metadata");
  return meta?.text ? JSON.parse(meta.text) : {};
}
