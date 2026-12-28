import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  ErrorCode,
  ProviderEvents,
  ProviderFatalError,
  StandardResolutionReasons,
} from '@openfeature/web-sdk';
import { NexusClosedError, NexusConfigError, NexusInitError } from '../core/errors';
import { NexusWebClient } from '../client';
import { NexusProvider, createOpenFeatureProvider, type NexusWebProviderConfig } from '../provider';
import type * as PublicApi from '../index';
import {
  API_KEY,
  BASE_URL,
  noopLogger,
  recordingLogger,
  sleep,
  stubService,
  validConfig,
  type ServiceStub,
} from './support';
import { BACKEND_SYNC_V0_4_1 } from './fixtures/sync-backend-v0.4.1';

const backendSync = (): string => BACKEND_SYNC_V0_4_1;

/** Text of a JSON object nested `levels` deep: `{"n":{"n":...{}}}`. */
const nestedJson = (levels: number): string =>
  '{"n":'.repeat(levels - 1) + '{}' + '}'.repeat(levels - 1);

describe('NexusProvider', () => {
  let service: ServiceStub;
  let provider: NexusProvider | undefined;

  beforeEach(() => {
    service = stubService({
      flags: { 'a.flag': true, 'b.flag': false },
      configs: { 'page.title': 'Hello', 'list.max': 50 },
    });
  });

  afterEach(async () => {
    await provider?.onClose();
    provider = undefined;
    service.restore();
    vi.restoreAllMocks();
  });

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  describe('lifecycle', () => {
    it('syncs and opens the stream on initialize, owning its own client', async () => {
      provider = new NexusProvider(validConfig);
      await provider.initialize({});
      await sleep(30);

      expect(service.syncCalls).toHaveLength(1);
      expect(service.streamCalls).toHaveLength(1);
      // The key travels in a header, never in the URL, so it stays out of logs
      // and referrers.
      const headers = service.syncCalls[0]?.init?.headers as Record<string, string>;
      expect(headers['X-Nexus-API-Key']).toBe(API_KEY);
      expect(service.syncCalls[0]?.url).toBe(`${BASE_URL}/v1/sync`);
      expect(provider.streamState).toBe('connected');
    });

    it('syncs with the developer session from /__westyx when neither baseUrl nor apiKey is set', async () => {
      const stubbed = globalThis.fetch;
      globalThis.fetch = vi.fn((input: unknown, init?: RequestInit) =>
        input === '/__westyx/session'
          ? Promise.resolve(
              new Response(
                JSON.stringify({
                  endpoint: BASE_URL,
                  token: 'dev-session-token',
                  expires_at: new Date(Date.now() + 3_600_000).toISOString(),
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              ),
            )
          : stubbed(input as RequestInfo, init),
      );

      provider = new NexusProvider({});
      await provider.initialize({});

      const headers = service.syncCalls[0]?.init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer dev-session-token');
      expect(headers['X-Nexus-API-Key']).toBeUndefined();
      expect(service.syncCalls[0]?.url).toBe(`${BASE_URL}/v1/sync`);
    });

    it('rejects a secret key rather than sending it from a browser', async () => {
      provider = new NexusProvider({ baseUrl: BASE_URL, apiKey: 'wxs_secret_key' });
      await expect(provider.initialize({})).rejects.toThrow(/public key/i);
      expect(service.syncCalls).toHaveLength(0);
      provider = undefined;
    });

    it('reports an unreachable service rather than resolving defaults as answers', async () => {
      service.restore();
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.reject(new Error('offline'))),
      );

      provider = new NexusProvider(validConfig);
      await expect(provider.initialize({})).rejects.toThrow();
      provider = undefined;
    });

    it('releases the stream and the held identity on close', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });
      await sleep(30);

      const streamsBefore = service.streamCalls.length;
      await provider.onClose();
      await sleep(60);

      expect(service.streamCalls).toHaveLength(streamsBefore);
      expect(provider.streamState).toBe('idle');
      // An evaluation after close says so rather than answering from a client
      // that no longer exists.
      const result = provider.resolveBooleanEvaluation('a.flag', false, {}, noopLogger);
      expect(result.errorCode).toBe(ErrorCode.PROVIDER_NOT_READY);
      provider = undefined;
    });

    it('does not leave a second client streaming when initialize runs twice', async () => {
      provider = new NexusProvider(validConfig);
      await provider.initialize({});
      await sleep(30);
      await provider.initialize({});
      await sleep(30);

      // Two initialisations, two streams - but the first was closed rather than
      // left running with nothing able to stop it.
      expect(service.streamCalls).toHaveLength(2);
      expect(provider.streamState).toBe('connected');
    });
  });

  describe('lifecycle hardening', () => {
    it('keeps the key out of every enumerable view of the provider', () => {
      provider = new NexusProvider(validConfig);
      expect(JSON.stringify(provider)).not.toContain(API_KEY);
      expect(Object.keys(provider)).not.toContain('config');
    });

    it('copies the cooldown list, so mutating it later changes nothing', async () => {
      const cooldown: unknown[] = [1, 2];
      provider = new NexusProvider({ ...validConfig, sseReconnectCooldown: cooldown as number[] });
      // An invalid entry would fail initialize as fatal if the provider read the caller's array.
      cooldown[0] = 'not-a-number';
      await expect(provider.initialize({})).resolves.toBeUndefined();
    });

    it('closes the superseded client when two initialize calls overlap', async () => {
      service.restore();
      let release: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const streamSignals: AbortSignal[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((input: unknown, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : String(input);
          if (url.endsWith('/v1/sync')) {
            return held.then(
              () =>
                new Response(
                  JSON.stringify({
                    key_type: 'pk',
                    service_kind: 'frontend',
                    synced_at: new Date().toISOString(),
                  }),
                  { status: 200, headers: { 'Content-Type': 'application/json' } },
                ),
            );
          }
          if (url.endsWith('/v1/stream') && init?.signal) streamSignals.push(init.signal);
          return new Promise<Response>(() => undefined);
        }),
      );

      const p = new NexusProvider(validConfig);
      const first = p.initialize({});
      const second = p.initialize({});
      release?.();
      await Promise.all([first, second]);
      await sleep(20);
      await p.onClose();

      // Every stream either client opened is released; none is left running with nothing able to stop it.
      expect(streamSignals.length).toBeGreaterThan(0);
      expect(streamSignals.every((signal) => signal.aborted)).toBe(true);
    });

    it('answers PROVIDER_NOT_READY after a failed re-initialize, not from the old client', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });
      const ctx = { targetingKey: 'user-1' };
      expect(provider.resolveBooleanEvaluation('a.flag', true, ctx, noopLogger).reason).toBe(
        StandardResolutionReasons.TARGETING_MATCH,
      );

      service.setSyncStatus(503);
      await expect(provider.initialize(ctx)).rejects.toBeInstanceOf(NexusInitError);

      const result = provider.resolveBooleanEvaluation('a.flag', true, ctx, noopLogger);
      expect(result.errorCode).toBe(ErrorCode.PROVIDER_NOT_READY);
    });

    it('refuses to re-initialize after close', async () => {
      const p = new NexusProvider(validConfig);
      await p.initialize({});
      await p.onClose();
      const calls = service.calls.length;

      const err = await p.initialize({}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderFatalError);
      expect((err as ProviderFatalError).cause).toBeInstanceOf(NexusClosedError);
      expect((err as Error).message).toContain('create a new NexusProvider');
      expect(service.calls).toHaveLength(calls);
    });
  });

  // ── Boolean resolution without targeting ───────────────────────────────────

  describe('boolean resolution', () => {
    beforeEach(async () => {
      provider = new NexusProvider(validConfig);
      await provider.initialize({});
      await sleep(20);
    });

    it('answers a flag that is on from the snapshot, with STATIC', () => {
      const result = provider!.resolveBooleanEvaluation('a.flag', false, {}, noopLogger);
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.STATIC);
      expect(result.variant).toBe('true');
      expect(result.errorCode).toBeUndefined();
    });

    it('answers a flag that is off with false and no error', () => {
      const result = provider!.resolveBooleanEvaluation('b.flag', true, {}, noopLogger);
      expect(result.value).toBe(false);
      expect(result.reason).toBe(StandardResolutionReasons.STATIC);
      expect(result.errorCode).toBeUndefined();
    });

    it('reports a flag that does not exist as FLAG_NOT_FOUND, not as a success', () => {
      // A flag that is off and a flag that does not exist are different answers.
      // Reporting the second as a successful STATIC resolution silently overrode
      // a caller's `true` default for every misspelt key.
      const result = provider!.resolveBooleanEvaluation('no.such.flag', true, {}, noopLogger);
      expect(result.value).toBe(true);
      // The specification requires reason ERROR whenever an error code is set.
      expect(result.reason).toBe(StandardResolutionReasons.ERROR);
      expect(result.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
    });

    it('makes no request when the context carries no identity', async () => {
      provider!.resolveBooleanEvaluation('a.flag', false, {}, noopLogger);
      await sleep(20);
      expect(service.evaluateCalls).toHaveLength(0);
    });

    it('ignores an empty targeting key, so an unset identity does not target', async () => {
      await provider!.onContextChange({}, { targetingKey: '' });
      const result = provider!.resolveBooleanEvaluation('a.flag', false, {}, noopLogger);
      expect(result.reason).toBe(StandardResolutionReasons.STATIC);
      expect(service.evaluateCalls).toHaveLength(0);
    });
  });

  // ── Per-user targeting ─────────────────────────────────────────────────────

  describe('per-user targeting', () => {
    it('fetches once at initialize when the context already carries an identity', async () => {
      service.setEvaluation({ 'a.flag': false, 'b.flag': true });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1', plan: 'pro' });

      expect(service.evaluateCalls).toHaveLength(1);

      // Every flag in the snapshot in one round trip, so a page reading twenty
      // flags costs one call.
      const body = service.evaluateCalls[0]?.body as {
        keys: string[];
        user_id: string;
        attributes: Record<string, string>;
      };
      expect(body.keys.sort()).toEqual(['a.flag', 'b.flag']);
      expect(body.user_id).toBe('user-1');
      expect(body.attributes).toEqual({ plan: 'pro' });

      // The targeted answers, not the snapshot's, for the context they were fetched for.
      const ctx = { targetingKey: 'user-1', plan: 'pro' };
      const a = provider.resolveBooleanEvaluation('a.flag', false, ctx, noopLogger);
      expect(a.value).toBe(false);
      expect(a.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
      const b = provider.resolveBooleanEvaluation('b.flag', false, ctx, noopLogger);
      expect(b.value).toBe(true);
      expect(b.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);

      // The same identity without the attribute is a different question: the
      // snapshot answers, as STALE.
      const bare = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-1' },
        noopLogger,
      );
      expect(bare.value).toBe(true);
      expect(bare.reason).toBe(StandardResolutionReasons.STALE);
    });

    it('drops a privileged answer when an attribute is downgraded under the same identity', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1', plan: 'pro' });

      service.setEvaluation({ hang: true });
      void provider.onContextChange(
        { targetingKey: 'user-1', plan: 'pro' },
        { targetingKey: 'user-1', plan: 'free' },
      );

      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-1', plan: 'free' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.STALE);
    });

    it('aborts a superseded evaluate-ab when the context changes again', async () => {
      provider = new NexusProvider(validConfig);
      await provider.initialize({});
      service.setEvaluation({ hang: true });
      void provider.onContextChange({}, { targetingKey: 'user-1' });
      await sleep(10);

      const signal = service.evaluateCalls[0]?.init?.signal;
      expect(signal?.aborted).toBe(false);
      // The client stays open: only the store's own abort can reach this request.
      service.setEvaluation({ 'a.flag': false });
      await provider.onContextChange({ targetingKey: 'user-1' }, { targetingKey: 'user-2' });
      expect(signal?.aborted).toBe(true);
    });

    it('never serves a non-boolean evaluate-ab value as a targeted answer', async () => {
      service.setEvaluation({ raw: { 'a.flag': 'false' } });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });

      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-1' },
        noopLogger,
      );
      expect(typeof result.value).toBe('boolean');
      expect(result.reason).not.toBe(StandardResolutionReasons.TARGETING_MATCH);
    });

    it('sends only string context fields, and never the targeting key as an attribute', async () => {
      const { logger, records } = recordingLogger();
      service.setEvaluation({ 'a.flag': true });
      provider = new NexusProvider(validConfig, { logger });
      await provider.initialize({
        targetingKey: 'user-1',
        plan: 'pro',
        age: 30,
        beta: true,
        tags: ['a'],
      });

      const body = service.evaluateCalls[0]?.body as { attributes: Record<string, string> };
      // A coerced attribute would compare against nothing: the cohort matcher
      // compares strings with eq / neq / in.
      expect(body.attributes).toEqual({ plan: 'pro' });
      // Reported at warn: the symptom is a cohort rule that never matches for
      // anyone, and the default OpenFeature logger discards debug.
      expect(records.filter((r) => r.level === 'warn').length).toBeGreaterThanOrEqual(3);
    });

    it('re-fetches when the identity changes, and replaces the stored answers', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });
      expect(service.evaluateCalls).toHaveLength(1);

      service.setEvaluation({ 'a.flag': true });
      await provider.onContextChange({ targetingKey: 'user-1' }, { targetingKey: 'user-2' });

      expect(service.evaluateCalls).toHaveLength(2);
      expect(service.evaluateCalls[1]?.body).toMatchObject({ user_id: 'user-2' });
      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-2' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
    });

    it('makes no request for a context change that changes nothing it sends', async () => {
      service.setEvaluation({ 'a.flag': true });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1', plan: 'pro' });
      expect(service.evaluateCalls).toHaveLength(1);

      // A context object rebuilt with the same contents is a re-render, not a new
      // question.
      await provider.onContextChange(
        { targetingKey: 'user-1', plan: 'pro' },
        { targetingKey: 'user-1', plan: 'pro' },
      );
      expect(service.evaluateCalls).toHaveLength(1);
    });

    it('re-fetches when an attribute changes under the same identity', async () => {
      service.setEvaluation({ 'a.flag': true });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1', plan: 'free' });

      await provider.onContextChange(
        { targetingKey: 'user-1', plan: 'free' },
        { targetingKey: 'user-1', plan: 'pro' },
      );
      expect(service.evaluateCalls).toHaveLength(2);
      expect(service.evaluateCalls[1]?.body).toMatchObject({ attributes: { plan: 'pro' } });
    });

    it('answers nothing targeted for an identity it has not fetched for', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });

      // Answering from the previous user's map would be a targeted answer for the
      // wrong person, which is worse than no targeted answer at all.
      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-9' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.STALE);
    });

    it('announces no ConfigurationChanged for a context change or during initialize', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      const handler = vi.fn();
      provider.events.addHandler(ProviderEvents.ConfigurationChanged, handler);

      // The SDK announces a context change itself (ContextChanged); a second event would double it.
      await provider.initialize({ targetingKey: 'user-1' });
      await provider.onContextChange({ targetingKey: 'user-1' }, { targetingKey: 'user-2' });

      expect(service.evaluateCalls).toHaveLength(2);
      expect(handler).not.toHaveBeenCalled();
    });

    it('emits nothing before initialize settles, and is ready with a change that arrived meanwhile', async () => {
      service.setEvaluation({ delayed: { 'a.flag': false }, delayMs: 60 });
      provider = new NexusProvider(validConfig);
      const early: string[] = [];
      let settled = false;
      provider.events.addHandler(ProviderEvents.ConfigurationChanged, () => {
        if (!settled) early.push('changed');
      });
      provider.events.addHandler(ProviderEvents.Stale, () => {
        if (!settled) early.push('stale');
      });

      const initializing = provider.initialize({ targetingKey: 'user-1' });
      await sleep(20);
      // A configuration change over the stream while the first targeted fetch is in flight.
      service.setSnapshot({ 'a.flag': true, 'b.flag': true });
      service.setEvaluation({ 'a.flag': true, 'b.flag': true });
      service.emit('flag.updated');
      await initializing;
      settled = true;

      expect(early).toEqual([]);
      // Ready means targeted, with the change already in: no STALE first render.
      const result = provider.resolveBooleanEvaluation(
        'b.flag',
        false,
        { targetingKey: 'user-1' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
    });

    it('returns no promise when the context change needs no request', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      const ctx = { targetingKey: 'user-1', plan: 'pro' };
      await provider.initialize(ctx);

      // A Promise here would put the SDK into RECONCILING for a change that fetches nothing.
      expect(provider.onContextChange(ctx, { ...ctx })).toBeUndefined();
      expect(provider.onContextChange(ctx, {})).toBeUndefined();

      // Dropping the identity drops the answers held for it.
      const result = provider.resolveBooleanEvaluation('a.flag', true, ctx, noopLogger);
      expect(result.reason).not.toBe(StandardResolutionReasons.TARGETING_MATCH);
      expect(service.evaluateCalls).toHaveLength(1);
    });

    it('stays targeted when the context switches back while another identity is in flight', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      const user1 = { targetingKey: 'user-1' };
      await provider.initialize(user1);

      service.setEvaluation({ delayed: { 'a.flag': true }, delayMs: 40 });
      void provider.onContextChange(user1, { targetingKey: 'user-2' });
      await sleep(5);
      // Back to the identity whose answers are cached, before user-2's answer arrives: that late
      // answer must not replace user-1's.
      service.setEvaluation({ 'a.flag': false });
      await provider.onContextChange({ targetingKey: 'user-2' }, user1);
      await sleep(80);

      const result = provider.resolveBooleanEvaluation('a.flag', true, user1, noopLogger);
      expect(result.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
      expect(result.value).toBe(false);
    });

    it('drops the pre-hold answers once the context moves away under a hold', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig, { logger: recordingLogger().logger });
      const user1 = { targetingKey: 'user-1' };
      await provider.initialize(user1);

      service.setEvaluation({ status: 423, body: { error: 'service_locked' } });
      await provider.onContextChange(user1, { targetingKey: 'user-1', plan: 'x' });
      // user-1 -> user-2 -> user-1 while the hold is in force: the answers fetched before it
      // belong to a context that was left, so they must not come back as targeted.
      void provider.onContextChange(
        { targetingKey: 'user-1', plan: 'x' },
        { targetingKey: 'user-2' },
      );
      void provider.onContextChange({ targetingKey: 'user-2' }, user1);

      const result = provider.resolveBooleanEvaluation('a.flag', false, user1, noopLogger);
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.STALE);
    });

    it('does not answer a new identity from the previous one while a hold is active', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig, { logger: recordingLogger().logger });
      await provider.initialize({ targetingKey: 'user-1' });

      service.setEvaluation({ status: 423, body: { error: 'service_locked' } });
      await provider.onContextChange(
        { targetingKey: 'user-1' },
        { targetingKey: 'user-1', plan: 'x' },
      );
      const calls = service.evaluateCalls.length;

      expect(
        provider.onContextChange({ targetingKey: 'user-1', plan: 'x' }, { targetingKey: 'user-2' }),
      ).toBeUndefined();
      expect(service.evaluateCalls).toHaveLength(calls);
      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-2' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.STALE);
    });

    it('emits nothing when a forced refresh produces the same answers', async () => {
      service.setEvaluation({ 'a.flag': true, 'b.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });
      await sleep(30);

      const handler = vi.fn();
      provider.events.addHandler(ProviderEvents.ConfigurationChanged, handler);
      // An unchanged refresh emitting an event would re-render every component
      // bound to a flag on every sync.
      await provider.onContextChange(
        { targetingKey: 'user-1' },
        { targetingKey: 'user-1', plan: 'x' },
      );
      expect(handler).not.toHaveBeenCalled();
    });

    it('spends nothing on a stream state change that moved no flag', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });

      const handler = vi.fn();
      provider.events.addHandler(ProviderEvents.ConfigurationChanged, handler);
      // The stream connecting is observable, and the client reports it - but no
      // flag moved. Acting on it cost one `evaluate-ab` round trip per user on
      // every connect, reconnect and fall-back-to-polling.
      await sleep(80);

      expect(provider.streamState).toBe('connected');
      expect(service.evaluateCalls).toHaveLength(1);
      expect(handler).not.toHaveBeenCalled();
    });

    it('re-asks the targeted values when the stream reports a change', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });
      await sleep(30);
      expect(service.evaluateCalls).toHaveLength(1);

      // Without this, a flag change arriving over the stream updates the snapshot
      // while every targeted evaluation keeps serving the pre-change answer.
      service.setSnapshot({ 'a.flag': true, 'b.flag': false }, {});
      service.setEvaluation({ 'a.flag': true });
      service.emit('flag.updated');
      await sleep(120);

      expect(service.evaluateCalls.length).toBeGreaterThan(1);
      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-1' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
    });
  });

  // ── Failure behaviour ──────────────────────────────────────────────────────

  describe('failure behaviour', () => {
    it('serves the snapshot as STALE when the targeted fetch fails', async () => {
      service.setEvaluation({ status: 500 });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });

      // Never the caller's default: signalling an error here would hand back
      // `false` for a flag that is genuinely on, because of one failed request.
      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-1' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.STALE);
      expect(result.errorCode).toBeUndefined();
      expect(result.errorMessage).toBeUndefined();
    });

    it('keeps the previous targeted values when a later fetch fails', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });
      expect(
        provider.resolveBooleanEvaluation('a.flag', true, { targetingKey: 'user-1' }, noopLogger)
          .value,
      ).toBe(false);

      service.setEvaluation({ status: 500 });
      service.emit('flag.updated');
      await sleep(120);

      // Clearing them would turn a transient error into a visible flag flip.
      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        true,
        { targetingKey: 'user-1' },
        noopLogger,
      );
      expect(result.value).toBe(false);
      expect(result.reason).toBe(StandardResolutionReasons.TARGETING_MATCH);
    });

    it('serves the snapshot as STATIC and stops asking when the add-on is inactive', async () => {
      service.setEvaluation({ status: 403, body: { error: 'ab_testing add-on not active' } });
      const { logger, records } = recordingLogger();
      provider = new NexusProvider(validConfig, { logger });
      await provider.initialize({ targetingKey: 'user-1' });

      expect(service.evaluateCalls).toHaveLength(1);
      // For a project without the add-on the snapshot *is* authoritative, so
      // there is nothing stale about it.
      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-1' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.STATIC);
      expect(records.some((r) => r.level === 'debug')).toBe(true);

      // Suppressed: a second identity does not produce a second request.
      await provider.onContextChange({ targetingKey: 'user-1' }, { targetingKey: 'user-2' });
      expect(service.evaluateCalls).toHaveLength(1);
    });

    it('serves STALE, not STATIC, for a 403 that is not the add-on code', async () => {
      service.setEvaluation({ status: 403, body: { error: 'developer_wif_env_not_allowed' } });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });

      const result = provider.resolveBooleanEvaluation(
        'a.flag',
        false,
        { targetingKey: 'user-1' },
        noopLogger,
      );
      expect(result.value).toBe(true);
      expect(result.reason).toBe(StandardResolutionReasons.STALE);

      // Not an add-on answer, so nothing is suppressed: a new identity asks again.
      await provider.onContextChange({ targetingKey: 'user-1' }, { targetingKey: 'user-2' });
      expect(service.evaluateCalls).toHaveLength(2);
    });

    it('rejects an unusable option at construction, naming it and its value', () => {
      expect(() => new NexusProvider(validConfig, { addonSuppressionMs: -1 })).toThrow(
        /addonSuppressionMs.*-1/,
      );
      expect(() => new NexusProvider(validConfig, { addonSuppressionMs: Number.NaN })).toThrow(
        /finite/,
      );
    });
  });

  // ── Config-backed resolutions ──────────────────────────────────────────────

  describe('config resolution', () => {
    it('resolves a string config, and reports an absent key as FLAG_NOT_FOUND', async () => {
      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      const found = provider.resolveStringEvaluation('page.title', 'fallback', {}, noopLogger);
      expect(found.value).toBe('Hello');
      expect(found.reason).toBe(StandardResolutionReasons.STATIC);
      expect(found.variant).toBe('Hello');

      const missing = provider.resolveStringEvaluation(
        'no.such.config',
        'fallback',
        {},
        noopLogger,
      );
      expect(missing.value).toBe('fallback');
      expect(missing.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
    });

    it('resolves a number config and names what arrived on a mismatch', async () => {
      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      const found = provider.resolveNumberEvaluation('list.max', 0, {}, noopLogger);
      expect(found.value).toBe(50);

      const wrong = provider.resolveNumberEvaluation('page.title', 0, {}, noopLogger);
      expect(wrong.value).toBe(0);
      expect(wrong.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
      expect(wrong.errorMessage).toContain('got string');
    });

    it.each([
      ['a boolean', true],
      ['an empty string', ''],
      ['an empty array', []],
      ['null', null],
    ])('does not coerce %s into a number', async (_label, value) => {
      service.setSnapshot({}, { 'some.config': value });
      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      // `Number(true)` is 1, and `Number("")`, `Number([])` and `Number(null)`
      // are all 0 - each of which resolved to a confident-looking zero.
      const result = provider.resolveNumberEvaluation('some.config', 7, {}, noopLogger);
      expect(result.value).toBe(7);
      expect(result.errorCode).not.toBeUndefined();
    });

    it('holds the boundary: the largest safe integer is a number, 2^53 is not', async () => {
      service.setSnapshot({}, {});
      service.restore();
      // The two predicates are exact complements: the decoder promotes an
      // integer the safe range cannot round-trip, so every bigint reaching a
      // number resolution is one a `number` would change. This pins that
      // coupling from both sides.
      const body = JSON.stringify({
        key_type: 'pk',
        service_kind: 'frontend',
        flags: {},
        configs: {
          'safe.id': { value: '@S@', source: 'service' },
          'boundary.id': { value: '@B@', source: 'service' },
        },
      })
        .replace('"@S@"', '9007199254740991')
        .replace('"@B@"', '9007199254740992');
      vi.stubGlobal(
        'fetch',
        vi.fn((input: unknown) => {
          const url = typeof input === 'string' ? input : String(input);
          if (url.endsWith('/v1/sync')) {
            return Promise.resolve(
              new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }),
            );
          }
          return Promise.resolve(new Response('', { status: 503 }));
        }),
      );

      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      const safe = provider.resolveNumberEvaluation('safe.id', 0, {}, noopLogger);
      expect(safe.errorCode).toBeUndefined();
      expect(safe.value).toBe(9007199254740991);
      expect(safe.reason).toBe(StandardResolutionReasons.STATIC);

      const boundary = provider.resolveNumberEvaluation('boundary.id', 0, {}, noopLogger);
      expect(boundary.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
      expect(boundary.errorMessage).toContain('got bigint');
      provider = undefined;
    });

    it('does not round an integer beyond 2^53 into a different number', async () => {
      service.setSnapshot({}, {});
      service.restore();
      // The value has to survive JSON as written, so it goes in as a placeholder
      // and is substituted as source text. Writing it as a number literal would
      // round it to 2^53 before `JSON.stringify` ever saw it, and the test would
      // then measure the boundary rather than the value beyond it.
      const body = JSON.stringify({
        key_type: 'pk',
        service_kind: 'frontend',
        flags: {},
        configs: { 'huge.id': { value: '@H@', source: 'service' } },
      }).replace('"@H@"', '9007199254740993');
      vi.stubGlobal(
        'fetch',
        vi.fn((input: unknown) => {
          const url = typeof input === 'string' ? input : String(input);
          if (url.endsWith('/v1/sync')) {
            return Promise.resolve(
              new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }),
            );
          }
          return Promise.resolve(new Response('', { status: 503 }));
        }),
      );

      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      const result = provider.resolveNumberEvaluation('huge.id', 0, {}, noopLogger);
      expect(result.value).toBe(0);
      expect(result.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
      expect(result.errorMessage).toContain('got bigint');
      provider = undefined;
    });

    it('resolves an object config without a variant, and rejects a scalar', async () => {
      service.setSnapshot({}, { 'ui.theme': { color: 'blue' }, 'ui.name': 'plain' });
      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      const found = provider.resolveObjectEvaluation('ui.theme', {}, {}, noopLogger);
      expect(found.value).toEqual({ color: 'blue' });
      // A composite value has no short semantic identifier to name as a variant.
      expect(found.variant).toBeUndefined();

      const wrong = provider.resolveObjectEvaluation('ui.name', {}, {}, noopLogger);
      expect(wrong.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
    });

    it('carries an integer beyond 2^53 in a composite as its exact decimal string', async () => {
      service.setSnapshot({}, {});
      service.restore();
      // The value has to survive JSON as written, so the body is served verbatim:
      // a bigint cannot pass through an object literal and JSON.stringify.
      const body = JSON.stringify({
        key_type: 'pk',
        service_kind: 'frontend',
        flags: {},
        configs: {
          'big.payload': {
            value: {
              tenant: 'acme',
              snowflake: '@S@',
              nested: { id: '@N@' },
              ids: [3, '@A@'],
              ratio: 0.25,
            },
            source: 'service',
          },
          'huge.id': { value: '@H@', source: 'service' },
        },
      })
        .replace('"@S@"', '9007199254740993')
        .replace('"@N@"', '9007199254740993')
        .replace('"@A@"', '9007199254740993')
        .replace('"@H@"', '9007199254740993');
      vi.stubGlobal(
        'fetch',
        vi.fn((input: unknown) => {
          const url = typeof input === 'string' ? input : String(input);
          if (url.endsWith('/v1/sync')) {
            return Promise.resolve(
              new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }),
            );
          }
          return Promise.resolve(new Response('', { status: 503 }));
        }),
      );

      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      const result = provider.resolveObjectEvaluation('big.payload', {}, {}, noopLogger);
      expect(result.reason).toBe(StandardResolutionReasons.STATIC);
      // Ordinary values are untouched; only the integers a number cannot hold
      // exactly are carried as their decimal text.
      expect(result.value).toEqual({
        tenant: 'acme',
        snowflake: '9007199254740993',
        nested: { id: '9007199254740993' },
        ids: [3, '9007199254740993'],
        ratio: 0.25,
      });
      // The assertion that would have caught the defect: a bigint left in the
      // structure throws "Do not know how to serialize a BigInt" here.
      expect(() => JSON.stringify(result.value)).not.toThrow();

      // The two paths differ on purpose: the scalar caller asked for a number
      // and cannot have one exactly, while the object exists and failing the
      // whole structure over one field would lose the rest of it.
      const scalar = provider.resolveNumberEvaluation('huge.id', 0, {}, noopLogger);
      expect(scalar.errorCode).toBe(ErrorCode.TYPE_MISMATCH);
      provider = undefined;
    });

    it('treats a null config value as absent for every type', async () => {
      service.setSnapshot({}, { 'nothing.here': null });
      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      expect(provider.resolveStringEvaluation('nothing.here', 'd', {}, noopLogger).errorCode).toBe(
        ErrorCode.FLAG_NOT_FOUND,
      );
      expect(provider.resolveObjectEvaluation('nothing.here', {}, {}, noopLogger).errorCode).toBe(
        ErrorCode.FLAG_NOT_FOUND,
      );
    });

    it('resolves every typed value the backend sends from a real payload', async () => {
      service.setRawSync(backendSync());
      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      const max = provider.resolveNumberEvaluation('list.max', 0, {}, noopLogger);
      expect(max.value).toBe(50);
      expect(max.reason).toBe(StandardResolutionReasons.STATIC);
      expect(provider.resolveObjectEvaluation('ui.theme', {}, {}, noopLogger).value).toEqual({
        color: 'blue',
      });
      expect(provider.resolveStringEvaluation('page.title', '', {}, noopLogger).value).toBe(
        'Hello',
      );
      expect(provider.resolveNumberEvaluation('ids.big', 0, {}, noopLogger).errorCode).toBe(
        ErrorCode.TYPE_MISMATCH,
      );
      expect(provider.resolveObjectEvaluation('ids.nested', {}, {}, noopLogger).value).toEqual({
        id: '9007199254740993',
      });
      expect(provider.resolveNumberEvaluation('ui.cleared', 7, {}, noopLogger).errorCode).toBe(
        ErrorCode.FLAG_NOT_FOUND,
      );
      expect(provider.resolveBooleanEvaluation('a.flag', false, {}, noopLogger).value).toBe(true);
    });

    it('exposes the resources the server left out, across a 304', async () => {
      service.setSyncErrors([
        {
          code: 'config_unresolved_secret',
          resource_type: 'config',
          key: 'db.url',
          secret: 'db.password',
          detail: 'config "db.url" references a secret that is not set',
        },
      ]);
      provider = new NexusProvider(validConfig, { logger: recordingLogger().logger });
      expect(provider.syncErrors).toEqual([]);
      await provider.initialize({});

      expect(provider.syncErrors).toHaveLength(1);
      expect(provider.syncErrors[0]).toMatchObject({
        code: 'config_unresolved_secret',
        key: 'db.url',
      });
      expect(provider.syncErrors[0]).not.toHaveProperty('value');

      const syncs = service.syncCalls.length;
      service.setSyncStatus(304);
      service.emit('config.updated');
      await sleep(80);
      expect(service.syncCalls.length).toBeGreaterThan(syncs);
      expect(provider.syncErrors).toHaveLength(1);

      await provider.onClose();
      expect(provider.syncErrors).toEqual([]);
      provider = undefined;
    });

    it('hands out config objects nobody can poison', async () => {
      service.setSnapshot({}, { 'ui.theme': { color: 'blue' } });
      provider = new NexusProvider(validConfig);
      await provider.initialize({});

      const first = provider.resolveObjectEvaluation('ui.theme', {}, {}, noopLogger).value as {
        color: string;
      };
      expect(() => {
        first.color = 'red';
      }).toThrow(TypeError);
      expect(provider.resolveObjectEvaluation('ui.theme', {}, {}, noopLogger).value).toEqual({
        color: 'blue',
      });
    });

    it('drops an object config deeper than 64 levels at sync and reports it', async () => {
      const payload = backendSync().replace(
        '"configs": {',
        `"configs": {"deep.config":{"value":${nestedJson(65)},"source":"service"},`,
      );
      expect(payload).toContain('deep.config');
      service.setRawSync(payload);
      provider = new NexusProvider(validConfig, { logger: recordingLogger().logger });
      await provider.initialize({});

      const result = provider.resolveObjectEvaluation('deep.config', {}, {}, noopLogger);
      expect(result.errorCode).toBe(ErrorCode.FLAG_NOT_FOUND);
      expect(result.value).toEqual({});
      expect(
        provider.syncErrors.some((e) => e.code === 'config_too_deep' && e.key === 'deep.config'),
      ).toBe(true);
      // The rest of the payload is delivered.
      expect(provider.resolveNumberEvaluation('list.max', 0, {}, noopLogger).value).toBe(50);
    });

    it('never targets a config value, whatever the context carries', async () => {
      service.setEvaluation({ 'a.flag': false });
      provider = new NexusProvider(validConfig);
      await provider.initialize({ targetingKey: 'user-1' });
      const callsBefore = service.evaluateCalls.length;

      provider.resolveStringEvaluation('page.title', 'd', { targetingKey: 'user-1' }, noopLogger);
      provider.resolveNumberEvaluation('list.max', 0, { targetingKey: 'user-1' }, noopLogger);
      await sleep(20);

      // `evaluate-ab` is a flag concept: there is no such thing as a targeted
      // config value.
      expect(service.evaluateCalls).toHaveLength(callsBefore);
    });
  });

  it('createOpenFeatureProvider builds an equivalent provider', async () => {
    provider = createOpenFeatureProvider(validConfig);
    await provider.initialize({});
    expect(provider.resolveBooleanEvaluation('a.flag', false, {}, noopLogger).value).toBe(true);
  });

  // ── Interleaving ───────────────────────────────────────────────────────────
  //
  // The provider has three async entry points that can overlap, and the guards
  // that make them safe read `this.closed` across an await - which a type-aware
  // linter cannot see, because the field is written by a different method. It
  // reports both as dead code. They are proven here instead.

  describe('close racing an in-flight operation', () => {
    /** The first `/v1/sync` hangs until its signal aborts, as a real fetch would; later ones answer. */
    function stubHangingFirstSync(): { syncSignals: AbortSignal[]; streamUrls: string[] } {
      service.restore();
      const syncSignals: AbortSignal[] = [];
      const streamUrls: string[] = [];
      vi.stubGlobal(
        'fetch',
        vi.fn((input: unknown, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : String(input);
          if (url.endsWith('/v1/sync')) {
            const signal = init?.signal ?? new AbortController().signal;
            syncSignals.push(signal);
            if (syncSignals.length === 1) {
              return new Promise<Response>((_resolve, reject) => {
                signal.addEventListener(
                  'abort',
                  () => {
                    reject(new DOMException('aborted', 'AbortError'));
                  },
                  { once: true },
                );
              });
            }
            return Promise.resolve(
              new Response(
                JSON.stringify({
                  key_type: 'pk',
                  service_kind: 'frontend',
                  synced_at: new Date().toISOString(),
                  flags: { 'a.flag': { is_active: true, source: 'service' } },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } },
              ),
            );
          }
          streamUrls.push(url);
          return new Promise<Response>(() => undefined);
        }),
      );
      return { syncSignals, streamUrls };
    }

    it('aborts the initial sync when onClose lands while it is in flight', async () => {
      const { syncSignals, streamUrls } = stubHangingFirstSync();
      const p = new NexusProvider(validConfig);
      const initializing = p.initialize({});
      await sleep(5);

      await p.onClose();

      await expect(initializing).resolves.toBeUndefined();
      expect(syncSignals).toHaveLength(1);
      expect(syncSignals[0]?.aborted).toBe(true);
      expect(streamUrls).toHaveLength(0);
      const result = p.resolveBooleanEvaluation('a.flag', false, {}, noopLogger);
      expect(result.errorCode).toBe(ErrorCode.PROVIDER_NOT_READY);
    });

    it('aborts a superseded initial sync and lets the newer initialize finish', async () => {
      const { syncSignals } = stubHangingFirstSync();
      provider = new NexusProvider(validConfig);
      const first = provider.initialize({});
      await sleep(5);

      const second = provider.initialize({});

      await expect(first).resolves.toBeUndefined();
      await expect(second).resolves.toBeUndefined();
      expect(syncSignals).toHaveLength(2);
      expect(syncSignals[0]?.aborted).toBe(true);
      expect(syncSignals[1]?.aborted).toBe(false);
      const result = provider.resolveBooleanEvaluation('a.flag', false, {}, noopLogger);
      expect(result.value).toBe(true);
      expect(result.errorCode).toBeUndefined();
    });

    it('releases a client whose sync completed just before onClose', async () => {
      // The sync finished before the abort could reach it, so the client exists and must be closed.
      let release: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const realCreate = NexusWebClient.create.bind(NexusWebClient);
      let created: NexusWebClient | undefined;
      vi.spyOn(NexusWebClient, 'create').mockImplementationOnce(async (config) => {
        created = await realCreate(config);
        await held;
        return created;
      });
      const p = new NexusProvider(validConfig);
      const initializing = p.initialize({});
      await vi.waitFor(() => {
        expect(created).toBeDefined();
      });

      await p.onClose();
      release?.();
      await initializing;

      expect(created?.isClosed).toBe(true);
      const result = p.resolveBooleanEvaluation('a.flag', false, {}, noopLogger);
      expect(result.errorCode).toBe(ErrorCode.PROVIDER_NOT_READY);
    });

    it('releases a client created after onClose rather than storing it', async () => {
      service.restore();
      let releaseSync: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        releaseSync = resolve;
      });

      vi.stubGlobal(
        'fetch',
        vi.fn((input: unknown) => {
          const url = typeof input === 'string' ? input : String(input);
          if (url.endsWith('/v1/sync')) {
            return held.then(
              () =>
                new Response(
                  JSON.stringify({
                    key_type: 'pk',
                    service_kind: 'frontend',
                    flags: {},
                    configs: {},
                  }),
                  { status: 200, headers: { 'Content-Type': 'application/json' } },
                ),
            );
          }
          return Promise.resolve(new Response('', { status: 503 }));
        }),
      );

      const p = new NexusProvider(validConfig);
      const initializing = p.initialize({});

      // The close lands while the initial sync is still outstanding.
      await p.onClose();
      releaseSync?.();
      await initializing;

      // The client the sync produced is closed and unreachable: an evaluation
      // answers PROVIDER_NOT_READY rather than from a client nothing can stop.
      const result = p.resolveBooleanEvaluation('a.flag', false, {}, noopLogger);
      expect(result.errorCode).toBe(ErrorCode.PROVIDER_NOT_READY);
      expect(p.streamState).toBe('idle');
    });

    /**
     * What closes this window is the store's clear epoch, not the provider's own
     * `closed` check: `onClose` clears the store, so a refresh already in flight
     * reports `skipped` and never reaches the event channel. The provider's
     * second check is defence behind that, for the one-microtask gap between the
     * store resolving and the provider reading its outcome - a gap this test
     * cannot construct through the public API, and which is recorded as such
     * rather than claimed as covered.
     */
    it('announces no configuration change for a refresh that was in flight at onClose', async () => {
      const p = new NexusProvider(validConfig);
      await p.initialize({ targetingKey: 'user-1' });

      const emitted: string[] = [];
      p.events.addHandler(ProviderEvents.ConfigurationChanged, () => {
        emitted.push('changed');
      });

      // A context change starts a targeted refresh; the close lands before it
      // settles, so the store voids it and its outcome never reaches the event
      // channel.
      const changing = p.onContextChange({}, { targetingKey: 'user-2', plan: 'pro' });
      await p.onClose();
      await changing;
      await sleep(20);

      expect(emitted).toEqual([]);
    });
  });

  describe('configuration ownership', () => {
    it('uses the configuration it was given, not the object as it later stands', async () => {
      const mutable = { ...validConfig };
      const p = new NexusProvider(mutable);

      // The client is created in initialize, so without a copy this would decide
      // which endpoint the provider talks to.
      mutable.baseUrl = 'https://somewhere-else.invalid';
      mutable.apiKey = 'wxp_a_different_key';

      await p.initialize({});
      const url = service.calls[0]?.url ?? '';
      expect(url.startsWith(BASE_URL)).toBe(true);
      expect(service.calls[0]?.init?.headers).toMatchObject({ 'X-Nexus-API-Key': API_KEY });
      await p.onClose();
    });
  });
});

/**
 * The OpenFeature specification reserves `PROVIDER_FATAL` for a start-up failure
 * that no retry can fix, naming bad credentials and invalid configuration as the
 * examples, and the SDK stops calling a `FATAL` provider's resolvers altogether.
 * Every other failure has to stay recoverable, or a service that was briefly
 * unreachable would be treated as one that can never work.
 */
describe('failure classification at initialize', () => {
  let service: ServiceStub;

  beforeEach(() => {
    service = stubService({ flags: { 'a.flag': true } });
  });

  afterEach(() => {
    service.restore();
    vi.restoreAllMocks();
  });

  it.each([
    ['a rejected key', 401],
    ['a base URL naming no service', 404],
  ])('reports %s as fatal, with the underlying error on cause', async (_label, status) => {
    service.setSyncStatus(status);
    const provider = new NexusProvider(validConfig);

    const err = await provider.initialize({}).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ProviderFatalError);
    expect((err as ProviderFatalError).code).toBe(ErrorCode.PROVIDER_FATAL);
    expect((err as ProviderFatalError).cause).toBeInstanceOf(NexusInitError);
  });

  it('reports invalid configuration as fatal before any request is made', async () => {
    const provider = new NexusProvider({ baseUrl: 'not-a-url', apiKey: API_KEY });

    const err = await provider.initialize({}).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ProviderFatalError);
    expect((err as ProviderFatalError).cause).toBeInstanceOf(NexusConfigError);
    expect(service.syncCalls).toHaveLength(0);
  });

  it.each([[null], [undefined], ['wxp_x'], [42], [[]]])(
    'fails a non-object config as FATAL without contacting anything (%s)',
    async (config) => {
      const provider = new NexusProvider(config as unknown as NexusWebProviderConfig);

      const err = await provider.initialize({}).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ProviderFatalError);
      expect((err as ProviderFatalError).cause).toBeInstanceOf(NexusConfigError);
      // Not even the developer-session probe.
      expect(service.calls).toHaveLength(0);
    },
  );

  it.each([
    ['an unreachable service', 503],
    ['an overdue invoice', 402],
  ])('leaves %s recoverable rather than fatal', async (_label, status) => {
    service.setSyncStatus(status);
    const provider = new NexusProvider(validConfig);

    const err = await provider.initialize({}).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(NexusInitError);
    expect(err).not.toBeInstanceOf(ProviderFatalError);
  });
});

/**
 * A caller reads `cause` to find out what actually went wrong, so every error
 * that can appear there has to be nameable from this package's own exports.
 */
describe('export surface', () => {
  it('exports every error a start-up failure can carry on cause', async () => {
    const api: Record<string, unknown> = await import('../index');
    const reachable = [
      'NexusError',
      'NexusConfigError',
      'NexusInitError',
      'NexusUnauthorizedError',
      'NexusNotFoundError',
      'NexusBillingError',
      'NexusTimeoutError',
      'NexusServerError',
      'NexusQuarantinedError',
      'NexusResponseTooLargeError',
    ];
    for (const name of reachable) {
      expect(api[name], name).toBeTypeOf('function');
    }
  });

  it('exports the types the configuration and the provider refer to', () => {
    expectTypeOf<PublicApi.NexusStreamState>().toEqualTypeOf<
      'idle' | 'connecting' | 'connected' | 'reconnecting' | 'polling'
    >();
    expectTypeOf<NexusProvider['streamState']>().toEqualTypeOf<PublicApi.NexusStreamState>();
    expectTypeOf<PublicApi.NexusConnectionState>().toEqualTypeOf<'online' | 'offline' | 'degraded'>();
    expectTypeOf<NexusProvider['connectionState']>().toEqualTypeOf<PublicApi.NexusConnectionState | undefined>();
    expectTypeOf<NexusProvider['lastSyncError']>().toEqualTypeOf<Error | null>();
    expectTypeOf<PublicApi.NexusLogger>().toHaveProperty('warn');
    expectTypeOf<PublicApi.NexusLogFields>().toBeObject();
    expectTypeOf<PublicApi.NexusStreamObserver>().toBeObject();
    expectTypeOf<PublicApi.NexusSyncError>().toHaveProperty('code');
    expectTypeOf<PublicApi.NexusHaltReason>().toExtend<string>();
  });
});
