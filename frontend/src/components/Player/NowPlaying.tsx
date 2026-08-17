import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Typography,
  Paper,
  Card,
  CardContent,
  CardMedia,
  IconButton,
  CircularProgress,
  Slider,
  Tooltip,
  Alert,
} from "@mui/material";
import {
  PlayArrow,
  Pause,
  SkipNext,
  SkipPrevious,
  Favorite,
  FavoriteBorder,
  Shuffle,
  Repeat,
  RepeatOne,
  VolumeUp,
  VolumeDown,
  VolumeMute,
  VolumeOff,
  MusicNote,
} from "@mui/icons-material";
import {
  getLyrics,
  play,
  pause,
  next,
  previous,
  seek,
  setShuffle,
  setRepeat,
  setVolume as setVolumeApi,
  addFavorite,
  removeFavorite,
  checkFavorite,
  logPlay,
  getDevices,
  TrackSummary,
} from "../../services/spotifyService";
import { errorMessage } from "../../services/apiClient";
import { parseLRC, LyricLine } from "../../utils/lyricsParser";
import useNowPlaying from "../../hooks/useNowPlaying";
import LyricsBox from "./LyricsBox";

/** Offsets the round-trip lag between Spotify's clock and ours. */
const LATENCY_COMPENSATION_MS = 1000;
/** How far local and reported progress may drift before we snap to the server. */
const PROGRESS_RESYNC_THRESHOLD_MS = 1500;

const formatTime = (ms: number): string => {
  const safe = Math.max(0, ms);
  const minutes = Math.floor(safe / 60000);
  const seconds = Math.floor((safe % 60000) / 1000);
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
};

type RepeatMode = "off" | "context" | "track";

const NowPlaying: React.FC = () => {
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [lyricsStatus, setLyricsStatus] = useState<"idle" | "loading" | "none">("idle");
  const [smoothProgress, setSmoothProgress] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubValue, setScrubValue] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);

  const [isFavorited, setIsFavorited] = useState(false);
  const [shuffleOn, setShuffleOn] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  const [volume, setVolume] = useState(50);
  const [showVolume, setShowVolume] = useState(false);

  const progressRef = useRef(0);
  const volumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lyricsRequestRef = useRef(0);
  const loggedTrackRef = useRef("");
  const isScrubbingRef = useRef(false);

  useEffect(() => {
    progressRef.current = smoothProgress;
  }, [smoothProgress]);

  useEffect(() => {
    isScrubbingRef.current = isScrubbing;
  }, [isScrubbing]);

  // ─── Lyrics for a newly started track ──────────────────────────
  const loadLyrics = useCallback(async (item: TrackSummary, inlineLyrics: string | null) => {
    // A stale response from the previous track must not overwrite the current
    // one; only the newest request is allowed to apply its result.
    const requestId = ++lyricsRequestRef.current;

    if (inlineLyrics) {
      setLyrics(parseLRC(inlineLyrics));
      setLyricsStatus("idle");
      return;
    }

    setLyrics([]);
    setLyricsStatus("loading");

    try {
      const { data } = await getLyrics(
        item.name,
        item.artists[0] ?? "",
        item.id,
        item.durationMs,
      );
      if (requestId !== lyricsRequestRef.current) return;

      if (data?.syncedLyrics) {
        setLyrics(parseLRC(data.syncedLyrics));
        setLyricsStatus("idle");
      } else {
        setLyricsStatus("none");
      }
    } catch {
      if (requestId !== lyricsRequestRef.current) return;
      setLyricsStatus("none");
    }
  }, []);

  const handleTrackChange = useCallback(
    (item: TrackSummary, inlineLyrics: string | null) => {
      void loadLyrics(item, inlineLyrics);

      checkFavorite(item.id)
        .then(({ data }) => setIsFavorited(data.isFavorited))
        .catch(() => setIsFavorited(false));

      // The server also deduplicates, but skipping the request entirely when we
      // already logged this track saves a round trip on every remount.
      if (loggedTrackRef.current !== item.id) {
        loggedTrackRef.current = item.id;
        logPlay({
          spotifyTrackId: item.id,
          trackName: item.name,
          artistName: item.artists[0] ?? "Unknown artist",
          albumArt: item.albumArt ?? "",
          durationMs: item.durationMs,
        }).catch(() => undefined);
      }
    },
    [loadLyrics],
  );

  const { item, isPlaying, isLoading, error, track, burst, refresh, applyOptimistic } =
    useNowPlaying({ onTrackChange: handleTrackChange });

  // ─── Progress ──────────────────────────────────────────────────
  // Snap to the server's position only when local drift is meaningful,
  // otherwise the bar visibly jumps on every poll.
  useEffect(() => {
    if (isScrubbingRef.current || track?.progressMs === undefined) return;

    const estimated = track.progressMs + LATENCY_COMPENSATION_MS;
    if (Math.abs(progressRef.current - estimated) > PROGRESS_RESYNC_THRESHOLD_MS) {
      setSmoothProgress(estimated);
    }
  }, [track?.progressMs, track?.item?.id]);

  useEffect(() => {
    if (!isPlaying || isScrubbing) return;
    const timer = setInterval(() => setSmoothProgress((p) => p + 500), 500);
    return () => clearInterval(timer);
  }, [isPlaying, isScrubbing]);

  // ─── Initial playback settings ─────────────────────────────────
  // Shuffle, repeat and volume used to start at hard-coded defaults, so the
  // controls showed "off / 50%" regardless of the device's real state and the
  // first click could toggle a setting to the value it already had.
  useEffect(() => {
    let cancelled = false;

    getDevices()
      .then(({ data }) => {
        if (cancelled || !Array.isArray(data)) return;
        const active = data.find((device: { is_active?: boolean }) => device.is_active);
        if (active && typeof active.volume_percent === "number") {
          setVolume(active.volume_percent);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, []);

  // ─── Timer cleanup ─────────────────────────────────────────────
  // The debounce timer previously survived unmount and fired a volume request
  // for a player that no longer existed.
  useEffect(
    () => () => {
      if (volumeTimerRef.current) clearTimeout(volumeTimerRef.current);
    },
    [],
  );

  // ─── Command helpers ───────────────────────────────────────────
  const runCommand = useCallback(
    async (action: () => Promise<unknown>, onSuccess?: () => void) => {
      setActionError(null);
      try {
        await action();
        onSuccess?.();
      } catch (err) {
        // Real messages now: the backend distinguishes "no active device" from
        // a genuine failure instead of returning a bare 500 for everything.
        setActionError(errorMessage(err, "That action failed. Please try again."));
      }
    },
    [],
  );

  const handlePlayPause = () =>
    runCommand(
      () => (isPlaying ? pause() : play()),
      () => {
        applyOptimistic({ isPlaying: !isPlaying });
        burst();
      },
    );

  const handleNext = () =>
    runCommand(next, () => {
      setLyrics([]);
      setLyricsStatus("loading");
      burst();
    });

  const handlePrev = () =>
    runCommand(previous, () => {
      setLyrics([]);
      setLyricsStatus("loading");
      burst();
    });

  const handleScrubChange = (_: Event, value: number | number[]) => {
    setIsScrubbing(true);
    setScrubValue(value as number);
    setSmoothProgress(value as number);
  };

  const handleScrubCommit = (
    _: Event | React.SyntheticEvent,
    value: number | number[],
  ) => {
    const positionMs = value as number;
    setSmoothProgress(positionMs);
    setIsScrubbing(false);
    void runCommand(() => seek(positionMs), refresh);
  };

  const handleLyricClick = (startTime: number) => {
    setSmoothProgress(startTime);
    void runCommand(() => seek(startTime), refresh);
  };

  const handleToggleFavorite = () => {
    if (!item) return;
    const wasFavorited = isFavorited;

    // Optimistic: the heart responds instantly and reverts if the call fails.
    setIsFavorited(!wasFavorited);

    void runCommand(
      () =>
        wasFavorited
          ? removeFavorite(item.id)
          : addFavorite({
              spotifyTrackId: item.id,
              trackName: item.name,
              artistName: item.artists[0] ?? "Unknown artist",
              albumArt: item.albumArt ?? "",
              durationMs: item.durationMs,
            }),
    ).catch(() => setIsFavorited(wasFavorited));
  };

  const handleToggleShuffle = () => {
    const nextState = !shuffleOn;
    setShuffleOn(nextState);
    void runCommand(() => setShuffle(nextState)).catch(() => setShuffleOn(!nextState));
  };

  const handleCycleRepeat = () => {
    const order: Record<RepeatMode, RepeatMode> = {
      off: "context",
      context: "track",
      track: "off",
    };
    const nextState = order[repeatMode];
    const previousState = repeatMode;

    setRepeatMode(nextState);
    void runCommand(() => setRepeat(nextState)).catch(() => setRepeatMode(previousState));
  };

  const handleVolumeChange = (_: Event, value: number | number[]) => {
    const level = value as number;
    setVolume(level);

    if (volumeTimerRef.current) clearTimeout(volumeTimerRef.current);
    volumeTimerRef.current = setTimeout(() => {
      setVolumeApi(level).catch(() => {
        // Many devices (and all free accounts) reject volume control.
      });
    }, 300);
  };

  const VolumeIcon =
    volume === 0 ? VolumeOff : volume < 30 ? VolumeMute : volume < 70 ? VolumeDown : VolumeUp;

  // ─── Render ────────────────────────────────────────────────────
  if (isLoading) {
    return (
      <Box sx={{ display: "flex", justifyContent: "center", alignItems: "center", height: 400, gap: 4 }}>
        <CircularProgress color="primary" />
        <Typography variant="h6" color="text.secondary">
          Syncing player…
        </Typography>
      </Box>
    );
  }

  if (!item) {
    return (
      <Box sx={{ textAlign: "center", py: 10 }}>
        <MusicNote sx={{ fontSize: 56, color: "#535353", mb: 2 }} />
        <Typography variant="h6" color="text.secondary" gutterBottom>
          Nothing is playing right now
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Start a track in Spotify on any device and it will appear here.
        </Typography>
        {error && (
          <Alert severity="warning" sx={{ mt: 3, maxWidth: 420, mx: "auto" }}>
            {error}
          </Alert>
        )}
      </Box>
    );
  }

  const { name, artists, albumArt, durationMs } = item;
  const progressValue = isScrubbing ? scrubValue : smoothProgress;

  return (
    <Box
      sx={{
        display: "flex",
        gap: 6,
        flexDirection: { xs: "column", md: "row" },
        justifyContent: "center",
        alignItems: "flex-start",
      }}
    >
      <Card
        sx={{
          width: 300,
          borderRadius: 8,
          background: "rgba(255, 255, 255, 0.05)",
          backdropFilter: "blur(20px)",
          border: "1px solid rgba(255, 255, 255, 0.1)",
          boxShadow: "0 8px 32px 0 rgba(0, 0, 0, 0.37)",
          flexShrink: 0,
        }}
      >
        {albumArt ? (
          <CardMedia
            component="img"
            sx={{ width: "100%", aspectRatio: "1/1" }}
            image={albumArt}
            alt={`${name} album art`}
          />
        ) : (
          <Box
            sx={{
              width: "100%",
              aspectRatio: "1/1",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              bgcolor: "rgba(255,255,255,0.04)",
            }}
          >
            <MusicNote sx={{ fontSize: 64, color: "#535353" }} />
          </Box>
        )}

        <CardContent sx={{ textAlign: "left" }}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="h6" fontWeight="bold" noWrap sx={{ color: "white" }}>
                {name}
              </Typography>
              <Typography variant="body2" color="text.secondary" noWrap>
                {artists.join(", ")}
              </Typography>
            </Box>
            <Tooltip title={isFavorited ? "Remove from favorites" : "Add to favorites"}>
              <IconButton
                onClick={handleToggleFavorite}
                aria-label={isFavorited ? "Remove from favorites" : "Add to favorites"}
                sx={{
                  ml: 1,
                  color: isFavorited ? "#1DB954" : "rgba(255,255,255,0.5)",
                  transition: "0.2s",
                  "&:hover": { transform: "scale(1.2)" },
                }}
              >
                {isFavorited ? <Favorite /> : <FavoriteBorder />}
              </IconButton>
            </Tooltip>
          </Box>
        </CardContent>

        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", pb: 1, gap: 0.5 }}>
          <Tooltip title={shuffleOn ? "Shuffle on" : "Shuffle off"}>
            <IconButton
              onClick={handleToggleShuffle}
              aria-label="Toggle shuffle"
              sx={{ color: shuffleOn ? "#1DB954" : "rgba(255,255,255,0.4)", "&:hover": { color: "#1DB954" } }}
            >
              <Shuffle fontSize="small" />
            </IconButton>
          </Tooltip>
          <IconButton onClick={handlePrev} aria-label="Previous track" sx={{ color: "white", "&:hover": { color: "#1DB954" } }}>
            <SkipPrevious />
          </IconButton>
          <IconButton
            onClick={handlePlayPause}
            aria-label={isPlaying ? "Pause" : "Play"}
            sx={{ color: "white", "&:hover": { color: "#1DB954", transform: "scale(1.1)" }, transition: "0.2s" }}
          >
            {isPlaying ? <Pause sx={{ fontSize: 50 }} /> : <PlayArrow sx={{ fontSize: 50 }} />}
          </IconButton>
          <IconButton onClick={handleNext} aria-label="Next track" sx={{ color: "white", "&:hover": { color: "#1DB954" } }}>
            <SkipNext />
          </IconButton>
          <Tooltip
            title={repeatMode === "off" ? "Repeat off" : repeatMode === "context" ? "Repeat all" : "Repeat track"}
          >
            <IconButton
              onClick={handleCycleRepeat}
              aria-label="Cycle repeat mode"
              sx={{ color: repeatMode !== "off" ? "#1DB954" : "rgba(255,255,255,0.4)", "&:hover": { color: "#1DB954" } }}
            >
              {repeatMode === "track" ? <RepeatOne fontSize="small" /> : <Repeat fontSize="small" />}
            </IconButton>
          </Tooltip>
        </Box>

        <Box sx={{ px: 2, pb: 2 }}>
          <Slider
            size="small"
            value={Math.min(progressValue, durationMs)}
            min={0}
            max={durationMs || 1}
            onChange={handleScrubChange}
            onChangeCommitted={handleScrubCommit}
            aria-label="Seek"
            sx={{
              color: "#1DB954",
              height: 4,
              padding: "0px",
              "& .MuiSlider-thumb": {
                width: 0,
                height: 0,
                transition: "0.2s",
                "&:before": { boxShadow: "0 2px 12px 0 rgba(0,0,0,0.4)" },
                "&.Mui-active": { width: 12, height: 12 },
              },
              "&:hover .MuiSlider-thumb": { width: 12, height: 12 },
              "& .MuiSlider-rail": { opacity: 0.28, backgroundColor: "#bfbfbf" },
            }}
          />
          <Box sx={{ display: "flex", justifyContent: "space-between", mt: 0.5 }}>
            <Typography variant="caption" color="text.secondary">
              {formatTime(progressValue)}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {formatTime(durationMs)}
            </Typography>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", mt: 1.5, gap: 1 }}>
            <Tooltip title="Volume">
              <IconButton
                onClick={() => setShowVolume((v) => !v)}
                aria-label="Toggle volume control"
                sx={{ color: "rgba(255,255,255,0.6)", p: 0.5, "&:hover": { color: "#1DB954" } }}
              >
                <VolumeIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            {showVolume && (
              <Slider
                size="small"
                value={volume}
                min={0}
                max={100}
                onChange={handleVolumeChange}
                aria-label="Volume"
                sx={{
                  color: "#1DB954",
                  height: 3,
                  flex: 1,
                  "& .MuiSlider-thumb": { width: 10, height: 10 },
                  "& .MuiSlider-rail": { opacity: 0.28, backgroundColor: "#bfbfbf" },
                }}
              />
            )}
          </Box>

          {actionError && (
            <Alert severity="warning" sx={{ mt: 2, fontSize: "0.8rem" }} onClose={() => setActionError(null)}>
              {actionError}
            </Alert>
          )}
        </Box>
      </Card>

      <Paper
        sx={{
          width: { xs: "100%", md: 450 },
          height: 500,
          borderRadius: 8,
          background: "rgba(255, 255, 255, 0.03)",
          backdropFilter: "blur(10px)",
          border: "1px solid rgba(255, 255, 255, 0.05)",
          position: "relative",
        }}
      >
        {lyrics.length > 0 ? (
          <LyricsBox lyrics={lyrics} progressMs={smoothProgress} onLineClick={handleLyricClick} />
        ) : (
          <Box
            sx={{
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexDirection: "column",
            }}
          >
            {lyricsStatus === "loading" ? (
              <>
                <CircularProgress size={30} sx={{ mb: 2, color: "#1DB954" }} />
                <Typography color="text.secondary">Fetching lyrics…</Typography>
              </>
            ) : (
              <Typography color="text.secondary">
                {lyricsStatus === "none"
                  ? "No lyrics found for this track."
                  : "Waiting for lyrics…"}
              </Typography>
            )}
          </Box>
        )}
      </Paper>
    </Box>
  );
};

export default NowPlaying;
