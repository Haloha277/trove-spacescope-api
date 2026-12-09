"use strict";

const VERSION = "1.0.0";
const PROVIDERS = {
  apod: "https://science.nasa.gov/wp-json/wp/v2/apod-basic",
  images: "https://images-api.nasa.gov",
  tap: "https://exoplanetarchive.ipac.caltech.edu/TAP/sync",
  news: "https://api.spaceflightnewsapi.net/v4",
  launches: "https://ll.thespacedevs.com/2.3.0"
};
const MAX_LIMIT = 50;
const TIMEOUT_MS = 8000;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function send(res, status, body, ttl = 0) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", ttl
    ? "public, s-maxage=" + ttl + ", stale-while-revalidate=" + Math.max(ttl, 60)
    : "no-store");
  res.end(JSON.stringify(body));
}
function success(res, data, ttl) {
  send(res, 200, { ok: true, data }, ttl);
}
function failure(res, error) {
  const status = error instanceof ApiError ? error.status : 502;
  const code = error instanceof ApiError ? error.code : "UPSTREAM_ERROR";
  const message = error instanceof ApiError ? error.message : "An upstream provider could not complete the request.";
  send(res, status, { ok: false, error: { code, message } });
}
function limitOf(value, fallback = 20) {
  if (value == null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new ApiError(400, "BAD_REQUEST", "limit must be a positive integer.");
  return Math.min(n, MAX_LIMIT);
}
function offsetOf(value) {
  if (value == null || value === "") return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new ApiError(400, "BAD_REQUEST", "offset must be a non-negative integer.");
  return Math.min(n, 10000);
}
function clean(value, field = "search", max = 120) {
  if (value == null || value === "") return "";
  const s = String(value).trim();
  if (!s || s.length > max) throw new ApiError(400, "BAD_REQUEST", field + " must contain 1-" + max + " characters.");
  return s;
}
function dateOf(value, field) {
  if (!value || value.length !== 10 || value[4] !== "-" || value[7] !== "-") {
    throw new ApiError(400, "BAD_REQUEST", field + " must use YYYY-MM-DD.");
  }
  const d = new Date(value + "T00:00:00Z");
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new ApiError(400, "BAD_REQUEST", field + " is not a valid calendar date.");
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
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (error) {
    if (error && error.name === "TimeoutError") {
      throw new ApiError(504, "UPSTREAM_TIMEOUT", provider + " timed out.");
    }
    throw new ApiError(502, "UPSTREAM_UNAVAILABLE", provider + " is temporarily unavailable.");
  }
  if (response.status === 404) throw new ApiError(404, "NOT_FOUND", "The requested resource was not found.");
  if (response.status === 429) throw new ApiError(429, "UPSTREAM_RATE_LIMITED", provider + " rate limit reached. Retry later.");
  if (!response.ok) throw new ApiError(502, "UPSTREAM_ERROR", provider + " returned an unsuccessful response.");
  try {
    return await response.json();
  } catch {
    throw new ApiError(502, "INVALID_UPSTREAM_RESPONSE", provider + " returned invalid JSON.");
  }
}
function routePath(pathname) {
  let path = pathname || "/";
  if (path.startsWith("/api/")) path = path.slice(4);
  else if (path === "/api") path = "/";
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path;
}
function pick(object, keys) {
  for (const key of keys) {
    if (object && object[key] !== undefined && object[key] !== null && object[key] !== "") return object[key];
  }
  return null;
}
function stripHtml(value) {
  if (typeof value !== "string") return value;
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#8211;/g, "–")
    .replace(/&#039;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\\s+/g, " ")
    .trim();
}
function secureLinks(value) {
  if (!Array.isArray(value)) return [];
  return value.map(link => ({
    ...link,
    href: typeof link.href === "string" ? link.href.replace(/^http:/i, "https:") : link.href
  }));
}
function normalizeApod(record) {
  return {
    date: pick(record, ["date"]),
    title: pick(record, ["title"]),
    explanation: stripHtml(pick(record, ["explanation"])),
    media_type: pick(record, ["media_type"]) || "image",
    image_url: pick(record, ["hdurl"]),
    article_url: pick(record, ["permalink", "url"]),
    url: pick(record, ["url"]),
    hdurl: pick(record, ["hdurl"]),
    alt: pick(record, ["alt"]),
    credit: stripHtml(pick(record, ["credit"])),
    copyright: stripHtml(pick(record, ["copyright"])),
    basic_html_url: pick(record, ["basic_html_url"])
  };
}
async function getApod(url) {
  const date = url.searchParams.get("date");
  const start = url.searchParams.get("start_date");
  const end = url.searchParams.get("end_date");
  if (date && (start || end)) throw new ApiError(400, "BAD_REQUEST", "Use date or start_date/end_date, not both.");
  const page = Math.max(1, offsetOf(url.searchParams.get("page")) || 1);
  const requestedLimit = limitOf(url.searchParams.get("limit"), start ? 25 : 1);
  const perPage = Math.min(requestedLimit, 25);
  let raw;
  if (date) {
    const validDate = dateOf(date, "date");
    const legacyCode = validDate.slice(2, 4) + validDate.slice(5, 7) + validDate.slice(8, 10);
    raw = await fetchJson(PROVIDERS.apod + "/" + legacyCode, "NASA APOD");
  } else {
    const params = new URLSearchParams({ page: String(page), per_page: String(perPage) });
    if (start) params.set("date_from", dateOf(start, "start_date").slice(2).replaceAll("-", ""));
    if (end) params.set("date_to", dateOf(end, "end_date").slice(2).replaceAll("-", ""));
    if (start && !end) throw new ApiError(400, "BAD_REQUEST", "end_date is required with start_date.");
    if (end && !start) throw new ApiError(400, "BAD_REQUEST", "start_date is required with end_date.");
    if (start && end && start > end) throw new ApiError(400, "BAD_REQUEST", "start_date must not be later than end_date.");
    raw = await fetchJson(PROVIDERS.apod + "?" + params, "NASA APOD");
  }
  const records = Array.isArray(raw) ? raw : [raw];
  const items = records.map(normalizeApod);
  return { items, count: items.length, page, per_page: perPage, source: "NASA Astronomy Picture of the Day", attribution: "NASA" };
}
async function searchMedia(url) {
  const q = clean(url.searchParams.get("q"), "q", 120);
  if (!q) throw new ApiError(400, "BAD_REQUEST", "q is required.");
  const limit = limitOf(url.searchParams.get("limit"));
  const pageValue = url.searchParams.get("page");
  const page = pageValue == null || pageValue === "" ? 1 : Number(pageValue);
  if (!Number.isInteger(page) || page < 1 || page > 100) {
    throw new ApiError(400, "BAD_REQUEST", "page must be an integer between 1 and 100.");
  }
  const mediaType = url.searchParams.get("media_type");
  if (mediaType && !["image", "video", "audio"].includes(mediaType)) {
    throw new ApiError(400, "BAD_REQUEST", "media_type must be image, video, or audio.");
  }
  const params = new URLSearchParams({ q, page: String(page), page_size: String(limit) });
  if (mediaType) params.set("media_type", mediaType);
  const raw = await fetchJson(PROVIDERS.images + "/search?" + params, "NASA Image and Video Library");
  const collection = raw.collection || {};
  const items = (collection.items || []).map(item => ({ ...item, links: secureLinks(item.links) }));
  return {
    items,
    metadata: collection.metadata || {},
    links: secureLinks(collection.links),
    page,
    source: "NASA Image and Video Library",
    attribution: "NASA"
  };
}
async function getMediaResource(id, kind) {
  const safeId = clean(id, "id", 180);
  const endpoint = kind === "assets" ? "asset" : "metadata";
  const raw = await fetchJson(PROVIDERS.images + "/" + endpoint + "/" + encodeURIComponent(safeId), "NASA Image and Video Library");
  if (raw.collection && Array.isArray(raw.collection.items)) {
    raw.collection.items = raw.collection.items.map(item => ({
      ...item,
      href: typeof item.href === "string" ? item.href.replace(/^http:/i, "https:") : item.href
    }));
  }
  return { ...raw, source: "NASA Image and Video Library", attribution: "NASA" };
}
function escapeAdql(value) {
  return value.replace(/'/g, "''");
}
async function getExoplanets(url) {
  const search = clean(url.searchParams.get("search"), "search", 80);
  const limit = limitOf(url.searchParams.get("limit"), 25);
  const offset = offsetOf(url.searchParams.get("offset"));
  if (offset > 1000) throw new ApiError(400, "BAD_REQUEST", "offset cannot exceed 1000 for the Exoplanet Archive.");
  const top = offset + limit + 1;
  let query = "select top " + top + " pl_name,hostname,discoverymethod,disc_year,pl_orbper,pl_rade,pl_masse,pl_massj,sy_dist,ra,dec from pscomppars";
  if (search) {
    const term = escapeAdql(search);
    query += " where lower(pl_name) like lower('%" + term + "%') or lower(hostname) like lower('%" + term + "%')";
  }
  query += " order by disc_year desc";
  const params = new URLSearchParams({ query, format: "json" });
  const raw = await fetchJson(PROVIDERS.tap + "?" + params, "NASA Exoplanet Archive");
  const rows = Array.isArray(raw) ? raw : [];
  const items = rows.slice(offset, offset + limit);
  return {
    items,
    count: items.length,
    limit,
    offset,
    has_more: rows.length > offset + limit,
    source: "NASA Exoplanet Archive",
    attribution: "NASA Exoplanet Archive / Caltech-IPAC"
  };
}
async function getExoplanet(name) {
  const term = escapeAdql(clean(name, "name", 120));
  const query = "select pl_name,hostname,discoverymethod,disc_year,pl_orbper,pl_rade,pl_radj,pl_masse,pl_massj,pl_eqt,pl_insol,sy_dist,sy_snum,sy_pnum,ra,dec from pscomppars where lower(pl_name)=lower('" + term + "')";
  const params = new URLSearchParams({ query, format: "json" });
  const raw = await fetchJson(PROVIDERS.tap + "?" + params, "NASA Exoplanet Archive");
  if (!Array.isArray(raw) || raw.length === 0) throw new ApiError(404, "NOT_FOUND", "No matching exoplanet was found.");
  return { item: raw[0], source: "NASA Exoplanet Archive", attribution: "NASA Exoplanet Archive / Caltech-IPAC" };
}
async function getLaunches(kind, url) {
  const limit = limitOf(url.searchParams.get("limit"), 10);
  const offset = offsetOf(url.searchParams.get("offset"));
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const search = clean(url.searchParams.get("search"), "search", 100);
  if (search) params.set("search", search);
  const raw = await fetchJson(PROVIDERS.launches + "/launches/" + kind + "/?format=json&" + params, "Launch Library 2");
  return { ...raw, source: "Launch Library 2 by The Space Devs", attribution: "The Space Devs (Launch Library 2)" };
}
async function getNewsCollection(kind, url) {
  const limit = limitOf(url.searchParams.get("limit"), 10);
  const offset = offsetOf(url.searchParams.get("offset"));
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const search = clean(url.searchParams.get("search"), "search", 100);
  if (search) params.set("search", search);
  const raw = await fetchJson(PROVIDERS.news + "/" + kind + "/?" + params, "Spaceflight News API");
  return { ...raw, source: "Spaceflight News API by The Space Devs", attribution: "The Space Devs / Spaceflight News API" };
}
async function getNewsDetail(kind, id) {
  if (!id || !Array.from(id).every(char => char >= "0" && char <= "9")) {
    throw new ApiError(400, "BAD_REQUEST", "The item ID must be numeric.");
  }
  const raw = await fetchJson(PROVIDERS.news + "/" + kind + "/" + id + "/", "Spaceflight News API");
  return { item: raw, source: "Spaceflight News API by The Space Devs", attribution: "The Space Devs / Spaceflight News API" };
}

async function handler(req, res) {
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
  const url = new URL(req.url || "/", "https://" + (req.headers.host || "localhost"));
  const path = routePath(url.pathname);
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  try {
    if (path === "/" || path === "/index") {
      return success(res, {
        name: "Trove SpaceScope API",
        version: VERSION,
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
      return success(res, {
        status: "ok",
        service: "Trove SpaceScope API",
        version: VERSION,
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
    if (path === "/apod") return success(res, await getApod(url), 21600);
    if (path === "/media/search") return success(res, await searchMedia(url), 1800);
    if (parts[0] === "media" && parts.length === 3 && ["assets", "metadata"].includes(parts[2])) {
      return success(res, await getMediaResource(parts[1], parts[2]), 86400);
    }
    if (path === "/exoplanets") return success(res, await getExoplanets(url), 3600);
    if (parts[0] === "exoplanets" && parts.length === 2) {
      return success(res, await getExoplanet(parts[1]), 3600);
    }
    if (parts[0] === "launches" && parts.length === 2 && ["upcoming", "previous"].includes(parts[1])) {
      return success(res, await getLaunches(parts[1], url), 1800);
    }
    if (["news", "blogs", "reports"].includes(parts[0]) && parts.length <= 2) {
      const kind = parts[0] === "news" ? "articles" : parts[0];
      if (parts.length === 2) return success(res, await getNewsDetail(kind, parts[1]), 1800);
      return success(res, await getNewsCollection(kind, url), 900);
    }
    return send(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "The requested API route does not exist." } });
  } catch (error) {
    return failure(res, error);
  }
}

module.exports = handler;
