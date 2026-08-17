import api from "./apiClient";

export interface TrackSummary {
  id: string;
  name: string;
  artists: string[];
  albumArt: string | null;
  durationMs: number;
}

export interface CurrentTrackResponse {
  isPlaying: boolean;
  spotifyConnected: boolean;
  progressMs?: number;
  item?: TrackSummary;
  lyrics?: string | null;
}

export interface LyricsResponse {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

// ─── Spotify connection ──────────────────────────────────────────
export const getSpotifyLoginUrl = async (): Promise<string> => {
  const { data } = await api.get<{ authUrl: string }>("/spotify/login-url");
  return data.authUrl;
};

export const disconnectSpotify = () => api.post("/spotify/disconnect");

// ─── Player ──────────────────────────────────────────────────────
export const getCurrentTrack = (signal?: AbortSignal) =>
  api.get<CurrentTrackResponse>("/spotify/current-track", { signal });

export const play = (uris?: string[]) => api.post("/spotify/play", { uris });
export const pause = () => api.post("/spotify/pause");
export const next = () => api.post("/spotify/next");
export const previous = () => api.post("/spotify/previous");

export const seek = (positionMs: number) =>
  api.put("/spotify/seek", null, { params: { positionMs: Math.round(positionMs) } });

export const setVolume = (volumePercent: number) =>
  api.put("/spotify/volume", null, {
    params: { volume_percent: Math.round(volumePercent) },
  });

export const setShuffle = (state: boolean) =>
  api.put("/spotify/shuffle", null, { params: { state } });

export const setRepeat = (state: "off" | "context" | "track") =>
  api.put("/spotify/repeat", null, { params: { state } });

export const transferPlayback = (deviceId: string, autoPlay = true) =>
  api.put("/spotify/transfer", { deviceId, play: autoPlay });

export const getDevices = () => api.get("/spotify/devices");
export const getQueue = () => api.get("/spotify/queue");
export const addToQueue = (uri: string) =>
  api.post("/spotify/queue", null, { params: { uri } });

// ─── Data ────────────────────────────────────────────────────────
export const getProfile = () => api.get("/spotify/profile");
export const getTopTracks = () => api.get("/spotify/top-tracks");
export const getRecentlyPlayed = () => api.get("/spotify/recently-played");
export const getPlaylists = () => api.get("/spotify/playlists");
export const getPlaylistTracks = (playlistId: string) =>
  api.get(`/spotify/playlists/${playlistId}`);

export const searchTracks = (query: string) =>
  api.get("/spotify/search", { params: { q: query } });

// ─── Lyrics ──────────────────────────────────────────────────────
export const getLyrics = (
  trackName: string,
  artistName: string,
  spotifyTrackId: string,
  durationMs: number,
) =>
  api.get<LyricsResponse>("/lyrics", {
    params: { trackName, artistName, spotifyTrackId, durationMs },
  });

export const getAllCachedSongs = (includeLyrics = false) =>
  api.get("/lyrics/all", { params: { includeLyrics, limit: 500 } });

export const addManualSong = (trackName: string, artistName: string) =>
  api.post("/lyrics/manual", { trackName, artistName });

// ─── Favorites ───────────────────────────────────────────────────
export interface FavoritePayload {
  spotifyTrackId: string;
  trackName: string;
  artistName: string;
  albumName?: string;
  albumArt?: string;
  trackUri?: string;
  durationMs?: number;
}

export const addFavorite = (payload: FavoritePayload) =>
  api.post("/favorites", payload);

export const removeFavorite = (trackId: string) =>
  api.delete(`/favorites/${trackId}`);

export const getFavorites = (page = 1, limit = 20) =>
  api.get("/favorites", { params: { page, limit } });

export const checkFavorite = (trackId: string) =>
  api.get<{ isFavorited: boolean }>(`/favorites/check/${trackId}`);

/**
 * Resolves favorite status for a whole list in one request.
 *
 * The per-track endpoint was previously called once per row, so rendering a
 * 20-track list opened 20 connections — and browsers allow only six per host,
 * so they completed in several serialised waves.
 */
export const checkFavoritesBatch = async (
  trackIds: string[],
): Promise<Record<string, boolean>> => {
  const unique = Array.from(new Set(trackIds.filter(Boolean)));
  if (unique.length === 0) return {};

  // The endpoint accepts at most 100 ids per call.
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += 100) chunks.push(unique.slice(i, i + 100));

  const responses = await Promise.all(
    chunks.map((trackIds) =>
      api.post<{ favorites: Record<string, boolean> }>("/favorites/check", {
        trackIds,
      }),
    ),
  );

  return Object.assign({}, ...responses.map((r) => r.data.favorites));
};

// ─── Analytics ───────────────────────────────────────────────────
export interface PlayLogPayload {
  spotifyTrackId: string;
  trackName: string;
  artistName: string;
  albumArt?: string;
  durationMs?: number;
}

export const logPlay = (payload: PlayLogPayload) =>
  api.post("/analytics/log", payload);

export const getStats = () => api.get("/analytics/stats");

export const getHistory = (page = 1, limit = 20) =>
  api.get("/analytics/history", { params: { page, limit } });
