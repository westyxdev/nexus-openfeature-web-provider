import { vi } from 'vitest';
import type { Logger } from '@openfeature/web-sdk';
import type { NexusWebProviderConfig } from '../provider';

export const BASE_URL = 'https://blue-ocean-a5rx7.westyx.dev';
export const API_KEY = 'wxp_test_key';

export const validConfig: NexusWebProviderConfig = { baseUrl: BASE_URL, apiKey: API_KEY };

export interface RecordedCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
  /** The parsed request body, for the calls that carry one. */
  readonly body: unknown;
}

/** An `evaluate-ab` answer: results, a failure status, raw results, or a request that never settles. */
export type EvaluationAnswer =
  | Record<string, boolean>
  | { status: number; body?: unknown }
  | { raw: Record<string, unknown> }
  | { hang: true }
  | { delayed: Record<string, boolean>; delayMs: number };

/** One `errors[]` entry exactly as the backend's `syncError` marshals it. */
export interface WireSyncError {
  readonly code: string;
  readonly resource_type: string;
  readonly key: string;
  readonly secret?: string;
  readonly detail: string;
}

export interface ServiceStub {
  readonly calls: RecordedCall[];
  readonly syncCalls: RecordedCall[];
  readonly evaluateCalls: RecordedCall[];
  readonly streamCalls: RecordedCall[];
  /** Replaces the flags and configs the next sync will answer with. */
  setSnapshot(flags: Record<string, boolean>, configs?: Record<string, unknown>): void;
  /** Replaces what `evaluate-ab` answers, makes it fail, or makes it hang until aborted. */
  setEvaluation(answer: EvaluationAnswer): void;
  /** Makes the next sync answer with a status instead of a snapshot. */
  setSyncStatus(status: number | null, body?: unknown): void;
  /** Sets the `errors[]` the next sync reports, as the backend shapes them. */
  setSyncErrors(errors: readonly WireSyncError[]): void;
  /** Serves this body text verbatim from every following sync, instead of the built one. */
  setRawSync(body: string): void;
  /** Pushes an SSE event down the open stream, as the service would. */
  emit(event: string): void;
  restore(): void;
}

/**
 * A stand-in for the service itself rather than for the client.
 *
 * The provider owns its client here - there is no client to inject - so the seam
 * is the network. It is also the only place the request `evaluate-ab` actually
 * receives can be asserted, which is the half of the contract a mocked client
 * cannot check.
 */
export function stubService(options?: {
  flags?: Record<string, boolean>;
  configs?: Record<string, unknown>;
}): ServiceStub {
  const calls: RecordedCall[] = [];
  const original = globalThis.fetch;

  let flags: Record<string, boolean> = options?.flags ?? {};
  let configs: Record<string, unknown> = options?.configs ?? {};
  let evaluation: EvaluationAnswer = {};
  let syncStatus: number | null = null;
  let syncStatusBody: unknown;
  let syncErrors: readonly WireSyncError[] = [];
  let rawSync: string | undefined;
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;

  // The backend's `syncResponse`: `synced_at`, `key_type` and `service_kind` always,
  // the collections only when non-empty (`omitempty`), and never `secrets` for a
  // public key. Config values are native JSON.
  const syncBody = (): string => {
    if (rawSync !== undefined) return rawSync;
    const body: Record<string, unknown> = {
      synced_at: new Date().toISOString(),
      key_type: 'pk',
      service_kind: 'frontend',
    };
    const configEntries = Object.entries(configs);
    if (configEntries.length > 0) {
      body.configs = Object.fromEntries(
        configEntries.map(([key, value]) => [key, { value, source: 'service' }]),
      );
    }
    const flagEntries = Object.entries(flags);
    if (flagEntries.length > 0) {
      body.flags = Object.fromEntries(
        flagEntries.map(([key, value]) => [key, { is_active: value, source: 'service' }]),
      );
    }
    if (syncErrors.length > 0) body.errors = syncErrors;
    return JSON.stringify(body);
  };

  globalThis.fetch = vi.fn((input: unknown, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : String(input);
    let body: unknown;
    if (typeof init?.body === 'string') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    calls.push({ url, init, body });

    if (url.endsWith('/v1/sync')) {
      if (syncStatus !== null) {
        // A 304 is a null-body status; the Fetch API refuses a body for it.
        const text = syncStatus === 304 ? null : JSON.stringify(syncStatusBody ?? {});
        return Promise.resolve(
          new Response(text, {
            status: syncStatus,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(syncBody(), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }

    if (url.endsWith('/v1/flags/evaluate-ab')) {
      if ('hang' in evaluation && evaluation.hang) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      }
      if ('delayMs' in evaluation && typeof evaluation.delayMs === 'number') {
        const { delayMs } = evaluation;
        const delayed = evaluation.delayed as Record<string, boolean>;
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => {
            resolve(
              new Response(JSON.stringify({ results: delayed }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          }, delayMs);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        });
      }
      if ('raw' in evaluation && typeof evaluation.raw === 'object') {
        return Promise.resolve(
          new Response(JSON.stringify({ results: evaluation.raw }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if ('status' in evaluation && typeof evaluation.status === 'number') {
        return Promise.resolve(
          new Response(JSON.stringify(evaluation.body ?? { error: 'failed' }), {
            status: evaluation.status,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ results: evaluation }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }

    if (url.endsWith('/v1/stream')) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          streamController = controller;
          controller.enqueue(new TextEncoder().encode(': hello\n\n'));
        },
      });
      return Promise.resolve(
        new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }),
      );
    }

    return Promise.resolve(new Response('not found', { status: 404 }));
  });

  return {
    calls,
    get syncCalls() {
      return calls.filter((c) => c.url.endsWith('/v1/sync'));
    },
    get evaluateCalls() {
      return calls.filter((c) => c.url.endsWith('/v1/flags/evaluate-ab'));
    },
    get streamCalls() {
      return calls.filter((c) => c.url.endsWith('/v1/stream'));
    },
    setSnapshot(nextFlags, nextConfigs = {}) {
      flags = nextFlags;
      configs = nextConfigs;
    },
    setEvaluation(answer) {
      evaluation = answer;
    },
    setSyncStatus(status, body) {
      syncStatus = status;
      syncStatusBody = body;
    },
    setSyncErrors(errors) {
      syncErrors = errors;
    },
    setRawSync(body) {
      rawSync = body;
    },
    emit(event) {
      streamController?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: {}\n\n`));
    },
    restore() {
      globalThis.fetch = original;
      streamController = undefined;
    },
  };
}

export interface LogRecord {
  level: 'debug' | 'info' | 'warn' | 'error';
  args: unknown[];
}

export function recordingLogger(): { logger: Logger; records: LogRecord[] } {
  const records: LogRecord[] = [];
  const push =
    (level: LogRecord['level']) =>
    (...args: unknown[]): void => {
      records.push({ level, args });
    };
  return {
    records,
    logger: { debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') },
  };
}

/** The logger the Web SDK hands to a resolve method; nothing here asserts on it. */
export const noopLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
