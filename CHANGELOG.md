# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.22.0] - 2026-12-28

Shared core `@westyx-nexus/sdk-internal` `0.25.0`.

### Added
- `provider.connectionState` (`NexusConnectionState | undefined`), `provider.lastSyncError` (`Error | null`), and re-exported `NexusConnectionState` (`'online' | 'offline' | 'degraded'`).

### Changed
- Reads no longer trigger a refresh during sync retry backoff, and an oversized response pauses read-triggered refreshes for the halt interval.
- Transport and oversized-response sync failures now notify change listeners.

### Fixed
- A failed sync after a quarantine or environment-disabled window expires keeps the provider in `Stale` until a sync actually succeeds.

## [0.21.0] - 2026-12-23

Synced shared core (manifest `0.23.1`, tagged `v0.24.0`).

### Added
- Keyless developer sessions accept the relative `/__westyx/api` endpoint, for `westyx dev run` against a `wxnet`-tunneled Nexus instance.
- Optional `fetch` configuration option: a custom `fetch` implementation used for all HTTP requests.

## [0.20.6] - 2026-12-10

### Changed
- Updated `cross-spawn` to `7.1.2` (CVE-2026-137199) and switched npm publishing to OIDC Trusted Publishing.

## [0.20.5] - 2026-11-30

### Changed
- Migrated repository to GitHub (`westyxdev/nexus-openfeature-web-provider`) and published `@westyx-nexus/openfeature-web-provider` to npmjs.com.

## [0.20.3] - 2026-11-27

Shared core `sdk-internal` `0.22.3` (final tagged release).

### Changed
- Re-sync vendored shared core from tagged `@westyx-nexus/sdk-internal` `v0.22.3`.

## [0.20.2] - 2026-11-27

Shared core `sdk-internal` `0.22.3`.

### Added
- Send `X-Nexus-SDK: openfeature-web/<version>` telemetry header on `/v1/sync`, `/v1/flags/evaluate-ab`, and `/v1/stream` requests.

## [0.20.1] - 2026-11-25

Shared browser core `0.22.2`.

### Fixed

- `onClose()`, or a newer `initialize()`, during the initial sync cancels the request in flight
  (`/v1/sync`, or the developer-session fetch) instead of leaving it to run to its deadline. The
  superseded `initialize()` resolves without a client, as before.

## [0.20.0] - 2026-11-24

Shared browser core `0.22.1`.

### Upgrading

- `@openfeature/web-sdk` is now a peer dependency with a floor of `^1.10.0`: install it alongside the
  provider (`npm install @westyx-nexus/openfeature-web-provider @openfeature/web-sdk`).
- A closed provider is not re-initialised: create a new `NexusProvider` instead of re-registering a
  closed one.

### Added

- `provider.syncErrors`: the resources the last sync left out (for example a config whose secret is
  not set, or one nested deeper than 64 levels), kept across a `304`.
- `ProviderEvents.Stale` while the client serves a snapshot it cannot refresh (lockdown, revoked key,
  deleted tenant, quarantine, overdue invoice, switched-off environment), and `ProviderEvents.Ready`
  once a sync succeeds again; resolutions report `STALE` meanwhile, with unchanged values.
- Web and Service Workers open the live stream and refresh on the TTL.
- Type exports: `NexusHaltReason`, `NexusLogFields`, `NexusLogger`, `NexusStreamObserver`,
  `NexusStreamState`, `NexusSyncError`; `streamState` is typed `NexusStreamState`.

### Changed

- `readonly domainScoped = true`: the SDK refuses to bind one provider instance to two domains.
- `ConfigurationChanged` is emitted once per snapshot change, after the targeted values for the
  current context are in place; never during `initialize` or `onContextChange` (the SDK emits
  `ContextChanged`).
- `onContextChange` returns no Promise when nothing would be fetched, so the SDK does not enter
  `RECONCILING`.
- A missing flag or config resolves with reason `ERROR` and `FLAG_NOT_FOUND`.
- Targeted answers apply only to the exact identity and string attributes they were fetched for;
  any other context resolves `STALE`. A superseded or closed refresh aborts its `evaluate-ab` request.
- Switching the context back to the identity whose answers are cached, while a request for another
  identity is running or queued, supersedes that request, so its late answer cannot replace the
  current one.
- Only the backend code `ab_testing add-on not active` suppresses targeting; any other `403` resolves
  `STALE`.
- Every request sends `credentials: 'omit'`, `cache: 'no-store'` and `referrerPolicy: 'no-referrer'`;
  `http:` is accepted only for loopback hosts.
- The publish job verifies the version-bumped artifact, keeps its registry token in a `0600` file,
  accepts only `vX.Y.Z` tags, and requires the Trivy, coverage and peer-floor jobs.

### Fixed

- Typed `/v1/sync` config values: number and object resolutions read the values backend v0.4.1
  sends; integers beyond 2^53 stay exact.
- A configuration that is not an object fails `initialize` as `PROVIDER_FATAL` without any request;
  the configuration is held in a private field and the cooldown list is copied.
- Overlapping or failed `initialize` calls release the superseded client and the previous
  identity's answers.
- Lockdown, revoked keys, missing services and deleted tenants stop background syncs for the halt
  window (shared core).

## [0.19.0] - 2026-11-19

- **HTTP 423 `service_locked`:** maps `423 {"error":"service_locked"}` to `NexusServiceLockedError`, stops SSE reconnects immediately (`FALLBACK_REASON_SERVICE_LOCKED`), and halts background sync retries until an explicit sync succeeds.
- **OpenFeature targeting:** `TargetingStore` suppresses repeated `evaluate-ab` requests while the service is locked down, serving the cached snapshot as `STALE`.
- **`evaluateAB` error propagation:** propagates `NexusEnvironmentDisabledError` and `NexusServiceLockedError` to client-level backoff state.

## v0.18.2 - 2026-11-12

### Fixed

- While the environment is switched off, the OpenFeature provider stops calling `evaluate-ab`: a 403
  `environment_disabled` keeps the targeted values it already had, logs one warning, and holds every
  further request - for any identity - for the `addonSuppressionMs` window; a successful evaluation
  clears it. It sent a new request for every new identity or context (shared core `0.20.1`).

### Changed

- CI images pinned to patch tags; the default image is Node 26.

## v0.18.1 - 2026-11-11

### Fixed

- While the live stream is down, the provider's client refreshes on the TTL with no evaluation to
  drive it, so `ConfigurationChanged` reaches an idle page; the timer stops when the provider closes.
  Previously an idle page waited for an evaluation.

## v0.18.0 - 2026-11-11

### Added

- `NexusEnvironmentDisabledError` for HTTP 403 `environment_disabled` and `NexusApiError` (`status`,
  `code`) for any status with no dedicated class, both exported; the client slows its refresh and
  stream while the environment is switched off
- CI runs the suite on Node 20, 22, 24 and 26

## v0.17.0 - 2026-10-02

### Added

- A configuration with neither `baseUrl` nor `apiKey` uses the developer session `westyx dev run`
  serves at `/__westyx/session`
- `NexusDevSessionError`

### Changed

- `baseUrl` and `apiKey` are optional together; exactly one of them is still a `NexusConfigError`

## v0.16.0 - 2026-08-30

### Removed

- **Breaking: `NexusPublicKeyError` removed.** The shared browser core removed
  `getSecret()`, the only method that raised it - a browser client always holds a
  public key, and the backend never sends a secret to one, so the method could only
  ever throw. No change needed unless your code caught this error type.

## v0.15.0 - 2026-08-11

The shared browser core at `v0.17.0`. Two changes to how the live stream behaves
when it cannot be established.

### Added

- **A stream that never connects is announced once.** A client that gives up before
  its first successful connection reports it through the configured logger, or on
  `console.warn` when no logger was supplied. Evaluations keep being answered from
  the cache and the default logger discards every level, so this state previously
  left no trace: the provider stayed `READY` and its values never changed. A
  connection lost *after* connecting is not announced this way - the stream observer
  reports that.

### Changed

- **The stream request sends only the API key and `Accept`.** It also sent
  `Cache-Control: no-cache`, which is not a CORS-safelisted request header, so a
  browser sends it only when the deployment's `Access-Control-Allow-Headers` names
  it - while the response's own `Cache-Control: no-cache` is what keeps the stream
  uncached. One fewer name a CORS configuration has to allow, and no change to what
  the server does.

## v0.14.1 - 2026-08-11

The shared browser core at `v0.16.1`: documentation comments only, no behaviour
change. The vendored copy is kept identical across every package that compiles it,
which is why this ships as a release rather than sitting on `main`.

## v0.14.0 - 2026-08-10

The audit round for this package, and the shared browser core at v0.16.0.

### Fixed

- **A start-up failure that no retry can fix now reports `PROVIDER_FATAL`.** A
  rejected API key, a base URL naming no service, and an invalid configuration
  value all leave the client in `FATAL`, where the SDK stops calling the
  provider's resolvers - so an evaluation returns the caller's default at once
  instead of going through a client that will never exist. A timeout, an
  unreachable network, a server error and an overdue invoice stay recoverable
  and leave the client in `ERROR`, which registering the provider again clears.
  The underlying Nexus error is on `cause` either way.
- **`instanceof` now recognises an error raised by another copy of these
  classes.** This package ships an ES module and a CommonJS build, and the
  Angular, React and Vue SDKs carry copies of the same hierarchy, so one
  application could hold several class objects for a single error type and a
  prototype-chain test answered `false` for an error of exactly that type. The
  operator is answered by a brand instead, and a subclass stays distinguishable
  from its base.
- **`NexusNotFoundError` is exported.** It is what a base URL naming no service
  puts on the failure's `cause`, so a caller could see it without being able to
  name it.
- **A number evaluation of a config integer outside the safe range now always
  reports `TYPE_MISMATCH`.** The branch that converted a "fitting" `bigint` back
  to a `number` could not run: the decoder promotes an integer precisely when a
  `number` cannot round-trip it, so the two conditions were exact complements
  and the converting arm was unreachable. The boundary is pinned from both
  sides by a test - `2^53 - 1` stays a number, `2^53` does not.
- **The configuration is copied and frozen at construction.** It was held by
  reference and read again when `initialize` created the client, so a caller who
  mutated the object they passed in - or reused one across two providers -
  changed which endpoint and which key the provider ended up using.
- **The `publish` job refuses a tag that is not an ancestor of `origin/main`,**
  the guard every sibling SDK has. It also strips the leading `v` before
  `npm version`, writes its registry token outside the working tree, declares
  the jobs it depends on, and recognises a re-published tag as a conflict rather
  than a failure.
- **`before_script` is `npm ci` with no `|| npm install` fallback.** The fallback
  meant a lockfile that was out of date, corrupt or out of sync with
  `package.json` did not fail the job: it silently resolved fresh versions, and
  the pipeline then built and published something the lockfile did not describe.
- **`coverage/` and `.sonar/` are ignored by git.** Neither existed before this
  release; the coverage report carries third-party assets that would otherwise
  have been committed.
- `onClose` is no longer declared `async`. Every step in it is synchronous, and
  the promise is what the `Provider` interface asks for.
- **The pipeline runs on the self-hosted runner**, which every other SDK
  pipeline in the suite pins and this one did not. Its jobs - including
  `publish` - ran on shared runners instead, on infrastructure nobody chose for
  this package and with no route to the network the analysis server sits on.
- The test that claims to prove a config integer beyond `2^53` survives decoding
  served `2^53` instead: the value was written as a JavaScript number literal,
  so it was rounded before `JSON.stringify` ever saw it, and the `.replace` meant
  to substitute it searched for a string that was no longer there.

### Added

- **ESLint**, which this package had no configuration, script or job for - 469
  lines of source and 753 lines of tests were outside every rule the rest of the
  suite holds itself to. The first run reported twelve findings, all resolved.
- **Coverage reporting.** The collector was installed and nothing used it; the
  measured figure is 100% of statements in the package's own two source files,
  and it is what found the unreachable `bigint` branch above.
- **SonarQube reporting**, excluding the vendored core and bridge, which are
  analysed at their source.
- Tests for the two lifecycle interleavings the type-aware linter cannot see: a
  close that lands while the initial sync is in flight releases the client
  rather than storing it, and a targeted refresh outstanding at close announces
  nothing.

## v0.13.0 - 2026-08-06

A numeric-exactness fix in the composite resolutions.

### Changed

- **An object or array evaluation carries an integer beyond `Number.MAX_SAFE_INTEGER`
  as its exact decimal string.** The client decodes such an integer losslessly as a
  `bigint`, and OpenFeature's `JsonValue` has no `bigint` member, so a resolved value
  holding one threw from `JSON.stringify`. Inside a composite resolution the field is
  now the string of its digits - at any depth, in objects and arrays alike; parse it
  with `BigInt(value)` where the magnitude matters. Everything else is untouched:
  ordinary numbers stay numbers, and a config without such an integer resolves to the
  identical object as before. The scalar number resolution still answers
  `TYPE_MISMATCH` for the same value, deliberately - there the caller asked for a
  `number` and cannot have one exactly, while the object exists and failing the whole
  structure over one field would lose the rest of it.

## v0.12.0 - 2026-08-04

Per-user targeting, and the shared Nexus browser client in place of this package's
own. The version jumps from `0.8.0` to `0.12.0` to sit with the other eleven
OpenFeature bridges, which all ship this same contract at `0.12.x`; no `0.9`,
`0.10` or `0.11` of this package was ever released.

### Added

- **Per-user targeting.** When the evaluation context carries a `targetingKey`, a
  boolean evaluation answers with the flag's value for that user - AB tests, cohort
  rules and percentage rollouts apply - and reports `TARGETING_MATCH`. The provider
  fetches when the context changes and when the configuration changes, so an
  evaluation stays a synchronous local read; one round trip covers every flag in
  the snapshot, chunked at the service's 200-key limit. An evaluation with no
  targeting key is unaffected.

  Only string context fields are sent as attributes. The service's cohort matcher
  compares strings with `eq` / `neq` / `in`, so a non-string field cannot
  participate in a rule; one is dropped and reported through the provider's logger
  rather than stringified. `targetingKey` travels as the user id, never also as an
  attribute.
- `NexusProviderOptions`: `logger` (where the provider's own diagnostics go - a
  dropped context field, a failed targeted fetch, an inactive add-on) and
  `addonSuppressionMs` (how long it stops asking after the service reports the AB
  Testing add-on inactive; default five minutes, cleared by any success). Both are
  validated at construction, naming the option and the offending value.
- `createOpenFeatureProvider(config, options?)`, alongside `new NexusProvider(...)`.
- The error classes `initialize` can throw are exported, so a caller can catch one
  by type: `NexusConfigError`, `NexusInitError`, `NexusUnauthorizedError`,
  `NexusBillingError`, `NexusQuarantinedError` and the rest.
- `provider.streamState`, reporting the live connection's lifecycle state. This
  provider owns its connection, so nothing else can report on it.

### Changed

- **Breaking: the constructor takes the shared client's configuration.** `endpoint`
  is now `baseUrl`, and `pollIntervalMs` is gone - it was accepted and never read.
  The new options (`ttlMs`, `requestTimeoutMs`, `streamConnectTimeoutMs`,
  `streamIdleTimeoutMs`, `logger`, `streamObserver`, `sseReconnectCooldown`) all
  have working defaults. See "Migrating to v0.12.0" in the README.

  ```diff
  - new NexusProvider({ endpoint: 'https://…', apiKey: 'wxp_…' })
  + new NexusProvider({ baseUrl: 'https://…', apiKey: 'wxp_…' })
  ```
- **Breaking: the exported type `NexusWebClientConfig` is now
  `NexusWebProviderConfig`**, matching the configuration it describes.
- **This package now uses the same client as the Angular, React and Vue SDKs**,
  compiled in from the repository where it is written and tested. That client
  enforces a request deadline, sends an `If-None-Match` and honours a 304, applies
  a liveness deadline to the event stream, refuses to follow a redirect on a
  credential-bearing request, decodes JSON losslessly so an integer above 2^53 is
  not silently rounded, coalesces concurrent refreshes, handles HTTP 402 and
  quarantine responses, and reconnects the stream after any close - including a
  clean one.
- **A boolean evaluation for a flag the service does not define now reports
  `FLAG_NOT_FOUND`** and returns the caller's default, instead of `STATIC` with the
  default value. The two cases were indistinguishable, so a misspelt key silently
  overrode a `true` default while reporting a successful evaluation.
- **A number evaluation no longer coerces.** A config value that is not a number is
  a `TYPE_MISMATCH` naming what arrived. `Number()` accepted most non-numbers -
  `Number(true)` is 1, and `Number("")`, `Number([])` and `Number(null)` are all 0 -
  so a boolean, an empty string or an empty array resolved to a confident-looking
  zero. An integer beyond 2^53 is also a mismatch rather than a different number.
- **A JSON `null` config value is treated as absent** for every type, rather than
  reaching the type check.
- **`ProviderEvents.ConfigurationChanged` is emitted only when the configuration
  actually changed.** The client reports every observable change, a stream state
  transition included; announcing all of them re-rendered every component bound to
  a flag on each connect, reconnect and fall-back-to-polling, and cost one
  `evaluate-ab` round trip per user for a change that never happened.
- The `require` and `import` conditions in the export map now name their own type
  entry points, so types resolve correctly for a CommonJS consumer. `engines.node`
  and `sideEffects` are declared.
- Minimum Node.js for installing the package is 20.19.

### Fixed

- Non-boolean resolutions report a `TYPE_MISMATCH` message that names the type
  that arrived, and an object resolution carries no `variant` - a composite value
  has no short identifier to use as one.

## v0.8.0 - 2026-06-16

### Added

- Initial release: OpenFeature Web SDK provider for Westyx Nexus.
- Implements `Provider` from `@openfeature/web-sdk` ^1.3.
- Boolean flags via `resolveBooleanEvaluation`, mapped to Nexus feature flags.
- String, number and object resolution via Nexus configs.
- An SSE connection with exponential-backoff reconnect.
- `PROVIDER_CONFIGURATION_CHANGED` on a flag or config update.
