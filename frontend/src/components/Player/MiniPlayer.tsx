import React, { useCallback, useState } from "react";
import {
  Box,
  Typography,
  IconButton,
  LinearProgress,
  Paper,
  Avatar,
} from "@mui/material";
import { PlayArrow, Pause, SkipNext, MusicNote } from "@mui/icons-material";
import { useNavigate } from "react-router-dom";
import { play, pause, next } from "../../services/spotifyService";
import useNowPlaying from "../../hooks/useNowPlaying";

const MiniPlayer: React.FC = () => {
  const navigate = useNavigate();
  const { item, isPlaying, track, burst, applyOptimistic } = useNowPlaying();
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (action: () => Promise<unknown>, optimistic?: boolean) => {
      if (busy) return;
      setBusy(true);
      try {
        await action();
        if (optimistic !== undefined) applyOptimistic({ isPlaying: optimistic });
        burst();
      } catch {
        // The full player surfaces command errors; the mini bar stays quiet.
      } finally {
        setBusy(false);
      }
    },
    [busy, burst, applyOptimistic],
  );

  if (!item) return null;

  const progress = item.durationMs
    ? Math.min(100, ((track?.progressMs ?? 0) / item.durationMs) * 100)
    : 0;

  return (
    <Paper
      elevation={10}
      sx={{
        position: "fixed",
        bottom: 0,
        left: 0,
        right: 0,
        height: 80,
        bgcolor: "#282828",
        zIndex: 1000,
        display: "flex",
        alignItems: "center",
        px: 2,
        borderTop: "1px solid #121212",
      }}
    >
      <Box
        sx={{ display: "flex", alignItems: "center", width: "30%", cursor: "pointer" }}
        onClick={() => navigate("/player")}
      >
        <Avatar
          src={item.albumArt ?? undefined}
          variant="rounded"
          sx={{ width: 56, height: 56, mr: 2, bgcolor: "rgba(255,255,255,0.06)" }}
        >
          <MusicNote sx={{ color: "#535353" }} />
        </Avatar>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle2" noWrap fontWeight="bold" sx={{ color: "white" }}>
            {item.name}
          </Typography>
          <Typography variant="caption" color="text.secondary" noWrap>
            {item.artists.join(", ")}
          </Typography>
        </Box>
      </Box>

      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "center", flexGrow: 1 }}>
        <IconButton
          onClick={(e) => {
            e.stopPropagation();
            void run(() => (isPlaying ? pause() : play()), !isPlaying);
          }}
          disabled={busy}
          aria-label={isPlaying ? "Pause" : "Play"}
          sx={{ color: "white" }}
        >
          {isPlaying ? <Pause /> : <PlayArrow />}
        </IconButton>
        <IconButton
          onClick={(e) => {
            e.stopPropagation();
            void run(next);
          }}
          disabled={busy}
          aria-label="Next track"
          sx={{ color: "white" }}
        >
          <SkipNext />
        </IconButton>
      </Box>

      <Box sx={{ position: "absolute", top: 0, left: 0, right: 0 }}>
        <LinearProgress
          variant="determinate"
          value={progress}
          sx={{
            height: 2,
            bgcolor: "transparent",
            "& .MuiLinearProgress-bar": { bgcolor: "#1DB954" },
          }}
        />
      </Box>
    </Paper>
  );
};

export default MiniPlayer;
