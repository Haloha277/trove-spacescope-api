"use strict";

const VERSION = "1.0.0";
const APOD = "https://science.nasa.gov/wp-json/wp/v2/apod-basic";
const IMAGES = "https://images-api.nasa.gov";
const TAP = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync";
const SNAPI = "https://api.spaceflightnewsapi.net/v4";
const LL2 = "https://ll.thespacedevs.com/2.3.0";
const MAX_LIMIT = 50;
const TIMEOUT = 8000;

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
  res.setHeader("Cache-Control", cacheSeconds
    ? `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${Math.max(cacheSeconds, 60)}`
    : "no-store");
  res.end(JSON.stringify(body));
}
const success = (res, data, ttl) => send(res, 200, { ok: true, data }, ttl);

function fail(res, error) {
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
  if (!s || s.length > max) throw new ApiError(400, "BAD_REQUEST", `${field} must contain 1-${max} characters.`);
  return s;
}
function dateOf(value, field) {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(value || "")) throw new ApiError(400, "BAD_REQUEST", `${field} must use YYYY-MM-DD.`);
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new ApiError(400, "BAD_REQUEST", `${field} is not a valid date.`);
  return value;
}
async function fetchJson(url, provider) {
  let response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": "Trove-SpaceScope/1.0 (+https://github.com/Haloha277/trove-spacescope-api)" },
      signal: AbortSignal.timeout(TIMEOUT)
    });
  } catch (e) {
    if (e && e.name === "TimeoutError") throw new ApiError(504, "UPSTREAM_TIMEOUT", `${provider} timed out.`);
    throw new ApiError(502, "UPSTREAM_UNAVAILABLE", `${provider} is temporarily unavailable.`);
  }
  if (response.status === 404) throw new ApiError(404, "NOT_FOUND", "The requested resource was not found.");
  if (response.status === 429) throw new ApiError(429, "UPSTREAM_RATE_LIMITED", `${provider} rate limit reached. Retry later.`);
  if (!response.ok) throw new ApiError(502, "UPSTREAM_ERROR", `${provider} returned an unsuccessful response.`);
  try { return await response.json(); }
  catch { throw new ApiError(502, "INVALID_UPSTREAM_RESPONSE", `${provider} returned invalid JSON.`); }
}
function pathOf(pathname) {
  let p = pathname || "/";
  if (p.startsWith("/api/")) p = p.slice(4);
  else if (p === "/api") p = "/";
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  return p;
}
function pick(o, keys) {
  for (const k of keys) if (o && o[k] != null && o[k] !== "") return o[k];
  return null;
}
function normalizeApod(o) {
  return {
    date: pick(o, ["date", "apod_date", "published", "post_date"]),
    title: pick(o, ["title", "post_title", "name"]),
    explanation: pick(o, ["explanation", "description", "content", "excerpt"]),
    url: pick(o, ["url", "image_url", "media_url", "guid"]),
    hdurl: pick(o, ["hdurl", "hd_url"]),
    media_type: pick(o, ["media_type", "type"]) || "image",
    copyright: pick(o, ["copyright", "credit", "author"]),
    source_record: o
  };
}
async function apod(url) {
  const date = url.searchParams.get("date");
  const start = url.searchParams.get("start_date");
  const end = url.searchParams.get("end_date");
  if (date && (start || end)) throw new ApiError(400, "BAD_REQUEST", "Use date or start_date/end_date, not both.");
  const q = new URLSearchParams();
  if (date) q.set("date", dateOf(date, "date"));
  if (start) q.set("start_date", dateOf(start, "start_date"));
  if (end) q.set("end_date", dateOf(end, "end_date"));
  if (start && !end) throw new ApiError(400, "BAD_REQUEST", "end_date is required with start_date.");
  if (start && end && start > end) throw new ApiError(400, "BAD_REQUEST", "start_date must not be later than end_date.");
  const raw = await fetchJson(APOD + (q.size ? "?" + q : ""), "NASA APOD");
  const records = Array.isArray(raw) ? raw : [raw];
  const items = records.map(normalizeApod);
  return { items, count: items.length, source: "NASA Astronomy Picture of the Day", attribution: "NASA" };
}
async function mediaSearch(url) {
  const q = clean(url.searchParams.get("q"), "q", 120);
  if (!q) throw new ApiError(400, "BAD_REQUEST", "q is required.");
  const limit = limitOf(url.searchParams.get("limit"));
  const page = offsetOf(url.searchParams.get("page"));
  const type = url.searchParams.get("media_type");
  if (type && !["image", "video", "audio"].includes(type)) throw new ApiError(400, "BAD_REQUEST", "media_type must be image, video, or audio.");
  const params = new URLSearchParams({ q, page: String(page), page_size: String(limit) });
  if (type) params.set("media_type", type);
  const raw = await fetchJson(`${IMAGES}/search?${params}`, "NASA Image and Video Library");
  const c = raw.collection || {};
  return { items: c.items || [], metadata: c.metadata || {}, links: c.links || [], source: "NASA Image and Video Library", attribution: "NASA" };
}
async function mediaResource(id, kind) {
  const safe = clean(id, "id", 180);
  const endpoint = kind === "assets" ? "asset" : "metadata";
  const raw = await fetchJson(`${IMAGES}/${endpoint}/${encodeURIComponent(safe)}`, "NASA Image and Video Library");
  return { ...raw, source: "NASA Image and Video Library", attribution: "NASA" };
}
function escapeSql(s) { return s.replace(/'/g, "''"); }
async function exoplanets(url) {
  const search = clean(url.searchParams.get("search"), "search", 80);
  const limit = limitOf(url.searchParams.get("limit"), 25);
  const offset = offsetOf(url.searchParams.get("offset"));
  let query = "select pl_name,hostname,discoverymethod,disc_year,pl_orbper,pl_rade,pl_bmasse,sy_dist,ra,dec from pscomppars";
  if (search) {
    const term = escapeSql(search);
    query += ` where lower(pl_name) like lower('%${term}%') or lower(hostname) like lower('%${term}%')`;
  }
  query += ` order by disc_year desc nulls last offset ${offset} limit ${limit}`;
  const params = new URLSearchParams({ query, format: "json" });
  const raw = await fetchJson(`${TAP}?${params}`, "NASA Exoplanet Archive");
  return { items: Array.isArray(raw) ? raw : [], count: Array.isArray(raw) ? raw.length : 0, limit, offset, source: "NASA Exoplanet Archive", attribution: "NASA Exoplanet Archive / Caltech-IPAC" };
}
async function exoplanet(name) {
  const term = escapeSql(clean(name, "name", 120));
  const query = `select pl_name,hostname,discoverymethod,disc_year,pl_orbper,pl_rade,pl_radj,pl_bmasse,pl_bmassj,pl_eqt,pl_insol,sy_dist,sy_snum,sy_pnum,ra,dec from pscomppars where lower(pl_name)=lower('${term}')`;
  const params = new URLSearchParams({ query, format: "json" });
  const raw = await fetchJson(`${TAP}?${params}`, "NASA Exoplanet Archive");
  if (!Array.isArray(raw) || !raw.length) throw new ApiError(404, "NOT_FOUND", "No matching exoplanet was found.");
  return { item: raw[0], source: "NASA Exoplanet Archive", attribution: "NASA Exoplanet Archive / Caltech-IPAC" };
}
async function launches(kind, url) {
  const limit = limitOf(url.searchParams.get("limit"), 10);
  const offset = offsetOf(url.searchParams.get("offset"));
  const q = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const search = clean(url.searchParams.get("search"), "search", 100);
  if (search) q.set("search", search);
  const raw = await fetchJson(`${LL2}/launch/${kind}/?${q}`, "Launch Library 2");
  return { ...raw, source: "Launch Library 2 by The Space Devs", attribution: "The Space Devs (Launch Library 2)" };
}
async function newsCollection(kind, url) {
  const limit = limitOf(url.searchParams.get("limit"), 10);
  const offset = offsetOf(url.searchParams.get("offset"));
  const q = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  const search = clean(url.searchParams.get("search"), "search", 100);
  if (search) q.set("search", search);
  const raw = await fetchJson(`${SNAPI}/${kind}/?${q}`, "Spaceflight News API");
  return { ...raw, source: "Spaceflight News API by The Space Devs", attribution: "The Space Devs / Spaceflight News API" };
}
async function newsDetail(kind, id) {
  if (!/^\\d+$/.test(id)) throw new ApiError(400, "BAD_REQUEST", "The item ID must be numeric.");
  const raw = await fetchJson(`${SNAPI}/${kind}/${id}/`, "Spaceflight News API");
  return { item: raw, source: "Spaceflight News API by The Space Devs", attribution: "The Space Devs / Spaceflight News API" };
}
async function route(req, res) {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.end();
  }
  if (req.method !== "GET") return send(res, 405, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "Only GET requests are supported." } });
  const url = new URL(req.url || "/", `https://${req.headers.host || "localhost"}`);
  const path = pathOf(url.pathname);
  try {
    if (path === "/" || path === "/index") return success(res, {
      name: "Trove SpaceScope API", version: VERSION, description: "Spaceflight and astronomy data aggregation API.",
      documentation: "/api", health: "/api/health",
      endpoints: ["/api/apod", "/api/media/search", "/api/media/:id/assets", "/api/media/:id/metadata", "/api/exoplanets", "/api/exoplanets/:name", "/api/launches/upcoming", "/api/launches/previous", "/api/news", "/api/news/:id", "/api/blogs", "/api/blogs/:id", "/api/reports", "/api/reports/:id"]
    }, 300);
    if (path === "/health") return success(res, {
      status: "ok", service: "Trove SpaceScope API", version: VERSION,
      sources: { nasa_apod: "not_checked", nasa_images: "not_checked", exoplanet_archive: "not_checked", launch_library: "not_checked", spaceflight_news: "not_checked" },
      note: "This lightweight health endpoint checks the API process only; upstream providers are not actively probed."
    }, 30);
    if (path === "/apod") return success(res, await apod(url), 21600);
    if (path === "/media/search") return success(res, await mediaSearch(url), 1800);
    const mm = path.match(/^\\/media\\/([^/]+)\\/(assets|metadata)$/);
    if (mm) return success(res, await mediaResource(decodeURIComponent(mm[1]), mm[2]), 86400);
    if (path === "/exoplanets") return success(res, await exoplanets(url), 3600);
    const pm = path.match(/^\\/exoplanets\\/(.+)$/);
    if (pm) return success(res, await exoplanet(decodeURIComponent(pm[1])), 3600);
    const lm = path.match(/^\\/launches\\/(upcoming|previous)$/);
    if (lm) return success(res, await launches(lm[1], url), 1800);
    const nm = path.match(/^\\/(news|blogs|reports)(?:\\/(\\d+))?$/);
    if (nm) {
      const kind = nm[1] === "news" ? "articles" : nm[1];
      if (nm[2]) return success(res, await newsDetail(kind, nm[2]), 1800);
      return success(res, await newsCollection(kind, url), 900);
    }
    return send(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "The requested API route does not exist." } });
  } catch (error) { return fail(res, error); }
}
module.exports = route;