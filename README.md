# Trove SpaceScope API

Space and astronomy data aggregation for Trove. Node.js 22.12+, Vercel Node Functions, native fetch, no runtime dependencies, and no mandatory API keys.

## Response contract

Success: `{"ok":true,"data":{}}`

Error: `{"ok":false,"error":{"code":"NOT_FOUND","message":"..."}}`

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/` or `/api` | API overview |
| GET | `/api/health` | Lightweight process health |
| GET | `/api/apod` | NASA Astronomy Picture of the Day |
| GET | `/api/apod?date=YYYY-MM-DD` | APOD for a date |
| GET | `/api/apod?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD` | APOD date range |
| GET | `/api/media/search?q=nebula` | NASA Image and Video Library search |
| GET | `/api/media/:id/assets` | Media asset URLs |
| GET | `/api/media/:id/metadata` | Media metadata |
| GET | `/api/exoplanets?search=kepler&limit=25&offset=0` | Exoplanet list/search |
| GET | `/api/exoplanets/:name` | Exact exoplanet detail |
| GET | `/api/launches/upcoming` | Upcoming launches |
| GET | `/api/launches/previous` | Previous launches |
| GET | `/api/news`, `/api/news/:id` | Articles |
| GET | `/api/blogs`, `/api/blogs/:id` | Blogs |
| GET | `/api/reports`, `/api/reports/:id` | Reports |

Collections accept `limit` (1-50), `offset` (0-10000), and optional `search`. NASA media search uses `q`, `limit`, `page` (1-100), and optional `media_type=image|video|audio`. NASA asset manifest URLs are normalized to HTTPS.

## Providers

- NASA APOD replacement: `https://science.nasa.gov/wp-json/wp/v2/apod-basic`. NASA's legacy APOD API was scheduled for retirement on 2026-12-01; this implementation targets the replacement endpoint. Date filters are converted to the new feed's YYMMDD date route and date_from/date_to filters.
- NASA Image and Video Library: `https://images-api.nasa.gov`.
- NASA Exoplanet Archive TAP: `https://exoplanetarchive.ipac.caltech.edu/TAP/sync`.
- Launch Library 2 v2.3.0: `https://ll.thespacedevs.com/2.3.0`. Unauthenticated limit: 15 calls/hour. Launch results use a 30-minute CDN cache directive.
- Spaceflight News API v4: `https://api.spaceflightnewsapi.net/v4`.

## Caching and limits

Responses set CDN cache headers using `s-maxage` and `stale-while-revalidate`. There is no Redis/shared application cache configured. Edge-cache behavior must be checked on the deployed Vercel project.

## Errors

400 invalid input · 404 not found · 405 method not allowed · 429 upstream rate limit · 502 upstream failure · 504 timeout.

Health reports providers as `not_checked`; it does not actively probe them.

## Attribution

Preserve NASA and provider attribution. NASA media metadata can contain item-specific credit. Link to publisher-owned Spaceflight News articles rather than republishing full article text.
