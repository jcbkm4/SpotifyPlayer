import rateLimit, { ipKeyGenerator, Options } from "express-rate-limit";
import { Request, Response } from "express";
import { env } from "../config/env";
import logger from "../config/logger";

/**
 * Tiered rate limits.
 *
 * Limits are keyed by authenticated user id where one exists and by IP
 * otherwise, so a shared NAT egress does not let one user throttle everyone
 * behind it. Storage is in-process, which is correct for the current
 * single-container deployment; a multi-replica rollout needs a shared store.
 */

/**
 * Keys an IPv6 client by its /64 prefix rather than its exact address.
 *
 * A single IPv6 host is routinely handed a whole /64, so limiting on the full
 * address lets a client walk past any IP-based limit by rotating within its own
 * allocation. IPv4 addresses pass through unchanged.
 */
const ipKey = (req: Request): string => `ip:${ipKeyGenerator(req.ip ?? "unknown")}`;

const keyByUserOrIp = (req: Request): string => {
  const userId = (req.user as { id?: string } | undefined)?.id;
  return userId ? `u:${userId}` : ipKey(req);
};

const onLimitReached = (req: Request, res: Response): void => {
  logger.warn("rate limit exceeded", {
    method: req.method,
    path: req.originalUrl,
    key: keyByUserOrIp(req),
  });
  res.status(429).json({
    message: "Too many requests. Please slow down and try again shortly.",
    code: "RATE_LIMITED",
  });
};

const base: Partial<Options> = {
  standardHeaders: true,
  legacyHeaders: false,
  handler: onLimitReached,
  // Lifting limits under test would hide regressions; disable them explicitly
  // instead so the behaviour under test is the behaviour in production.
  skip: () => env.isTest,
};

/** Credential endpoints. Deliberately strict — this is the brute-force surface. */
export const authLimiter = rateLimit({
  ...base,
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: ipKey,
  message: "Too many authentication attempts.",
});

/** Account creation, throttled harder and over a longer window. */
export const signupLimiter = rateLimit({
  ...base,
  windowMs: 60 * 60 * 1000,
  limit: 5,
  keyGenerator: ipKey,
});

/**
 * The player polls this constantly, so the ceiling has to clear normal use:
 * a 3s poll is 20 req/min, and burst polling adds more. 240/min leaves headroom
 * for a few tabs while still stopping a runaway loop from exhausting the
 * Spotify quota.
 */
export const playbackLimiter = rateLimit({
  ...base,
  windowMs: 60 * 1000,
  limit: 240,
  keyGenerator: keyByUserOrIp,
});

/** Everything else under /api. */
export const apiLimiter = rateLimit({
  ...base,
  windowMs: 60 * 1000,
  limit: 120,
  keyGenerator: keyByUserOrIp,
});

/**
 * Lyrics lookups can reach an external provider and create a database row, so
 * they get a tighter budget than ordinary reads.
 */
export const lyricsLimiter = rateLimit({
  ...base,
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: keyByUserOrIp,
});
