import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { authRoutes } from "./routes/auth.js";
import { leaderboardRoutes } from "./routes/leaderboard.js";
import { metaRoutes } from "./routes/meta.js";
import { neuronRoutes } from "./routes/neurons.js";
import { todayRoutes } from "./routes/today.js";

function isAllowedOrigin(origin, requestUrl, publicOrigin) {
  try {
    const from = new URL(origin).origin;
    const self = new URL(requestUrl).origin;
    if (from === self) return true;
    if (publicOrigin) {
      return from === new URL(publicOrigin).origin;
    }
    return false;
  } catch {
    return false;
  }
}

export function createApp() {
  const app = new Hono();

  app.use("/api/*", secureHeaders());

  app.use("/api/*", async (c, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
      const origin = c.req.header("Origin");
      if (
        origin &&
        !isAllowedOrigin(origin, c.req.url, c.env.PUBLIC_ORIGIN)
      ) {
        c.header("Cache-Control", "no-store");
        return c.json(
          {
            ok: false,
            error: {
              code: "bad_origin",
              message: "Cross-origin requests are not allowed.",
            },
          },
          403,
        );
      }
    }

    await next();
    c.header("Cache-Control", "no-store");
  });

  app.route("/", metaRoutes);
  app.route("/", todayRoutes);
  app.route("/", leaderboardRoutes);
  app.route("/", neuronRoutes);
  app.route("/", authRoutes);

  app.notFound((c) =>
    c.json(
      {
        ok: false,
        error: { code: "not_found", message: "That API route does not exist." },
      },
      404,
    ),
  );

  app.onError((error, c) => {
    console.error("Unhandled API error", error);
    return c.json(
      {
        ok: false,
        error: {
          code: "internal_error",
          message: "Something went wrong on our side. Please try again.",
        },
      },
      500,
    );
  });

  return app;
}
