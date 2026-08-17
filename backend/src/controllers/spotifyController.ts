import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env";
import logger, { serializeError } from "../config/logger";
import User from "../models/User";
import Lyric from "../models/Lyric";
import ApiError from "../utils/ApiError";
import { TOKEN_TYPE } from "../middleware/authMiddleware";
import {
  validatedBody,
  validatedParams,
  validatedQuery,
  spotifyTrackId,
  spotifyUri,
} from "../middleware/validate";
import {
  exchangeCodeForTokens,
  getCurrentlyPlaying,
  invalidateCredentials,
  isSpotifyNotConnected,
  spotifyRequest,
  translateSpotifyError,
} from "../services/spotifyService";

// ─── Scopes ──────────────────────────────────────────────────────
const SCOPES = [
  "user-read-playback-state",
  "user-read-currently-playing",
  "user-read-email",
  "user-read-private",
  "user-modify-playback-state",
  "user-top-read",
  "user-read-recently-played",
  "playlist-read-private",
  "playlist-read-collaborative",
].join(" ");

const userId = (req: Request): string => req.user!.id;

// ─── OAuth state ─────────────────────────────────────────────────
// The state parameter is a signed, short-lived, purpose-tagged token. Signing it
// is what makes the callback resistant to CSRF: an attacker cannot mint a state
// that binds their Spotify account to someone else's user id.
const createSpotifyState = (id: string): string =>
  jwt.sign({ id, typ: TOKEN_TYPE.spotifyState }, env.JWT_SECRET, {
    expiresIn: "10m",
  });

const verifySpotifyState = (state: string): string | null => {
  try {
    const decoded = jwt.verify(state, env.JWT_SECRET) as {
      id?: string;
      typ?: string;
      type?: string;
    };

    // `type` is the legacy claim name; accepted so links opened mid-deploy work.
    const purpose = decoded.typ ?? decoded.type;
    if (purpose !== TOKEN_TYPE.spotifyState || !decoded.id) return null;

    return decoded.id;
  } catch {
    return null;
  }
};

// ─── Schemas ─────────────────────────────────────────────────────
export const seekSchema = z.object({
  positionMs: z.coerce.number().int().min(0).max(24 * 60 * 60 * 1000),
});

export const volumeSchema = z.object({
  volume_percent: z.coerce.number().int().min(0).max(100),
});

export const shuffleSchema = z.object({
  // Accepts "true"/"false" from a query string.
  state: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true"),
});

export const repeatSchema = z.object({
  state: z.enum(["off", "context", "track"]),
});

export const searchSchema = z.object({
  q: z.string().trim().min(1, "Search query is required").max(200),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const playSchema = z.object({
  uris: z.array(spotifyUri).min(1).max(100).optional(),
});

export const queueSchema = z.object({ uri: spotifyUri });

export const transferSchema = z.object({
  deviceId: z.string().trim().min(1).max(100),
  play: z.boolean().optional().default(true),
});

export const playlistParamsSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9]+$/, "Invalid playlist id"),
});

export const callbackSchema = z.object({
  code: z.string().min(1).max(1000).optional(),
  state: z.string().min(1).max(2000).optional(),
  error: z.string().max(200).optional(),
});

// ─── Helpers ─────────────────────────────────────────────────────
/**
 * Read endpoints degrade to an empty result when the user simply has not
 * connected Spotify. That is an expected state for a signed-in user, not a
 * failure, and the UI renders a connect prompt from it. Everything else is a
 * real error and propagates.
 */
const emptyOnDisconnected = <T>(error: unknown, fallback: T, res: Response): T | never => {
  if (isSpotifyNotConnected(error)) {
    res.setHeader("X-Spotify-Connected", "false");
    return fallback;
  }
  throw translateSpotifyError(error);
};

// @desc    Build the Spotify authorization URL
// @route   GET /api/spotify/login-url
export const loginSpotify = async (req: Request, res: Response): Promise<void> => {
  if (!env.spotifyEnabled) {
    throw ApiError.serviceUnavailable(
      "Spotify integration is not configured on this server",
    );
  }

  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.SPOTIFY_CLIENT_ID as string,
    scope: SCOPES,
    redirect_uri: env.SPOTIFY_REDIRECT_URI as string,
    state: createSpotifyState(userId(req)),
  });

  res.json({ authUrl: `https://accounts.spotify.com/authorize?${params}` });
};

// @desc    Handle the OAuth callback
// @route   GET /api/spotify/callback
export const spotifyCallback = async (req: Request, res: Response): Promise<void> => {
  const { code, state, error } = validatedQuery<z.infer<typeof callbackSchema>>(req);
  const redirect = (params: string) =>
    res.redirect(`${env.FRONTEND_URL}/dashboard?${params}`);

  if (error) {
    logger.warn("spotify authorization denied by user", { reason: error });
    return redirect("spotify_error=access_denied");
  }

  const id = state ? verifySpotifyState(state) : null;

  if (!code || !id) {
    logger.warn("spotify callback missing or invalid state");
    return redirect("spotify_error=invalid_state");
  }

  try {
    const { accessToken, refreshToken } = await exchangeCodeForTokens(code);

    const user = await User.findById(id).select(
      "+spotifyAccessToken +spotifyRefreshToken",
    );
    if (!user) return redirect("spotify_error=unknown_user");

    // Assigning through the document (rather than findByIdAndUpdate) runs the
    // pre-save hook that encrypts both tokens before they reach Mongo.
    user.setSpotifyTokens({ accessToken, refreshToken });
    await user.save();

    invalidateCredentials(id);
    logger.info("spotify account connected", { userId: id });

    return redirect("spotify_connected=true");
  } catch (err) {
    logger.error("spotify token exchange failed", { error: serializeError(err) });
    return redirect("spotify_error=exchange_failed");
  }
};

// @desc    Disconnect the Spotify account
// @route   POST /api/spotify/disconnect
export const disconnectSpotify = async (req: Request, res: Response): Promise<void> => {
  const id = userId(req);
  const user = await User.findById(id).select(
    "+spotifyAccessToken +spotifyRefreshToken",
  );

  if (user) {
    user.clearSpotifyTokens();
    await user.save();
    invalidateCredentials(id);
    logger.info("spotify account disconnected", { userId: id });
  }

  res.json({ disconnected: true });
};

// ─── Playback commands ───────────────────────────────────────────
/**
 * Runs a player command and answers 204.
 *
 * The previous implementation collapsed every failure into a bare 500 with an
 * empty body, so the client could not tell "no active device" from a genuine
 * outage. Errors are translated to a faithful status instead.
 */
const command = async (
  req: Request,
  res: Response,
  request: Parameters<typeof spotifyRequest>[1],
): Promise<void> => {
  try {
    await spotifyRequest(userId(req), request);
    res.status(204).send();
  } catch (error) {
    throw translateSpotifyError(error);
  }
};

// @desc    Play / resume
// @route   POST /api/spotify/play
export const playTrack = async (req: Request, res: Response): Promise<void> => {
  const { uris } = validatedBody<z.infer<typeof playSchema>>(req);
  const id = userId(req);
  const data = uris ? { uris } : undefined;

  try {
    await spotifyRequest(id, { method: "put", path: "/me/player/play", data });
    res.status(204).send();
    return;
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status;

    // 404 means no device currently holds playback. Rather than fail, adopt an
    // idle device — this is the difference between "nothing happens" and the
    // music starting on the user's phone.
    if (status !== 404) throw translateSpotifyError(error);
  }

  try {
    const devices = await spotifyRequest<{
      devices: Array<{ id: string; name: string; is_restricted?: boolean }>;
    }>(id, { method: "get", path: "/me/player/devices" });

    const usable = (devices.data.devices ?? []).filter(
      (device) => device.id && !device.is_restricted,
    );

    if (usable.length === 0) {
      throw ApiError.notFound(
        "No Spotify devices found. Open Spotify on your phone or laptop and try again.",
      );
    }

    logger.info("activating idle spotify device", { device: usable[0].name });

    await spotifyRequest(id, {
      method: "put",
      path: "/me/player/play",
      params: { device_id: usable[0].id },
      data,
    });

    res.status(204).send();
  } catch (error) {
    throw translateSpotifyError(error);
  }
};

export const pauseTrack = (req: Request, res: Response) =>
  command(req, res, { method: "put", path: "/me/player/pause" });

export const nextTrack = (req: Request, res: Response) =>
  command(req, res, { method: "post", path: "/me/player/next" });

export const previousTrack = (req: Request, res: Response) =>
  command(req, res, { method: "post", path: "/me/player/previous" });

// @desc    Seek within the current track
// @route   PUT /api/spotify/seek
export const seekTrack = (req: Request, res: Response) => {
  const { positionMs } = validatedQuery<z.infer<typeof seekSchema>>(req);
  return command(req, res, {
    method: "put",
    path: "/me/player/seek",
    params: { position_ms: positionMs },
  });
};

// @desc    Set volume
// @route   PUT /api/spotify/volume
export const setVolume = (req: Request, res: Response) => {
  const { volume_percent } = validatedQuery<z.infer<typeof volumeSchema>>(req);
  return command(req, res, {
    method: "put",
    path: "/me/player/volume",
    params: { volume_percent },
  });
};

// @desc    Toggle shuffle
// @route   PUT /api/spotify/shuffle
export const setShuffle = (req: Request, res: Response) => {
  const { state } = validatedQuery<z.infer<typeof shuffleSchema>>(req);
  return command(req, res, {
    method: "put",
    path: "/me/player/shuffle",
    params: { state },
  });
};

// @desc    Set repeat mode
// @route   PUT /api/spotify/repeat
export const setRepeat = (req: Request, res: Response) => {
  const { state } = validatedQuery<z.infer<typeof repeatSchema>>(req);
  return command(req, res, {
    method: "put",
    path: "/me/player/repeat",
    params: { state },
  });
};

// @desc    Transfer playback to another device
// @route   PUT /api/spotify/transfer
export const transferPlayback = (req: Request, res: Response) => {
  const { deviceId, play } = validatedBody<z.infer<typeof transferSchema>>(req);
  return command(req, res, {
    method: "put",
    path: "/me/player",
    data: { device_ids: [deviceId], play },
  });
};

// @desc    Add a track to the queue
// @route   POST /api/spotify/queue
export const addToQueue = (req: Request, res: Response) => {
  const { uri } = validatedQuery<z.infer<typeof queueSchema>>(req);
  return command(req, res, {
    method: "post",
    path: "/me/player/queue",
    params: { uri },
  });
};

// ─── Reads ───────────────────────────────────────────────────────
// A missing image is rendered by the client; pointing at a defunct placeholder
// host only produced a broken image plus a failed DNS lookup per track.
const pickAlbumArt = (item: {
  album?: { images?: Array<{ url: string }> };
  images?: Array<{ url: string }>;
}): string | null => item.album?.images?.[0]?.url ?? item.images?.[0]?.url ?? null;

// @desc    Currently playing track, with cached lyrics when available
// @route   GET /api/spotify/current-track
export const getCurrentTrack = async (req: Request, res: Response): Promise<void> => {
  const id = userId(req);

  let playback;
  try {
    playback = await getCurrentlyPlaying(id);
  } catch (error) {
    if (isSpotifyNotConnected(error)) {
      res.json({ isPlaying: false, spotifyConnected: false });
      return;
    }
    throw translateSpotifyError(error);
  }

  if (!playback?.item || playback.currently_playing_type === "ad") {
    res.json({ isPlaying: false, spotifyConnected: true });
    return;
  }

  const item = playback.item;
  const trackId = item.id ?? "";

  // Cached lyrics ride along so the common case needs no second round trip.
  // A miss deliberately does not fetch here — that would put an external API
  // call on the critical path of a poll that runs every few seconds.
  const cached = trackId
    ? await Lyric.findOne({ spotifyTrackId: trackId })
        .select("syncedLyrics")
        .lean<{ syncedLyrics?: string | null }>()
    : null;

  res.json({
    isPlaying: Boolean(playback.is_playing),
    spotifyConnected: true,
    progressMs: playback.progress_ms ?? 0,
    item: {
      id: trackId,
      name: item.name ?? "Unknown track",
      artists: item.artists?.length
        ? item.artists.map((artist) => artist.name)
        : ["Unknown artist"],
      albumArt: pickAlbumArt(item),
      durationMs: item.duration_ms ?? 0,
    },
    lyrics: cached?.syncedLyrics ?? null,
  });
};

// @desc    Spotify profile of the linked account
// @route   GET /api/spotify/profile
export const getUserProfile = async (req: Request, res: Response): Promise<void> => {
  try {
    const response = await spotifyRequest(userId(req), { method: "get", path: "/me" });
    res.json(response.data);
  } catch (error) {
    res.json(emptyOnDisconnected(error, null, res));
  }
};

// @desc    Top tracks
// @route   GET /api/spotify/top-tracks
export const getTopTracks = async (req: Request, res: Response): Promise<void> => {
  try {
    const response = await spotifyRequest<{ items: unknown[] }>(userId(req), {
      method: "get",
      path: "/me/top/tracks",
      params: { limit: 10, time_range: "short_term" },
    });
    res.json(response.data.items ?? []);
  } catch (error) {
    res.json(emptyOnDisconnected(error, [], res));
  }
};

// @desc    Recently played
// @route   GET /api/spotify/recently-played
export const getRecentlyPlayed = async (req: Request, res: Response): Promise<void> => {
  try {
    const response = await spotifyRequest<{ items: unknown[] }>(userId(req), {
      method: "get",
      path: "/me/player/recently-played",
      params: { limit: 10 },
    });
    res.json(response.data.items ?? []);
  } catch (error) {
    res.json(emptyOnDisconnected(error, [], res));
  }
};

// @desc    User playlists
// @route   GET /api/spotify/playlists
export const getUserPlaylists = async (req: Request, res: Response): Promise<void> => {
  try {
    const response = await spotifyRequest<{ items: unknown[] }>(userId(req), {
      method: "get",
      path: "/me/playlists",
      params: { limit: 50 },
    });
    res.json(response.data.items ?? []);
  } catch (error) {
    res.json(emptyOnDisconnected(error, [], res));
  }
};

// @desc    Search the Spotify catalogue
// @route   GET /api/spotify/search
export const searchSpotify = async (req: Request, res: Response): Promise<void> => {
  const { q, limit } = validatedQuery<z.infer<typeof searchSchema>>(req);

  try {
    const response = await spotifyRequest<{ tracks?: { items: unknown[] } }>(
      userId(req),
      {
        method: "get",
        path: "/search",
        params: { q, type: "track", limit },
      },
    );
    res.json(response.data.tracks?.items ?? []);
  } catch (error) {
    res.json(emptyOnDisconnected(error, [], res));
  }
};

// @desc    Tracks of one playlist
// @route   GET /api/spotify/playlists/:id
export const getPlaylistTracks = async (req: Request, res: Response): Promise<void> => {
  const { id } = validatedParams<z.infer<typeof playlistParamsSchema>>(req);

  try {
    const response = await spotifyRequest<{
      name?: string;
      tracks?: { items?: Array<{ track: unknown }> };
    }>(userId(req), {
      method: "get",
      path: `/playlists/${id}`,
      params: {
        fields:
          "name,tracks.items(track(id,name,uri,artists(name),album(name,images),duration_ms))",
      },
    });

    res.json({
      name: response.data.name ?? "",
      // Spotify yields null tracks for items removed or unavailable in the
      // user's market; passing those through crashes the client's list render.
      tracks: (response.data.tracks?.items ?? []).filter(
        (entry) => entry && entry.track,
      ),
    });
  } catch (error) {
    res.json(emptyOnDisconnected(error, { name: "", tracks: [] }, res));
  }
};

// @desc    Available playback devices
// @route   GET /api/spotify/devices
export const getDevices = async (req: Request, res: Response): Promise<void> => {
  try {
    const response = await spotifyRequest<{ devices: unknown[] }>(userId(req), {
      method: "get",
      path: "/me/player/devices",
    });
    res.json(response.data.devices ?? []);
  } catch (error) {
    res.json(emptyOnDisconnected(error, [], res));
  }
};

// @desc    Playback queue
// @route   GET /api/spotify/queue
export const getQueue = async (req: Request, res: Response): Promise<void> => {
  try {
    const response = await spotifyRequest(userId(req), {
      method: "get",
      path: "/me/player/queue",
    });
    res.json(response.data);
  } catch (error) {
    res.json(emptyOnDisconnected(error, { currently_playing: null, queue: [] }, res));
  }
};

export { spotifyTrackId };
