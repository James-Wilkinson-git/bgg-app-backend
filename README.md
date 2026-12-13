# BGG App Backend

This service is the data layer behind my BoardGameGeek-powered applications. It handles external API ingestion, persistence, analytics, and the stable interfaces consumed by the front-end apps in this workspace.

## Overview

The backend exists to turn raw BoardGameGeek data into structured, reusable, app-ready payloads. Rather than forcing the client to interact directly with BGG’s XML APIs, the service centralizes the work of fetching, normalizing, storing, and aggregating data.

This keeps the front ends focused on user experience while the backend owns the operational complexity: authentication, network access, data transformation, caching, and derived analytics.

## Supported applications

- 2025 BG Wrapped
  - GitHub: https://github.com/James-Wilkinson-git/2025bgwrapped
  - Consumes play history and analytics endpoints to generate wrapped summaries and personal stats

- bgg-app
  - GitHub: https://github.com/James-Wilkinson-git/bgg-app
  - Consumes collection and discovery endpoints to browse a user’s library and newly indexed titles

## System responsibilities

This backend is responsible for several distinct layers:

- external data acquisition from BoardGameGeek
- XML parsing and schema normalization into application models
- persistence in MongoDB for reuse and performance
- analytics aggregation for display logic in the UI
- secure server-side handling of credentials and image proxies

## API surface

### GET /api/plays/:username

Fetches and stores a user’s plays for the active reporting period, normalizes the XML payload, and returns the structured play history.

This feeds the wrapped analytics experience in 2025 BG Wrapped.

### GET /api/analytics/:username/most-played

Aggregates a user’s play history into most-played titles and associated metadata, including categories, mechanics, designers, publishers, and artists.

Designer and artist rankings use an equal-weight score from each contributor’s normalized distinct-game count and normalized play count. The response includes both counts for display. This powers the ranking and summary cards in 2025 BG Wrapped.

### GET /api/analytics/:username/stats

Returns summary-level metrics such as total plays, unique games, monthly activity, and weighted age calculations.

This is the data foundation for the stats and summary views in the wrapped app.

### GET /api/analytics/popular-games

Returns the cached community ranking, calculated from all plays for the reporting year (including online plays). The backend refreshes the saved top 20 after new play records are inserted. A `plays.year` index supports the aggregation's year filter; the computed ranking itself cannot use a standard MongoDB index.

This powers the community context in 2025 BG Wrapped.

### GET /api/bgg/collection/:username

Proxies the BGG collection endpoint through the backend so the client does not need to expose API credentials or interact directly with the raw BGG XML endpoint.

This is the collection-fetch layer used by bgg-app.

### POST /api/discord/interactions

Handles Discord interactions for the private `/sync-collection` command. The
endpoint verifies Discord's Ed25519 signature over the untouched request body,
defers the interaction, fetches the configured BGG collection, and reports
changes from the last successfully saved MongoDB snapshot. The first invocation
stores a baseline. This is on-demand only; it does not poll or schedule work.

### GET /api/proxy-image

Serves remote images through the server to avoid browser-side CORS failures and provide a stable asset path for the apps.

This is used by the front ends when rendering thumbnails and media.

### GET /api/games/2027

Returns newly indexed 2027 game data from MongoDB and supports filtered discovery views for recent additions. The `/api/games/2026` endpoint remains available for existing clients.

This powers the discovery workflow in bgg-app.

## Runnable scripts

The `scripts/` directory contains operational tools for game discovery, data-quality checks, reporting, and collection maintenance. Run commands from the backend directory after installing dependencies. Database scripts use `MONGODB_URI`; scripts that call the BGG XML API also require `BGG_API_KEY`. Scripts that read `.env` expect it in the backend directory.

### Ingestion and data enrichment

- `node scripts/recent.js` scrapes BGG's recent-additions pages and inserts newly seen game IDs with their `dateAdded` into `bgg.recentgames`. Requires `MONGODB_URI`; it makes external requests and writes records.
- `node scripts/scrape.js` runs the 2027 game-discovery scrape. It attaches to an already-running local Chrome through the DevTools Protocol, opens BGG in a tab, and lets you complete any site verification manually before continuing. It adds unseen IDs to `bgg.2027games`, fetches game details, upserts records in `bgg.games`, and updates `bgg.meta` run metadata. Requires `MONGODB_URI` and `BGG_API_KEY`.

  On Windows, start Chrome with a dedicated profile and remote debugging enabled (adjust the executable path if Chrome is installed elsewhere):

  ```powershell
  & "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" `
    --remote-debugging-port=9222 `
    --user-data-dir="$env:LOCALAPPDATA\bgg-scraper-chrome"
  ```

  In a second terminal, run the scraper from the backend directory:

  ```powershell
  $env:PUPPETEER_CDP_URL = "http://127.0.0.1:9222"
  node scripts/scrape.js
  ```

  The scraper defaults to `http://127.0.0.1:9222`. It disconnects from Chrome when finished but leaves the browser open.
- `node scripts/backfill-missing-thumbnails.js [--dry-run] [--limit=N]` finds games with missing or placeholder thumbnails and fetches replacement images from BGG. Requires `MONGODB_URI` and `BGG_API_KEY`. Use `--dry-run` to inspect without updating records and `--limit=N` to cap processing. The package alias is `npm run backfill-thumbnails -- --dry-run --limit=50`.

### ID migration and duplicate cleanup

These tools modify `bgg.games`. With various different ways of handling deduplication over the course of the project, each one a new one to preserve history.

- `node scripts/migrate-ids.js` converts parseable string `id` values to integers. It does not delete records or rebuild indexes. Requires `MONGODB_URI`.
- `node scripts/normalize-and-dedupe.js` drops the `id_1` index if present, converts parseable string IDs, removes duplicate-ID documents while retaining the oldest document, then attempts to recreate the unique ID index. Requires `MONGODB_URI`.
- `node scripts/remove-duplicates.js` drops `id_1` if present, converts eligible string IDs, deletes duplicate-ID documents while retaining the oldest, then attempts to recreate the unique ID index. Requires `MONGODB_URI`.
- `node scripts/fix-duplicates.js` drops `id_1` if present, deletes duplicate-ID documents while retaining the oldest, then attempts to recreate and verify the unique ID index. It does not normalize IDs. Requires `MONGODB_URI`.
- `node scripts/force-remove.js` drops every index except MongoDB's `_id` index, removes duplicate-ID documents while retaining the oldest, and creates a unique ID index. Requires `MONGODB_URI`. This is the broadest and highest-risk cleanup operation because it removes unrelated indexes and loads the full games collection into memory.

## Data flow

The backend establishes a clean separation of concerns:

1. the front end requests a specific resource from the API
2. the backend fetches and normalizes BoardGameGeek data
3. the result is persisted in MongoDB for reuse and analytics
4. the front end consumes a structured response instead of raw XML or third-party APIs directly

This makes the apps more resilient, easier to reason about, and less coupled to external provider behavior.

## Source layout

- `src/server.js` loads environment configuration, connects to MongoDB, starts the HTTP server, and handles shutdown.
- `src/app.js` creates the Express app and mounts feature routes without opening database connections or listening on a port.
- `src/db/` owns MongoDB client setup and collection initialization.
- `src/features/` groups routes and controllers by domain: plays, analytics, popular games, BGG proxies, and games. The popular-games ranking/cache workflow is in its service module, separate from HTTP handling.
- `src/config/` contains shared runtime constants; `src/utils/` contains small shared helpers.
- `scripts/` contains standalone operational and data-maintenance commands.

Run the test suite with `npm test`.

## Operational characteristics

This project demonstrates production-minded backend patterns:

- external API integration
- XML parsing and normalization
- database-backed caching and retrieval
- derived analytics generation
- credential handling on the server
- environment-based configuration for deployment
- CORS and asset proxying for client compatibility

## Tech stack

- Node.js
- Express
- MongoDB
- Axios
- xml2js
- CORS
- Render

## Deployment

The service is deployed on Render and uses environment variables for runtime configuration, including database connectivity and external API-related settings.

### Configure `/sync-collection`

The existing Render service must have `MONGODB_URI` and `BGG_API_KEY` set. Add
these variables:

| Variable | Purpose |
| --- | --- |
| `BGG_COLLECTION_USERNAME` | BGG username whose collection is synced |
| `DISCORD_PUBLIC_KEY` | Application public key from Discord Developer Portal |
| `DISCORD_APPLICATION_ID` | Discord application ID; used to register the command |
| `DISCORD_BOT_TOKEN` | Bot token used only by the command-registration script |

In the Discord Developer Portal, create an application and add a bot. Copy its
application ID, public key, and bot token into a local `.env` file (or provide
them to the command registration script's environment). Set `BGG_COLLECTION_USERNAME`
and use the existing `BGG_API_KEY` and `MONGODB_URI` values for local testing.
Install the application in your Discord server with the `applications.commands`
scope so the registered slash command is available.

Register the global command from this project directory:

```sh
npm run register-discord-command
```

Global command changes can take time to appear. In the application's
**General Information → Interactions Endpoint URL**, set:

```text
https://<your-render-service>.onrender.com/api/discord/interactions
```

Discord validates this URL with a signed PING. Deploy the backend first and
provide `DISCORD_PUBLIC_KEY` in Render before saving the endpoint URL. Set
`BGG_COLLECTION_USERNAME`, `BGG_API_KEY`, and `MONGODB_URI` in Render as well.
Only `DISCORD_PUBLIC_KEY` and `BGG_COLLECTION_USERNAME` from the new variables
are needed in Render; `DISCORD_APPLICATION_ID` and `DISCORD_BOT_TOKEN` are
needed only where the registration script runs. The bot token is not needed by
the running service. Invocations are acknowledged privately
before the BGG request begins; snapshots are only published after a complete
BGG response has been fetched and saved successfully.
The sync fetches each collection status filter separately because BGG combines
multiple status filters, then merges records by game ID before comparing the
snapshot.

## Summary

This backend is a reusable data and analytics service supporting my BGG-powered applications. It encapsulates the operational complexity behind the front ends and provides the structured APIs required for collection browsing, trend analysis, and discovery workflows.
