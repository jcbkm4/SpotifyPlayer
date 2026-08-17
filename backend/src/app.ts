import express, { Express, Request, Response } from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import { env } from "./config/env";
import logger from "./config/logger";
import { dbState, isDbConnected } from "./config/db";
import { snapshot } from "./config/metrics";
import requestLogger from "./middleware/requestLogger";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { apiLimiter } from "./middleware/rateLimit";
import { protect } from "./middleware/authMiddleware";
import ApiError from "./utils/ApiError";

import authRoutes from "./routes/authRoutes";
import spotifyRoutes from "./routes/spotifyRoutes";
import lyricsRoutes from "./routes/lyricsRoutes";
import favoritesRoutes from "./routes/favoritesRoutes";
import analyticsRoutes from "./routes/analyticsRoutes";

/**
 * Builds the Express application.
 *
 * Kept separate from `server.ts` so tests can mount the app with Supertest
 * without binding a port or starting the shutdown machinery.
 */
export const createApp = (): Express => {
  const app = express();

  // Behind nginx/Caddy, `req.ip` is the proxy unless Express is told how many
  // hops to trust. Rate limiting keys on it, so getting this wrong would either
  // throttle every user as one or let a client spoof its way past the limiter.
  app.set("trust proxy", env.TRUST_PROXY);
  app.disable("x-powered-by");

  // ─── Security headers ──────────────────────────────────────────
  app.use(
    helmet({
      // This process serves JSON only; the SPA is served by nginx. A restrictive
      // default-src costs nothing here and blocks content sniffing tricks.
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: "same-site" },
      referrerPolicy: { policy: "no-referrer" },
      hsts: env.isProduction
        ? { maxAge: 31536000, includeSubDomains: true, preload: false }
        : false,
    }),
  );

  // ─── CORS ──────────────────────────────────────────────────────
  app.use(
    cors({
      origin(origin, callback) {
        // Same-origin requests and server-to-server calls send no Origin.
        if (!origin) return callback(null, true);
        if (env.corsOrigins.includes(origin.replace(/\/+$/, ""))) {
          return callback(null, true);
        }
        logger.warn("blocked cors origin", { origin });
        return callback(null, false);
      },
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
      exposedHeaders: ["X-Request-Id", "X-Response-Time"],
      maxAge: 86400,
    }),
  );

  app.use(compression());

  // An explicit cap, rather than relying on the body-parser default.
  app.use(express.json({ limit: "100kb" }));
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));

  app.use(requestLogger);

  // ─── Health ────────────────────────────────────────────────────
  /**
   * Liveness: the process is up and the event loop is turning. Never reports
   * a dependency, so an orchestrator does not restart a healthy process just
   * because the database blinked.
   */
  app.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok", uptimeSeconds: Math.round(process.uptime()) });
  });

  /**
   * Readiness: should this instance receive traffic? Answers 503 while the
   * database is unreachable. The previous `/health` returned OK unconditionally,
   * which made the compose `service_healthy` gate meaningless.
   */
  app.get("/health/ready", (_req: Request, res: Response) => {
    const ready = isDbConnected();
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "not_ready",
      checks: {
        database: { status: dbState(), healthy: ready },
        spotify: { configured: env.spotifyEnabled },
      },
    });
  });

  /**
   * Latency and error-rate summary per route and per upstream call.
   * Authenticated: operational timings are not public information.
   */
  app.get("/metrics", protect, (_req: Request, res: Response) => {
    const memory = process.memoryUsage();
    res.json({
      uptimeSeconds: Math.round(process.uptime()),
      memory: {
        rssMb: Math.round(memory.rss / 1048576),
        heapUsedMb: Math.round(memory.heapUsed / 1048576),
      },
      database: dbState(),
      latency: snapshot(),
    });
  });

  app.get("/", (_req: Request, res: Response) => {
    res.json({
      name: "Spotify App Backend API",
      version: "1.0.0",
      endpoints: {
        auth: "/api/auth",
        spotify: "/api/spotify",
        lyrics: "/api/lyrics",
        favorites: "/api/favorites",
        analytics: "/api/analytics",
        health: "/health",
        readiness: "/health/ready",
      },
    });
  });

  // ─── Dependency gate ───────────────────────────────────────────
  // Every API route touches Mongo. Failing fast with a 503 beats letting each
  // handler produce its own timeout, and `bufferCommands: false` would surface
  // those as opaque 500s anyway.
  app.use("/api", (_req, _res, next) => {
    if (!isDbConnected()) {
      next(ApiError.serviceUnavailable("Database is unavailable, please retry"));
      return;
    }
    next();
  });

  app.use("/api", apiLimiter);

  // ─── Routes ────────────────────────────────────────────────────
  app.use("/api/auth", authRoutes);
  app.use("/api/spotify", spotifyRoutes);
  app.use("/api/lyrics", lyricsRoutes);
  app.use("/api/favorites", favoritesRoutes);
  app.use("/api/analytics", analyticsRoutes);

  // ─── Terminal handlers ─────────────────────────────────────────
  // Order matters: the 404 must be reached by unmatched requests before the
  // error handler runs, and the error handler must be registered last so it
  // catches everything above it.
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

export default createApp;
