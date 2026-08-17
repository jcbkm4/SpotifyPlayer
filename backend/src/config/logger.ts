import { AsyncLocalStorage } from "async_hooks";
import { env } from "./env";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel | "silent", number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

const threshold = LEVEL_WEIGHT[env.logLevel as LogLevel | "silent"] ?? 20;

// ─── Per-request context ─────────────────────────────────────────
// Lets a log line emitted deep inside a service carry the request id
// without every function signature having to thread it through.
export interface RequestContext {
  requestId: string;
  method?: string;
  path?: string;
  userId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const runWithContext = <T>(ctx: RequestContext, fn: () => T): T =>
  storage.run(ctx, fn);

export const getContext = (): RequestContext | undefined => storage.getStore();

export const setContextUser = (userId: string): void => {
  const ctx = storage.getStore();
  if (ctx) ctx.userId = userId;
};

// ─── Redaction ───────────────────────────────────────────────────
// Log payloads are assembled by hand, but tokens leak through error objects
// and upstream response bodies. Strip anything that looks like a credential.
const SENSITIVE_KEY = /(token|secret|password|passwordhash|authorization|cookie|apikey)/i;

const redact = (value: unknown, depth = 0): unknown => {
  if (depth > 4) return "[truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 512 ? `${value.slice(0, 512)}…` : value;
  }
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redact(item, depth + 1));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redact(val, depth + 1);
  }
  return out;
};

// ─── Emit ────────────────────────────────────────────────────────
const COLORS: Record<LogLevel, string> = {
  debug: "\x1b[90m",
  info: "\x1b[36m",
  warn: "\x1b[33m",
  error: "\x1b[31m",
};

const emit = (level: LogLevel, message: string, fields?: object): void => {
  if (LEVEL_WEIGHT[level] < threshold) return;

  const ctx = getContext();
  const payload = {
    level,
    time: new Date().toISOString(),
    message,
    ...(ctx?.requestId ? { requestId: ctx.requestId } : {}),
    ...(ctx?.userId ? { userId: ctx.userId } : {}),
    ...((redact(fields ?? {}) as object) ?? {}),
  };

  const stream = level === "error" || level === "warn" ? process.stderr : process.stdout;

  if (env.isProduction) {
    // One JSON object per line — parseable by any log shipper.
    stream.write(`${JSON.stringify(payload)}\n`);
    return;
  }

  const { level: _l, time: _t, message: _m, ...rest } = payload as Record<string, unknown>;
  const extras = Object.keys(rest).length ? ` ${JSON.stringify(rest)}` : "";
  stream.write(
    `${COLORS[level]}${level.toUpperCase().padEnd(5)}\x1b[0m ${message}${extras}\n`,
  );
};

// ─── Error serialisation ─────────────────────────────────────────
export const serializeError = (error: unknown): Record<string, unknown> => {
  if (error instanceof Error) {
    const anyError = error as Error & {
      code?: string;
      status?: number;
      response?: { status?: number; data?: unknown };
    };
    return {
      name: error.name,
      message: error.message,
      ...(anyError.code ? { code: anyError.code } : {}),
      ...(anyError.status ? { status: anyError.status } : {}),
      ...(anyError.response
        ? {
            upstreamStatus: anyError.response.status,
            upstreamBody: redact(anyError.response.data, 3),
          }
        : {}),
      ...(env.isProduction ? {} : { stack: error.stack }),
    };
  }
  return { message: String(error) };
};

export const logger = {
  debug: (message: string, fields?: object) => emit("debug", message, fields),
  info: (message: string, fields?: object) => emit("info", message, fields),
  warn: (message: string, fields?: object) => emit("warn", message, fields),
  error: (message: string, fields?: object) => emit("error", message, fields),
};

export default logger;
