import {
  NexusCoreClient,
  hasBrowserGlobals,
  isWorkerGlobal,
  type NexusCoreConfig,
  type ResolvedConfig,
  type SyncSnapshot,
} from './core/index';

export type { NexusCoreConfig };

declare const __NEXUS_SDK_VERSION__: string;
const SDK_HEADER = `openfeature-web/${__NEXUS_SDK_VERSION__}`;

/**
 * The Nexus browser client this provider owns.
 *
 * Every other OpenFeature bridge in the suite wraps a client the application
 * already has. This package is for a framework with no Nexus SDK of its own, so
 * there is nothing to wrap: it carries the client and adds only the one thing the
 * shared core leaves to its host - whether this process should hold a long-lived
 * connection open at all.
 *
 * The client itself - the TTL cache, the ETag-aware sync, the event stream and its
 * reconnection, the request deadlines, the status-to-error mapping, the lossless
 * decoding - is the shared core, which is where it is written and tested. Nothing
 * about it is specific to this package.
 */
export class NexusWebClient extends NexusCoreClient {
  /**
   * Validates the configuration, performs the initial sync, and opens the live
   * update stream.
   *
   * @throws {NexusConfigError} On any invalid configuration option.
   * @throws {NexusInitError} When the initial sync cannot be completed.
   * @throws {NexusClosedError} When `signal` aborts before the client exists;
   *   the request in flight is cancelled and no client is created.
   */
  static async create(config: NexusCoreConfig, signal?: AbortSignal): Promise<NexusWebClient> {
    const bootstrapConfig =
      config !== null && typeof config === 'object' && !Array.isArray(config)
        ? { ...config, sdkHeader: SDK_HEADER }
        : config;
    const { resolved, snapshot } = await NexusCoreClient.bootstrap(bootstrapConfig, undefined, signal);
    const client = new NexusWebClient(resolved, snapshot);
    client.connectStream();
    return client;
  }

  private freshenTimer: ReturnType<typeof setTimeout> | undefined;

  private constructor(resolved: ResolvedConfig, snapshot: SyncSnapshot) {
    super(resolved, snapshot);
  }

  /**
   * Opens the live stream and starts the freshening timer, which keeps the cache
   * refreshing on the TTL while the stream is down, without an evaluation to
   * drive it.
   */
  override connectStream(): void {
    super.connectStream();
    if (this.freshenTimer === undefined && !this.isClosed && canHoldConnections()) {
      this.scheduleFreshening();
    }
  }

  override close(): void {
    if (this.freshenTimer !== undefined) clearTimeout(this.freshenTimer);
    this.freshenTimer = undefined;
    super.close();
  }

  /**
   * The next tick lands when the snapshot reaches the TTL, or a TTL away while a refresh is pending.
   * No clamp is needed: `resolveConfig` caps `ttlMs` at the largest delay a timer can hold. While the
   * core is halted or quarantined, the read below starts nothing.
   */
  private scheduleFreshening(): void {
    const ttl = this.resolved.ttlMs;
    // Floored at zero: a clock stepped back would otherwise push the tick past the TTL.
    const age = Math.max(0, Date.now() - this.syncedAt.getTime());
    this.freshenTimer = setTimeout(
      () => {
        this.freshenTimer = undefined;
        if (this.isClosed) return;
        // A read past the TTL starts the core's background refresh; a connected
        // stream pushes its own changes.
        if (!this.streamConnected) this.getFlagKeys();
        this.scheduleFreshening();
      },
      age < ttl ? ttl - age : ttl,
    );
  }

  /**
   * Whether to hold the event stream open.
   *
   * The core checks for the platform primitives; the runtime check is added here for the same
   * reason React and Vue add it. A stream opened during a server-side rendering pass is never torn
   * down by anything the host calls, and it holds the request open. A Web or Service Worker has no
   * DOM but no process to hold open either, so it streams.
   */
  protected override isStreamingSupported(): boolean {
    return canHoldConnections() && super.isStreamingSupported();
  }
}

/** A real browser page or a worker, never a server process with or without a DOM shim. */
function canHoldConnections(): boolean {
  return hasBrowserGlobals() || isWorkerGlobal();
}
