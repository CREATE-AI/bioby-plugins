const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const { MemoryConnectorRegistry } = require("@regenic/domain");
const { createHost, definePlugin } = require("@regenic/plugin-host");
const { crmLivePollTimeoutMs, crmOpsReviewDriver, crmOrderReviewDriver } = require("../dist");

const ops = {
  id: "ops-1",
  org_id: "local-owner",
  connector_type: "crm-ops-review",
  status: "enabled",
  config: { base_url: "https://crm.internal/api" },
  created_at: "2026-08-26T00:00:00.000Z",
  updated_at: "2026-08-26T01:00:00.000Z",
};

const order = {
  ...ops,
  id: "order-1",
  connector_type: "crm-order-review",
  updated_at: "2026-08-26T02:00:00.000Z",
};

async function openHost() {
  const host = await createHost();
  const registry = new MemoryConnectorRegistry();
  await host.plugin(
    definePlugin({
      name: "connectors",
      apply(ctx) {
        ctx.provide("connectors", registry);
      },
    }),
  );
  const started = [];
  const stopped = [];
  const pushed = [];
  const driverHost = {
    get: (name) => host.get(name),
    plugin: (plugin, config) => host.plugin(plugin, config),
    now: () => "2026-08-26T00:00:00.000Z",
    secrets: {
      async read() {
        return undefined;
      },
      write() {},
    },
    async push(installation, batch) {
      pushed.push({ id: installation.id, batch });
      return { watermark: batch.watermark };
    },
    ackedWatermark: async (_installation, streamKey) => `acked:${streamKey}`,
    pushPressure: () => "elevated",
    livePush: {
      start(input) {
        started.push(input);
      },
      stop(id) {
        stopped.push(id);
      },
      async nudge() {
        return false;
      },
      has: () => false,
      generation: () => undefined,
    },
  };
  return {
    registry,
    driverHost,
    started,
    stopped,
    pushed,
    dispose: () => host.dispose(),
  };
}

describe("CRM live push", () => {
  it("keeps the tail timeout past the CRM HTTP deadline", () => {
    assert.equal(crmLivePollTimeoutMs({}), 180_000);
    assert.equal(
      crmLivePollTimeoutMs({ REGENIC_CRM_REQUEST_TIMEOUT_MS: "90000" }),
      150_000,
    );
    assert.equal(
      crmLivePollTimeoutMs({
        REGENIC_CRM_REQUEST_TIMEOUT_MS: "120000",
        REGENIC_CONNECTOR_POLL_TIMEOUT_MS: "200000",
      }),
      200_000,
    );
    assert.equal(
      crmLivePollTimeoutMs({ REGENIC_CONNECTOR_POLL_TIMEOUT_MS: "0" }),
      0,
    );
  });

  it("starts an ops tail on the mounted stream and stops it", async () => {
    const previous = process.env.REGENIC_CRM_TOKEN;
    delete process.env.REGENIC_CRM_TOKEN;
    const opened = await openHost();
    try {
      await crmOpsReviewDriver.startInstallation(ops, opened.driverHost);
      assert.equal(opened.started.length, 1);
      const tail = opened.started[0];
      assert.equal(tail.installationId, "ops-1");
      assert.equal(tail.generation, ops.updated_at);
      assert.equal(tail.pollTimeoutMs, crmLivePollTimeoutMs());
      assert.equal(tail.pressure(), "elevated");
      assert.equal(await tail.resumeCursor("crm:pending-ops:all"), "acked:crm:pending-ops:all");
      const streams = tail.listStreams();
      assert.equal(streams.length, 1);
      assert.equal(streams[0].stream_key, "crm:pending-ops:all");
      assert.equal(streams[0].thread_id, "crm:ops");
      assert.equal(streams[0].pace.idle_ms, 15_000);
      assert.equal(typeof streams[0].connector.poll, "function");
      await tail.push({
        stream_key: "crm:pending-ops:all",
        events: [],
        watermark: "next",
      });
      assert.deepEqual(opened.pushed, [
        {
          id: "ops-1",
          batch: {
            stream_key: "crm:pending-ops:all",
            events: [],
            watermark: "next",
          },
        },
      ]);
      await crmOpsReviewDriver.stopInstallation(ops, opened.driverHost);
      assert.deepEqual(opened.stopped, ["ops-1"]);
    } finally {
      if (previous === undefined) {
        delete process.env.REGENIC_CRM_TOKEN;
      } else {
        process.env.REGENIC_CRM_TOKEN = previous;
      }
      await opened.dispose();
    }
  });

  it("starts an order tail without touching the ops stream", async () => {
    const previous = process.env.REGENIC_CRM_TOKEN;
    delete process.env.REGENIC_CRM_TOKEN;
    const opened = await openHost();
    try {
      await crmOrderReviewDriver.startInstallation(order, opened.driverHost);
      assert.equal(opened.started.length, 1);
      const streams = opened.started[0].listStreams();
      assert.equal(streams.length, 1);
      assert.equal(streams[0].stream_key, "crm:pending-review:all");
      assert.equal(streams[0].thread_id, "crm:order");
      assert.equal(opened.registry.get("ops-1"), undefined);
      await crmOrderReviewDriver.stopInstallation(order, opened.driverHost);
      assert.deepEqual(opened.stopped, ["order-1"]);
    } finally {
      if (previous === undefined) {
        delete process.env.REGENIC_CRM_TOKEN;
      } else {
        process.env.REGENIC_CRM_TOKEN = previous;
      }
      await opened.dispose();
    }
  });

  it("does not arm a tail when the install is disabled or push is absent", async () => {
    const opened = await openHost();
    try {
      await crmOpsReviewDriver.startInstallation(
        { ...ops, status: "disabled" },
        opened.driverHost,
      );
      const { push: _push, livePush: _livePush, ...withoutPush } = opened.driverHost;
      await crmOpsReviewDriver.startInstallation(ops, withoutPush);
      assert.equal(opened.started.length, 0);
      assert.equal(opened.registry.listStreams("ops-1").length, 0);
    } finally {
      await opened.dispose();
    }
  });

  it("remounts a saved catalog stream without starting a second tail", async () => {
    const previous = process.env.REGENIC_CRM_TOKEN;
    delete process.env.REGENIC_CRM_TOKEN;
    const opened = await openHost();
    try {
      await crmOpsReviewDriver.mountCatalogStreams(
        ops,
        opened.driverHost,
        {},
        [
          {
            stream_key: "crm:pending-ops:all",
            thread_id: "crm:ops",
            label: "CRM 待审运营任务",
          },
        ],
      );
      assert.equal(
        opened.registry.getStream("ops-1", "crm:pending-ops:all")?.stream_key,
        "crm:pending-ops:all",
      );
      assert.equal(opened.started.length, 0);
      await crmOrderReviewDriver.mountCatalogStreams(order, opened.driverHost, {}, []);
      assert.equal(
        opened.registry.getStream("order-1", "crm:pending-review:all")?.thread_id,
        "crm:order",
      );
    } finally {
      if (previous === undefined) {
        delete process.env.REGENIC_CRM_TOKEN;
      } else {
        process.env.REGENIC_CRM_TOKEN = previous;
      }
      await opened.dispose();
    }
  });
});
