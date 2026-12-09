const test = require("node:test");
const assert = require("node:assert/strict");
const handler = require("../src/handler");

function invoke({ method = "GET", url = "/" } = {}) {
  return new Promise((resolve, reject) => {
    const headers = {};
    const req = { method, url, headers: { host: "localhost" } };
    const res = {
      statusCode: 200,
      setHeader(key, value) { headers[key.toLowerCase()] = value; },
      end(body = "") {
        try { resolve({ status: this.statusCode, headers, body: body ? JSON.parse(body) : null }); }
        catch (error) { reject(error); }
      }
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

test("root exposes API metadata", async () => {
  const result = await invoke();
  assert.equal(result.status, 200);
  assert.equal(result.body.data.name, "Trove SpaceScope API");
});
test("health marks upstream services not_checked", async () => {
  const result = await invoke({ url: "/api/health" });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.sources.nasa_apod, "not_checked");
});
test("unknown route returns structured 404", async () => {
  const result = await invoke({ url: "/api/no-such-route" });
  assert.equal(result.status, 404);
  assert.equal(result.body.error.code, "NOT_FOUND");
});
test("non-GET method returns 405", async () => {
  const result = await invoke({ method: "POST", url: "/api/health" });
  assert.equal(result.status, 405);
});
test("invalid APOD date is rejected before upstream fetch", async () => {
  const result = await invoke({ url: "/api/apod?date=2026-02-31" });
  assert.equal(result.status, 400);
});
test("APOD date and range cannot be combined", async () => {
  const result = await invoke({ url: "/api/apod?date=2026-01-01&start_date=2026-01-01&end_date=2026-01-02" });
  assert.equal(result.status, 400);
});
test("NASA media search requires q", async () => {
  const result = await invoke({ url: "/api/media/search" });
  assert.equal(result.status, 400);
});
test("invalid NASA media type is rejected", async () => {
  const result = await invoke({ url: "/api/media/search?q=Jupiter&media_type=pdf" });
  assert.equal(result.status, 400);
});
test("invalid exoplanet limit is rejected", async () => {
  const result = await invoke({ url: "/api/exoplanets?limit=-2" });
  assert.equal(result.status, 400);
});
test("invalid launch limit is rejected", async () => {
  const result = await invoke({ url: "/api/launches/upcoming?limit=abc" });
  assert.equal(result.status, 400);
});
test("news detail id must be numeric", async () => {
  const result = await invoke({ url: "/api/news/not-a-number" });
  assert.equal(result.status, 400);
});
test("CORS preflight is supported", async () => {
  const result = await invoke({ method: "OPTIONS", url: "/api/health" });
  assert.equal(result.status, 204);
  assert.equal(result.headers["access-control-allow-origin"], "*");
});
