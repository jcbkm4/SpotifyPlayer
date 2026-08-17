import type { Server } from "http";
// `env` must be imported before anything that reads configuration: it loads the
// .env file and validates the result, exiting the process if it is unusable.
import { env } from "./config/env";
import logger, { serializeError } from "./config/logger";
import connectDB, { disconnectDB } from "./config/db";
import createApp from "./app";

const app = createApp();

let server: Server | null = null;
let shuttingDown = false;

/**
 * Drains the process on SIGTERM/SIGINT.
 *
 * Docker sends SIGTERM and waits ten seconds before SIGKILL. Without this the
 * process dies mid-request, so every in-flight call fails on each deploy. Here
 * the listener stops accepting connections, open requests finish, then the
 * database connection closes.
 */
const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;

  logger.info("shutdown initiated", { signal });

  // A stuck keep-alive connection must not hold the process open forever.
  const forceExit = setTimeout(() => {
    logger.error("graceful shutdown timed out, forcing exit");
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  try {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((err) => (err ? reject(err) : resolve()));
      });
      logger.info("http server closed");
    }

    await disconnectDB();
    logger.info("database connection closed");

    clearTimeout(forceExit);
    process.exit(exitCode);
  } catch (error) {
    logger.error("error during shutdown", { error: serializeError(error) });
    process.exit(1);
  }
};

const start = async (): Promise<void> => {
  try {
    // Awaited: accepting traffic before the database is reachable only produces
    // a burst of 503s and a misleading "healthy" signal.
    await connectDB();
  } catch (error) {
    logger.error("could not establish database connection, exiting", {
      error: serializeError(error),
    });
    process.exit(1);
  }

  server = app.listen(env.PORT, () => {
    logger.info("server listening", {
      port: env.PORT,
      environment: env.NODE_ENV,
      spotifyEnabled: env.spotifyEnabled,
      corsOrigins: env.corsOrigins,
      envFile: env.loadedEnvFile ?? "(process environment)",
    });
  });

  // Slightly above a typical 60s proxy idle timeout, so the proxy closes idle
  // connections first and clients never see a truncated response.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;

  server.on("error", (error) => {
    logger.error("http server error", { error: serializeError(error) });
    process.exit(1);
  });
};

// ─── Process-level guards ────────────────────────────────────────
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

process.on("unhandledRejection", (reason) => {
  // Node aborts the process on unhandled rejections by default; logging first
  // means the cause is recoverable from the logs rather than a silent restart.
  logger.error("unhandled promise rejection", { error: serializeError(reason) });
  void shutdown("unhandledRejection", 1);
});

process.on("uncaughtException", (error) => {
  logger.error("uncaught exception", { error: serializeError(error) });
  void shutdown("uncaughtException", 1);
});

if (require.main === module) {
  void start();
}

export { app, start, shutdown };
export default app;
