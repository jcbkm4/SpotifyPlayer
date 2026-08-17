import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { z } from "zod";

// ─── Load environment variables from the first matching file ─────
// Real process env always wins: `override: false` keeps values injected by
// Docker/compose/CI authoritative over anything on disk.
const envCandidates = [
  process.env.NODE_ENV === "production"
    ? path.resolve(__dirname, "../../.env.production")
    : "",
  process.env.NODE_ENV === "test"
    ? path.resolve(__dirname, "../../.env.test")
    : "",
  path.resolve(__dirname, "../../.env"),
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "backend/.env"),
].filter(Boolean) as string[];

export const loadedEnvFile: string | null =
  envCandidates.find((candidate) => fs.existsSync(candidate)) ?? null;

if (loadedEnvFile) {
  dotenv.config({ path: loadedEnvFile, override: false });
}

// ─── Placeholder detection ───────────────────────────────────────
// The shipped .env.example / .env.production templates contain sentinel
// values. Booting production with them is a misconfiguration, not a default.
const PLACEHOLDER_PATTERN =
  /^(replace[-_]with|REPLACE_WITH|your[-_](real|strong|spotify|domain|mongodb)|changeme|xxx+)/i;

const notPlaceholder = (label: string) => (value: string) => {
  if (PLACEHOLDER_PATTERN.test(value.trim())) {
    throw new Error(
      `${label} still holds a template placeholder value. Set a real value.`,
    );
  }
  return true;
};

const isProduction = process.env.NODE_ENV === "production";
const isTest = process.env.NODE_ENV === "test";

// ─── Schema ──────────────────────────────────────────────────────
const schema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),

  PORT: z.coerce.number().int().min(1).max(65535).default(8888),

  MONGO_URL: z
    .string()
    .min(1, "MONGO_URL is required")
    .refine(
      (v) => v.startsWith("mongodb://") || v.startsWith("mongodb+srv://"),
      "MONGO_URL must be a mongodb:// or mongodb+srv:// connection string",
    )
    .refine(notPlaceholder("MONGO_URL")),

  // A short secret is a real vulnerability, not a style preference: HS256
  // tokens signed with a low-entropy key are brute-forceable offline.
  JWT_SECRET: z
    .string()
    .min(
      isProduction ? 32 : 16,
      isProduction
        ? "JWT_SECRET must be at least 32 characters in production"
        : "JWT_SECRET must be at least 16 characters",
    )
    .refine(notPlaceholder("JWT_SECRET")),

  JWT_EXPIRES_IN: z.string().default("30d"),

  // Spotify is an optional integration — the dictionary and lyrics features
  // work without it. Validated as a group below.
  SPOTIFY_CLIENT_ID: z.string().optional(),
  SPOTIFY_CLIENT_SECRET: z.string().optional(),
  SPOTIFY_REDIRECT_URI: z.string().url().optional(),

  FRONTEND_URL: z
    .string()
    .min(1)
    .refine(notPlaceholder("FRONTEND_URL"))
    .default("http://localhost:3000"),

  // Comma-separated additional browser origins allowed through CORS.
  CORS_EXTRA_ORIGINS: z.string().optional(),

  // Explicit key for Spotify token encryption at rest. When absent it is
  // derived from JWT_SECRET via HKDF (see utils/crypto.ts).
  TOKEN_ENCRYPTION_KEY: z.string().optional(),

  LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).optional(),

  // Outbound HTTP budget. Kept low: these sit on the synchronous path of a
  // user request, so a slow upstream must fail fast rather than pile up.
  SPOTIFY_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(8000),
  LYRICS_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(6000),

  /**
   * Number of proxy hops between the real client and this server.
   *
   * Express resolves `req.ip` by walking back this many entries from the socket
   * peer through X-Forwarded-For, and the rate limiter keys on the result — so
   * this must match the real topology. Set it too low and every user collapses
   * into one bucket (the nearest proxy's IP); too high and a client can spoof
   * X-Forwarded-For to escape their own limit.
   *
   * The shipped deployment is browser → Caddy → nginx → backend, i.e. 2 hops.
   * Running the backend behind nginx alone would be 1; exposing it directly, 0.
   */
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(2),
});

type RawEnv = z.infer<typeof schema>;

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  • ${issue.path.join(".") || "(env)"}: ${issue.message}`)
    .join("\n");

  console.error(
    `\n✗ Invalid environment configuration\n${details}\n` +
      (loadedEnvFile
        ? `  (loaded from: ${loadedEnvFile})\n`
        : "  (no .env file found — relying on process environment)\n"),
  );
  // Refusing to boot is the point: a half-configured server that answers
  // requests with 500s is worse than one that never accepts traffic.
  process.exit(1);
}

const raw: RawEnv = parsed.data;

// ─── Spotify credential group: all-or-nothing ────────────────────
const spotifyParts = [
  raw.SPOTIFY_CLIENT_ID,
  raw.SPOTIFY_CLIENT_SECRET,
  raw.SPOTIFY_REDIRECT_URI,
];
const spotifyProvided = spotifyParts.filter(
  (v) => typeof v === "string" && v.length > 0 && !PLACEHOLDER_PATTERN.test(v),
).length;

if (spotifyProvided > 0 && spotifyProvided < 3) {
  console.error(
    "\n✗ Invalid environment configuration\n" +
      "  • Spotify integration is partially configured. Set all of " +
      "SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET and SPOTIFY_REDIRECT_URI, or none.\n",
  );
  process.exit(1);
}

const spotifyEnabled = spotifyProvided === 3;

if (isProduction && !spotifyEnabled) {
  console.warn(
    "⚠ Spotify credentials are not configured. Spotify routes will return 503.",
  );
}

// ─── Derived values ──────────────────────────────────────────────
const corsOrigins = Array.from(
  new Set(
    [
      raw.FRONTEND_URL,
      ...(raw.CORS_EXTRA_ORIGINS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      ...(isProduction ? [] : ["http://localhost:3000", "http://127.0.0.1:3000"]),
    ]
      .map((origin) => origin.replace(/\/+$/, ""))
      .filter(Boolean),
  ),
);

export const env = {
  ...raw,
  isProduction,
  isTest,
  isDevelopment: raw.NODE_ENV === "development",
  spotifyEnabled,
  corsOrigins,
  logLevel: raw.LOG_LEVEL ?? (isTest ? "silent" : "info"),
  loadedEnvFile,
} as const;

export type Env = typeof env;
