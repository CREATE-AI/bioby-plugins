const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const {
  CrmApiError,
  CrmClient,
  CRM_REQUEST_TIMEOUT_MS,
  auditComment,
  crmClientFromConfig,
  crmClientFromEnv,
  crmHasToken,
  crmProbeCatalog,
  resolveCrmSharedSecret,
  crmRequestTimeoutMs,
  isOpsWindowParked,
  occupiesOpsWindow,
  normalizeCrmBaseUrl,
} = require("../dist");
const { createFetch, jsonResponse, sampleOpsTask, sampleOrder } = require("./helpers.cjs");

describe("CrmClient", () => {
  it("sends a bearer token when present and never downgrades a 401", async () => {
    const fetch = createFetch({
      "GET /internal/regenic/pending-ops-tasks": jsonResponse(401, { error: "nope" }),
    });
    const client = new CrmClient({
      baseUrl: "https://crm.internal/",
      token: "user-token",
      fetch,
    });
    await assert.rejects(
      () => client.listPendingOpsTasks(),
      (error) => error instanceof CrmApiError && error.status === 401,
    );
    assert.match(fetch.calls[0].headers.authorization, /^Bearer user-token$/);
  });

  it("reads the optional token from credentials_ref, not config", async () => {
    const fetch = createFetch({
      "GET /api/internal/regenic/pending-ops-tasks": jsonResponse(200, {
        items: [sampleOpsTask()],
      }),
    });
    const env = {
      REGENIC_CRM_BASE_URL: "https://crm.internal/api",
      REGENIC_CRM_TOKEN: "env-token",
    };
    const client = crmClientFromEnv({
      env,
      fetch,
      credentials_ref: "env:REGENIC_CRM_TOKEN",
    });
    await client.listPendingOpsTasks();
    assert.equal(fetch.calls[0].headers.authorization, "Bearer env-token");
    assert.equal(crmHasToken(env, "env:REGENIC_CRM_TOKEN"), true);
    assert.equal(crmHasToken(env, "keychain:crm"), false);
    assert.equal(crmHasToken({ REGENIC_CRM_BASE_URL: "https://crm.internal" }), false);
  });

  it("prefers the form caller key over REGENIC_CRM_SHARED_SECRET", async () => {
    const env = {
      REGENIC_CRM_SHARED_SECRET: "env-secret",
      REGENIC_CRM_TOKEN: "env-token",
    };
    const form = await resolveCrmSharedSecret({
      connectorType: "crm-ops-review",
      installationId: "ops-1",
      env,
      secrets: { async read() { return "form-secret"; } },
    });
    assert.equal(form, "form-secret");
    const fallback = await resolveCrmSharedSecret({
      connectorType: "crm-ops-review",
      installationId: "ops-1",
      env,
      secrets: { async read() { return undefined; } },
    });
    assert.equal(fallback, "env-secret");
    await assert.rejects(
      () => resolveCrmSharedSecret({
        connectorType: "crm-ops-review",
        installationId: "ops-1",
        env,
        secrets: {
          async read() {
            throw new Error("keychain down");
          },
        },
      }),
      /keychain down/,
    );
    const fetch = createFetch({
      "GET /api/internal/regenic/pending-ops-tasks": jsonResponse(200, { items: [] }),
    });
    const client = crmClientFromConfig({
      config: { base_url: "https://crm.internal/api" },
      env,
      credentials_ref: "env:REGENIC_CRM_TOKEN",
      sharedSecret: "form-secret",
      fetch,
    });
    await client.listPendingOpsTasks();
    assert.equal(fetch.calls[0].headers["X-Regenic-Key"], "form-secret");
    assert.equal(fetch.calls[0].headers.authorization, "Bearer env-token");
  });

  it("sends caller key headers from REGENIC_CRM_SHARED_SECRET, not Authorization", async () => {
    const fetch = createFetch({
      "GET /api/internal/regenic/pending-ops-tasks": jsonResponse(200, {
        items: [sampleOpsTask()],
      }),
    });
    const client = crmClientFromConfig({
      config: { base_url: "https://crm.internal/api" },
      env: { REGENIC_CRM_SHARED_SECRET: "cluster-secret" },
      fetch,
    });
    await client.listPendingOpsTasks();
    assert.equal(fetch.calls[0].headers["X-Internal-Service"], "regenic");
    assert.equal(fetch.calls[0].headers["X-Regenic-Key"], "cluster-secret");
    assert.equal(fetch.calls[0].headers.authorization, undefined);
  });

  it("sends shared secret and JWT independently", async () => {
    const fetch = createFetch({
      "GET /api/internal/regenic/pending-human-orders": jsonResponse(200, {
        items: [sampleOrder()],
      }),
    });
    const client = crmClientFromConfig({
      config: { base_url: "https://crm.internal/api" },
      env: {
        REGENIC_CRM_SHARED_SECRET: "cluster-secret",
        REGENIC_CRM_TOKEN: "ops-jwt",
      },
      credentials_ref: "env:REGENIC_CRM_TOKEN",
      fetch,
    });
    await client.listPendingHumanOrders();
    assert.equal(fetch.calls[0].headers["X-Regenic-Key"], "cluster-secret");
    assert.equal(fetch.calls[0].headers.authorization, "Bearer ops-jwt");
  });

  it("defaults CRM HTTP timeout to 2 minutes and reads REGENIC_CRM_REQUEST_TIMEOUT_MS", () => {
    assert.equal(CRM_REQUEST_TIMEOUT_MS, 120_000);
    assert.equal(crmRequestTimeoutMs({}), 120_000);
    assert.equal(
      crmRequestTimeoutMs({ REGENIC_CRM_REQUEST_TIMEOUT_MS: "90000" }),
      90_000,
    );
    assert.equal(crmRequestTimeoutMs({ REGENIC_CRM_REQUEST_TIMEOUT_MS: "0" }), 0);
  });

  it("omits authorization when no token is configured", async () => {
    const fetch = createFetch({
      "GET /internal/regenic/pending-ops-tasks": jsonResponse(200, {
        items: [sampleOpsTask()],
      }),
    });
    const client = new CrmClient({
      baseUrl: "https://crm.internal",
      fetch,
    });
    const tasks = await client.listPendingOpsTasks();
    assert.equal(tasks[0].id, "task-1");
    assert.equal(fetch.calls[0].headers.authorization, undefined);
  });

  it("filters list pages to the designed pending kinds", async () => {
    const fetch = createFetch({
      "GET /internal/regenic/pending-ops-tasks": jsonResponse(200, [
        sampleOpsTask(),
        sampleOpsTask({ id: "other", taskType: "DELIVERY" }),
        sampleOpsTask({ id: "done", status: "IN_PROGRESS" }),
      ]),
      "GET /internal/regenic/pending-human-orders": jsonResponse(200, [
        sampleOrder(),
        sampleOrder({ id: "pf-auto", internalReviewStatus: "IN_PROGRESS" }),
      ]),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal", fetch });
    assert.deepEqual(
      (await client.listPendingOpsTasks()).map((item) => item.id),
      ["task-1"],
    );
    assert.deepEqual(
      (await client.listPendingHumanOrders()).map((item) => item.id),
      ["pf-1"],
    );
  });

  it("writes complete and internal-review to separate URLs", async () => {
    const fetch = createFetch({
      "POST /internal/regenic/ops-tasks/task-1/complete": jsonResponse(204),
      "POST /internal/regenic/orders/pf-1/internal-review": jsonResponse(204),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal", fetch });
    await client.completeOpsTask("task-1", {
      action: "SEND_AND_CLOSE",
      scene: "NEED_QUOTE_BRIEF",
      comment: "go",
    });
    await client.submitOrderInternalReview("pf-1", {
      result: "APPROVED",
      comment: "ok",
    });
    assert.equal(fetch.calls[0].pathname, "/internal/regenic/ops-tasks/task-1/complete");
    assert.equal(fetch.calls[1].pathname, "/internal/regenic/orders/pf-1/internal-review");
    assert.equal(JSON.parse(fetch.calls[0].body).action, "SEND_AND_CLOSE");
    assert.equal(JSON.parse(fetch.calls[0].body).scene, "NEED_QUOTE_BRIEF");
    assert.equal(JSON.parse(fetch.calls[1].body).result, "APPROVED");
  });

  it("ignores complete responses that are still pending without a parked outcome", async () => {
    const fetch = createFetch({
      "POST /internal/regenic/ops-tasks/task-1/complete": jsonResponse(200, {
        success: true,
        data: sampleOpsTask(),
      }),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal", fetch });
    assert.equal(
      await client.completeOpsTask("task-1", {
        action: "SUBMIT_THEN_CLOSE",
        scene: "QUOTE_PLUS_Q",
        comment: "go",
      }),
      true,
    );
  });

  it("parses AI review context on pending human orders", async () => {
    const fetch = createFetch({
      "GET /internal/regenic/pending-human-orders": jsonResponse(200, {
        items: [
          sampleOrder({
            talent: {
              nickname: "小红",
              follower: 12000,
              engagementRate: 0.042,
            },
          }),
        ],
      }),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal", fetch });
    const [order] = await client.listPendingHumanOrders();
    assert.equal(order.talent.nickname, "小红");
    assert.equal(order.talent.follower, "12000");
    assert.equal(order.aiReview.summary, "报价和内容都需要人工看一下");
    assert.match(order.autoReviewLog.userMessage, /要竖屏带货/);
  });

  it("unwraps CRM ApiResponse.data wrappers", async () => {
    const fetch = createFetch({
      "GET /api/internal/regenic/pending-ops-tasks": jsonResponse(200, {
        success: true,
        data: { items: [sampleOpsTask()] },
      }),
      "GET /api/internal/regenic/ops-tasks/task-1": jsonResponse(200, {
        success: true,
        data: sampleOpsTask(),
      }),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal/api", fetch });
    assert.equal((await client.listPendingOpsTasks())[0].id, "task-1");
    assert.equal((await client.getOpsTask("task-1")).id, "task-1");
    assert.equal(fetch.calls[0].pathname, "/api/internal/regenic/pending-ops-tasks");
  });

  it("defaults omitted allowedActions to the four ops decisions", async () => {
    const task = sampleOpsTask();
    delete task.reviewGuide.allowedActions;
    const fetch = createFetch({
      "GET /internal/regenic/pending-ops-tasks": jsonResponse(200, { items: [task] }),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal", fetch });
    assert.deepEqual((await client.listPendingOpsTasks())[0].reviewGuide.allowedActions, [
      "SEND_AND_CLOSE",
      "SUBMIT_THEN_CLOSE",
      "LEAVE_PENDING",
      "CLOSE_ONLY",
    ]);
  });

  it("parses complete and lastAttempt and parks those rows", async () => {
    const fetch = createFetch({
      "GET /internal/regenic/pending-ops-tasks": jsonResponse(200, {
        items: [
          sampleOpsTask({
            id: "task-leave",
            regenicComplete: { action: "LEAVE_PENDING", scene: "REAL_HUMAN" },
          }),
          sampleOpsTask({
            id: "task-fail",
            regenicLastAttempt: { action: "SUBMIT_THEN_CLOSE", error: "no quote" },
          }),
          sampleOpsTask({ id: "task-open" }),
        ],
      }),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal", fetch });
    const tasks = Object.fromEntries(
      (await client.listPendingOpsTasks()).map((task) => [task.id, task]),
    );
    assert.equal(tasks["task-leave"].regenicComplete.action, "LEAVE_PENDING");
    assert.equal(tasks["task-fail"].regenicLastAttempt.error, "no quote");
    assert.equal(isOpsWindowParked(tasks["task-leave"]), true);
    assert.equal(isOpsWindowParked(tasks["task-fail"]), true);
    assert.equal(occupiesOpsWindow(tasks["task-open"]), true);
  });

  it("keeps an explicit empty allowedActions list empty", async () => {
    const fetch = createFetch({
      "GET /internal/regenic/pending-ops-tasks": jsonResponse(200, {
        items: [sampleOpsTask({ reviewGuide: { allowedActions: [] } })],
      }),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal", fetch });
    assert.deepEqual((await client.listPendingOpsTasks())[0].reviewGuide.allowedActions, []);
  });

  it("drops ops and order rows that omit required status fields", async () => {
    const fetch = createFetch({
      "GET /internal/regenic/pending-ops-tasks": jsonResponse(200, {
        items: [sampleOpsTask(), { id: "ghost" }],
      }),
      "GET /internal/regenic/pending-human-orders": jsonResponse(200, {
        items: [sampleOrder(), { id: "pf-ghost" }],
      }),
    });
    const client = new CrmClient({ baseUrl: "https://crm.internal", fetch });
    assert.deepEqual(
      (await client.listPendingOpsTasks()).map((item) => item.id),
      ["task-1"],
    );
    assert.deepEqual(
      (await client.listPendingHumanOrders()).map((item) => item.id),
      ["pf-1"],
    );
  });

  it("prefixes write-back comments with the queue audit line", () => {
    assert.match(
      auditComment({ queue: "ops", hasToken: true, reportingOperationsUserId: "ops-9", promptText: "继续" }),
      /source=regenic\ntoken=yes\nreportingOperationsUserId=ops-9\n继续/,
    );
    assert.match(
      auditComment({ queue: "order", hasToken: false, promptText: "通过" }),
      /source=regenic-order-review\ntoken=no\n通过/,
    );
  });

  it("reads the CRM base URL from connector config before env", async () => {
    const fetch = createFetch({
      "GET /api/internal/regenic/pending-ops-tasks": jsonResponse(200, { items: [] }),
    });
    const client = crmClientFromConfig({
      config: { base_url: "https://from-form.example/api/" },
      env: { REGENIC_CRM_BASE_URL: "https://from-env.example/api" },
      fetch,
    });
    await client.listPendingOpsTasks();
    assert.equal(
      fetch.calls[0].url,
      "https://from-form.example/api/internal/regenic/pending-ops-tasks",
    );
  });

  it("falls back to REGENIC_CRM_BASE_URL when the install has no base_url", async () => {
    const fetch = createFetch({
      "GET /api/internal/regenic/pending-ops-tasks": jsonResponse(200, { items: [] }),
    });
    const client = crmClientFromConfig({
      config: {},
      env: { REGENIC_CRM_BASE_URL: "https://from-env.example/api" },
      fetch,
    });
    await client.listPendingOpsTasks();
    assert.equal(
      fetch.calls[0].url,
      "https://from-env.example/api/internal/regenic/pending-ops-tasks",
    );
  });

  it("rejects a CRM base URL that is not http(s) or that omits /api", () => {
    assert.equal(normalizeCrmBaseUrl("https://crm.internal/api/"), "https://crm.internal/api");
    assert.throws(
      () => normalizeCrmBaseUrl("https://crm.internal"),
      (error) => error.message.includes("including /api"),
    );
    assert.throws(
      () => normalizeCrmBaseUrl("ftp://crm.internal/api"),
      (error) => error.message.includes("including /api"),
    );
  });

  it("probes plugin loaded separately from leftover CRM URL env", () => {
    const empty = crmProbeCatalog({});
    assert.equal(empty.services["crm-connector"].ready, true);
    assert.equal(empty.services.crm.ready, false);
    const leftover = crmProbeCatalog({
      REGENIC_CRM_BASE_URL: "https://crm.internal/api",
    });
    assert.equal(leftover.services["crm-connector"].ready, true);
    assert.equal(leftover.services.crm.ready, true);
  });
});
