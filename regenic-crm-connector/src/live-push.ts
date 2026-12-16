import type { ConnectorHost, ConnectorInstallation } from "@regenic/domain";

/**
 * Deadline for one whole poll, not one HTTP call.
 * A poll lists a page and then looks up every seen id that was not on it.
 * The default waits until those calls finish. Each call still has the CRM
 * HTTP deadline. A positive `REGENIC_CONNECTOR_POLL_TIMEOUT_MS` is passed
 * through; the kernel's 120s clamp does not apply here.
 */
export function crmLivePollTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const pollRaw = env.REGENIC_CONNECTOR_POLL_TIMEOUT_MS?.trim();
  if (!pollRaw || pollRaw === "0") {
    return 0;
  }
  const requested = Number(pollRaw);
  if (!Number.isFinite(requested) || requested <= 0) {
    return 0;
  }
  return Math.max(1_000, requested);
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
