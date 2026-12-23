# NoteWords Cloud API (`notewords-api`)

Standalone Cloudflare Worker backed by D1 (`notewords-db`) that serves shared hot-sync, user profile registry, Hybrid AI, and scheduled Google Sheets mirroring for `web-app`, `extension`, and `macos-app`.

## Routes

| Method(s) | Route | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health check (`ok`, `service`, `hasDb`, `hasServerAi`, `timestamp`) |
| `OPTIONS/GET/POST` | `/api/sync` | D1 vocabulary & SM-2 delta sync |
| `OPTIONS/GET/PUT` | `/api/profile` | User profile & preferences registry (`syncBackend: 'gas' \| 'd1'`) |
| `OPTIONS/POST` | `/api/ai` | Hybrid AI endpoint (BYOK `X-Gemini-Key` or server `GEMINI_API_KEY`, D1 cache & daily quota) |
| `OPTIONS/GET/POST` | `/api/mirror` | One-way D1 → Google Apps Script (Sheets) delta mirror status & manual trigger |

A Cron Trigger (`0 */6 * * *` in `wrangler.toml`) also runs `mirrorRoute.runScheduledMirrors(env)` every 6 hours.

## Local Development

```bash
cd backend-cloud
npm install
cp .dev.vars.example .dev.vars   # fill in local secrets (never commit .dev.vars)
npm run db:migrate:local         # apply D1 migrations locally
npm run dev                      # start Wrangler dev server
```

Run unit tests:

```bash
npm test
```

## D1 Migrations

Migrations live in `migrations/` (`0001_user_profiles.sql`–`0004_gas_mirror.sql`) for `notewords-db`:

```bash
npm run db:migrate:local    # local D1 (Wrangler)
npm run db:migrate:remote   # production D1
```

## Environment & Secrets

| Name | Type | Required | Description |
| --- | --- | --- | --- |
| `PROFILE_TOKEN_SECRET` | Secret | Recommended | HMAC-SHA256 key for 30-day `nwp1` profile tokens (falls back to D1-persisted secret if unset) |
| `GEMINI_API_KEY` | Secret | Optional | Server-side Gemini API key for `/api/ai` (BYOK via `X-Gemini-Key` still works without it) |
| `GEMINI_MODEL` | Var/Secret | Optional | Gemini model override (defaults to `gemini-2.0-flash`) |
| `ALLOWED_GOOGLE_CLIENT_IDS` | Var/Secret | Optional | Comma-separated allowed Google OAuth client IDs (falls back to `VITE_GOOGLE_CLIENT_ID`) |

Set production secrets via Wrangler:

```bash
npx wrangler secret put PROFILE_TOKEN_SECRET
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GEMINI_MODEL
npx wrangler secret put ALLOWED_GOOGLE_CLIENT_IDS
```

## Deploy

```bash
cd backend-cloud
npm run db:migrate:remote
npm run deploy
```

## Connect Clients

- **Web App (`web-app/`):** Set `VITE_CLOUD_API_BASE` in `web-app/.env` (or Cloudflare Pages **Settings → Environment variables**) to your deployed Worker URL (e.g. `https://notewords-api.<your-subdomain>.workers.dev`, no trailing slash required — `web-app/src/utils/cloudApi.js` strips trailing slashes). During local `vite dev`, `web-app/vite.config.js` proxies `/api/sync`, `/api/profile`, `/api/ai`, and `/api/mirror` to `http://localhost:8787` (or `VITE_CLOUD_API_BASE`), while Cloudflare Pages only serves the React PWA and `/api/tts`.
- **Chrome Extension (`extension/`):** Set `VITE_CLOUD_API_BASE` (or explicit `VITE_SYNC_API_URL` / `VITE_PROFILE_API_URL`) in `extension/.env`, and ensure the Worker origin is listed in `host_permissions` in `extension/manifest.json`.
- **macOS App (`macos-app/`):** Override endpoints via `NOTEWORDS_SYNC_API_URL` and `NOTEWORDS_PROFILE_API_URL` (runtime env var or compile-time `option_env!`).
