import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Container,
  Typography,
  TextField,
  List,
  ListItem,
  ListItemAvatar,
  Avatar,
  ListItemText,
  IconButton,
  ListItemButton,
  Paper,
  CircularProgress,
  Alert,
  Snackbar,
  InputAdornment,
} from "@mui/material";
import {
  PlayArrow,
  Favorite,
  FavoriteBorder,
  Search as SearchIcon,
  MusicNote,
} from "@mui/icons-material";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import {
  searchTracks,
  play,
  logPlay,
  addFavorite,
  removeFavorite,
  checkFavoritesBatch,
  getSpotifyLoginUrl,
} from "../services/spotifyService";
import { errorMessage } from "../services/apiClient";
import {
  normalizeTracks,
  toFavoritePayload,
  toPlayLogPayload,
  NormalizedTrack,
} from "../utils/spotifyTrack";
import MiniPlayer from "../components/Player/MiniPlayer";
import SpotifyConnectPrompt from "../components/Spotify/SpotifyConnectPrompt";
import { useSpotifyConnection } from "../hooks/useSpotifyConnection";

const SearchPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<NormalizedTrack[]>([]);
  const [favMap, setFavMap] = useState<Record<string, boolean>>({});
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const { spotifyConnected } = useSpotifyConnection(Boolean(user));

  // Only the most recent search may write results; an earlier, slower response
  // must not overwrite a newer one.
  const requestRef = useRef(0);

  const runSearch = useCallback(
    async (term: string) => {
      const trimmed = term.trim();
      if (!trimmed || !spotifyConnected) {
        setResults([]);
        setSearched(false);
        return;
      }

      const requestId = ++requestRef.current;
      setSearching(true);

      try {
        const { data } = await searchTracks(trimmed);
        if (requestId !== requestRef.current) return;

        const tracks = normalizeTracks(data);
        setResults(tracks);
        setSearched(true);

        // A single batched request replaces one per result row.
        const favorites = await checkFavoritesBatch(tracks.map((t) => t.id)).catch(() => ({}));
        if (requestId === requestRef.current) setFavMap(favorites);
      } catch (error) {
        if (requestId !== requestRef.current) return;
        setNotice(errorMessage(error, "Search failed. Please try again."));
        setResults([]);
        setSearched(true);
      } finally {
        if (requestId === requestRef.current) setSearching(false);
      }
    },
    [spotifyConnected],
  );

  // Debounced so typing does not fire a request per keystroke.
  useEffect(() => {
    if (!query.trim()) {
      setResults([]);
      setSearched(false);
      return;
    }

    const timer = setTimeout(() => void runSearch(query), 400);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    void runSearch(query);
  };

  const handleConnect = async () => {
    try {
      window.location.href = await getSpotifyLoginUrl();
    } catch (error) {
      setNotice(errorMessage(error, "Could not start the Spotify connection."));
    }
  };

  const handlePlayTrack = async (track: NormalizedTrack) => {
    if (!track.uri) return;
    try {
      await play([track.uri]);
      logPlay(toPlayLogPayload(track)).catch(() => undefined);
      navigate("/player");
    } catch (error) {
      setNotice(errorMessage(error, "Could not start playback."));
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

  return (
    <Container maxWidth="md" sx={{ mt: 4, pb: 12 }}>
      <Typography variant="h4" fontWeight="bold" gutterBottom>
        Search
      </Typography>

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

      {!spotifyConnected && (
        <Box sx={{ mb: 4 }}>
          <SpotifyConnectPrompt
            title="Spotify Search Is Optional"
            description="Catalog search and instant playback come from Spotify. Until you connect it, the public dictionary remains the best place to explore lyrics and song structures."
            onPrimaryAction={handleConnect}
            onSecondaryAction={() => navigate("/dictionary")}
          />
        </Box>
      )}

      <form onSubmit={handleSubmit}>
        <TextField
          fullWidth
          variant="filled"
          label="What do you want to listen to?"
          placeholder="Songs, artists, albums…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={!spotifyConnected}
          sx={{ mb: 4, bgcolor: "background.paper", borderRadius: 1 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon sx={{ color: "#535353" }} />
              </InputAdornment>
            ),
            endAdornment: searching ? (
              <InputAdornment position="end">
                <CircularProgress size={20} sx={{ color: "#1DB954" }} />
              </InputAdornment>
            ) : null,
          }}
        />
      </form>

      {results.length > 0 && (
        <Paper sx={{ bgcolor: "#181818", borderRadius: 4, overflow: "hidden" }}>
          <List disablePadding>
            {results.map((track) => (
              <ListItem key={track.id} disablePadding>
                <ListItemButton onClick={() => handlePlayTrack(track)}>
                  <ListItemAvatar>
                    <Avatar
                      src={track.albumArtThumb ?? undefined}
                      variant="rounded"
                      sx={{ width: 50, height: 50, mr: 2 }}
                    >
                      <MusicNote />
                    </Avatar>
                  </ListItemAvatar>

                  <ListItemText
                    primary={track.name}
                    secondary={track.artistLabel}
                    primaryTypographyProps={{ color: "white", fontWeight: "bold", noWrap: true }}
                    secondaryTypographyProps={{ color: "gray", noWrap: true }}
                  />

                  <IconButton
                    edge="end"
                    onClick={(e) => handleToggleFav(track, e)}
                    aria-label={favMap[track.id] ? "Remove from favorites" : "Add to favorites"}
                    sx={{
                      color: favMap[track.id] ? "#1DB954" : "rgba(255,255,255,0.3)",
                      mr: 0.5,
                      transition: "0.2s",
                      "&:hover": { transform: "scale(1.15)" },
                    }}
                  >
                    {favMap[track.id] ? <Favorite /> : <FavoriteBorder />}
                  </IconButton>
                  <PlayArrow sx={{ color: "#1DB954" }} />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
        </Paper>
      )}

      {spotifyConnected && searched && !searching && results.length === 0 && (
        <Typography color="text.secondary" align="center" sx={{ mt: 4 }}>
          No tracks matched "{query.trim()}".
        </Typography>
      )}

      {user && spotifyConnected && <MiniPlayer />}
    </Container>
  );
};

export default SearchPage;
