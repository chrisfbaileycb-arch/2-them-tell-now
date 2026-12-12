# Signals Podcast Creator (`signals-podcast-creator` v1.0.0)

**Commercial-Grade Generative Audio Production, Multi-Host Podcast Syndication & Music Creation SaaS**

Signals Podcast Creator is a multi-tenant generative audio production platform and public distribution network powered by **Google Gemini** and **Lyria**. Designed for zero-local-dependency cloud deployment, the platform unifies multi-speaker podcast production, full-band music composition, broadcast commercial spots, custom radio stations, and an isolated public showcase with automated RSS 2.0 / iTunes podcast syndication and HMAC-signed webhooks.

---

## 1. Product Overview & Mission

Signals Podcast Creator empowers independent creators, podcasters, bands, and brands to compose, master, govern, and syndicate original audio from a single studio interface:

- **Generative Music Studio (`#bands`)**: Full-length arrangements (up to 3:50) and 0:30 hooks powered by Lyria (`lyria-3-pro-preview` / `lyria-3-clip-preview`) with deterministic studio synthesizer fallback, multi-singer vocal modes (Lead, Duet, Choir, Rap, Instrumental), custom genre blending, and AI-generated editorial album artwork.
- **Multi-Host Podcast Studio (`#podcasts`)**: Structured 5–10 minute conversational episodes with chapter markers, show notes, and multi-speaker Gemini TTS synthesis (`Puck`, `Kore`, `Fenrir`, `Aoede`, `Charon`).
- **Broadcast Commercials (`#commercials`) & Seasonal Hits (`#holidays`)**: Truth-in-advertising compliant 15s/30s/60s radio spots with three-act visual storyboards and family-safe voiceovers.
- **Custom Radio Stations (`#stations`) & Creative Assistant (`#creative`)**: Interactive lyric design, sound discovery, offline Web Audio stem/mashup mixing, and real-time Canvas/Web Audio spectrum video export (`.webm`).
- **Signals Public Showcase (`/showcase` & `#listen`)**: Dedicated public listening room and standalone bundle (`showcase.html`) featuring verified creator handles, remix lineage attribution, community praise badges, and iTunes-compliant podcast RSS feeds.

---

## 2. Architecture & System Topology

Signals Podcast Creator runs as a unified, single-port Express 5 + Vite React 19 service (`server.ts`) that enforces strict server-side credential isolation (`GEMINI_API_KEY` never leaves the server) while serving the public site (landing, pricing, legal and per-track share pages), the studio app at `/studio` (`studio.html`) and the standalone public showcase (`showcase.html`).

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│                        CLIENT WORKSPACE LAYER (React 19)                     │
│                                                                              │
│  ┌─────────────────────┐  ┌──────────────────────┐  ┌─────────────────────┐  │
│  │   Studio Workspaces │  │  Playback & WebAudio │  │   Standalone CDN    │  │
│  │  • Music / Bands    │  │  • PlaybackContext   │  │   Showcase App      │  │
│  │  • Podcasts         │  │  • StudioPlayer      │  │  • /showcase        │  │
│  │  • Commercials      │  │  • PersistentPlayer  │  │  • Music & Podcasts │  │
│  │  • Stations/Holiday │  │  • WebM Video Export │  │  • RSS & Praise UI  │  │
│  │  • Creative/Library │  │  • ErrorBoundaries   │  │  • Report Controls  │  │
│  └──────────┬──────────┘  └──────────┬───────────┘  └──────────┬──────────┘  │
└─────────────┼────────────────────────┼─────────────────────────┼─────────────┘
              │                        │                         │
              ▼                        ▼                         ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│                     UNIFIED CLOUD SERVER LAYER (server.ts)                   │
│                                                                              │
│  ┌─────────────────────┐  ┌──────────────────────┐  ┌─────────────────────┐  │
│  │  AI Proxy Routes    │  │  Safety & Governance │  │  Distribution & RSS │  │
│  │  • /api/generate-*  │  │  • SafetyClassifier  │  │  • /feeds/:slug.xml │  │
│  │  • /api/creative-*  │  │  • PII/Policy Guard  │  │  • Show Scheduler   │  │
│  │  • Lyria & Gemini   │  │  • Lineage & Consent │  │  • HMAC Webhooks    │  │
│  │  • Synth Fallbacks  │  │  • Soft/Hard Revoke  │  │  • Inbound Praise   │  │
│  └──────────┬──────────┘  └──────────┬───────────┘  └──────────┬──────────┘  │
│             └────────────────────────┼─────────────────────────┘             │
│                                      ▼                                       │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │                 AUTO-MIGRATING PERSISTENCE & STORAGE                   │  │
│  │  • CatalogRepository: PostgresCatalogRepository <-> FileCatalogRepo    │  │
│  │  • ObjectStorageAdapter: S3ObjectStorage (R2/S3) <-> LocalObjectStorage│  │
│  │  • Durable JobQueue & Background Worker (Retries, Leases, Dead-Letter) │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Environment & Cloud Deployment

Signals Podcast Creator is engineered for **zero-local assumptions** and deploys directly to **Google Cloud Run**, **Render**, **Railway**, or any OCI-compliant container platform using the included multi-stage `Dockerfile`.

### 1-Click / Container Cloud Deployment

1. **Build & Run with Docker (Cloud Run / Railway / Render):**
   ```bash
   docker build -t signals-podcast-creator:latest .
   docker run -p 8080:8080 \
     -e NODE_ENV=production \
     -e PORT=8080 \
     -e GEMINI_API_KEY="your-gemini-api-key" \
     -e SESSION_SECRET="your-32-character-minimum-session-secret" \
     signals-podcast-creator:latest
   ```

2. **Direct Node.js Cloud Service Deployment:**
   ```bash
   npm ci
   npm run build
   NODE_ENV=production PORT=3000 npm start
   ```
   In production mode (`NODE_ENV=production`), `server.ts` serves compiled assets from `./dist`, renders the public pages and `/s/:id` share pages with per-request social tags, routes `/studio` to `dist/studio.html` and `/showcase` to `dist/showcase.html`, answers unknown paths with a real `404`, and exposes `GET /api/health` for cloud readiness/liveness probes. Vite is only loaded in development, so the production image needs runtime dependencies only.

### Environment Variables Reference

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `PORT` | No | `3000` (`8080` in Docker) | Inbound HTTP port bound on `0.0.0.0`. |
| `NODE_ENV` | No | `development` | Set to `production` to serve prebuilt `./dist` bundles and enforce production security defaults. |
| `GEMINI_API_KEY` | Recommended | — | Server-side Google Gemini & Lyria API key. Never exposed to browser clients. |
| `SESSION_SECRET` | Recommended | Auto-generated fallback | 32+ character secret used to sign `HttpOnly`, `SameSite=Lax` creator session cookies (`tt_session`). |
| `DATABASE_URL` | No | Local `./data` fallback | PostgreSQL connection URI. Automatically bootstraps schema (`creators`, `creations`, `tracks`, `shows`, `episodes`, `publication_moderation`, `governance_logs`, `docs`) on startup. |
| `DATABASE_SSL` | No | `false` | Set to `true` for managed cloud PostgreSQL instances requiring TLS. |
| `DATABASE_POOL_MAX` | No | `10` | Maximum PostgreSQL connection pool size. |
| `CATALOG_DATA_DIR` | No | `./data` | Directory for `FileCatalogRepository` and `LocalObjectStorage` when `DATABASE_URL` or `S3_BUCKET` is omitted. Use `:memory:` for ephemeral test runs. |
| `S3_BUCKET` | No | Local `./data` fallback | S3-compatible bucket name (AWS S3, Cloudflare R2, MinIO) for audio object storage. |
| `S3_REGION` | No | `auto` | S3 region identifier. |
| `S3_ENDPOINT` | No | — | Custom S3 endpoint URL (required for Cloudflare R2 / MinIO). |
| `S3_ACCESS_KEY_ID` | No | — | S3 access key ID. |
| `S3_SECRET_ACCESS_KEY` | No | — | S3 secret access key. |
| `S3_KEY_PREFIX` | No | — | Optional key prefix for stored audio objects. |
| `CDN_BASE_URL` | No | — | Optional public CDN edge URL for `302` public audio redirects (`/api/creations/:id/audio`). |
| `CDN_PURGE_WEBHOOK_URL` | No | — | Optional webhook URL triggered to invalidate cached audio keys upon deletion/revocation. |
| `ALLOWED_ORIGINS` | No | Same-origin & preview hosts | Comma-separated list of additional allowed CORS origins. Cross-site requests from any other origin are refused; `*` must be set explicitly. |
| `TRUST_PROXY` | No | `1` in production, off otherwise | Number of proxy hops in front of the app. Needed so rate limits are per visitor (not per platform proxy) and `https` is detected. Use `2` when a CDN sits in front of the platform proxy. |
| `ADMIN_API_TOKEN` | No | — | Bearer token enabling `/api/admin/*` moderator queue and takedown endpoints. |

---

## 4. Public Site, Pricing & Share Pages

| Route | What it is |
| :--- | :--- |
| `/` | Landing page. An idea typed into its composer is handed to the studio's brief. Old studio links such as `/#library` redirect to `/studio#library`. |
| `/studio` | The studio application (previously served at `/`). |
| `/pricing` | Planned membership plans, generated from `src/config/plans.ts`. Marked as preview until billing ships (`PRICING_STATUS.onSale`). |
| `/terms`, `/privacy`, `/refunds` | Legal pages. They show a **Draft** banner until `SITE.legal.reviewed` is set in `src/config/site.ts`, where the legal entity, contact address and governing law are also filled in. |
| `/s/:id` | Server-rendered page for one published creation: title, creator, origin label, audio player and lyrics, with Open Graph tags so shared links show a preview. Unpublished, pending or withdrawn work returns `404`. |
| `/showcase` | The community showcase. |
| `/robots.txt`, `/sitemap.xml` | Crawler files. The sitemap lists the public pages and the newest published creations. |

The marketing and legal pages are static HTML (`index.html`, `pricing.html`, ...) styled by `src/site/site.css`, with shared header, footer and pricing fragments stamped in at build time from `src/site/partials.ts`. Set `PUBLIC_BASE_URL` in production so canonical and social-preview addresses use your real domain.

---

## 5. Commercial & Governance Features

- **Multi-Workspace Audio Engine**:
  - Dedicated workspaces for **Music & Bands**, **Mini-Podcasts**, **Craft Commercials**, **Seasonal/Holiday Hits**, **Radio Stations**, and **Creative Assistant** tools.
  - Real-time client-side persistence via IndexedDB (`libraryStore.ts`) paired with automatic server-side catalog synchronization (`catalogClient.ts`).
- **Built-In Safety Classifier & Moderation Pipeline**:
  - Multi-layer rule and optional AI safety classification (`SafetyClassifier.ts`, `moderation.ts`, `contentSafety.ts`) screens titles, lyrics, scripts, and praise for PII (phone numbers, emails), harassment, and policy violations prior to publication.
  - Full provenance tracking (`AI-Generated Material`, `AI Multi-Host Podcast`, `Original User Audio`), remix depth limits, and cascading soft/hard consent revocation across remix trees (`governance.ts`).
  - Community reporting with automatic flagging at configurable thresholds and moderator review endpoints (`/api/admin/reports`, `/api/admin/creations/:id/moderation`).
- **Podcast Syndication, Scheduling & Webhooks**:
  - Generates iTunes-compliant RSS 2.0 feeds (`/feeds/:slug.xml`) with `ETag` and `Last-Modified` conditional GET caching and byte-range audio streaming (`206 Partial Content`).
  - Timezone-aware weekly show scheduler (`schedule.ts`) and background job worker (`JobQueue.ts`, `worker.ts`) that automatically publishes due episodes.
  - Outbound HMAC-SHA256 signed webhooks (`X-Signals-Signature`) with exponential backoff retries and dead-letter inspection, plus replay-protected inbound praise webhooks (`/api/inbound/praise/:sourceId`).
- **Dual-Mode Auto-Migrating Catalog Storage**:
  - `PostgresCatalogRepository` automatically runs `CREATE TABLE IF NOT EXISTS` migrations on startup—zero manual CLI migration steps required.
  - Automatically and gracefully falls back to `FileCatalogRepository` (or volatile memory storage) if `DATABASE_URL` is omitted or unreachable.

---

## 6. Verification & QA Status

Signals Podcast Creator is verified by **12 automated Playwright specification files**. Test runs force an empty AI provider key, so they never spend money and always exercise the placeholder path:

1. `tests/music-studio.spec.ts` — Genre selection, custom blends, vocal arrangements, waveform playback, cover art themes, and persistent community player controls.
2. `tests/workflows.spec.ts` — Cross-tab draft persistence, creative assistant lyric handoff, manual upload acknowledgement, and mobile viewport responsiveness.
3. `tests/creative.spec.ts` — 60-second stereo WAV synthesis verification, reference audio authorization guards, IndexedDB library persistence, stem mashup mixing, and WebM video export.
4. `tests/catalog.spec.ts` — Session authentication (`HttpOnly` / `SameSite=Lax`), private/public lifecycle, byte-range streaming (`206`), rate limiting, and persistence adapters.
5. `tests/catalog-ui.spec.ts` — Live catalog synchronization, offline cache resilience, and studio-to-community promotion flows.
6. `tests/governance.spec.ts` & `tests/governance-ui.spec.ts` — Remix lineage attribution, depth enforcement, community reporting thresholds, moderator review, and soft/hard consent revocation.
7. `tests/distribution.spec.ts` & `tests/distribution-ui.spec.ts` — SSRF-guarded outbound webhooks, HMAC signature verification, DST-aware weekly episode scheduling, and RSS 2.0 feed generation.
8. `tests/showcase-cdn.spec.ts` — Standalone `/showcase` bundle rendering, CDN `302` redirect and `?direct=1` range streaming, CDN cache purge webhooks, and offline graceful degradation.
9. `tests/placeholder.spec.ts` — When the AI provider is unavailable, every generation endpoint declares its placeholder and the studio labels the result instead of presenting it as finished work.
10. `tests/site.spec.ts` — Landing page content and social tags, idea handoff into the studio, legacy link redirects, pricing preview with monthly/yearly views, draft legal pages, share pages (escaping, visibility, reporting), sitemap, robots and not-found handling.

### Build & Verification Commands

```bash
# 1. TypeScript static verification (0 errors)
npx tsc --noEmit

# 2. Multi-entry production bundle (public pages, dist/studio.html and dist/showcase.html)
npm run build

# 3. Full Playwright end-to-end verification suite
npm test
```

---

## License

Released under the **MIT License**. See [`LICENSE`](./LICENSE) for full license text.
