# @westyx-nexus/openfeature-web-provider

OpenFeature Web SDK provider for Westyx Nexus - feature flags and configuration
through the vendor-agnostic OpenFeature client API, for a browser application with
no Nexus framework SDK.

[OpenFeature](https://openfeature.dev) is a CNCF standard for feature flagging. This
package implements the `Provider` interface from `@openfeature/web-sdk`, so an
application can code against the OpenFeature API while Nexus serves the values
underneath.

## What's new in v0.20.1

- **Closing a provider cancels its start-up.** `onClose()`, or a newer `initialize()`, while the
  initial sync is still running cancels that request, so a provider that is torn down early holds no
  connection open.

## What's new in v0.20.0

- **OpenFeature status follows the service.** While the client serves a snapshot it cannot refresh -
  lockdown, a revoked key, quarantine, an overdue invoice, a switched-off environment - the provider
  emits `PROVIDER_STALE` and resolutions report `STALE`; the next successful sync emits
  `PROVIDER_READY`.
- **`ConfigurationChanged` arrives once, with the new values in place.** A snapshot change is
  announced after the targeted values for the current context are refreshed.
- **Typed config values.** Number and object resolutions read the native JSON values the service
  sends; `provider.syncErrors` lists any resource the last sync left out.
- **`@openfeature/web-sdk` is a peer dependency** (`^1.10.0`), and one provider instance serves one
  domain.

## What's new in v0.19.0

- **HTTP 423 `service_locked` handling:** maps `423 service_locked` to `NexusServiceLockedError`, stops SSE reconnects immediately (`FALLBACK_REASON_SERVICE_LOCKED`), halts background sync retries, and suppresses repeated `evaluate-ab` calls in `TargetingStore`.

## What's new in v0.18.2

- **A switched-off environment is not asked again.** While the environment is switched off in the
  console, the OpenFeature provider keeps the targeted values it already had and sends no
  `evaluate-ab` request - for any identity - for the add-on suppression window (five minutes by
  default), with one warning; the first successful evaluation clears it.

## What's new in v0.18.1

- **An idle page keeps refreshing while the live stream is down.** The client reads its cache once
  per TTL on its own, so `ConfigurationChanged` reaches a page that evaluates nothing.

## What's new in v0.18.0

- **A switched-off environment** is reported as `NexusEnvironmentDisabledError` (HTTP 403
  `environment_disabled`) on `NexusInitError.cause`; the client's refresh waits five minutes between
  attempts and its stream moves to the polling schedule until the environment is switched on.
- `NexusApiError` carries `status` and `code` for any status with no dedicated class.
- CI runs the suite on Node 20, 22, 24 and 26.

## What's new in v0.17.0

- **Local development without a key.** With neither `baseUrl` nor `apiKey`, the provider takes the
  endpoint and a developer session from `westyx dev run`. See "Local development" below.
- `NexusDevSessionError` reports why the developer session could not be obtained.

## What's new in v0.16.0

- **Breaking: `NexusPublicKeyError` removed**, along with the shared core's
  `getSecret()` that was its only source. No change needed unless your code caught
  this error type.

## What's new in v0.15.0

- **A live stream that never connects is reported.** When the client gives up before
  its first successful connection, it says so once - through the logger you
  configured, or on `console.warn` if you configured none. Evaluations keep being
  answered from the cache, refreshed on the TTL, so without this the provider looks
  healthy and its values simply stop changing.
- **The stream request carries only the API key and `Accept`.** Both are all the
  server needs, which is one fewer name your deployment's CORS configuration has to
  allow.

## What's new in v0.14.0

- **A start-up failure that no retry can fix reports `PROVIDER_FATAL`.** A rejected
  API key, a base URL naming no service, and a configuration value the client will
  not accept leave the client in `FATAL`, where the SDK stops calling this provider
  and every evaluation returns your default at once. A timeout, an unreachable
  network, a server error and an overdue invoice stay recoverable. See
  [When the provider cannot start](#when-the-provider-cannot-start).
- **`instanceof` recognises an error raised by any copy of these classes.** This
  package ships an ES module and a CommonJS build, and the framework SDKs carry
  copies of the same hierarchy, so an application can hold more than one class
  object per error type. The operator answers from a brand and gives one answer.
- **`NexusNotFoundError` is exported**, which is what a base URL naming no service
  puts on the failure's `cause`.
- **The configuration you pass is copied at construction**, so mutating that object
  afterwards - or reusing one across two providers - cannot change which endpoint or
  which key a provider uses.

## What's new in v0.13.0

- **A composite (object or array) resolution carries an integer beyond
  `Number.MAX_SAFE_INTEGER` as its exact decimal string.** The client decodes such an
  integer losslessly, and OpenFeature's `JsonValue` has no numeric slot that holds it;
  the decimal string is the lossless one, so the resolved value survives
  `JSON.stringify`. Parse it with `BigInt(value)` where the magnitude matters. Ordinary
  numbers are untouched, and the scalar number resolution still answers `TYPE_MISMATCH`
  for the same value - the two paths differ on purpose.

## What's new in v0.12.0

- **Per-user targeting.** A boolean evaluation whose context carries a
  `targetingKey` answers with the flag's value *for that user*, so AB tests, cohort
  rules and percentage rollouts apply.
- **The same client as the framework SDKs.** This package now compiles in the
  browser client the Angular, React and Vue SDKs use, so it behaves identically:
  request deadlines, ETag-aware sync, a liveness deadline on the event stream,
  lossless JSON decoding, and reconnection after any close.
- **A breaking configuration change**: `endpoint` is now `baseUrl`. See
  [Migrating to v0.12.0](#migrating-to-v0120).

## Already using a framework SDK?

If the application already uses a Westyx Nexus framework SDK, use the dedicated
bridge instead of this package:

- Angular: `@westyx-nexus/openfeature-provider-angular`
- React: `@westyx-nexus/openfeature-provider-react`
- Vue: `@westyx-nexus/openfeature-provider-vue`

Those wrap the client the application already has. This package creates and owns its
own, which is what makes it the right choice for vanilla TypeScript or a framework
without a bridge of its own - and the wrong choice next to one of the three above,
where it would open a second connection and keep a second cache.

## Installation

```bash
npm install @westyx-nexus/openfeature-web-provider @openfeature/web-sdk
```

`@openfeature/web-sdk` 1.10 or newer is a peer dependency: the application installs it once,
so the provider and the application share one OpenFeature API instance.

Requires Node.js 20.19 or newer to install, and a browser or a Web Worker with `fetch`,
`AbortController`, `ReadableStream` and `TextDecoder` at runtime. In a Service Worker the
browser may stop the worker, and with it the live stream, while it is idle; the next
evaluation after it restarts refreshes from the TTL.

`baseUrl` must be `https:`; `http:` is accepted only for loopback hosts (`localhost`,
`*.localhost`, `127.0.0.0/8`, `[::1]`).

## Usage

```ts
import { OpenFeature, ProviderEvents } from '@openfeature/web-sdk';
import { NexusProvider } from '@westyx-nexus/openfeature-web-provider';

await OpenFeature.setProviderAndWait(
  new NexusProvider({
    baseUrl: 'https://blue-ocean-a5rx7.westyx.dev',
    apiKey: 'wxp_...', // a public (browser) key
  }),
);

const client = OpenFeature.getClient();

// Boolean flag
const showBanner = client.getBooleanValue('banner.enabled', false);

// String, number and object configs
const welcomeText = client.getStringValue('welcome.text', 'Welcome!');
const maxItems = client.getNumberValue('list.max_items', 10);
const theme = client.getObjectValue('ui.theme', { color: 'blue' });

// Live updates arrive over the event stream
client.addHandler(ProviderEvents.ConfigurationChanged, () => {
  console.log('flags or configs changed');
});
```

`setProviderAndWait` awaits the provider's `initialize`, which performs the first
sync and opens the event stream. It throws if the service cannot be read - a provider
that has no configuration is not ready, and reporting otherwise would serve every
caller's default as though it were an answer.

The `apiKey` must be a public key (`wxp_...`). A secret key (`wxs_...`) is rejected
at construction: anything in browser code is readable by anyone who opens the bundle.
Secret *values* are never served to a browser key either, so this provider exposes
flags and configs only.

## Per-user targeting

Set an evaluation context once the user is known:

```ts
await OpenFeature.setContext({ targetingKey: user.id, plan: user.plan });

// answered for this user: AB tests, cohort rules and percentage rollouts apply
const inBeta = client.getBooleanValue('beta.enabled', false);
```

**A targeting-key change is asynchronous, and `setContext` is what to await.**
`resolveBooleanEvaluation` is synchronous in the OpenFeature Web SDK, so there is no
point at which an evaluation could wait for a request. The provider therefore asks
the service when the context changes, and every evaluation afterwards is a local
read. One round trip covers every flag in the snapshot - a page reading twenty flags
costs one call - and the answers are re-asked whenever the configuration changes.

A context change that alters neither the targeting key nor any string attribute makes
no request: a context object rebuilt with the same contents is a re-render, not a new
question.

### Attributes are strings

Only string context fields are sent. The service's cohort matcher compares strings
with `eq` / `neq` / `in`, so a non-string field cannot participate in a rule; one is
dropped and reported through the provider's logger at `warn` rather than stringified - a
coerced value that then matches nothing is harder to diagnose than an absent one.

```ts
// `plan` is sent; `age` is dropped and logged
await OpenFeature.setContext({ targetingKey: user.id, plan: 'pro', age: 30 });
```

Numeric and boolean targeting is a separate service capability - the matcher needs
typed operators for it - not a coercion this provider can supply.

`targetingKey` is sent as the user id and never also as an attribute, so a cohort
rule cannot be written against an attribute the provider only sends by accident.

### What the reason tells you

| `reason` | Meaning |
|---|---|
| `TARGETING_MATCH` | Answered for the identity and string attributes in the context. |
| `STATIC` | From the synced snapshot: no targeting key in the context, or the project does not have the AB Testing add-on - in which case the snapshot is authoritative. |
| `STALE` | From the snapshot while an identity is in force and no targeted answer exists for exactly this context (the request failed or is in flight, or the flag entered the snapshot after it). Also every resolution while the client cannot refresh its snapshot - the provider status is then `STALE` too. The value is real but possibly out of date. |
| `ERROR` + `FLAG_NOT_FOUND` | The service does not define this flag, or the last sync left it out (see `provider.syncErrors`). |
| `ERROR` + `TYPE_MISMATCH` | A config value is not of the requested type. |

A transport failure never hands back the caller's default: reporting an error there
would answer `false` for a flag that is genuinely on, because of one failed request.

**Non-boolean resolutions are never targeted.** String, number and object evaluations
map to configuration values, and targeted evaluation is a flag concept - there is no
such thing as a targeted config value.

**Composite values keep large integers exact.** Inside an object or array resolution,
an integer beyond `Number.MAX_SAFE_INTEGER` is carried as its exact decimal string -
OpenFeature's `JsonValue` has no numeric slot that holds it exactly, and the decimal
string is the lossless one, so the resolved value survives `JSON.stringify`. A scalar
number resolution of the same value answers `TYPE_MISMATCH` instead: there the caller
asked for a `number` and cannot have one exactly.

### When the provider cannot start

`setProviderAndWait` rejects, and which error arrives says whether it is worth
trying again.

A failure only a change to what you passed in can fix - a rejected API key, a base
URL naming no service, a configuration value the client will not accept - arrives as
OpenFeature's own `ProviderFatalError`, carrying error code `PROVIDER_FATAL`. The
client goes to `FATAL`, and the SDK stops calling this provider's resolvers, so
every evaluation returns your default immediately rather than through a client that
will never be there. The underlying Nexus error is on `cause`.

Anything else - a timed-out request, an unreachable network, a server error, an
overdue invoice - arrives as a `NexusInitError` with the reason on `cause`. The
client goes to `ERROR`, and registering the provider again can clear it.

```ts
import { ProviderFatalError } from '@openfeature/web-sdk';
import { NexusInitError } from '@westyx-nexus/openfeature-web-provider';

try {
  await OpenFeature.setProviderAndWait(new NexusProvider(config));
} catch (err) {
  if (err instanceof ProviderFatalError) reportMisconfiguration(err.cause);
  else if (err instanceof NexusInitError) scheduleAnotherAttempt();
}
```

`instanceof` is answered by a brand rather than by the prototype chain, so it holds
for an error raised by any copy of these classes: this package ships an ES module
and a CommonJS build, and the Angular, React and Vue SDKs carry copies of their own.
An application that loads more than one of them still gets one answer.

## Options

```ts
new NexusProvider(
  { baseUrl: 'https://blue-ocean-a5rx7.westyx.dev', apiKey: 'wxp_...' },
  { logger: console, addonSuppressionMs: 300_000 },
);
```

The second argument configures the provider:

| Option | Default | Purpose |
|---|---|---|
| `logger` | OpenFeature's `DefaultLogger` | Where the provider's own diagnostics go. A dropped non-string context field, a switched-off environment and a lockdown log at `warn`; a failed targeted fetch, a quarantine and an inactive AB Testing add-on at `debug`, which the default logger discards - pass `console` or the application's logger to see them. |
| `addonSuppressionMs` | `300000` | How long the provider stops asking after the service reports the AB Testing add-on inactive. A throttle, not a latch: any success clears it, and a project that buys the add-on starts getting targeted results within the window with nothing to restart. |

The second argument is validated at construction. The first argument configures the
client: `baseUrl`, `apiKey`, `ttlMs`, `requestTimeoutMs`, `streamConnectTimeoutMs`,
`streamIdleTimeoutMs`, `sseReconnectCooldown`, its own structured `logger`, and a
`streamObserver` for connection lifecycle callbacks. Each has a working default; it is
copied at construction and validated by `initialize`, where a rejection names the option
and the offending value and fails as `PROVIDER_FATAL`.

A provider instance runs once: after `onClose` (for example `OpenFeature.close()`), create
a new `NexusProvider` rather than registering the closed one again.

`baseUrl` and `apiKey` are given together. With both omitted (absent, `null` or blank), the provider
uses the developer session described under "Local development"; exactly one of them is a
`NexusConfigError`.

## Local development

Start the app with `westyx dev run` and give the provider no `baseUrl` and no `apiKey`:

```ts
await OpenFeature.setProviderAndWait(new NexusProvider({}));
```

`westyx dev run` starts a local session broker and passes its address as `WESTYX_DEV_BROKER`. The dev
server forwards `/__westyx` to it, and the provider reads the service endpoint and a Developer WIF
session from `/__westyx/session` on the page's own origin, renewing the session before it expires.
Only the dev server forwards that path, so a production build never reaches a session; production
keeps `baseUrl` and `apiKey`.

Under Vite, add the proxy entry to `vite.config.ts`, inside `defineConfig({ ... })`; `westyx dev
setup` prints it for your project:

```ts
server: {
  proxy: process.env.WESTYX_DEV_BROKER
    ? { '/__westyx': process.env.WESTYX_DEV_BROKER }
    : undefined,
},
```

Any other dev server needs the same: forward `/__westyx` to the URL in `WESTYX_DEV_BROKER`.

When the session cannot be obtained, initialisation fails with a `NexusInitError` carrying a
`NexusDevSessionError` that says why - most often that the app was not started with
`westyx dev run`, or that the proxy entry is missing. The provider goes to `ERROR`, not `FATAL`:
starting `westyx dev run` and registering the provider again recovers. The developer session exists
only in a browser; a keyless configuration in a server render is a `NexusConfigError`.

## Framework integration

Any framework works; these are the wiring points.

### Vanilla TypeScript

```ts
import { OpenFeature } from '@openfeature/web-sdk';
import { NexusProvider } from '@westyx-nexus/openfeature-web-provider';

const provider = new NexusProvider({ baseUrl: 'https://…', apiKey: 'wxp_...' });
await OpenFeature.setProviderAndWait(provider);

// on teardown
await OpenFeature.close();
```

### React (with the OpenFeature React SDK)

```tsx
import { OpenFeatureProvider, useBooleanFlagValue } from '@openfeature/react-sdk';
import { OpenFeature } from '@openfeature/web-sdk';
import { NexusProvider } from '@westyx-nexus/openfeature-web-provider';

await OpenFeature.setProviderAndWait(
  new NexusProvider({ baseUrl: 'https://…', apiKey: 'wxp_...' }),
);

function Feature() {
  const showBeta = useBooleanFlagValue('beta.enabled', false);
  return showBeta ? <BetaUI /> : <StableUI />;
}

export function App() {
  return (
    <OpenFeatureProvider>
      <Feature />
    </OpenFeatureProvider>
  );
}
```

### Svelte, Solid, Lit, or a framework without a bridge

```ts
import { OpenFeature } from '@openfeature/web-sdk';
import { NexusProvider } from '@westyx-nexus/openfeature-web-provider';

await OpenFeature.setProviderAndWait(
  new NexusProvider({ baseUrl: 'https://…', apiKey: 'wxp_...' }),
);
```

## Server-side rendering

The provider opens no event stream and starts no timer outside a real DOM or a worker -
a server process, with or without a DOM shim, holds nothing open - so it is safe to
construct during a server-side rendering pass. A connection opened there is
never torn down by anything the framework calls, and it holds the request open.

## Migrating to v0.12.0

Two renames, and two behaviour changes worth knowing about before you upgrade.

**1. `endpoint` → `baseUrl`, and `pollIntervalMs` is gone.**

```diff
  new NexusProvider({
-   endpoint: 'https://blue-ocean-a5rx7.westyx.dev',
+   baseUrl: 'https://blue-ocean-a5rx7.westyx.dev',
    apiKey: 'wxp_...',
-   pollIntervalMs: 30_000,
  })
```

`pollIntervalMs` was accepted and never read. The cache lifetime is `ttlMs`
(default 60 000).

**2. The exported type `NexusWebClientConfig` is now `NexusWebProviderConfig`.**

**3. An unknown flag reports `FLAG_NOT_FOUND` instead of a successful resolution.**
Code that branches on `details.reason` or `details.errorCode` sees a misspelt or
removed flag key as `DEFAULT` + `FLAG_NOT_FOUND` rather than `STATIC`. The returned
value is the caller's default either way.

**4. A number evaluation does not coerce.** A config value that is not a number
resolves to the caller's default with `TYPE_MISMATCH`, where a boolean, an empty
string or an empty array previously resolved to `0` or `1`.

## Development

```bash
npm ci
npm run typecheck
npm test
npm run build

npm run verify:core     # the vendored client matches its manifest
npm run verify:bridge   # the vendored targeting store matches its manifest
```

`src/core/` and `src/bridge/` are generated from the `sdk/internal` repository, where
the browser client and the OpenFeature targeting store are written and tested, and
are compiled into this package rather than installed - so a consumer needs one
package, one registry and no extra token. They are never edited here; the two verify
jobs fail the pipeline if they are.

## Licence

MIT
