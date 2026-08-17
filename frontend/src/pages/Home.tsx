import React, { useCallback, useEffect, useState } from "react";
import {
  Container,
  Typography,
  Box,
  List,
  ListItem,
  ListItemButton,
  ListItemAvatar,
  Avatar,
  ListItemText,
  CircularProgress,
  Button,
  Stack,
  IconButton,
  Tooltip,
  Alert,
  Snackbar,
} from "@mui/material";
import {
  Search,
  LibraryMusic,
  PlayArrow,
  Refresh,
  Headphones,
  AccountTree,
  Favorite,
  FavoriteBorder,
  Link as LinkIcon,
  LockOpen,
  CheckCircle,
  MusicNote,
} from "@mui/icons-material";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import {
  getProfile,
  getTopTracks,
  getRecentlyPlayed,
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
  normalizeTrackEnvelopes,
  toFavoritePayload,
  toPlayLogPayload,
  NormalizedTrack,
} from "../utils/spotifyTrack";
import MiniPlayer from "../components/Player/MiniPlayer";

const timeAgo = (dateStr?: string): string => {
  if (!dateStr) return "";
  const then = new Date(dateStr).getTime();
  if (Number.isNaN(then)) return "";

  const diff = Math.floor((Date.now() - then) / 1000);
  if (diff < 60) return "Just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return `${Math.floor(diff / 604800)}w ago`;
};

const greeting = (): string => {
  const hour = new Date().getHours();
  if (hour < 12) return "Morning";
  if (hour < 18) return "Afternoon";
  return "Evening";
};

/** Human-readable text for the outcomes the OAuth callback can redirect with. */
const SPOTIFY_ERROR_MESSAGES: Record<string, string> = {
  access_denied: "Spotify connection was cancelled.",
  invalid_state: "That Spotify link expired. Please try connecting again.",
  exchange_failed: "Spotify rejected the connection. Please try again.",
  unknown_user: "Your session was not recognised. Please log in and retry.",
};

const Dashboard: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [topTracks, setTopTracks] = useState<NormalizedTrack[]>([]);
  const [recent, setRecent] = useState<Array<NormalizedTrack & { playedAt?: string }>>([]);
  const [dataLoading, setDataLoading] = useState(true);
  const [favMap, setFavMap] = useState<Record<string, boolean>>({});
  const [spotifyConnected, setSpotifyConnected] = useState(false);
  const [notice, setNotice] = useState<{ text: string; severity: "success" | "error" } | null>(null);

  // ─── OAuth callback feedback ───────────────────────────────────
  // The backend has always redirected here with `spotify_connected=true` or
  // `spotify_error=...`, but nothing read those parameters — so a failed
  // connection was indistinguishable from a successful one.
  useEffect(() => {
    const connected = searchParams.get("spotify_connected");
    const error = searchParams.get("spotify_error");
    if (!connected && !error) return;

    setNotice(
      error
        ? { text: SPOTIFY_ERROR_MESSAGES[error] ?? "Could not connect Spotify.", severity: "error" }
        : { text: "Spotify connected successfully.", severity: "success" },
    );

    // Strip the params so a refresh does not replay the message.
    searchParams.delete("spotify_connected");
    searchParams.delete("spotify_error");
    setSearchParams(searchParams, { replace: true });
  }, [searchParams, setSearchParams]);

  const loadData = useCallback(async () => {
    setDataLoading(true);
    try {
      const profile = await getProfile().catch(() => null);
      const connected = Boolean(profile?.data?.display_name);
      setSpotifyConnected(connected);

      if (!connected) {
        setTopTracks([]);
        setRecent([]);
        setFavMap({});
        return;
      }

      const [topRes, recentRes] = await Promise.all([
        getTopTracks().catch(() => ({ data: [] })),
        getRecentlyPlayed().catch(() => ({ data: [] })),
      ]);

      const top = normalizeTracks(topRes.data).slice(0, 5);
      const history = normalizeTrackEnvelopes(recentRes.data).slice(0, 5);

      setTopTracks(top);
      setRecent(history);

      // One request for the whole list instead of one per track.
      const ids = [...top, ...history].map((track) => track.id);
      setFavMap(await checkFavoritesBatch(ids).catch(() => ({})));
    } catch (error) {
      setSpotifyConnected(false);
      setNotice({ text: errorMessage(error, "Could not load your dashboard."), severity: "error" });
    } finally {
      setDataLoading(false);
    }
  }, []);

  useEffect(() => {
    if (user) void loadData();
  }, [user, loadData]);

  const handleConnect = async () => {
    try {
      window.location.href = await getSpotifyLoginUrl();
    } catch (error) {
      setNotice({
        text: errorMessage(error, "Could not start the Spotify connection."),
        severity: "error",
      });
    }
  };

  const handlePlayTrack = async (track: NormalizedTrack) => {
    if (!track.uri) return;
    try {
      await play([track.uri]);
      logPlay(toPlayLogPayload(track)).catch(() => undefined);
      navigate("/player");
    } catch (error) {
      setNotice({ text: errorMessage(error, "Could not start playback."), severity: "error" });
    }
  };

  const handleToggleFav = async (track: NormalizedTrack, event: React.MouseEvent) => {
    event.stopPropagation();
    const wasFavorited = Boolean(favMap[track.id]);

    setFavMap((prev) => ({ ...prev, [track.id]: !wasFavorited }));

    try {
      await (wasFavorited
        ? removeFavorite(track.id)
        : addFavorite(toFavoritePayload(track)));
    } catch {
      setFavMap((prev) => ({ ...prev, [track.id]: wasFavorited }));
    }
  };

  if (!user) return null;

  const quickActions = [
    {
      icon: <Search sx={{ fontSize: 32 }} />,
      title: "Search Music",
      desc: spotifyConnected
        ? "Find synced lyrics and play through Spotify"
        : "Explore lyrics and discovery tools",
      route: "/search",
      gradient: "linear-gradient(135deg, #1DB954 0%, #1ed760 100%)",
    },
    {
      icon: <LibraryMusic sx={{ fontSize: 32 }} />,
      title: "Your Library",
      desc: spotifyConnected
        ? "Browse your Spotify playlists"
        : "Connect Spotify to unlock playlist import",
      route: "/playlists",
      gradient:
        "linear-gradient(135deg, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0.03) 100%)",
    },
    {
      icon: <Headphones sx={{ fontSize: 32 }} />,
      title: "Now Playing",
      desc: spotifyConnected
        ? "Full player with live synced lyrics"
        : "Connect Spotify for live playback sync",
      route: "/player",
      gradient:
        "linear-gradient(135deg, rgba(29,185,84,0.25) 0%, rgba(29,185,84,0.05) 100%)",
    },
    {
      icon: <AccountTree sx={{ fontSize: 32 }} />,
      title: "Dictionary",
      desc: "Visualize BST & Red-Black Trees",
      route: "/dictionary",
      gradient:
        "linear-gradient(135deg, rgba(255,82,82,0.2) 0%, rgba(255,82,82,0.05) 100%)",
    },
  ];

  const renderFavButton = (track: NormalizedTrack) => (
    <IconButton
      onClick={(e) => handleToggleFav(track, e)}
      aria-label={favMap[track.id] ? "Remove from favorites" : "Add to favorites"}
      sx={{
        color: favMap[track.id] ? "#1DB954" : "rgba(255,255,255,0.2)",
        transition: "0.2s",
        "&:hover": { transform: "scale(1.15)", color: "#1DB954" },
      }}
    >
      {favMap[track.id] ? <Favorite fontSize="small" /> : <FavoriteBorder fontSize="small" />}
    </IconButton>
  );

  const emptyPanel = (
    icon: React.ReactNode,
    text: string,
    label: string,
    onClick: () => void,
  ) => (
    <Box
      sx={{
        p: 5,
        textAlign: "center",
        borderRadius: 5,
        background: "rgba(255,255,255,0.03)",
        backdropFilter: "blur(16px)",
        border: "1px solid rgba(255,255,255,0.06)",
      }}
    >
      {icon}
      <Typography color="text.secondary" gutterBottom>
        {text}
      </Typography>
      <Button
        variant="outlined"
        onClick={onClick}
        sx={{
          mt: 1,
          borderRadius: 50,
          fontWeight: 600,
          borderColor: "rgba(29,185,84,0.4)",
          color: "#1DB954",
          "&:hover": { borderColor: "#1DB954", bgcolor: "rgba(29,185,84,0.08)" },
        }}
      >
        {label}
      </Button>
    </Box>
  );

  return (
    <Box sx={{ position: "relative", minHeight: "calc(100vh - 80px)", overflow: "hidden" }}>
      <Box
        sx={{
          position: "absolute",
          top: "-20%",
          left: "-10%",
          width: "55%",
          height: "55%",
          background: "radial-gradient(circle, rgba(29,185,84,0.2) 0%, transparent 65%)",
          filter: "blur(80px)",
          zIndex: 0,
        }}
      />
      <Box
        sx={{
          position: "absolute",
          bottom: "-15%",
          right: "-8%",
          width: "45%",
          height: "45%",
          background: "radial-gradient(circle, rgba(29,185,84,0.1) 0%, transparent 70%)",
          filter: "blur(100px)",
          zIndex: 0,
        }}
      />

      <Snackbar
        open={Boolean(notice)}
        autoHideDuration={6000}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
      >
        <Alert severity={notice?.severity ?? "info"} variant="filled" onClose={() => setNotice(null)}>
          {notice?.text}
        </Alert>
      </Snackbar>

      <Container maxWidth="lg" sx={{ position: "relative", zIndex: 1, pt: 4, pb: 14 }}>
        <Box sx={{ mb: 5 }}>
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <Typography
              variant="h3"
              fontWeight={800}
              gutterBottom
              sx={{
                background: "linear-gradient(135deg, #fff 50%, #1DB954 100%)",
                WebkitBackgroundClip: "text",
                WebkitTextFillColor: "transparent",
                fontSize: { xs: "2rem", md: "3rem" },
              }}
            >
              Good {greeting()}, {user.name}
            </Typography>
            <Tooltip title="Refresh">
              <IconButton
                onClick={() => void loadData()}
                aria-label="Refresh dashboard"
                sx={{
                  color: "#1DB954",
                  bgcolor: "rgba(29,185,84,0.1)",
                  "&:hover": { bgcolor: "rgba(29,185,84,0.2)", transform: "rotate(180deg)" },
                  transition: "all 0.4s ease",
                }}
              >
                <Refresh />
              </IconButton>
            </Tooltip>
          </Box>
          <Typography variant="body1" color="text.secondary">
            {spotifyConnected
              ? "Here's what's been playing lately."
              : "Your account is ready. Explore the public lyrics tools now, or connect Spotify for live playback and imports."}
          </Typography>
        </Box>

        {!spotifyConnected && (
          <Box
            sx={{
              mb: 5,
              p: 3,
              borderRadius: 5,
              background:
                "linear-gradient(135deg, rgba(255,255,255,0.05) 0%, rgba(29,185,84,0.08) 100%)",
              backdropFilter: "blur(16px)",
              border: "1px solid rgba(255,255,255,0.08)",
            }}
          >
            <Stack
              direction={{ xs: "column", md: "row" }}
              spacing={3}
              justifyContent="space-between"
              alignItems={{ xs: "flex-start", md: "center" }}
            >
              <Box>
                <Typography
                  variant="h5"
                  fontWeight={700}
                  sx={{ mb: 1, display: "flex", alignItems: "center", gap: 1 }}
                >
                  <LinkIcon sx={{ color: "#1DB954" }} />
                  Spotify Is Optional
                </Typography>
                <Typography color="text.secondary" sx={{ maxWidth: 720 }}>
                  The public dictionary and cached lyrics are available without Spotify.
                  Connect your account only if you want playlists, profile import, playback
                  control, and live synced lyrics.
                </Typography>
                <Stack direction={{ xs: "column", sm: "row" }} spacing={2} sx={{ mt: 2 }}>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                    <CheckCircle sx={{ color: "#1DB954", fontSize: 18 }} />
                    <Typography variant="body2" color="text.secondary">
                      Public dictionary and lyrics explorer
                    </Typography>
                  </Box>
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                    <LockOpen sx={{ color: "#1DB954", fontSize: 18 }} />
                    <Typography variant="body2" color="text.secondary">
                      Spotify unlocks live player features
                    </Typography>
                  </Box>
                </Stack>
              </Box>
              <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5}>
                <Button
                  variant="outlined"
                  onClick={() => navigate("/dictionary")}
                  sx={{
                    borderRadius: 50,
                    borderColor: "rgba(255,255,255,0.18)",
                    color: "white",
                    fontWeight: 600,
                    "&:hover": { borderColor: "#1DB954", color: "#1DB954" },
                  }}
                >
                  Open Dictionary
                </Button>
                <Button
                  variant="contained"
                  onClick={handleConnect}
                  sx={{
                    borderRadius: 50,
                    bgcolor: "#1DB954",
                    color: "#000",
                    fontWeight: 700,
                    "&:hover": { bgcolor: "#1ed760" },
                  }}
                >
                  Connect Spotify
                </Button>
              </Stack>
            </Stack>
          </Box>
        )}

        <Stack direction="row" spacing={2} sx={{ mb: 6, overflowX: "auto", pb: 1 }}>
          {quickActions.map((action) => (
            <Box
              key={action.route}
              onClick={() => navigate(action.route)}
              sx={{
                flex: "1 0 200px",
                minWidth: 200,
                p: 3,
                borderRadius: 5,
                cursor: "pointer",
                background: action.gradient,
                backdropFilter: "blur(16px)",
                border: "1px solid rgba(255,255,255,0.08)",
                transition: "all 0.3s cubic-bezier(0.4, 0, 0.2, 1)",
                "&:hover": {
                  transform: "translateY(-4px)",
                  boxShadow: "0 12px 40px rgba(0,0,0,0.3)",
                  border: "1px solid rgba(29,185,84,0.3)",
                },
              }}
            >
              <Box
                sx={{
                  width: 48,
                  height: 48,
                  borderRadius: 3,
                  mb: 2,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  bgcolor: "rgba(255,255,255,0.08)",
                  color: "white",
                }}
              >
                {action.icon}
              </Box>
              <Typography variant="subtitle1" fontWeight={700} sx={{ color: "white" }}>
                {action.title}
              </Typography>
              <Typography variant="caption" sx={{ color: "rgba(255,255,255,0.6)" }}>
                {action.desc}
              </Typography>
            </Box>
          ))}
        </Stack>

        {dataLoading ? (
          <Box sx={{ display: "flex", justifyContent: "center", py: 10 }}>
            <CircularProgress sx={{ color: "#1DB954" }} />
          </Box>
        ) : (
          <Stack direction={{ xs: "column", md: "row" }} spacing={4}>
            <Box sx={{ flex: 1, width: "100%" }}>
              <Typography
                variant="h5"
                fontWeight={700}
                gutterBottom
                sx={{ display: "flex", alignItems: "center", gap: 1 }}
              >
                <PlayArrow sx={{ color: "#1DB954" }} /> Your Top Picks
              </Typography>

              {topTracks.length > 0 ? (
                <Box
                  sx={{
                    borderRadius: 5,
                    overflow: "hidden",
                    background: "rgba(255,255,255,0.03)",
                    backdropFilter: "blur(16px)",
                    border: "1px solid rgba(255,255,255,0.06)",
                  }}
                >
                  <List disablePadding>
                    {topTracks.map((track, index) => (
                      <ListItem key={track.id} disablePadding>
                        <ListItemButton
                          onClick={() => handlePlayTrack(track)}
                          sx={{
                            py: 1.5,
                            transition: "all 0.2s ease",
                            "&:hover": {
                              bgcolor: "rgba(29,185,84,0.08)",
                              "& .play-icon": { opacity: 1, color: "#1DB954" },
                              "& .track-number": { opacity: 0 },
                            },
                          }}
                        >
                          <Box
                            sx={{
                              width: 28,
                              mr: 2,
                              position: "relative",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                            }}
                          >
                            <Typography
                              className="track-number"
                              sx={{
                                color: "gray",
                                fontWeight: 700,
                                fontSize: "0.9rem",
                                transition: "opacity 0.2s",
                              }}
                            >
                              {index + 1}
                            </Typography>
                            <PlayArrow
                              className="play-icon"
                              sx={{
                                position: "absolute",
                                opacity: 0,
                                color: "gray",
                                transition: "all 0.2s",
                                fontSize: 20,
                              }}
                            />
                          </Box>
                          <ListItemAvatar>
                            <Avatar
                              src={track.albumArtThumb ?? undefined}
                              variant="rounded"
                              sx={{ width: 48, height: 48, borderRadius: 2 }}
                            >
                              <MusicNote fontSize="small" />
                            </Avatar>
                          </ListItemAvatar>
                          <ListItemText
                            primary={track.name}
                            secondary={track.artistLabel}
                            primaryTypographyProps={{ fontWeight: 600, noWrap: true }}
                            secondaryTypographyProps={{ noWrap: true }}
                          />
                          {renderFavButton(track)}
                        </ListItemButton>
                      </ListItem>
                    ))}
                  </List>
                </Box>
              ) : (
                emptyPanel(
                  <Headphones sx={{ fontSize: 48, color: "#535353", mb: 2 }} />,
                  spotifyConnected
                    ? "No listening history found yet."
                    : "Connect Spotify to import your top tracks and start live playback.",
                  spotifyConnected ? "Explore Dictionary" : "Connect Spotify",
                  spotifyConnected ? () => navigate("/dictionary") : handleConnect,
                )
              )}
            </Box>

            <Box sx={{ flex: 1, width: "100%" }}>
              <Typography
                variant="h5"
                fontWeight={700}
                gutterBottom
                sx={{ display: "flex", alignItems: "center", gap: 1 }}
              >
                <Refresh sx={{ color: "#1DB954" }} /> Jump Back In
              </Typography>

              {recent.length > 0 ? (
                <Box
                  sx={{
                    borderRadius: 5,
                    overflow: "hidden",
                    background: "rgba(255,255,255,0.03)",
                    backdropFilter: "blur(16px)",
                    border: "1px solid rgba(255,255,255,0.06)",
                  }}
                >
                  <List disablePadding>
                    {recent.map((track, index) => (
                      <ListItem key={`${track.id}-${track.playedAt ?? index}`} disablePadding>
                        <ListItemButton
                          onClick={() => handlePlayTrack(track)}
                          sx={{
                            py: 1.5,
                            transition: "all 0.2s ease",
                            "&:hover": {
                              bgcolor: "rgba(29,185,84,0.08)",
                              "& .play-overlay": { opacity: 1 },
                            },
                          }}
                        >
                          <ListItemAvatar>
                            <Box sx={{ position: "relative" }}>
                              <Avatar
                                src={track.albumArtThumb ?? undefined}
                                variant="rounded"
                                sx={{ width: 48, height: 48, borderRadius: 2 }}
                              >
                                <MusicNote fontSize="small" />
                              </Avatar>
                              <Box
                                className="play-overlay"
                                sx={{
                                  position: "absolute",
                                  inset: 0,
                                  borderRadius: 2,
                                  bgcolor: "rgba(0,0,0,0.5)",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  opacity: 0,
                                  transition: "opacity 0.2s",
                                }}
                              >
                                <PlayArrow sx={{ color: "white", fontSize: 22 }} />
                              </Box>
                            </Box>
                          </ListItemAvatar>
                          <ListItemText
                            primary={track.name}
                            secondary={track.artistLabel}
                            primaryTypographyProps={{ fontWeight: 600, noWrap: true }}
                            secondaryTypographyProps={{ noWrap: true }}
                          />
                          <Typography
                            variant="caption"
                            sx={{ color: "#535353", whiteSpace: "nowrap", ml: 1 }}
                          >
                            {timeAgo(track.playedAt)}
                          </Typography>
                          {renderFavButton(track)}
                        </ListItemButton>
                      </ListItem>
                    ))}
                  </List>
                </Box>
              ) : (
                emptyPanel(
                  <LibraryMusic sx={{ fontSize: 48, color: "#535353", mb: 2 }} />,
                  spotifyConnected
                    ? "Start listening on Spotify to see your history here."
                    : "History appears here after you connect Spotify. Until then, the dictionary and lyrics tools are ready to use.",
                  spotifyConnected ? "Search Music" : "Connect Spotify",
                  spotifyConnected ? () => navigate("/search") : handleConnect,
                )
              )}
            </Box>
          </Stack>
        )}

        {spotifyConnected && <MiniPlayer />}
      </Container>
    </Box>
  );
};

export default Dashboard;
