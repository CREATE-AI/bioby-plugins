import type { ConnectorHost, ConnectorInstallation } from "@regenic/domain";
import { crmRequestTimeoutMs } from "./crm-client";

/** Tail must outlive the CRM HTTP call. The kernel clamps its own poll env to 120s. */
export function crmLivePollTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const pollRaw = env.REGENIC_CONNECTOR_POLL_TIMEOUT_MS?.trim();
  if (pollRaw === "0") {
    return 0;
  }
  const crmMs = crmRequestTimeoutMs(env);
  if (crmMs <= 0) {
    return 0;
  }
  const minimum = crmMs + 60_000;
  const requested = pollRaw ? Number(pollRaw) : minimum;
  if (!Number.isFinite(requested) || requested <= 0) {
    return minimum;
  }
  return Math.max(minimum, requested);
}

/**
 * New CRM rows are pushed by this installation's live tail.
 * Core does not schedule a latest-message poll for a driver that owns
 * startInstallation. History and catalog still use poll.
 */
export function startCrmLivePush(
  installation: ConnectorInstallation,
  host: ConnectorHost,
): void {
  if (!host.push || !host.livePush) {
    return;
  }
  host.livePush.start({
    installationId: installation.id,
    generation: installation.updated_at,
    listStreams: () => host.get("connectors").listStreams(installation.id),
    push: (batch) => host.push!(installation, batch),
    resumeCursor: (streamKey) =>
      host.ackedWatermark?.(installation, streamKey) ?? Promise.resolve(undefined),
    pressure: () => host.pushPressure?.() ?? "ok",
    pollTimeoutMs: crmLivePollTimeoutMs(),
  });
}

export function stopCrmLivePush(
  installation: Pick<ConnectorInstallation, "id">,
  host: ConnectorHost,
): void {
  host.livePush?.stop(installation.id);
}
