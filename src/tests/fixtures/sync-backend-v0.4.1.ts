/**
 * A `/v1/sync` body exactly as backend v0.4.1 marshals `syncResponse` for a public key: typed
 * config values, `service_kind`, `errors[]`, no `secrets`. Kept as text, because `JSON.parse` would
 * round the integer beyond 2^53.
 */
export const BACKEND_SYNC_V0_4_1 = String.raw`
{
  "synced_at": "2026-11-24T09:00:00Z",
  "key_type": "pk",
  "service_kind": "frontend",
  "configs": {
    "list.max": { "value": 50, "source": "service" },
    "ui.dark": { "value": true, "source": "environment" },
    "ui.theme": { "value": { "color": "blue" }, "source": "service" },
    "ui.cleared": { "value": null, "source": "service" },
    "ids.big": { "value": 9007199254740993, "source": "service" },
    "ids.nested": { "value": { "id": 9007199254740993 }, "source": "service" },
    "page.title": { "value": "Hello", "source": "service" }
  },
  "flags": {
    "a.flag": { "is_active": true, "source": "service" },
    "b.flag": { "is_active": false, "source": "environment" }
  },
  "errors": [
    {
      "code": "config_unresolved_secret",
      "resource_type": "config",
      "key": "db.url",
      "secret": "db.password",
      "detail": "config \"db.url\" references a secret that is not set"
    }
  ]
}
`;
