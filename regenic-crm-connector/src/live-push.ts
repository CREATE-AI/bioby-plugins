import type { ConnectorHost, ConnectorInstallation } from "@regenic/domain";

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
  });
}

export function stopCrmLivePush(
  installation: Pick<ConnectorInstallation, "id">,
  host: ConnectorHost,
): void {
  host.livePush?.stop(installation.id);
}
