import { spotifyRequest } from "./spotifyClient";

export {
  SpotifyNotConnectedError,
  SpotifyNotConfiguredError,
  isSpotifyNotConnected,
  refreshAccessToken,
  spotifyRequest,
  translateSpotifyError,
  exchangeCodeForTokens,
  invalidateCredentials,
  hasSpotifyLink,
} from "./spotifyClient";

/** Retained for compatibility with existing imports. */
export { SpotifyNotConnectedError as SpotifyConnectionError } from "./spotifyClient";

export interface SpotifyArtist {
  name: string;
}

export interface SpotifyImage {
  url: string;
  width?: number;
  height?: number;
}

export interface CurrentlyPlaying {
  is_playing?: boolean;
  progress_ms?: number;
  currently_playing_type?: string;
  item?: {
    id?: string;
    name?: string;
    duration_ms?: number;
    artists?: SpotifyArtist[];
    album?: { name?: string; images?: SpotifyImage[] };
    images?: SpotifyImage[];
  } | null;
}

/**
 * Fetches the user's currently playing item.
 *
 * Spotify answers 204 with an empty body when nothing is playing, which axios
 * surfaces as `data === ""`. Normalising that to null here keeps the shape
 * checks out of every caller.
 */
export const getCurrentlyPlaying = async (
  userId: string,
): Promise<CurrentlyPlaying | null> => {
  const response = await spotifyRequest<CurrentlyPlaying | "">(userId, {
    method: "get",
    path: "/me/player/currently-playing",
  });

  if (response.status === 204 || !response.data) return null;
  return response.data as CurrentlyPlaying;
};
