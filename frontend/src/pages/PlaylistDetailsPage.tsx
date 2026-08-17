import React, { useEffect, useState } from "react";
import {
  Container,
  Typography,
  Box,
  Paper,
  List,
  ListItem,
  ListItemButton,
  ListItemAvatar,
  Avatar,
  ListItemText,
  CircularProgress,
  IconButton,
  Button,
  Snackbar,
  Alert,
} from "@mui/material";
import {
  ArrowBack,
  PlayArrow,
  Favorite,
  FavoriteBorder,
  MusicNote,
} from "@mui/icons-material";
import { useParams, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import {
  getPlaylistTracks,
  play,
  logPlay,
  addFavorite,
  removeFavorite,
  checkFavoritesBatch,
  getSpotifyLoginUrl,
} from "../services/spotifyService";
import { errorMessage } from "../services/apiClient";
import {
  normalizeTrackEnvelopes,
  toFavoritePayload,
  toPlayLogPayload,
  NormalizedTrack,
} from "../utils/spotifyTrack";
import MiniPlayer from "../components/Player/MiniPlayer";
import SpotifyConnectPrompt from "../components/Spotify/SpotifyConnectPrompt";
import { useSpotifyConnection } from "../hooks/useSpotifyConnection";

const formatDuration = (ms: number): string => {
  const safe = Math.max(0, ms);
  const minutes = Math.floor(safe / 60000);
  const seconds = Math.floor((safe % 60000) / 1000);
  return `${minutes}:${seconds < 10 ? "0" : ""}${seconds}`;
};

const PlaylistDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [tracks, setTracks] = useState<NormalizedTrack[]>([]);
  const [playlistName, setPlaylistName] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [favMap, setFavMap] = useState<Record<string, boolean>>({});

  const { spotifyConnected, loading: connectionLoading } = useSpotifyConnection(
    Boolean(user),
  );

  useEffect(() => {
    if (connectionLoading) return;

    let cancelled = false;

    const load = async () => {
      if (!user || !id || !spotifyConnected) {
        setTracks([]);
        setPlaylistName("");
        setLoading(false);
        return;
      }

      setLoading(true);
      setError("");

      try {
        const { data } = await getPlaylistTracks(id);
        if (cancelled) return;

        // The backend now always returns { name, tracks: [{ track }] } and has
        // already dropped null entries, so no shape-guessing is needed here.
        const loaded = normalizeTrackEnvelopes(data?.tracks);
        setPlaylistName(data?.name ?? "");
        setTracks(loaded);

        const favorites = await checkFavoritesBatch(loaded.map((t) => t.id)).catch(() => ({}));
        if (!cancelled) setFavMap(favorites);
      } catch (err) {
        if (cancelled) return;
        setError(errorMessage(err, "Could not load this playlist."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [user, id, spotifyConnected, connectionLoading]);

  const handleConnect = async () => {
    try {
      window.location.href = await getSpotifyLoginUrl();
    } catch (err) {
      setNotice(errorMessage(err, "Could not start the Spotify connection."));
    }
  };

  const handleToggleFav = async (track: NormalizedTrack, event: React.MouseEvent) => {
    event.stopPropagation();
    const wasFavorited = Boolean(favMap[track.id]);
    setFavMap((prev) => ({ ...prev, [track.id]: !wasFavorited }));

    try {
      await (wasFavorited ? removeFavorite(track.id) : addFavorite(toFavoritePayload(track)));
    } catch {
      setFavMap((prev) => ({ ...prev, [track.id]: wasFavorited }));
    }
  };

  const handlePlayTrack = async (track: NormalizedTrack) => {
    if (!track.uri) return;
    try {
      await play([track.uri]);
      logPlay(toPlayLogPayload(track)).catch(() => undefined);
      navigate("/player");
    } catch (err) {
      setNotice(errorMessage(err, "Could not start playback."));
    }
  };

  const handlePlayAll = async () => {
    const uris = tracks.map((track) => track.uri).filter(Boolean).slice(0, 50);
    if (uris.length === 0) return;

    try {
      await play(uris);
      navigate("/player");
    } catch (err) {
      setNotice(errorMessage(err, "Could not start playback."));
    }
  };

  if (!user) return null;

  return (
    <Container maxWidth="md" sx={{ mt: 4, pb: 12 }}>
      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={6000}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
      >
        <Alert severity="warning" variant="filled" onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      </Snackbar>

      <Box sx={{ display: "flex", alignItems: "center", gap: 2, mb: 4 }}>
        <IconButton
          onClick={() => navigate("/playlists")}
          aria-label="Back to playlists"
          sx={{ color: "white" }}
        >
          <ArrowBack />
        </IconButton>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography variant="h4" fontWeight="bold" noWrap>
            {playlistName || "Playlist"}
          </Typography>
          {!loading && (
            <Typography variant="body2" color="text.secondary">
              {tracks.length} track{tracks.length === 1 ? "" : "s"}
            </Typography>
          )}
        </Box>
        {tracks.length > 0 && (
          <Button
            variant="contained"
            startIcon={<PlayArrow />}
            onClick={handlePlayAll}
            sx={{ borderRadius: 50, flexShrink: 0 }}
          >
            Play All
          </Button>
        )}
      </Box>

      {!connectionLoading && !spotifyConnected ? (
        <SpotifyConnectPrompt
          title="Playlist Playback Needs Spotify"
          description="This playlist view is powered by your Spotify library. Connect Spotify to browse and play it here, or head back to the public dictionary for the app's open features."
          onPrimaryAction={handleConnect}
          onSecondaryAction={() => navigate("/dictionary")}
        />
      ) : loading || connectionLoading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 10 }}>
          <CircularProgress sx={{ color: "#1DB954" }} />
        </Box>
      ) : error ? (
        <Paper sx={{ p: 4, textAlign: "center", bgcolor: "#181818", borderRadius: 4 }}>
          <Typography color="error">{error}</Typography>
          <Button variant="outlined" onClick={() => navigate("/playlists")} sx={{ mt: 2 }}>
            Back to Playlists
          </Button>
        </Paper>
      ) : tracks.length === 0 ? (
        <Paper sx={{ p: 4, textAlign: "center", bgcolor: "#181818", borderRadius: 4 }}>
          <Typography color="text.secondary">This playlist is empty.</Typography>
        </Paper>
      ) : (
        <Paper sx={{ bgcolor: "#181818", borderRadius: 4, overflow: "hidden" }}>
          <List disablePadding>
            {tracks.map((track, index) => (
              <ListItem key={`${track.id}-${index}`} disablePadding>
                <ListItemButton
                  onClick={() => handlePlayTrack(track)}
                  sx={{ "&:hover": { bgcolor: "rgba(255,255,255,0.05)" }, py: 1.5 }}
                >
                  <Typography
                    sx={{
                      width: 32,
                      textAlign: "center",
                      color: "gray",
                      fontWeight: "bold",
                      mr: 1,
                    }}
                  >
                    {index + 1}
                  </Typography>
                  <ListItemAvatar>
                    <Avatar src={track.albumArtThumb ?? undefined} variant="rounded">
                      <MusicNote fontSize="small" />
                    </Avatar>
                  </ListItemAvatar>
                  <ListItemText
                    primary={track.name}
                    secondary={track.artistLabel}
                    primaryTypographyProps={{ noWrap: true, fontWeight: 500 }}
                    secondaryTypographyProps={{ noWrap: true }}
                  />
                  <Typography variant="caption" color="text.secondary" sx={{ mr: 1 }}>
                    {formatDuration(track.durationMs)}
                  </Typography>
                  <IconButton
                    onClick={(e) => handleToggleFav(track, e)}
                    aria-label={favMap[track.id] ? "Remove from favorites" : "Add to favorites"}
                    sx={{
                      color: favMap[track.id] ? "#1DB954" : "rgba(255,255,255,0.2)",
                      mr: 0.5,
                      transition: "0.2s",
                      "&:hover": { transform: "scale(1.15)", color: "#1DB954" },
                    }}
                  >
                    {favMap[track.id] ? (
                      <Favorite fontSize="small" />
                    ) : (
                      <FavoriteBorder fontSize="small" />
                    )}
                  </IconButton>
                  <PlayArrow sx={{ color: "gray", opacity: 0.5 }} />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
        </Paper>
      )}

      {spotifyConnected && <MiniPlayer />}
    </Container>
  );
};

export default PlaylistDetailsPage;
