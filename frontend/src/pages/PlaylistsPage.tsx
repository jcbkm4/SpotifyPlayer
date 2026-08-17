import React, { useEffect, useState } from "react";
import {
  Container,
  Typography,
  Box,
  Card,
  CardContent,
  CardMedia,
  CardActionArea,
  CircularProgress,
  Alert,
} from "@mui/material";
import { LibraryMusic } from "@mui/icons-material";
import { useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { useAuth } from "../context/AuthContext";
import { getPlaylists, getSpotifyLoginUrl } from "../services/spotifyService";
import { errorMessage } from "../services/apiClient";
import MiniPlayer from "../components/Player/MiniPlayer";
import SpotifyConnectPrompt from "../components/Spotify/SpotifyConnectPrompt";
import { useSpotifyConnection } from "../hooks/useSpotifyConnection";

interface Playlist {
  id: string;
  name: string;
  images?: Array<{ url?: string } | null> | null;
  tracks?: { total?: number } | null;
}

const PlaylistsPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const { spotifyConnected, loading: connectionLoading } = useSpotifyConnection(
    Boolean(user),
  );

  useEffect(() => {
    if (connectionLoading) return;

    let cancelled = false;

    const load = async () => {
      if (!user || !spotifyConnected) {
        setPlaylists([]);
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        const { data } = await getPlaylists();
        if (cancelled) return;
        // Spotify can return null entries for playlists that became unavailable.
        setPlaylists(
          (Array.isArray(data) ? data : []).filter(
            (playlist: Playlist | null): playlist is Playlist => Boolean(playlist?.id),
          ),
        );
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setPlaylists([]);
        setError(errorMessage(err, "Could not load your playlists."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [connectionLoading, spotifyConnected, user]);

  const handleConnect = async () => {
    try {
      window.location.href = await getSpotifyLoginUrl();
    } catch (err) {
      setError(errorMessage(err, "Could not start the Spotify connection."));
    }
  };

  return (
    <Container maxWidth="lg" sx={{ mt: 4, pb: 12 }}>
      <Typography variant="h4" fontWeight="bold" gutterBottom>
        Your Library
      </Typography>

      {!connectionLoading && !spotifyConnected ? (
        <Box sx={{ mt: 4 }}>
          <SpotifyConnectPrompt
            title="Playlists Need Spotify"
            description="This page imports your Spotify playlists. Connect your account to browse them here, or keep using the public dictionary and lyrics tools without it."
            onPrimaryAction={handleConnect}
            onSecondaryAction={() => navigate("/dictionary")}
          />
        </Box>
      ) : loading || connectionLoading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 10 }}>
          <CircularProgress sx={{ color: "#1DB954" }} />
        </Box>
      ) : error ? (
        <Alert severity="warning" sx={{ mt: 4 }}>
          {error}
        </Alert>
      ) : playlists.length === 0 ? (
        <Box sx={{ textAlign: "center", py: 10 }}>
          <LibraryMusic sx={{ fontSize: 48, color: "#535353", mb: 2 }} />
          <Typography color="text.secondary">
            No playlists found in your Spotify library yet.
          </Typography>
        </Box>
      ) : (
        <Box
          sx={{
            display: "grid",
            gap: 3,
            mt: 4,
            gridTemplateColumns: {
              xs: "repeat(2, 1fr)",
              sm: "repeat(3, 1fr)",
              md: "repeat(4, 1fr)",
            },
          }}
        >
          {playlists.map((playlist, index) => {
            const cover = playlist.images?.find((image) => image?.url)?.url;

            return (
              <Card
                key={playlist.id}
                component={motion.div}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                // Cap the stagger so a large library does not delay the last
                // card by many seconds.
                transition={{ delay: Math.min(index * 0.05, 0.6) }}
                whileHover={{ y: -10 }}
                sx={{ borderRadius: 4, bgcolor: "#181818", height: "100%" }}
              >
                <CardActionArea
                  onClick={() => navigate(`/playlist/${playlist.id}`)}
                  sx={{
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "flex-start",
                  }}
                >
                  <Box sx={{ overflow: "hidden", width: "100%" }}>
                    {cover ? (
                      <CardMedia
                        component="img"
                        image={cover}
                        alt={playlist.name}
                        sx={{
                          aspectRatio: "1/1",
                          objectFit: "cover",
                          transition: "0.3s",
                          "&:hover": { transform: "scale(1.1)" },
                        }}
                      />
                    ) : (
                      // Previously pointed at via.placeholder.com, a host that
                      // no longer resolves — every fallback was a broken image.
                      <Box
                        sx={{
                          aspectRatio: "1/1",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          bgcolor: "rgba(255,255,255,0.04)",
                        }}
                      >
                        <LibraryMusic sx={{ fontSize: 48, color: "#535353" }} />
                      </Box>
                    )}
                  </Box>
                  <CardContent sx={{ width: "100%" }}>
                    <Typography
                      gutterBottom
                      variant="h6"
                      noWrap
                      sx={{ color: "white", fontSize: "1rem", fontWeight: "bold" }}
                    >
                      {playlist.name}
                    </Typography>
                    <Typography variant="body2" color="gray">
                      {playlist.tracks?.total ?? 0} tracks
                    </Typography>
                  </CardContent>
                </CardActionArea>
              </Card>
            );
          })}
        </Box>
      )}

      {user && spotifyConnected && <MiniPlayer />}
    </Container>
  );
};

export default PlaylistsPage;
