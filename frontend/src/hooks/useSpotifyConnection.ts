import { useCallback, useEffect, useRef, useState } from "react";
import { getProfile } from "../services/spotifyService";

export interface SpotifyProfile {
  display_name?: string;
  email?: string;
  images?: { url: string }[];
  product?: string;
  country?: string;
  followers?: { total: number };
  external_urls?: { spotify: string };
}

interface UseSpotifyConnectionResult {
  profile: SpotifyProfile | null;
  spotifyConnected: boolean;
  loading: boolean;
  refresh: () => Promise<void>;
}

export const useSpotifyConnection = (
  enabled: boolean = true,
): UseSpotifyConnectionResult => {
  const [profile, setProfile] = useState<SpotifyProfile | null>(null);
  const [spotifyConnected, setSpotifyConnected] = useState(false);
  const [loading, setLoading] = useState(enabled);

  // Guards against a response arriving after unmount, which React warns about
  // and which can overwrite state belonging to a newer request.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) {
      setProfile(null);
      setSpotifyConnected(false);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const { data } = await getProfile();
      const connected = Boolean((data as SpotifyProfile)?.display_name);

      if (!mounted.current) return;
      setProfile(connected ? (data as SpotifyProfile) : null);
      setSpotifyConnected(connected);
    } catch {
      if (!mounted.current) return;
      setProfile(null);
      setSpotifyConnected(false);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { profile, spotifyConnected, loading, refresh };
};

export default useSpotifyConnection;
