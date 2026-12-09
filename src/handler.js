"use strict";

const API_VERSION = "1.0.0";
const NASA_APOD_URL = "https://science.nasa.gov/wp-json/wp/v2/apod-basic";
const NASA_IMAGES_URL = "https://images-api.nasa.gov";
const EXOPLANET_TAP_URL = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync";
const SPACEFLIGHT_NEWS_URL = "https://api.spaceflightnewsapi.net/v4";
const LAUNCH_LIBRARY_URL = "https://ll.thespacedevs.com/2.3.0";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const REQUEST_TIMEOUT_MS = 8000;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function send(res, status, body, cacheSeconds = 0) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (cacheSeconds > 0) {
    res.setHeader("Cache-Control", `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${Math.max(cacheSeconds, 60)}`);
  } else {
    res.setHeader("Cache-Control", "no-store");
  }
  res.end(JSON.stringify(body));
}

function ok(res, data, cacheSeconds) {
  send(res, 200, { ok: true, data }, cacheSeconds);
}

function fail(res, error) {
  const status = error instanceof ApiError ? error.status : 502;
  const code = error instanceof ApiError ? error.code : "UPSTREAM_ERROR";
  const message = error instanceof ApiError ? error.message : "An upstream data provider could not complete the request.";
  send(res, status, { ok: false, error: { code, message } });
}

function parseLimit(value, fallback = DEFAULT_LIMIT) {
  if (value === null || value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new ApiError(400, "BAD_REQUEST", "limit must be a positive integer.");
  }
  return Math.min(parsed, MAX_LIMIT);
}

function parseOffset(value) {
  if (value === null || value === undefined || value === "") return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new ApiError(400, "BAD_REQUEST", "offset must be a non-negative integer.");
  }
  return Math.min(parsed, 10000);
}

function cleanSearch(value, field = "search", maxLength = 120) {
  if (value === null || value === undefined || value === "") return "";
  const cleaned = String(value).trim();
  if (!cleaned || cleaned.length > maxLength) {
    throw new ApiError(400, "BAD_REQUEST", `${field} must contain 1-${maxLength} characters.`);
  }
  return cleaned;
}

function validateDate(value, field) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
    throw new ApiError(400, "BAD_REQUEST", `${field} must use YYYY-MM-DD format.`);
  }
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new ApiError(400, "BAD_REQUEST", `${field} is not a valid calendar date.`);
  }
  return value;
}

async function fetchJson(url, provider) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Trove-SpaceScope/1.0 (+https://github.com/Haloha277/trove-spacescope-api)"
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    if (error && error.name === "TimeoutError") {
      throw new ApiError(504, "UPSTREAM_TIMEOUT", `${provider} did not respond before the timeout.`);
    }
    throw new ApiError(502, "UPSTREAM_UNAVAILABLE", `${provider} is temporarily unavailable.`);
  }

  if (response.status === 404) {
    throw new ApiError(404, "NOT_FOUND", "The requested resource was not found.");
  }
  if (response.status === 429) {
    throw new ApiError(429, "UPSTREAM_RATE_LIMITED", `${provider} rate limit was reached. Please retry later.`);
  }
  if (!response.ok) {
    throw new ApiError(502, "UPSTREAM_ERROR", `${provider} returned an unsuccessful response.`);
  }

  try {
    return await response.json();
  } catch {
    throw new ApiError(502, "INVALID_UPSTREAM_RESPONSE", `${provider} returned invalid JSON.`);
  }
}

function normalizePath(pathname) {
  let path = pathname || "/";
  if (path === "/") return "/";
  if (path.startsWith("/api/")) path = path.slice(4);
  else if (path === "/api") path = "/";
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

function firstValue(object, keys) {
  for (const key of keys) {
    const value = object && object[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return null;
}

function normalizeApodRecord(record) {
  return {
    date: firstValue(record, ["date", "apod_date", "published", "post_date"]),
    title: firstValue(record, ["title", "post_title", "name"]),
    explanation: firstValue(record, ["explanation", "description", "content", "excerpt"]),
    url: firstValue(record, ["url", "image_url", "media_url", "guid"]),
    hdurl: firstValue(record, ["hdurl", "hd_url"]),
    media_type: firstValue(record, ["media_type", "type"]) || "image",
    copyright: firstValue(record, ["copyright", "credit", "author"]),
    source_record: record
  };
}

async function getApod(url) {
  const date = url.searchParams.get("date");
  const startDate = url.searchParams.get("start_date");
  const endDate = url.searchParams.get("end_date");

  if (date && (startDate || endDate)) {
    throw new ApiError(400, "BAD_REQUEST", "Use date or start_date/end_date, not both.");
  }

  const params = new URLSearchParams();
  if (date) params.set("date", validateDate(date, "date"));
  if (startDate) params.set("start_date", validateDate(startDate, "start_date"));
  if (endDate) params.set("end_date", validateDate(endDate, "end_date"));
  if (startDate && endDate && startDate > endDate) {
    throw new ApiError(400, "BAD_REQUEST", "start_date must not be later than end_date.");
  }
  if (startDate && !endDate) {
    throw new ApiError(400, "BAD_REQUEST", "end_date is required when start_date is provided.");
  }

  const payload = await fetchJson(`${NASA_APOD_URL}${params.size ? `?${params}` : ""}`, "NASA APOD");
  const records = Array.isArray(payload) ? payload : [payload];
  const items = records.map(normalizeApodRecord);
  return { items, count: items.length, source: "NASA Astronomy Picture of the Day", attribution: "NASA" };
}

async function searchNasaMedia(url) {
  const query = cleanSearch(url.searchParams.get("q"), "q", 120);
  if (!query) throw new ApiError(400, "BAD_REQUEST", "q is required.");
  const limit = parseLimit(url.searchParams.get("limit"));
  const page = parseOffset(url.searchParams.get("page"));
  const mediaType = url.searchParams.get("media_type");
  if (mediaType && !["image", "video", "audio"].includes(mediaType)) {
    throw new ApiError(400, "BAD_REQUEST", "media_type must be image, video, or audio.");
  }
  const params = new URLSearchParams({ q: query, page: String(page), page_size: String(limit) });
  if (mediaType) params.set("media_type", mediaType);
  const payload = await fetchJson(`${NASA_IMAGES_URL}/search?${params}`, "NASA Image and Video Library");
  const collection = payload.collection || {};
  return {
    items: collection.items || [],
    metadata: collection.metadata || {},
    links: collection.links || [],
    source: "NASA Image and Video Library",
    attribution: "NASA"
  };
}

async function getNasaMediaResource(id, resource) {
  const safeId = cleanSearch(id, "id", 180);
  const endpoint = resource === "assets" ? "asset" : "metadata";
  const payload = await fetchJson(`${NASA_IMAGES_URL}/${endpoint}/${encodeURIComponent(safeId)}`, "NASA Image and Video Library");
  return { ...payload, source: "NASA Image and Video Library", attribution: "NASA" };
}

function escapeAdqlString(value) {
  return value.replace(/'/g, "''");
}

async function queryExoplanets(url) {
  const search = cleanSearch(url.searchParams.get("search"), "search", 80);
  const limit = parseLimit(url.searchParams.get("limit"), 25);
  const offset = parseOffset(url.searchParams.get("offset"));
  const columns = "pl_name,hostname,discoverymethod,disc_year,pl_orbper,pl_rade,pl_bmasse,sy_dist,ra,dec";
  let query = `select ${columns} from pscomppars`;
  if (search) {
    const safe = escapeAdqlString(search);
    query += ` where lower(pl_name) like lower('%${safe}%') or lower(hostname) like lower('%${safe}%')`;
  }
  query += ` order by disc_year desc nulls last offset ${offset} limit ${limit}`;
  const params = new URLSearchParams({ query, format: "json" });
  const payload = await fetchJson(`${EXOPLANET_TAP_URL}?${params}`, "NASA Exoplanet Archive");
  return {
    items: Array.isArray(payload) ? payload : [],
    count: Array.isArray(payload) ? payload.length : 0,
    limit,
    offset,
    source: "NASA Exoplanet Archive",
    attribution: "NASA Exoplanet Archive / Caltech-IPAC"
  };
}

async function getExoplanet(name) {
  const safeName = cleanSearch(name, "name", 120);
  const escaped = escapeAdqlString(safeName);
  const query = `select pl_name,hostname,discoverymethod,disc_year,pl_orbper,pl_rade,pl_radj,pl_bmasse,pl_bmassj,pl_eqt,pl_insol,sy_dist,sy_snum,sy_pnum,ra,dec from pscomppars where lower(pl_name)=lower('${escaped}')`;
  const params = new URLSearchParams({ query, format: "json" });
  const payload = await fetchJson(`${EXOPLANET_TAP_URL}?${params}`, "NASA Exoplanet Archive");
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new ApiError(404, "NOT_FOUND", "No matching exoplanet was found.");
  }
  return { item: payload[0], source: "NASA Exoplanet Archive", attribution: "NASA Exoplanet Archive / Caltech-IPAC" };
}

async function getLaunches(kind, url) {
  const limit = parseLimit(url.searchParams.get("limit"), 10);
  const offset = parseOffset(url.searchParams.get("offset"));
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const search = cleanSearch(url.searchParams.get("search"), "search", 100);
  if (search) params.set("search", search);
  const endpoint = kind === "upcoming" ? "upcoming" : "previous";
  const payload = await fetchJson(`${LAUNCH_LIBRARY_URL}/launch/${endpoint}/?${params}`, "Launch Library 2");
  return {
    ...payload,
    source: "Launch Library 2 by The Space Devs",
    attribution: "The Space Devs (Launch Library 2)"
  };
}

async function getNewsCollection(kind, url) {
  const limit = parseLimit(url.searchParams.get("limit"), 10);
  const offset = parseOffset(url.searchParams.get("offset"));
  const search = cleanSearch(url.searchParams.get("search"), "search", 100);
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (search) params.set("search", search);
  const payload = await fetchJson(`${SPACEFLIGHT_NEWS_URL}/${kind}/?${params}`, "Spaceflight News API");
  return {
    ...payload,
    source: "Spaceflight News API by The Space Devs",
    attribution: "The Space Devs / Spaceflight News API"
  };
}

async function getNewsDetail(kind, id) {
  if (!/^\d+$/.test(id)) throw new ApiError(400, "BAD_REQUEST", "The article ID must be numeric.");
  const payload = await fetchJson(`${SPACEFLIGHT_NEWS_URL}/${kind}/${id}/`, "Spaceflight News API");
  return { item: payload, source: "Spaceflight News API by The Space Devs", attribution: "The Space Devs / Spaceflight News API" };
}

async function route(req, res) {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.end();
  }
  if (req.method !== "GET") {
    return send(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "Only GET requests are supported." } });
  }

  const url = new URL(req.url || "/", `https://${req.headers.host || "localhost"}`);
  const path = normalizePath(url.pathname);

  try {
    if (path === "/" || path === "/index") {
      return ok(res, {
        name: "Trove SpaceScope API",
        version: API_VERSION,
        description: "Spaceflight and astronomy data aggregation API.",
        documentation: "/api",
        health: "/api/health",
        endpoints: [
          "/api/apod", "/api/media/search", "/api/media/:id/assets", "/api/media/:id/metadata",
          "/api/exoplanets", "/api/exoplanets/:name", "/api/launches/upcoming",
          "/api/launches/previous", "/api/news", "/api/news/:id", "/api/blogs",
          "/api/blogs/:id", "/api/reports", "/api/reports/:id"
        ]
      }, 300);
    }

    if (path === "/health") {
      return ok(res, {
        status: "ok",
        service: "Trove SpaceScope API",
        version: API_VERSION,
        sources: {
          nasa_apod: "not_checked",
          nasa_images: "not_checked",
          exoplanet_archive: "not_checked",
          launch_library: "not_checked",
          spaceflight_news: "not_checked"
        },
        note: "This lightweight health endpoint checks the API process only; upstream providers are not actively probed."
      }, 30);
    }

    if (path === "/apod") return ok(res, await getApod(url), 21600);
    if (path === "/media/search") return ok(res, await searchNasaMedia(url), 1800);

    const mediaMatch = path.match(/^\/media\/([^/]+)\/(assets|metadata)$/);
    if (mediaMatch) return ok(res, await getNasaMediaResource(decodeURIComponent(mediaMatch[1]), mediaMatch[2]), 86400);

    if (path === "/exoplanets") return ok(res, await queryExoplanets(url), 3600);
    const planetMatch = path.match(/^\/exoplanets\/(.+)$/);
    if (planetMatch) return ok(res, await getExoplanet(decodeURIComponent(planetMatch[1])), 3600);

    const launchMatch = path.match(/^\/launches\/(upcoming|previous)$/);
    if (launchMatch) return ok(res, await getLaunches(launchMatch[1], url), 1800);

    const newsMatch = path.match(/^\/(news|blogs|reports)(?:\/(\d+))?$/);
    if (newsMatch) {
      const kind = newsMatch[1] === "news" ? "articles" : newsMatch[1];
      if (newsMatch[2]) return ok(res, await getNewsDetail(kind, newsMatch[2]), 1800);
      return ok(res, await getNewsCollection(kind, url), 900);
    }

    return send(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "The requested API route does not exist." } });
  } catch (error) {
    return fail(res, error);
  }
}

module.exports = route;