import { OpenFeature, ProviderStatus, StandardResolutionReasons } from '@openfeature/web-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NexusProvider, type NexusConnectionState } from '../index';
import { sleep, stubService, validConfig } from './support';

afterEach(async () => {
  await OpenFeature.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('NexusProvider transport error diagnostics (#691)', () => {
  it('exposes connectionState and lastSyncError across init, offline, degraded (423), recovery, and close', async () => {
    const stub = stubService({ flags: { 'a.flag': true } });
    let networkFail = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (networkFail && url.endsWith('/v1/sync')) {
        return Promise.reject(new TypeError('network offline'));
      }
      return origFetch(input, init);
    };

    try {
      const provider = new NexusProvider(validConfig);
      expect(provider.connectionState).toBeUndefined();
      expect(provider.lastSyncError).toBeNull();

      await OpenFeature.setProviderAndWait(provider);
      const state: NexusConnectionState | undefined = provider.connectionState;
      expect(state).toBe('online');
      expect(provider.lastSyncError).toBeNull();

      // Network failure -> offline
      networkFail = true;
      stub.emit('flag.updated');
      await sleep(100);
      expect(provider.connectionState).toBe('offline');
      expect(provider.lastSyncError).toBeInstanceOf(TypeError);

      // Server refusal (423) -> degraded, clears lastSyncError
      networkFail = false;
      stub.setSyncStatus(423, { error: 'service_locked' });
      stub.emit('flag.updated');
      await sleep(100);
      expect(provider.connectionState).toBe('degraded');
      expect(provider.lastSyncError).toBeNull();

      // Recovery -> online
      stub.setSyncStatus(null);
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
      OpenFeature.getClient().getBooleanValue('a.flag', false);
      await sleep(100);
      expect(provider.connectionState).toBe('online');
      expect(provider.lastSyncError).toBeNull();

      await OpenFeature.close();
      expect(provider.connectionState).toBeUndefined();
      expect(provider.lastSyncError).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
      stub.restore();
    }
  });

  it('stays STALE when a sync fails with a network error after quarantine expires', async () => {
    const stub = stubService({ flags: { 'a.flag': true } });
    let networkFail = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (networkFail && url.endsWith('/v1/sync')) {
        return Promise.reject(new TypeError('still offline'));
      }
      return origFetch(input, init);
    };

    try {
      const provider = new NexusProvider(validConfig);
      await OpenFeature.setProviderAndWait(provider);
      const client = OpenFeature.getClient();

      const now = Date.now();
      stub.setSyncStatus(429, {
        error: 'quarantined',
        expires_at: new Date(now + 5_000).toISOString(),
      });
      stub.emit('flag.updated');
      await sleep(100);
      expect(client.providerStatus).toBe(ProviderStatus.STALE);

      // Quarantine expires, next sync fails on the network: must remain STALE.
      stub.setSyncStatus(null);
      networkFail = true;
      vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
      client.getBooleanValue('a.flag', false);
      await sleep(100);
      expect(client.providerStatus).toBe(ProviderStatus.STALE);
      expect(client.getBooleanDetails('a.flag', false).reason).toBe(
        StandardResolutionReasons.STALE,
      );

      // Recovery restores READY.
      networkFail = false;
      vi.spyOn(Date, 'now').mockReturnValue(now + 12 * 60_000);
      client.getBooleanValue('a.flag', false);
      await sleep(100);
      expect(client.providerStatus).toBe(ProviderStatus.READY);
    } finally {
      globalThis.fetch = origFetch;
      stub.restore();
    }
  });
});
