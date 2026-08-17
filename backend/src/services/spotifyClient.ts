import axios, { AxiosError, AxiosInstance, AxiosResponse } from "axios";
import { env } from "../config/env";
import logger, { serializeError } from "../config/logger";
import { recordLatency } from "../config/metrics";
import User, { IUser } from "../models/User";
import ApiError from "../utils/ApiError";

const API_BASE = "https://api.spotify.com/v1";
const ACCOUNTS_TOKEN_URL = "https://accounts.spotify.com/api/token";

/** The user has not linked a Spotify account (or the link was revoked). */
export class SpotifyNotConnectedError extends Error {
  readonly code = "SPOTIFY_NOT_CONNECTED";
  constructor(message = "User not connected to Spotify") {
    super(message);
    this.name = "SpotifyNotConnectedError";
  }
}

/** The server itself has no Spotify credentials configured. */
export class SpotifyNotConfiguredError extends Error {
  readonly code = "SPOTIFY_NOT_CONFIGURED";
  constructor(message = "Spotify integration is not configured on this server") {
    super(message);
    this.name = "SpotifyNotConfiguredError";
  }
}

export const isSpotifyNotConnected = (error: unknown): boolean =>
  error instanceof SpotifyNotConnectedError ||
  (error as { code?: string } | null)?.code === "SPOTIFY_NOT_CONNECTED";

// ─── HTTP client ─────────────────────────────────────────────────
// A timeout is non-negotiable: without one a hung upstream socket holds the
// request — and its Express handler — open indefinitely.
const http: AxiosInstance = axios.create({
  timeout: env.SPOTIFY_TIMEOUT_MS,
  // Spotify returns 204 with no body for player commands.
  validateStatus: (status) => status >= 200 && status < 300,
});

const basicAuthHeader = (): string =>
  "Basic " +
  Buffer.from(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`).toString(
    "base64",
  );

const assertConfigured = (): void => {
  if (!env.spotifyEnabled) throw new SpotifyNotConfiguredError();
};

// ─── Credential cache ────────────────────────────────────────────
/**
 * Short-lived per-user token cache.
 *
 * The player polls every few seconds; without this every poll paid for a Mongo
 * round trip plus a decrypt before it could even start talking to Spotify. The
 * TTL is deliberately short so a revoked or externally-refreshed token is picked
 * up quickly, and any refresh writes through immediately.
 */
interface CachedCredentials {
  accessToken: string;
  refreshToken: string | null;
  cachedAt: number;
}

const CREDENTIAL_TTL_MS = 60_000;
const MAX_CACHED_USERS = 5_000;

const credentialCache = new Map<string, CachedCredentials>();

export const invalidateCredentials = (userId: string): void => {
  credentialCache.delete(userId);
};

export const clearCredentialCache = (): void => {
  credentialCache.clear();
};

const cacheCredentials = (userId: string, creds: CachedCredentials): void => {
  // Bounded: evict the oldest insertion when full rather than grow forever.
  if (credentialCache.size >= MAX_CACHED_USERS) {
    const oldest = credentialCache.keys().next().value;
    if (oldest) credentialCache.delete(oldest);
  }
  credentialCache.set(userId, creds);
};

const loadUserWithTokens = async (userId: string): Promise<IUser> => {
  const user = await User.findById(userId).select(
    "+spotifyAccessToken +spotifyRefreshToken",
  );
  if (!user) throw new SpotifyNotConnectedError("User not found");
  return user;
};

const getCredentials = async (userId: string): Promise<CachedCredentials> => {
  const cached = credentialCache.get(userId);
  if (cached && Date.now() - cached.cachedAt < CREDENTIAL_TTL_MS) return cached;

  const user = await loadUserWithTokens(userId);
  const { accessToken, refreshToken } = user.getSpotifyTokens();

  if (!accessToken) throw new SpotifyNotConnectedError();

  const fresh: CachedCredentials = {
    accessToken,
    refreshToken,
    cachedAt: Date.now(),
  };
  cacheCredentials(userId, fresh);
  return fresh;
};

// ─── Token refresh (single-flight) ───────────────────────────────
/**
 * Concurrent 401s must not each trigger their own refresh.
 *
 * With a 3s player poll plus burst polling, an expired token produced a burst of
 * simultaneous refresh calls that raced on `user.save()` and wasted upstream
 * quota. Callers arriving while a refresh is in flight join the same promise.
 */
const refreshInFlight = new Map<string, Promise<string>>();

const performRefresh = async (userId: string): Promise<string> => {
  assertConfigured();

  const user = await loadUserWithTokens(userId);
  const { refreshToken } = user.getSpotifyTokens();

  if (!refreshToken) {
    throw new SpotifyNotConnectedError("No Spotify refresh token stored");
  }

  const startedAt = process.hrtime.bigint();
  let failed = false;

  try {
    const response = await http.post(
      ACCOUNTS_TOKEN_URL,
      new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }).toString(),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: basicAuthHeader(),
        },
      },
    );

    const accessToken = response.data?.access_token as string | undefined;
    if (!accessToken) throw ApiError.badGateway("Spotify returned no access token");

    // Spotify rotates the refresh token on some grants and omits it on others.
    // Discarding a rotated value silently breaks the next refresh.
    const rotatedRefresh = response.data?.refresh_token as string | undefined;

    user.setSpotifyTokens({ accessToken, refreshToken: rotatedRefresh });
    await user.save();

    cacheCredentials(userId, {
      accessToken,
      refreshToken: rotatedRefresh ?? refreshToken,
      cachedAt: Date.now(),
    });

    logger.info("spotify token refreshed", { rotated: Boolean(rotatedRefresh) });
    return accessToken;
  } catch (error) {
    failed = true;

    // `invalid_grant` means the user revoked access or the token is dead.
    // Keeping it would retry forever, so drop it and make them reconnect.
    const upstream = (error as AxiosError<{ error?: string }>).response;
    if (upstream?.status === 400 || upstream?.status === 401) {
      logger.warn("spotify refresh token rejected, clearing link", {
        upstreamStatus: upstream.status,
      });
      user.clearSpotifyTokens();
      await user.save().catch(() => undefined);
      invalidateCredentials(userId);
      throw new SpotifyNotConnectedError("Spotify authorization was revoked");
    }

    logger.error("spotify token refresh failed", { error: serializeError(error) });
    throw error;
  } finally {
    recordLatency(
      "spotify POST /api/token",
      Number(process.hrtime.bigint() - startedAt) / 1e6,
      failed,
    );
  }
};

export const refreshAccessToken = async (userId: string): Promise<string> => {
  const existing = refreshInFlight.get(userId);
  if (existing) return existing;

  const promise = performRefresh(userId).finally(() => {
    refreshInFlight.delete(userId);
  });

  refreshInFlight.set(userId, promise);
  return promise;
};

// ─── Request execution ───────────────────────────────────────────
export interface SpotifyRequest {
  method: "get" | "post" | "put" | "delete";
  /** Path relative to the v1 API root, e.g. `/me/player/play`. */
  path: string;
  /**
   * Query parameters as a structured object. Passing values here rather than
   * building the URL by hand is what prevents unvalidated input from being
   * interpolated straight into the upstream query string.
   */
  params?: Record<string, string | number | boolean | undefined>;
  data?: unknown;
}

// A rate-limited request must not park a handler for minutes. Anything longer
// than this is surfaced to the client as a 429 so *it* can back off, which is
// the only actor that can meaningfully wait.
const MAX_RETRY_WAIT_MS = 2_000;
const MAX_ATTEMPTS = 3;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const metricName = (req: SpotifyRequest): string => {
  // Collapse ids so cardinality stays bounded.
  const generic = req.path
    .replace(/\/[A-Za-z0-9]{20,}/g, "/:id")
    .replace(/\/\d+/g, "/:n");
  return `spotify ${req.method.toUpperCase()} ${generic}`;
};

export const spotifyRequest = async <T = unknown>(
  userId: string,
  request: SpotifyRequest,
): Promise<AxiosResponse<T>> => {
  assertConfigured();

  let credentials = await getCredentials(userId);
  let refreshed = false;
  let lastError: unknown;

  const startedAt = process.hrtime.bigint();
  let failed = false;

  try {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        return await http.request<T>({
          method: request.method,
          url: `${API_BASE}${request.path}`,
          params: request.params,
          data: request.data,
          headers: { Authorization: `Bearer ${credentials.accessToken}` },
        });
      } catch (error) {
        lastError = error;
        const axiosError = error as AxiosError;
        const status = axiosError.response?.status;

        // Expired token: refresh once, then retry with the new one.
        if (status === 401 && !refreshed) {
          refreshed = true;
          const accessToken = await refreshAccessToken(userId);
          credentials = { ...credentials, accessToken };
          continue;
        }

        if (status === 429) {
          const retryAfterHeader = axiosError.response?.headers?.["retry-after"];
          const retryAfterMs =
            Math.max(0, Number.parseInt(String(retryAfterHeader ?? "1"), 10) || 1) *
            1000;

          const isLastAttempt = attempt === MAX_ATTEMPTS - 1;
          if (retryAfterMs > MAX_RETRY_WAIT_MS || isLastAttempt) {
            logger.warn("spotify rate limited, surfacing to client", {
              path: request.path,
              retryAfterMs,
            });
            throw ApiError.tooManyRequests(
              "Spotify is rate limiting this account. Try again shortly.",
            );
          }

          logger.warn("spotify rate limited, retrying", {
            path: request.path,
            retryAfterMs,
            attempt: attempt + 1,
          });
          await sleep(retryAfterMs);
          continue;
        }

        throw error;
      }
    }

    throw lastError;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    recordLatency(
      metricName(request),
      Number(process.hrtime.bigint() - startedAt) / 1e6,
      failed,
    );
  }
};

// ─── Error translation ───────────────────────────────────────────
/**
 * Maps an upstream failure to the status this API should return.
 *
 * Forwarding Spotify's status blindly is wrong — a 401 from Spotify means our
 * stored token is bad, not that the caller's session is invalid, and returning
 * 401 would bounce the user to the login page for the wrong reason.
 */
export const translateSpotifyError = (error: unknown): ApiError => {
  if (error instanceof ApiError) return error;

  if (error instanceof SpotifyNotConfiguredError) {
    return ApiError.serviceUnavailable(
      "Spotify integration is not configured on this server",
    );
  }

  if (isSpotifyNotConnected(error)) {
    return new ApiError(
      409,
      "Spotify account is not connected",
      "SPOTIFY_NOT_CONNECTED",
    );
  }

  const axiosError = error as AxiosError<{ error?: { message?: string } }>;

  if (axiosError.code === "ECONNABORTED" || axiosError.code === "ETIMEDOUT") {
    return ApiError.gatewayTimeout("Spotify did not respond in time");
  }

  const status = axiosError.response?.status;
  const upstreamMessage = axiosError.response?.data?.error?.message;

  if (status === 404) {
    return ApiError.notFound(
      upstreamMessage ||
        "No active Spotify device found. Open Spotify on a device and try again.",
    );
  }
  if (status === 403) {
    return ApiError.forbidden(
      upstreamMessage ||
        "Spotify rejected this action. It may require a Premium account.",
    );
  }
  if (status === 429) {
    return ApiError.tooManyRequests("Spotify is rate limiting this account.");
  }
  if (status === 401) {
    return new ApiError(
      409,
      "Spotify authorization expired. Please reconnect your account.",
      "SPOTIFY_NOT_CONNECTED",
    );
  }

  return ApiError.badGateway(upstreamMessage || "Spotify request failed");
};

// ─── OAuth code exchange ─────────────────────────────────────────
export const exchangeCodeForTokens = async (
  code: string,
): Promise<{ accessToken: string; refreshToken: string }> => {
  assertConfigured();

  const startedAt = process.hrtime.bigint();
  let failed = false;

  try {
    const response = await http.post(
      ACCOUNTS_TOKEN_URL,
      new URLSearchParams({
        code,
        redirect_uri: env.SPOTIFY_REDIRECT_URI as string,
        grant_type: "authorization_code",
      }).toString(),
      {
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: basicAuthHeader(),
        },
      },
    );

    const accessToken = response.data?.access_token as string | undefined;
    const refreshToken = response.data?.refresh_token as string | undefined;

    if (!accessToken || !refreshToken) {
      throw ApiError.badGateway("Spotify returned an incomplete token response");
    }

    return { accessToken, refreshToken };
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    recordLatency(
      "spotify POST /api/token (exchange)",
      Number(process.hrtime.bigint() - startedAt) / 1e6,
      failed,
    );
  }
};

/** True when the user has a usable Spotify link. */
export const hasSpotifyLink = async (userId: string): Promise<boolean> => {
  try {
    await getCredentials(userId);
    return true;
  } catch {
    return false;
  }
};
