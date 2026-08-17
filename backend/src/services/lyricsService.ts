import axios, { AxiosError } from "axios";
import { env } from "../config/env";
import logger, { serializeError } from "../config/logger";
import { recordLatency } from "../config/metrics";
import Lyric, { ILyric } from "../models/Lyric";

const LRCLIB_API = "https://lrclib.net/api/get";

const http = axios.create({
  timeout: env.LYRICS_TIMEOUT_MS,
  headers: {
    // lrclib asks clients to identify themselves.
    "User-Agent": "SpotifyPlayer/1.0 (https://github.com/)",
  },
});

/**
 * Negative-result cache.
 *
 * A track with no lyrics upstream was previously re-fetched on every poll,
 * because only *successful* lookups were persisted. The player asks again every
 * few seconds, so each unmatched track meant a steady stream of pointless
 * outbound requests. Misses are remembered in-process for a while instead.
 */
const missCache = new Map<string, number>();
const MISS_TTL_MS = 10 * 60 * 1000;
const MAX_MISSES = 1_000;

const rememberMiss = (trackId: string): void => {
  if (missCache.size >= MAX_MISSES) {
    const oldest = missCache.keys().next().value;
    if (oldest) missCache.delete(oldest);
  }
  missCache.set(trackId, Date.now());
};

const isKnownMiss = (trackId: string): boolean => {
  const at = missCache.get(trackId);
  if (at === undefined) return false;
  if (Date.now() - at > MISS_TTL_MS) {
    missCache.delete(trackId);
    return false;
  }
  return true;
};

export const clearLyricsMissCache = (): void => missCache.clear();

export interface LyricsLookup {
  trackName: string;
  artistName: string;
  spotifyTrackId: string;
  durationMs?: number;
}

/**
 * Returns cached lyrics, or fetches and caches them.
 *
 * Resolves to null when the provider has no match — an expected outcome, not an
 * error, so callers translate it to a 404 rather than a 500.
 */
export const getLyrics = async ({
  trackName,
  artistName,
  spotifyTrackId,
  durationMs,
}: LyricsLookup): Promise<ILyric | null> => {
  const cached = await Lyric.findOne({ spotifyTrackId }).lean<ILyric>();
  if (cached) return cached;

  if (isKnownMiss(spotifyTrackId)) return null;

  const startedAt = process.hrtime.bigint();
  let failed = false;

  try {
    const response = await http.get(LRCLIB_API, {
      params: {
        track_name: trackName,
        artist_name: artistName,
        // lrclib matches far more accurately with a duration, but it is
        // optional — sending NaN (the old `Number(undefined)`) poisoned it.
        ...(Number.isFinite(durationMs) && (durationMs as number) > 0
          ? { duration: Math.round((durationMs as number) / 1000) }
          : {}),
      },
    });

    const { syncedLyrics, plainLyrics } = response.data ?? {};

    if (!syncedLyrics && !plainLyrics) {
      rememberMiss(spotifyTrackId);
      return null;
    }

    // Upsert rather than create: two concurrent lookups for the same track
    // would otherwise race and one would throw a duplicate-key error.
    const saved = await Lyric.findOneAndUpdate(
      { spotifyTrackId },
      {
        $setOnInsert: {
          spotifyTrackId,
          trackName,
          artistName,
          syncedLyrics: syncedLyrics ?? null,
          plainLyrics: plainLyrics ?? null,
          isManual: false,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean<ILyric>();

    return saved;
  } catch (error) {
    failed = true;
    const status = (error as AxiosError).response?.status;

    // 404 from lrclib means "no lyrics for this track" — a normal answer.
    if (status === 404) {
      rememberMiss(spotifyTrackId);
      return null;
    }

    logger.warn("lyrics provider request failed", {
      trackName,
      artistName,
      error: serializeError(error),
    });
    return null;
  } finally {
    recordLatency(
      "lyrics GET lrclib/api/get",
      Number(process.hrtime.bigint() - startedAt) / 1e6,
      failed,
    );
  }
};

export default getLyrics;
