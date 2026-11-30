import { afterEach, describe, expect, it, vi } from 'vitest';
import pkg from '../../package.json' with { type: 'json' };
import { NexusWebClient } from '../client';

describe('X-Nexus-SDK header', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends openfeature-web/<version> matching package.json on sync requests', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith('/v1/stream')) {
        return Promise.resolve(new Response(null, { status: 401 }));
      }
      return Promise.resolve(
        new Response(JSON.stringify({ configs: {}, flags: {}, service_kind: 'frontend' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const client = await NexusWebClient.create({
      baseUrl: 'https://demo.westyx.dev',
      apiKey: 'wxp_testkey123',
    });
    client.close();

    const syncCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/v1/sync')) as
      | [string, RequestInit]
      | undefined;
    expect(syncCall).toBeDefined();
    expect((syncCall![1].headers as Record<string, string>)['X-Nexus-SDK']).toBe(
      `openfeature-web/${pkg.version}`,
    );
  });
});
