import { beforeEach, describe, expect, it } from "vitest";
import {
  api,
  bestTrail,
  devClient,
  env,
  guestClient,
  json,
  resetState,
  sessionCookie,
  setCookies,
  submitTrail,
} from "./helpers.js";

beforeEach(resetState);

const PLAYER_KEYS = ["avatarUrl", "githubLogin", "id", "isAnonymous"];

describe("POST /api/auth/dev", () => {
  it("creates and links a new dev identity", async () => {
    const res = await api("/api/auth/dev", { method: "POST", body: { login: "Alice" } });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(Object.keys(data.player).sort()).toEqual(PLAYER_KEYS);
    expect(data.player).toMatchObject({
      isAnonymous: false,
      githubLogin: "alice",
      avatarUrl: null,
    });
    expect(data.player.id).toMatch(/^pl_/);

    const cookie = sessionCookie(res);
    expect(cookie).toBeTruthy();
    const setCookie = setCookies(res).find((value) => value.startsWith("st_session="));
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const row = await env.DB.prepare("SELECT * FROM players WHERE id = ?")
      .bind(data.player.id)
      .first();
    expect(row).toMatchObject({ github_id: "dev-alice", github_login: "alice" });

    const me = await json("/api/today", { cookie });
    expect(me.res.status).toBe(200);
    expect(me.data.player).toEqual({
      id: data.player.id,
      isAnonymous: false,
      githubLogin: "alice",
      avatarUrl: null,
    });
  });

  it("defaults to demo-player when no login is supplied", async () => {
    const res = await api("/api/auth/dev", { method: "POST" });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.player).toMatchObject({ githubLogin: "demo-player", isAnonymous: false });
    expect(sessionCookie(res)).toBeTruthy();
  });

  it("normalizes login names and rejects invalid payloads", async () => {
    const trimmed = await json("/api/auth/dev", {
      method: "POST",
      body: { login: "  MiXeD-Case-9  " },
    });
    expect(trimmed.res.status).toBe(200);
    expect(trimmed.data.player.githubLogin).toBe("mixed-case-9");

    const cases = [
      { body: { login: "a" }, code: "invalid_login" },
      { body: { login: "-leading" }, code: "invalid_login" },
      { body: { login: "bad_name" }, code: "invalid_login" },
      { body: { login: "hello world" }, code: "invalid_login" },
      { body: { login: "x".repeat(22) }, code: "invalid_login" },
      { body: { login: 42 }, code: "invalid_body" },
      { body: { login: null }, code: "invalid_body" },
      { body: { login: "ok-name", extra: true }, code: "invalid_body" },
      { body: "{oops", code: "invalid_body" },
    ];

    for (const testCase of cases) {
      const { res, data } = await json("/api/auth/dev", {
        method: "POST",
        body: testCase.body,
      });
      expect(res.status, JSON.stringify(testCase.body)).toBe(400);
      expect(data.ok).toBe(false);
      expect(data.error.code).toBe(testCase.code);
    }

    const players = await env.DB.prepare("SELECT COUNT(*) AS n FROM players").first();
    expect(players.n).toBe(1); // only mixed-case-9 was created
  });

  it("upgrades an anonymous guest in place so their attempt carries over", async () => {
    const guest = await guestClient();
    const best = bestTrail(guest.puzzle);
    const submitted = await submitTrail(guest.cookie, best.path);
    expect(submitted.res.status).toBe(201);

    const res = await api("/api/auth/dev", {
      method: "POST",
      cookie: guest.cookie,
      body: { login: "guest-upgrade" },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.player).toMatchObject({
      id: guest.player.id,
      githubLogin: "guest-upgrade",
      isAnonymous: false,
    });
    const cookie = sessionCookie(res);
    expect(cookie).not.toBe(guest.cookie);

    const row = await env.DB.prepare("SELECT * FROM players WHERE id = ?")
      .bind(guest.player.id)
      .first();
    expect(row).toMatchObject({ github_id: "dev-guest-upgrade", github_login: "guest-upgrade" });

    // The old token is rotated out; reusing it starts a fresh guest.
    const stale = await json("/api/today", { cookie: guest.cookie });
    expect(stale.data.player.id).not.toBe(guest.player.id);
    expect(stale.data.player.isAnonymous).toBe(true);
    expect(stale.data.attempt).toBeNull();

    // The new token keeps the same player and official attempt, now named.
    const me = await json("/api/today", { cookie });
    expect(me.data.player).toEqual({
      id: guest.player.id,
      isAnonymous: false,
      githubLogin: "guest-upgrade",
      avatarUrl: null,
    });
    expect(me.data.attempt).toMatchObject({
      id: submitted.data.attempt.id,
      strength: best.strength,
      hops: best.hops,
      rank: 1,
      totalPlayers: 1,
      matchedOptimal: true,
    });

    const board = await json("/api/leaderboard", { cookie });
    expect(board.data.entries[0]).toMatchObject({
      rank: 1,
      login: "guest-upgrade",
      isGuest: false,
      isYou: true,
      strength: best.strength,
    });
  });

  it("reuses an existing identity across devices and drops unused guests", async () => {
    const first = await devClient("alice");
    const guest = await guestClient();
    expect(guest.player.id).not.toBe(first.player.id);

    const res = await api("/api/auth/dev", {
      method: "POST",
      cookie: guest.cookie,
      body: { login: "alice" },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.player.id).toBe(first.player.id);
    const cookie = sessionCookie(res);

    // The anonymous guest never played, so it is cleaned up entirely.
    const ghost = await env.DB.prepare("SELECT 1 AS x FROM players WHERE id = ?")
      .bind(guest.player.id)
      .first();
    expect(ghost).toBeNull();

    const alices = await env.DB.prepare(
      "SELECT id FROM players WHERE github_id = 'dev-alice'",
    ).all();
    expect(alices.results).toEqual([{ id: first.player.id }]);

    // Both devices now act as the same alice.
    const me = await json("/api/today", { cookie });
    expect(me.data.player.id).toBe(first.player.id);
    const still = await json("/api/today", { cookie: first.cookie });
    expect(still.data.player.id).toBe(first.player.id);

    // The guest's old cookie is dead.
    const stale = await json("/api/today", { cookie: guest.cookie });
    expect(stale.data.player.id).not.toBe(guest.player.id);
    expect(stale.data.player.id).not.toBe(first.player.id);
  });

  it("keeps a guest's attempt when linking to an existing identity", async () => {
    const first = await devClient("bob");
    const guest = await guestClient();
    const best = bestTrail(guest.puzzle);
    const submitted = await submitTrail(guest.cookie, best.path);
    expect(submitted.res.status).toBe(201);

    const res = await api("/api/auth/dev", {
      method: "POST",
      cookie: guest.cookie,
      body: { login: "bob" },
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.player.id).toBe(first.player.id);
    const cookie = sessionCookie(res);

    // The guest player stays because it owns an official attempt.
    const kept = await env.DB.prepare("SELECT 1 AS x FROM players WHERE id = ?")
      .bind(guest.player.id)
      .first();
    expect(kept).not.toBeNull();
    const attemptRow = await env.DB.prepare("SELECT player_id FROM attempts").first();
    expect(attemptRow.player_id).toBe(guest.player.id);

    // bob's session does not adopt the guest's attempt.
    const me = await json("/api/today", { cookie });
    expect(me.data.player.id).toBe(first.player.id);
    expect(me.data.player.githubLogin).toBe("bob");
    expect(me.data.attempt).toBeNull();

    const board = await json("/api/leaderboard", { cookie });
    expect(board.data.totalPlayers).toBe(1);
    expect(board.data.entries[0]).toMatchObject({
      login: null,
      isGuest: true,
      isYou: false,
      strength: best.strength,
    });
    expect(board.data.you).toBeNull();
  });

  it("switches identity without overwriting the previous account", async () => {
    const aliceDeviceOne = await devClient("alice");
    const aliceDeviceTwo = await devClient("alice");
    expect(aliceDeviceTwo.player.id).toBe(aliceDeviceOne.player.id);

    // Device one switches to a brand-new identity.
    const switched = await api("/api/auth/dev", {
      method: "POST",
      cookie: aliceDeviceOne.cookie,
      body: { login: "bob" },
    });
    expect(switched.status).toBe(200);
    const bob = await switched.json();
    expect(bob.player.githubLogin).toBe("bob");
    expect(bob.player.id).not.toBe(aliceDeviceOne.player.id);
    const bobCookie = sessionCookie(switched);

    // Alice's player row and device two are untouched.
    const aliceRow = await env.DB.prepare("SELECT * FROM players WHERE id = ?")
      .bind(aliceDeviceOne.player.id)
      .first();
    expect(aliceRow).toMatchObject({ github_id: "dev-alice", github_login: "alice" });

    const stillAlice = await json("/api/today", { cookie: aliceDeviceTwo.cookie });
    expect(stillAlice.data.player).toEqual({
      id: aliceDeviceOne.player.id,
      isAnonymous: false,
      githubLogin: "alice",
      avatarUrl: null,
    });

    // Device one is now bob.
    const nowBob = await json("/api/today", { cookie: bobCookie });
    expect(nowBob.data.player).toEqual({
      id: bob.player.id,
      isAnonymous: false,
      githubLogin: "bob",
      avatarUrl: null,
    });

    // Device one's old cookie was rotated out.
    const oldCookie = await json("/api/today", { cookie: aliceDeviceOne.cookie });
    expect(oldCookie.data.player.id).not.toBe(aliceDeviceOne.player.id);
    expect(oldCookie.data.player.id).not.toBe(bob.player.id);
  });

  it("is hidden when ALLOW_DEV_LOGIN is off or APP_ENV is production", async () => {
    const originalAllow = env.ALLOW_DEV_LOGIN;
    const originalEnv = env.APP_ENV;
    try {
      env.APP_ENV = "production";
      const prodConfig = await json("/api/config");
      expect(prodConfig.data.devLoginEnabled).toBe(false);
      const prodLogin = await api("/api/auth/dev", {
        method: "POST",
        body: { login: "eve" },
      });
      expect(prodLogin.status).toBe(404);

      env.APP_ENV = "test";
      env.ALLOW_DEV_LOGIN = "false";
      const offConfig = await json("/api/config");
      expect(offConfig.data.devLoginEnabled).toBe(false);
      const offLogin = await api("/api/auth/dev", {
        method: "POST",
        body: { login: "eve" },
      });
      expect(offLogin.status).toBe(404);

      const players = await env.DB.prepare("SELECT COUNT(*) AS n FROM players").first();
      expect(players.n).toBe(0);
    } finally {
      env.ALLOW_DEV_LOGIN = originalAllow;
      env.APP_ENV = originalEnv;
    }
  });
});

describe("POST /api/auth/logout", () => {
  it("clears the session cookie and deletes an unused guest", async () => {
    const guest = await guestClient();
    const res = await api("/api/auth/logout", { method: "POST", cookie: guest.cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const cleared = setCookies(res).find((value) => value.startsWith("st_session="));
    expect(cleared).toMatch(/^st_session=;/);
    expect(cleared).toMatch(/Max-Age=0/i);

    const player = await env.DB.prepare("SELECT 1 AS x FROM players WHERE id = ?")
      .bind(guest.player.id)
      .first();
    expect(player).toBeNull();
    const sessions = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first();
    expect(sessions.n).toBe(0);

    const next = await json("/api/today", { cookie: guest.cookie });
    expect(next.data.player.id).not.toBe(guest.player.id);
    expect(next.data.player.isAnonymous).toBe(true);
    expect(next.data.attempt).toBeNull();
  });

  it("is harmless without a session", async () => {
    const res = await api("/api/auth/logout", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("keeps a guest's official attempt on the leaderboard", async () => {
    const guest = await guestClient();
    const best = bestTrail(guest.puzzle);
    const submitted = await submitTrail(guest.cookie, best.path);
    expect(submitted.res.status).toBe(201);

    const res = await api("/api/auth/logout", { method: "POST", cookie: guest.cookie });
    expect(res.status).toBe(200);

    const player = await env.DB.prepare("SELECT 1 AS x FROM players WHERE id = ?")
      .bind(guest.player.id)
      .first();
    expect(player).not.toBeNull();

    const board = await json("/api/leaderboard");
    expect(board.data.totalPlayers).toBe(1);
    expect(board.data.entries).toHaveLength(1);
    expect(board.data.entries[0]).toMatchObject({
      rank: 1,
      strength: best.strength,
      hops: best.hops,
      login: null,
      isGuest: true,
    });

    // The old cookie no longer resolves to the player or their attempt.
    const next = await json("/api/today", { cookie: guest.cookie });
    expect(next.data.player.id).not.toBe(guest.player.id);
    expect(next.data.player.isAnonymous).toBe(true);
    expect(next.data.attempt).toBeNull();
  });

  it("keeps a linked player's identity and attempt", async () => {
    const alice = await devClient("alice");
    const boardBefore = await json("/api/leaderboard", { cookie: alice.cookie });
    expect(boardBefore.data.you).toBeNull();
    const puzzle = boardBefore.data; // leaderboard has no puzzle; fetch today instead
    void puzzle;

    const today = await json("/api/today", { cookie: alice.cookie });
    const best = bestTrail(today.data.puzzle);
    const submitted = await submitTrail(alice.cookie, best.path);
    expect(submitted.res.status).toBe(201);

    const res = await api("/api/auth/logout", { method: "POST", cookie: alice.cookie });
    expect(res.status).toBe(200);

    const row = await env.DB.prepare("SELECT * FROM players WHERE id = ?")
      .bind(alice.player.id)
      .first();
    expect(row).toMatchObject({ github_id: "dev-alice", github_login: "alice" });

    const board = await json("/api/leaderboard");
    expect(board.data.entries[0]).toMatchObject({
      login: "alice",
      isGuest: false,
      strength: best.strength,
    });

    // Same identity logging back in picks the player and attempt back up.
    const again = await devClient("alice");
    expect(again.player.id).toBe(alice.player.id);
    const mine = await json("/api/today", { cookie: again.cookie });
    expect(mine.data.attempt).toMatchObject({
      id: submitted.data.attempt.id,
      strength: best.strength,
      rank: 1,
    });
  });
});

describe("GitHub OAuth routes", () => {
  it("redirect back with an error when GitHub OAuth is not configured", async () => {
    const start = await api("/api/auth/github");
    expect(start.status).toBe(302);
    expect(start.headers.get("location")).toBe("/?auth_error=github_not_configured");

    const callback = await api("/api/auth/github/callback?code=abc&state=xyz");
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/?auth_error=github_not_configured");
  });
});
