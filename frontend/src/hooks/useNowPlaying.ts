import { useCallback, useEffect, useRef, useState } from "react";
import {
  getCurrentTrack,
  CurrentTrackResponse,
  TrackSummary,
} from "../services/spotifyService";

/**
 * Owns the "what is playing right now" polling loop.
 *
 * Extracted from the player component because the lifecycle rules are subtle
 * and were getting them wrong in two places: intervals that outlived the
 * component, rejections with no handler, and a burst mode aggressive enough to
 * get the account rate limited by Spotify.
 */

/** Steady-state poll. Fast enough to feel live, slow enough to stay in quota. */
const IDLE_POLL_MS = 3000;

/**
 * After a transport command the track changes within a second or so, and a
 * short burst of quicker polls makes the UI feel immediate.
 *
 * The previous burst ran every 300ms for 15 attempts. Each tick is a full
 * backend → Mongo → Spotify round trip, so three quick skips produced ~45
 * upstream calls in five seconds and reliably tripped Spotify's rate limiter.
 * These values keep the responsiveness and cost about a fifth as many calls.
 */
const BURST_POLL_MS = 700;
const BURST_ATTEMPTS = 6;

/** Backoff ceiling after repeated failures, so a dead backend is not hammered. */
const MAX_BACKOFF_MS = 30000;

export interface NowPlayingState {
  track: CurrentTrackResponse | null;
  item: TrackSummary | null;
  isPlaying: boolean;
  spotifyConnected: boolean;
  isLoading: boolean;
  error: string | null;
}

interface Options {
  enabled?: boolean;
  onTrackChange?: (item: TrackSummary, lyrics: string | null) => void;
}

export const useNowPlaying = ({ enabled = true, onTrackChange }: Options = {}) => {
  const [state, setState] = useState<NowPlayingState>({
    track: null,
    item: null,
    isPlaying: false,
    spotifyConnected: true,
    isLoading: true,
    error: null,
  });

  const mounted = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const trackIdRef = useRef<string>("");
  const failureCountRef = useRef(0);
  const burstRemainingRef = useRef(0);

  // Held in a ref so changing the callback does not restart the poll loop.
  const onTrackChangeRef = useRef(onTrackChange);
  useEffect(() => {
    onTrackChangeRef.current = onTrackChange;
  }, [onTrackChange]);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const poll = useCallback(async () => {
    if (!mounted.current || !enabled) return;

    // Supersede any request still in flight so a slow response cannot land
    // after a newer one and rewind the UI.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    let nextDelay = IDLE_POLL_MS;

    try {
      const { data } = await getCurrentTrack(controller.signal);
      if (!mounted.current) return;

      failureCountRef.current = 0;

      const changed = Boolean(data.item && data.item.id !== trackIdRef.current);
      if (data.item) trackIdRef.current = data.item.id;

      setState({
        track: data,
        item: data.item ?? null,
        isPlaying: Boolean(data.isPlaying),
        spotifyConnected: data.spotifyConnected !== false,
        isLoading: false,
        error: null,
      });

      if (changed && data.item) {
        burstRemainingRef.current = 0; // target reached, stop bursting
        onTrackChangeRef.current?.(data.item, data.lyrics ?? null);
      }

      if (burstRemainingRef.current > 0) {
        burstRemainingRef.current -= 1;
        nextDelay = BURST_POLL_MS;
      }
    } catch (error) {
      if (controller.signal.aborted || !mounted.current) return;

      // Every failure mode is handled here. Previously this ran inside a bare
      // `setInterval` with no try/catch, so a single network blip produced an
      // unhandled rejection while the interval kept firing.
      failureCountRef.current += 1;
      nextDelay = Math.min(
        IDLE_POLL_MS * 2 ** Math.min(failureCountRef.current, 4),
        MAX_BACKOFF_MS,
      );

      setState((prev) => ({
        ...prev,
        isLoading: false,
        error:
          failureCountRef.current > 2
            ? "Lost connection to the player. Retrying…"
            : null,
      }));
    }

    if (mounted.current && enabled) {
      clearTimer();
      timerRef.current = setTimeout(() => void poll(), nextDelay);
    }
  }, [enabled, clearTimer]);

  /** Polls faster briefly, after a command that should change the track. */
  const burst = useCallback(() => {
    burstRemainingRef.current = BURST_ATTEMPTS;
    clearTimer();
    timerRef.current = setTimeout(() => void poll(), BURST_POLL_MS);
  }, [poll, clearTimer]);

  useEffect(() => {
    mounted.current = true;
    if (enabled) void poll();

    // The cleanup the previous implementation was missing entirely: without it
    // navigating away from the player left the loop running against the API and
    // setting state on an unmounted component.
    return () => {
      mounted.current = false;
      clearTimer();
      abortRef.current?.abort();
    };
  }, [enabled, poll, clearTimer]);

  // Polling a hidden tab wastes quota and battery for a UI nobody is watching.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && mounted.current && enabled) {
        clearTimer();
        void poll();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [poll, clearTimer, enabled]);

  /** Applies an expected change immediately, before the server confirms it. */
  const applyOptimistic = useCallback((patch: Partial<NowPlayingState>) => {
    setState((prev) => ({ ...prev, ...patch }));
  }, []);

  return { ...state, refresh: poll, burst, applyOptimistic };
};

export default useNowPlaying;
