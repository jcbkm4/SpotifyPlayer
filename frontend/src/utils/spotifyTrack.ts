/**
 * Defensive normalisation for Spotify track payloads.
 *
 * Spotify's responses are not as uniform as the happy path suggests: playlists
 * contain `null` entries for tracks removed or unavailable in the user's market,
 * local files carry no `album`, podcast episodes carry no `artists`, and the
 * `images` array is frequently shorter than three entries. Reading
 * `track.album.images[2].url` or `track.artists[0].name` directly — as the list
 * views used to — throws and takes down the whole page render.
 *
 * Everything from the API passes through here first.
 */

export interface RawSpotifyTrack {
  id?: string;
  name?: string;
  uri?: string;
  duration_ms?: number;
  artists?: Array<{ name?: string } | null> | null;
  album?: {
    name?: string;
    images?: Array<{ url?: string; width?: number } | null> | null;
  } | null;
  images?: Array<{ url?: string } | null> | null;
}

export interface NormalizedTrack {
  id: string;
  name: string;
  uri: string;
  artistNames: string[];
  artistLabel: string;
  albumName: string;
  /** Largest available image, or null. */
  albumArt: string | null;
  /** Smallest available image, for list rows. */
  albumArtThumb: string | null;
  durationMs: number;
}

const firstUrl = (
  images: Array<{ url?: string } | null> | null | undefined,
  fromEnd = false,
): string | null => {
  if (!Array.isArray(images)) return null;
  const list = fromEnd ? [...images].reverse() : images;
  for (const image of list) {
    if (image?.url) return image.url;
  }
  return null;
};

export const normalizeTrack = (raw: RawSpotifyTrack | null | undefined): NormalizedTrack | null => {
  if (!raw || typeof raw !== "object" || !raw.id) return null;

  const artistNames = Array.isArray(raw.artists)
    ? raw.artists.map((artist) => artist?.name).filter((n): n is string => Boolean(n))
    : [];

  const images = raw.album?.images ?? raw.images ?? null;

  return {
    id: raw.id,
    name: raw.name || "Unknown track",
    uri: raw.uri || "",
    artistNames,
    artistLabel: artistNames.length ? artistNames.join(", ") : "Unknown artist",
    albumName: raw.album?.name || "",
    albumArt: firstUrl(images),
    // Spotify orders images largest-first, so the last entry is the thumbnail.
    albumArtThumb: firstUrl(images, true),
    durationMs: typeof raw.duration_ms === "number" ? raw.duration_ms : 0,
  };
};

/** Normalises a list, dropping anything unusable rather than throwing. */
export const normalizeTracks = (
  raw: Array<RawSpotifyTrack | null | undefined> | null | undefined,
): NormalizedTrack[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeTrack)
    .filter((track): track is NormalizedTrack => track !== null);
};

export type PlayedTrack = NormalizedTrack & { playedAt?: string };

/** Recently-played and playlist endpoints wrap the track in an envelope. */
export const normalizeTrackEnvelopes = (
  raw: Array<{ track?: RawSpotifyTrack | null; played_at?: string } | null> | null | undefined,
): PlayedTrack[] => {
  if (!Array.isArray(raw)) return [];

  return raw
    .map((entry): PlayedTrack | null => {
      const track = normalizeTrack(entry?.track);
      return track ? { ...track, playedAt: entry?.played_at } : null;
    })
    .filter((entry): entry is PlayedTrack => entry !== null);
};

export const toFavoritePayload = (track: NormalizedTrack) => ({
  spotifyTrackId: track.id,
  trackName: track.name,
  artistName: track.artistNames[0] ?? "Unknown artist",
  albumName: track.albumName,
  albumArt: track.albumArt ?? "",
  trackUri: track.uri,
  durationMs: track.durationMs,
});

export const toPlayLogPayload = (track: NormalizedTrack) => ({
  spotifyTrackId: track.id,
  trackName: track.name,
  artistName: track.artistNames[0] ?? "Unknown artist",
  albumArt: track.albumArt ?? "",
  durationMs: track.durationMs,
});
