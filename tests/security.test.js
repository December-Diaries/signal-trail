import { beforeEach, describe, expect, it } from "vitest";
import {
  ORIGIN,
  api,
  env,
  guestClient,
  json,
  resetState,
} from "./helpers.js";

beforeEach(resetState);

const SECURITY_HEADERS = [
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "strict-transport-security",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
];

describe("meta endpoints", () => {
  it("reports health and database reachability", async () => {
    const res = await api("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    for (const header of SECURITY_HEADERS) {
      expect(res.headers.get(header), header).toBeTruthy();
    }
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();

    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.service).toBe("signal-trail");
    expect(data.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(data.time).toISOString()).toBe(data.time);
  });

  it("exposes public config and attribution without secrets", async () => {
    const { res, data } = await json("/api/config");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(data).toEqual({
      ok: true,
      githubAuthEnabled: false,
      devLoginEnabled: true,
      epoch: "2026-01-01",
      attribution: {
        dataset: "FlyWire FAFB v783",
        license: "CC BY 4.0",
        url: "https://zenodo.org/records/10676866",
        paper: "https://www.nature.com/articles/s41586-024-07558-y",
      },
    });
    const text = JSON.stringify(data);
    expect(text).not.toMatch(/GITHUB_CLIENT|SECRET|ALLOW_DEV_LOGIN|PUBLIC_ORIGIN/);

    const original = {
      GITHUB_CLIENT_ID: env.GITHUB_CLIENT_ID,
      GITHUB_CLIENT_SECRET: env.GITHUB_CLIENT_SECRET,
      PUBLIC_ORIGIN: env.PUBLIC_ORIGIN,
    };
    try {
      env.GITHUB_CLIENT_ID = "client-id";
      env.GITHUB_CLIENT_SECRET = "client-secret";
      env.PUBLIC_ORIGIN = "https://signal-trail.example";
      const configured = await json("/api/config");
      expect(configured.data.githubAuthEnabled).toBe(true);

      env.PUBLIC_ORIGIN = "";
      const missingOrigin = await json("/api/config");
      expect(missingOrigin.data.githubAuthEnabled).toBe(false);
    } finally {
      Object.assign(env, original);
    }
  });
});

describe("routing and origin checks", () => {
  it("answers unknown API routes and wrong methods with JSON 404s", async () => {
    const unknown = await api("/api/does-not-exist");
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("content-type")).toMatch(/application\/json/);
    expect(unknown.headers.get("cache-control")).toBe("no-store");
    expect(await unknown.json()).toEqual({
      ok: false,
      error: { code: "not_found", message: "That API route does not exist." },
    });

    const wrongMethod = await api("/api/today", { method: "POST" });
    expect(wrongMethod.status).toBe(404);
    expect(wrongMethod.headers.get("content-type")).toMatch(/application\/json/);
    expect((await wrongMethod.json()).error.code).toBe("not_found");

    const getSubmit = await api("/api/today/submit");
    expect(getSubmit.status).toBe(404);
    expect((await getSubmit.json()).error.code).toBe("not_found");
  });

  it("rejects cross-origin state-changing requests", async () => {
    const guest = await guestClient();

    for (const path of ["/api/today/submit", "/api/auth/logout", "/api/auth/dev"]) {
      const res = await api(path, {
        method: "POST",
        cookie: guest.cookie,
        headers: { Origin: "https://evil.example" },
        body: { path: ["a", "b"] },
      });
      expect(res.status, path).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("access-control-allow-origin")).toBeNull();
      expect(await res.json()).toMatchObject({
        ok: false,
        error: { code: "bad_origin" },
      });
    }

    // "null" origins (sandboxed iframes, file://) are not trusted either.
    const opaque = await api("/api/auth/logout", {
      method: "POST",
      cookie: guest.cookie,
      headers: { Origin: "null" },
    });
    expect(opaque.status).toBe(403);

    // Unrelated look-alike origins are rejected too.
    for (const origin of [
      "https://signal-trail.test.evil.example",
      "http://signal-trail.test",
      "https://localhost:8787",
    ]) {
      const res = await api("/api/auth/logout", {
        method: "POST",
        cookie: guest.cookie,
        headers: { Origin: origin },
      });
      expect(res.status, origin).toBe(403);
    }

    // No session was destroyed by the blocked requests.
    const still = await json("/api/today", { cookie: guest.cookie });
    expect(still.data.player.id).toBe(guest.player.id);
  });

  it("accepts same-origin and configured public-origin requests", async () => {
    const guest = await guestClient();

    // Same origin as the request URL (ORIGIN).
    const same = await api("/api/auth/logout", {
      method: "POST",
      cookie: guest.cookie,
      headers: { Origin: ORIGIN },
    });
    expect(same.status).toBe(200);

    // PUBLIC_ORIGIN from bindings (http://localhost:8787 in tests).
    const guestTwo = await guestClient();
    const configured = await api("/api/auth/logout", {
      method: "POST",
      cookie: guestTwo.cookie,
      headers: { Origin: "http://localhost:8787" },
    });
    expect(configured.status).toBe(200);

    // Safe GET requests are not blocked by the origin check.
    const crossRead = await api("/api/config", {
      headers: { Origin: "https://evil.example" },
    });
    expect(crossRead.status).toBe(200);
    expect(crossRead.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("frontend security headers", () => {
  it("serves the app shell with a strict self-only CSP", async () => {
    const res = await api("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/html/);
    const csp = res.headers.get("content-security-policy");
    expect(csp).toBeTruthy();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("unsafe-eval");
    // Opt out of edge HTML rewriting (e.g. zone-level beacon injection).
    expect(res.headers.get("cache-control")).toContain("no-transform");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");

    const html = await res.text();
    expect(html).toContain("<title>Signal Trail");
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
  });
});

describe("D1 fixed-window rate limits", () => {
  it("cuts off submits after 20 attempts per IP and sets Retry-After", async () => {
    const guest = await guestClient();
    // Shaped like a real submission so it reaches the rate limiter, then fails
    // board validation (the second ID is not on the circuit).
    const invalid = { path: [guest.puzzle.startId, "1"] };

    for (let i = 1; i <= 20; i += 1) {
      const res = await api("/api/today/submit", {
        method: "POST",
        cookie: guest.cookie,
        body: invalid,
      });
      expect(res.status, `attempt ${i}`).toBe(400);
      expect((await res.json()).error.code).toBe("wrong_target");
    }

    const limited = await api("/api/today/submit", {
      method: "POST",
      cookie: guest.cookie,
      body: invalid,
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-store");
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(600);
    expect(await limited.json()).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });

    // The bucket is an opaque hash, not the IP address.
    const buckets = await env.DB.prepare(
      "SELECT bucket, count FROM rate_limits WHERE bucket LIKE 'submit:%'",
    ).all();
    expect(buckets.results).toHaveLength(1);
    expect(buckets.results[0].count).toBe(20);
    expect(buckets.results[0].bucket).toMatch(/^submit:[0-9a-f]{64}$/);
    expect(buckets.results[0].bucket).not.toContain("unknown");

    // Another IP still has its own allowance.
    const otherIp = await api("/api/today/submit", {
      method: "POST",
      cookie: guest.cookie,
      headers: { "CF-Connecting-IP": "203.0.113.9" },
      body: invalid,
    });
    expect(otherIp.status).toBe(400);

    // Moving the fixed window back lets the first IP through again.
    await env.DB.prepare("UPDATE rate_limits SET window_start = window_start - 600").run();
    const nextWindow = await api("/api/today/submit", {
      method: "POST",
      cookie: guest.cookie,
      body: invalid,
    });
    expect(nextWindow.status).toBe(400);
  });

  it("caps new anonymous sessions per IP without locking existing ones out", async () => {
    let firstCookie = null;
    for (let i = 1; i <= 40; i += 1) {
      const res = await api("/api/today");
      expect(res.status, `session ${i}`).toBe(200);
      if (i === 1) firstCookie = (res.headers.get("set-cookie") || "").split(";")[0];
    }

    const limited = await api("/api/today");
    expect(limited.status).toBe(429);
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(3600);
    expect(await limited.json()).toMatchObject({
      ok: false,
      error: { code: "rate_limited" },
    });

    // No extra player or session was created by the blocked request.
    const players = await env.DB.prepare("SELECT COUNT(*) AS n FROM players").first();
    const sessions = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first();
    expect(players.n).toBe(40);
    expect(sessions.n).toBe(40);

    // Existing sessions keep working while the IP is limited.
    const existing = await json("/api/today", { cookie: firstCookie });
    expect(existing.res.status).toBe(200);
    expect(existing.data.player.id).toMatch(/^pl_/);

    // Rate limit counters do not store raw IP addresses.
    const rows = await env.DB.prepare(
      "SELECT bucket FROM rate_limits WHERE bucket LIKE 'session:%'",
    ).all();
    expect(rows.results).toHaveLength(1);
    expect(rows.results[0].bucket).toMatch(/^session:[0-9a-f]{64}$/);
  });
});
