import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  OpenFeature,
  ProviderEvents,
  ProviderStatus,
  StandardResolutionReasons,
} from '@openfeature/web-sdk';
import { NexusProvider } from '../provider';
import { recordingLogger, sleep, stubService, validConfig, type ServiceStub } from './support';

/**
 * The provider driven only through the OpenFeature API, so the SDK's own wrapper, event
 * forwarding, status tracking and reconciliation are part of what is tested.
 */
describe('through the OpenFeature Web SDK', () => {
  let service: ServiceStub;

  beforeEach(() => {
    service = stubService({
      flags: { 'a.flag': true, 'b.flag': false },
      configs: { 'page.title': 'Hi' },
    });
  });

  afterEach(async () => {
    await OpenFeature.clearProviders();
    await OpenFeature.clearContexts();
    OpenFeature.clearHandlers();
    vi.restoreAllMocks();
    service.restore();
  });

  const create = (): NexusProvider =>
    new NexusProvider(validConfig, { logger: recordingLogger().logger });

  it('resolves through a client, and reports a missing flag with reason ERROR', async () => {
    await OpenFeature.setProviderAndWait(create());
    const client = OpenFeature.getClient();

    expect(client.getBooleanDetails('a.flag', false).reason).toBe(StandardResolutionReasons.STATIC);
    const missing = client.getBooleanDetails('missing', false);
    expect(missing.reason).toBe(StandardResolutionReasons.ERROR);
    expect(missing.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
  });

  it('targets after setContext, and does not reconcile a context that fetches nothing', async () => {
    service.setEvaluation({ 'a.flag': false });
    await OpenFeature.setProviderAndWait(create());
    await OpenFeature.setContext({ targetingKey: 'user-1' });
    const client = OpenFeature.getClient();
    expect(client.getBooleanDetails('a.flag', true).reason).toBe(
      StandardResolutionReasons.TARGETING_MATCH,
    );

    const reconciling = vi.fn();
    OpenFeature.addHandler(ProviderEvents.Reconciling, reconciling);
    await OpenFeature.setContext({ targetingKey: 'user-1' });
    expect(reconciling).not.toHaveBeenCalled();
    expect(service.evaluateCalls).toHaveLength(1);
  });

  it('refuses to be bound to a second domain', async () => {
    const provider = create();
    await OpenFeature.setProviderAndWait(provider);
    expect(() => OpenFeature.setProvider('other-domain', provider)).toThrow();
  });

  it('announces a snapshot change once, after the targeted values moved', async () => {
    service.setEvaluation({ 'a.flag': false });
    await OpenFeature.setProviderAndWait(create());
    await OpenFeature.setContext({ targetingKey: 'user-1' });
    const client = OpenFeature.getClient();

    const seen: boolean[] = [];
    client.addHandler(ProviderEvents.ConfigurationChanged, () => {
      seen.push(client.getBooleanValue('a.flag', false));
    });
    service.setSnapshot({ 'a.flag': true, 'b.flag': true });
    service.setEvaluation({ 'a.flag': true });
    service.emit('flag.updated');
    await sleep(200);

    expect(seen).toEqual([true]);
  });

  it('announces once, with the newest values, when revisions arrive during a refresh', async () => {
    service.setEvaluation({ 'a.flag': false });
    await OpenFeature.setProviderAndWait(create());
    await OpenFeature.setContext({ targetingKey: 'user-1' });
    const client = OpenFeature.getClient();

    const seen: boolean[] = [];
    client.addHandler(ProviderEvents.ConfigurationChanged, () => {
      seen.push(client.getBooleanValue('a.flag', false));
    });

    service.setSnapshot({ 'a.flag': true, 'b.flag': false });
    service.setEvaluation({ delayed: { 'a.flag': false }, delayMs: 60 });
    service.emit('flag.updated');
    await sleep(20);
    service.setSnapshot({ 'a.flag': true, 'b.flag': true });
    service.setEvaluation({ delayed: { 'a.flag': true }, delayMs: 60 });
    service.emit('flag.updated');
    await sleep(300);

    expect(seen).toEqual([true]);
  });

  it('announces nothing for a refresh that close interrupted', async () => {
    service.setEvaluation({ 'a.flag': false });
    await OpenFeature.setProviderAndWait(create());
    await OpenFeature.setContext({ targetingKey: 'user-1' });
    const changed = vi.fn();
    OpenFeature.getClient().addHandler(ProviderEvents.ConfigurationChanged, changed);

    service.setSnapshot({ 'a.flag': true, 'b.flag': true });
    service.setEvaluation({ delayed: { 'a.flag': true }, delayMs: 60 });
    service.emit('flag.updated');
    await sleep(20);
    await OpenFeature.close();
    await sleep(150);

    expect(changed).not.toHaveBeenCalled();
  });

  it('goes STALE while the service is locked down, and READY again once a sync succeeds', async () => {
    const provider = create();
    const ownReady = vi.fn();
    provider.events.addHandler(ProviderEvents.Ready, ownReady);
    await OpenFeature.setProviderAndWait(provider);
    // Startup's Ready is the SDK's alone; the provider adds none of its own (#43).
    expect(ownReady).not.toHaveBeenCalled();

    const client = OpenFeature.getClient();
    const ready = vi.fn();
    const stale = vi.fn();
    // A handler added while the status already matches runs at once: that is call one.
    client.addHandler(ProviderEvents.Ready, ready);
    client.addHandler(ProviderEvents.Stale, stale);
    expect(ready).toHaveBeenCalledTimes(1);

    service.setSyncStatus(423, { error: 'service_locked' });
    service.emit('flag.updated');
    await sleep(100);

    expect(stale).toHaveBeenCalledTimes(1);
    expect(client.providerStatus).toBe(ProviderStatus.STALE);
    // Same values, marked as possibly out of date.
    const details = client.getBooleanDetails('a.flag', false);
    expect(details.value).toBe(true);
    expect(details.reason).toBe(StandardResolutionReasons.STALE);
    expect(client.getStringDetails('page.title', '').reason).toBe(StandardResolutionReasons.STALE);

    // Past the five-minute halt window, a read starts the retry, which succeeds.
    service.setSyncStatus(null);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
    client.getBooleanValue('a.flag', false);
    await sleep(100);

    expect(ready).toHaveBeenCalledTimes(2);
    expect(client.providerStatus).toBe(ProviderStatus.READY);
    expect(client.getBooleanDetails('a.flag', false).reason).toBe(StandardResolutionReasons.STATIC);
    expect(stale).toHaveBeenCalledTimes(1);
  });

  it('recovers to READY after a quarantine lapses, on the next client notification', async () => {
    await OpenFeature.setProviderAndWait(create());
    const client = OpenFeature.getClient();
    const ready = vi.fn();
    client.addHandler(ProviderEvents.Ready, ready);
    expect(ready).toHaveBeenCalledTimes(1);

    const now = Date.now();
    service.setSyncStatus(429, {
      error: 'quarantined',
      expires_at: new Date(now + 5_000).toISOString(),
    });
    service.emit('flag.updated');
    await sleep(100);
    expect(client.providerStatus).toBe(ProviderStatus.STALE);

    service.setSyncStatus(null);
    vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
    client.getBooleanValue('a.flag', false);
    await sleep(100);

    expect(client.providerStatus).toBe(ProviderStatus.READY);
    expect(ready).toHaveBeenCalledTimes(2);
  });
});
