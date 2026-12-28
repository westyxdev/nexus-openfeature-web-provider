# @westyx-nexus/openfeature-web-provider

Official framework-agnostic [OpenFeature](https://openfeature.dev) Web SDK provider for
[Westyx Nexus](https://westyx.dev) - feature flags, configs, per-user targeting and live SSE
updates in any browser application, Web Worker or Service Worker.

**Documentation: [docs.westyx.dev/sdks/openfeature-web-provider](https://docs.westyx.dev/sdks/openfeature-web-provider)** -
start with [Getting started](https://docs.westyx.dev/sdks/openfeature-web-provider/getting-started).

## Package

| Package | What it gives you |
|---|---|
| `@westyx-nexus/openfeature-web-provider` | `NexusProvider`, `createOpenFeatureProvider`, built-in Nexus browser client, live updates and typed errors |

Requires `@openfeature/web-sdk` `^1.10.0` as a peer dependency and Node.js 20.19+ to build.
Latest release: **v0.22.0**.

> Using Angular, React or Vue with a Westyx Nexus framework SDK? Use that SDK's own OpenFeature
> bridge (`@westyx-nexus/openfeature-provider-angular`, `-react`, or `-vue`) so your app shares
> one client and one SSE connection.

## Install

```bash
npm install @westyx-nexus/openfeature-web-provider @openfeature/web-sdk
```

The provider accepts only a **public key** (`wxp_...`), created on a frontend service in the Nexus
console. A public key never receives a secret; read secrets on the server with a backend SDK.

## Quick start

```ts
import { OpenFeature, ProviderEvents } from '@openfeature/web-sdk';
import { NexusProvider } from '@westyx-nexus/openfeature-web-provider';

const provider = new NexusProvider({
  baseUrl: 'https://<slug>.westyx.dev',
  apiKey: 'wxp_...',
});

await OpenFeature.setProviderAndWait(provider);

const client = OpenFeature.getClient();
const newCheckout = client.getBooleanValue('new.checkout', false);
const currency = client.getStringValue('checkout.currency', 'EUR');

client.addHandler(ProviderEvents.ConfigurationChanged, () => {
  console.log('updated:', client.getBooleanValue('new.checkout', false));
});
```

For per-user targeting (AB tests, cohort rules, percentage rollouts):

```ts
await OpenFeature.setContext({ targetingKey: user.id, plan: user.plan });
const inBeta = client.getBooleanValue('beta.enabled', false);
```

## What to know

- **Validation happens in `initialize()`.** Invalid options, a secret key (`wxs_...`), `401` or
  `404` reject `setProviderAndWait` with `ProviderFatalError` (`PROVIDER_FATAL`) and the underlying
  `NexusError` on `cause`.
- **Degraded status.** When the snapshot cannot be refreshed (`401`, `402`, `404`, `410`, `423`,
  `429` quarantine, or `403 environment_disabled`), the provider emits `ProviderEvents.Stale` and
  continues serving the last snapshot until a sync succeeds (`ProviderEvents.Ready`).
- **Diagnostics.** `provider.streamState` reports the real connection state (`'idle' | 'connecting' | 'connected' | 'reconnecting' | 'polling'`); `provider.connectionState` reports `'online' | 'offline' | 'degraded'` (or `undefined` before initialisation and after close); `provider.lastSyncError` returns the latest transport, timeout, 5xx, oversized, or invalid-JSON sync error (or `null`); `provider.syncErrors` lists any resources omitted from the last sync.
- **`http:` only on loopback.** Remote `baseUrl` values must use `https:`. Keyless local
  development (`new NexusProvider({})` with `westyx dev run`) works only on loopback origins.
- **Single-use lifecycle.** After `OpenFeature.close()` (`onClose`), construct a new `NexusProvider`
  instance rather than re-registering the closed one.

## Version history

Each release, with migration steps for breaking changes: [CHANGELOG.md](CHANGELOG.md) and the
[version history](https://docs.westyx.dev/sdks/openfeature-web-provider/version-history) page.

## Building from source

```bash
npm ci
npm run lint && npm run typecheck
npm test
npm run build
```

The browser client is vendored from the shared core; `npm run verify:core` verifies its digest
against `CORE.manifest.json`.

## License

MIT
