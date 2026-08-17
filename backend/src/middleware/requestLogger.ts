import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import logger, { runWithContext } from "../config/logger";
import { recordLatency } from "../config/metrics";

/**
 * Assigns each request an id, logs its completion with a duration, and files
 * that duration into the metrics registry.
 *
 * Latency is measured with `process.hrtime.bigint()` rather than `Date.now()`
 * so it is monotonic and immune to clock adjustments.
 */

// Route params are collapsed into their patterns (`/api/favorites/:trackId`
// rather than one series per track id) so metric cardinality stays bounded.
const routeKey = (req: Request): string => {
  const base = req.baseUrl || "";
  const routePath = (req.route as { path?: string } | undefined)?.path ?? "";
  const combined = `${base}${routePath}`.replace(/\/$/, "");
  if (combined) return `${req.method} ${combined}`;

  // No route matched (404s, or an error thrown before routing).
  return `${req.method} ${req.path.replace(/\/[0-9a-f]{8,}/gi, "/:id")}`;
};

export const requestLogger = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const incoming = req.headers["x-request-id"];
  const requestId =
    (typeof incoming === "string" && incoming.slice(0, 64)) ||
    crypto.randomUUID();

  const startedAt = process.hrtime.bigint();
  res.setHeader("X-Request-Id", requestId);

  // The timing header has to be written before headers flush — setting it in
  // the `finish` handler throws ERR_HTTP_HEADERS_SENT. Wrapping writeHead is
  // the last point at which the response is still mutable.
  const originalWriteHead = res.writeHead.bind(res);
  res.writeHead = function patchedWriteHead(
    this: Response,
    ...args: Parameters<Response["writeHead"]>
  ) {
    if (!res.headersSent) {
      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      res.setHeader("X-Response-Time", `${elapsedMs.toFixed(1)}ms`);
    }
    return originalWriteHead(...args);
  } as Response["writeHead"];

  runWithContext({ requestId, method: req.method, path: req.originalUrl }, () => {
    res.on("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const key = routeKey(req);

      recordLatency(`http ${key}`, durationMs, res.statusCode >= 500);

      const fields = {
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
        ip: req.ip,
      };

      // Server faults are errors, client faults are warnings, and a slow 2xx
      // still deserves attention — that is the signal this whole file exists for.
      if (res.statusCode >= 500) {
        logger.error("request failed", fields);
      } else if (res.statusCode >= 400) {
        logger.warn("request rejected", fields);
      } else if (durationMs > 1000) {
        logger.warn("slow request", fields);
      } else {
        logger.info("request", fields);
      }
    });

    next();
  });
};

export default requestLogger;
