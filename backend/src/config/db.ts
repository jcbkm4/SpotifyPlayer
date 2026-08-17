import mongoose from "mongoose";
import { env } from "./env";
import logger, { serializeError } from "./logger";

// Fail a query rather than let it queue forever behind a dead connection.
mongoose.set("bufferCommands", false);
mongoose.set("strictQuery", true);

export interface ConnectOptions {
  retries?: number;
  retryDelayMs?: number;
}

let connectingPromise: Promise<typeof mongoose> | null = null;

/**
 * Connects to MongoDB with bounded retries.
 *
 * The previous implementation called `process.exit(1)` on the first failure,
 * which turned a transient Atlas blip during boot into a container crash loop.
 * Retrying with backoff rides out short outages; exhausting the budget still
 * exits, because a server that cannot reach its database should not accept
 * traffic.
 */
export const connectDB = async ({
  retries = env.isProduction ? 5 : 2,
  retryDelayMs = 2000,
}: ConnectOptions = {}): Promise<typeof mongoose> => {
  if (mongoose.connection.readyState === 1) return mongoose;
  if (connectingPromise) return connectingPromise;

  connectingPromise = (async () => {
    let lastError: unknown;

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const conn = await mongoose.connect(env.MONGO_URL, {
          serverSelectionTimeoutMS: 8000,
          socketTimeoutMS: 45000,
          maxPoolSize: 20,
          minPoolSize: 2,
          retryWrites: true,
        });

        logger.info("MongoDB connected", {
          host: conn.connection.host,
          database: conn.connection.name,
          attempt: attempt + 1,
        });

        return conn;
      } catch (error) {
        lastError = error;
        const isLast = attempt === retries;
        logger.error("MongoDB connection failed", {
          attempt: attempt + 1,
          of: retries + 1,
          willRetry: !isLast,
          error: serializeError(error),
        });

        if (!isLast) {
          // Linear backoff is sufficient here: the retry budget is small and
          // the goal is riding out a brief blip, not load-shedding.
          await new Promise((resolve) =>
            setTimeout(resolve, retryDelayMs * (attempt + 1)),
          );
        }
      }
    }

    connectingPromise = null;
    throw lastError;
  })();

  return connectingPromise;
};

// ─── Connection lifecycle visibility ─────────────────────────────
mongoose.connection.on("disconnected", () => {
  logger.warn("MongoDB disconnected");
});

mongoose.connection.on("reconnected", () => {
  logger.info("MongoDB reconnected");
});

mongoose.connection.on("error", (error) => {
  logger.error("MongoDB connection error", { error: serializeError(error) });
});

export const isDbConnected = (): boolean => mongoose.connection.readyState === 1;

export const dbState = (): string =>
  (
    ({
      0: "disconnected",
      1: "connected",
      2: "connecting",
      3: "disconnecting",
    }) as Record<number, string>
  )[mongoose.connection.readyState] ?? "unknown";

export const disconnectDB = async (): Promise<void> => {
  connectingPromise = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close(false);
  }
};

export default connectDB;
