import React, { useState } from "react";
import { Alert, Box, CircularProgress, Container, Snackbar } from "@mui/material";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { getSpotifyLoginUrl } from "../services/spotifyService";
import { errorMessage } from "../services/apiClient";
import NowPlaying from "../components/Player/NowPlaying";
import SpotifyConnectPrompt from "../components/Spotify/SpotifyConnectPrompt";
import { useSpotifyConnection } from "../hooks/useSpotifyConnection";

const PlayerPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [notice, setNotice] = useState<string | null>(null);

  const { spotifyConnected, loading } = useSpotifyConnection(Boolean(user));

  if (!user) return null;

  const handleConnect = async () => {
    try {
      window.location.href = await getSpotifyLoginUrl();
    } catch (error) {
      setNotice(errorMessage(error, "Could not start the Spotify connection."));
    }
  };

  return (
    <Container maxWidth="lg" sx={{ mt: 8 }}>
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

      {loading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 10 }}>
          <CircularProgress sx={{ color: "#1DB954" }} />
        </Box>
      ) : !spotifyConnected ? (
        <SpotifyConnectPrompt
          title="Live Player Needs Spotify"
          description="The player syncs to your active Spotify session for transport controls, queue actions, and timed lyrics. Connect Spotify to unlock it."
          onPrimaryAction={handleConnect}
          onSecondaryAction={() => navigate("/dictionary")}
        />
      ) : (
        <NowPlaying />
      )}
    </Container>
  );
};

export default PlayerPage;
