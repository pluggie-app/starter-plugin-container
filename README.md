# Pluggie plugin kit: container

A self-hosted [Pluggie](https://pluggie.app) plugin you run as a container: a Node/TypeScript server (Hono, zod, jose, Postgres). It ships a sample plugin, **reviews**, that shows every part of the plugin contract:

- a manifest at `/.well-known/pluggie-plugin`
- operations at `POST /ops/<name>` (`submit`, `approve`) and `GET /ops/list`
- signed events at `POST /events` (it subscribes to `content.entry.created`)
- an admin page at `GET /admin/moderation`, shown inside the Pluggie admin
- its own Postgres schema (`plugin_reviews`) with `environment_id` on every row and query

It never imports Pluggie code. Everything it needs from Pluggie is a documented wire format:

| Call | Header | Checked by |
|---|---|---|
| op, admin page | `x-pluggie-context` (or `?ctx=` for the page): an EdDSA JWT, 60 s | the gateway's keys (`KERNEL_JWKS_URL`), audience `pluggie-ext-plugin:reviews`, no `iss` |
| event | `X-Pluggie-Signature: t=<unix>,v1=<hex>` | HMAC-SHA256 over `<t>.<raw body>` with `EVENT_SIGNING_SECRET`, 5 minute tolerance |

An op also needs its action (`plugin-reviews:Submit`, ...) in the context. An admin page's context carries none, so a page can never run an op.

The same plugin runs as a Cloudflare Worker in [`starter-plugin-cloudflare`](https://github.com/pluggie-app/starter-plugin-cloudflare); `src/plugin/` is identical in both.

## Run it locally

```sh
cp .env.example .env        # set KERNEL_JWKS_URL to your Pluggie API
npm ci
docker compose up -d postgres
DATABASE_URL=postgres://reviews:reviews@localhost:5432/reviews npm run dev
```

Check it: `curl localhost:3000/.well-known/pluggie-plugin`.

## Run it in a container

```sh
cp .env.example .env
docker compose up --build
```

The image is multi-stage and runs as the non-root `node` user.

## Install it into Pluggie

The plugin must be reachable from Pluggie. For a local Pluggie stack, set `EXTERNAL_SERVICES_ALLOW_PRIVATE=1` (so Pluggie may fetch a local manifest) and `ALLOW_PRIVATE_WEBHOOK_TARGETS=1` (so Webhooks may deliver events to it).

```sh
export PLUGGIE_API_URL=http://localhost:3300
export PLUGGIE_MANAGEMENT_TOKEN=...   # a management token with plugins.manage
export PLUGGIE_APP_ID=...
export PLUGGIE_ENVIRONMENT=dev
export PLUGIN_URL=http://host.docker.internal:3000
npm run install-plugin
```

It installs the plugin (Pluggie fetches the manifest and checks it) and prints the next steps:

1. Turn on the services it needs: Content (required), Notify (optional). Webhooks is added when you enable a plugin with events.
2. Enable it, approving its grants (`approveGrants`).
3. Read its events secret (`GET .../plugins/reviews/events-secret`), set it as `EVENT_SIGNING_SECRET`, restart the plugin. Until then `/events` answers 503.

Then call an op through the gateway: `POST $PLUGGIE_API_URL/api/v1/_plugin/reviews/submit`.

## Write your own op

1. Add the input schema to `src/plugin/model.ts`.
2. Add one entry to `OPERATIONS` in `src/plugin/ops.ts`: name, method, effect, input schema, handler. The manifest, the JSON Schema Pluggie shows agents, the route and the required action (`plugin-<id>:<Op>`) all come from that entry.
3. Add a store method if it needs data, and its Postgres statement (and a new migration step: never edit a shipped one).
4. Restart; Pluggie re-reads the manifest when you reinstall (`npm run install-plugin`).

To make it a different plugin, change `PLUGIN_ID` in `src/plugin/model.ts` and the manifest in `src/plugin/manifest.ts`.

## Configuration

| Variable | Default | |
|---|---|---|
| `KERNEL_JWKS_URL` | required | `<api>/.well-known/pluggie-external-jwks.json` |
| `DATABASE_URL` | required | Postgres |
| `EXTERNAL_AUDIENCE` | `pluggie-ext-plugin:reviews` | audience the gateway signs |
| `EVENT_SIGNING_SECRET` | empty | 16+ characters; a comma list while rotating or for several environments |
| `REVIEWS_MODERATION` | `on` | `off` publishes at once |
| `ADMIN_FRAME_ANCESTORS` | `https: http://localhost:*` | who may frame the admin page |
| `PORT` | `3000` | |

Settings from the manifest (`runtime.settings`) are not delivered to plugins yet; `REVIEWS_MODERATION` stands in for the `moderation` setting.

## Test

```sh
npm test                                  # unit tests
DATABASE_URL=postgres://... npm test      # plus the Postgres integration test
npm run check                             # npm ci, test, build
```

## License

MIT
