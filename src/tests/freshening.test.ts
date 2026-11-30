import { afterEach, describe, expect, it, vi } from 'vitest';
import { NexusWebClient } from '../client';
import { NexusConfigError } from '../core/errors';
import { API_KEY, BASE_URL, sleep } from './support';

const original = globalThis.fetch;
let client: NexusWebClient | undefined;

afterEach(() => {
  client?.close();
  client = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  globalThis.fetch = original;
});

/** The stream is refused, so only the freshening timer can refresh an idle page. */
function serve(
  isOn: () => boolean,
  latencyMs = 0,
  failure: () => { status: number; error: string } | null = () => null,
): { syncCalls: () => number; streamCalls: () => number } {
  let syncs = 0;
  let streams = 0;
  globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith('/v1/stream')) {
      streams += 1;
      return new Response('{}', { status: 503 });
    }
    syncs += 1;
    if (latencyMs > 0) await sleep(latencyMs);
    const failing = failure();
    if (failing !== null) {
      return new Response(JSON.stringify({ error: failing.error }), {
        status: failing.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const body = {
      synced_at: new Date().toISOString(),
      key_type: 'pk',
      flags: { 'banner.enabled': { is_active: isOn(), source: 'service' } },
    };
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  };
  return { syncCalls: () => syncs, streamCalls: () => streams };
}

describe('freshening while the stream is down', () => {
  it('refreshes on the TTL with no evaluation to drive it', async () => {
    let on = false;
    serve(() => on);
    client = await NexusWebClient.create({ baseUrl: BASE_URL, apiKey: API_KEY, ttlMs: 100 });
    let changes = 0;
    client.subscribe(() => {
      changes += 1;
    });

    on = true;
    await sleep(600);

    expect(changes).toBeGreaterThan(0);
    expect(client.getFlag('banner.enabled')).toBe(true);
  });

  it('refreshes once per TTL, not every other TTL, and never more often', async () => {
    // A sync that takes longer than the read after a tick is what exposed every-other-TTL.
    const service = serve(() => true, 60);
    client = await NexusWebClient.create({ baseUrl: BASE_URL, apiKey: API_KEY, ttlMs: 150 });
    const after = service.syncCalls();
    await sleep(1_500);
    const refreshes = service.syncCalls() - after;

    expect(refreshes).toBeGreaterThanOrEqual(6);
    expect(refreshes).toBeLessThanOrEqual(Math.ceil(1_500 / 150));
  });

  it('never schedules a tick further than the TTL when the clock steps back', async () => {
    serve(() => true);
    client = await NexusWebClient.create({ baseUrl: BASE_URL, apiKey: API_KEY, ttlMs: 100 });

    const delays: number[] = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      return realSetTimeout(fn, ms);
    }) as typeof setTimeout);
    // The wall clock jumps an hour back after the sync, as an NTP step or a manual change can.
    const stepped = Date.now() - 3_600_000;
    vi.spyOn(Date, 'now').mockReturnValue(stepped);
    await sleep(250);

    // Without a floor on the snapshot's age, the next tick would land an hour away.
    expect(delays.some((ms) => ms > 3_000_000 && ms < 4_000_000)).toBe(false);
  });

  it('stops on close', async () => {
    const service = serve(() => true);
    client = await NexusWebClient.create({ baseUrl: BASE_URL, apiKey: API_KEY, ttlMs: 50 });
    client.close();
    const calls = service.syncCalls();
    await sleep(300);

    expect(service.syncCalls()).toBe(calls);
  });
});

describe('halts and runtimes', () => {
  it.each([
    [423, 'service_locked', 'service_locked'],
    [401, 'unauthorized', 'unauthorized'],
    [404, 'not_found', 'not_found'],
    [410, 'tenant_deleted', 'tenant_deleted'],
  ])('stops background syncs within the halt window after %i', async (status, error, reason) => {
    let failing = false;
    const service = serve(
      () => true,
      0,
      () => (failing ? { status, error } : null),
    );
    client = await NexusWebClient.create({ baseUrl: BASE_URL, apiKey: API_KEY, ttlMs: 40 });

    failing = true;
    await sleep(150);
    expect(client.haltReason).toBe(reason);
    const afterHalt = service.syncCalls();
    await sleep(400);

    // The next attempt is five minutes away; an idle tab sends nothing meanwhile.
    expect(service.syncCalls() - afterHalt).toBeLessThanOrEqual(1);
  });

  it('rejects a TTL a timer cannot hold', async () => {
    serve(() => true);
    await expect(
      NexusWebClient.create({ baseUrl: BASE_URL, apiKey: API_KEY, ttlMs: 2 ** 31 }),
    ).rejects.toBeInstanceOf(NexusConfigError);
  });

  it('holds no stream or timer under an SSR DOM shim', async () => {
    const service = serve(() => true);
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', null);
    client = await NexusWebClient.create({ baseUrl: BASE_URL, apiKey: API_KEY, ttlMs: 40 });
    const syncs = service.syncCalls();
    await sleep(300);

    expect(service.streamCalls()).toBe(0);
    expect(service.syncCalls()).toBe(syncs);
  });

  it('streams inside a Web Worker', async () => {
    const service = serve(() => true);
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('document', undefined);
    // `isWorkerGlobal()` asks whether globalThis is an instance of WorkerGlobalScope.
    const WorkerGlobalScope = function WorkerGlobalScope(): void {
      // a constructor only for `instanceof`
    };
    Object.defineProperty(WorkerGlobalScope, Symbol.hasInstance, {
      value: (candidate: unknown) => candidate === globalThis,
    });
    vi.stubGlobal('WorkerGlobalScope', WorkerGlobalScope);
    client = await NexusWebClient.create({ baseUrl: BASE_URL, apiKey: API_KEY, ttlMs: 40 });
    await sleep(50);

    expect(service.streamCalls()).toBeGreaterThan(0);
  });
});
