import express from "express";
import { protect } from "../middleware/authMiddleware";
import { validate } from "../middleware/validate";
import { playbackLimiter } from "../middleware/rateLimit";
import asyncHandler from "../utils/asyncHandler";
import {
  loginSpotify,
  spotifyCallback,
  disconnectSpotify,
  getCurrentTrack,
  playTrack,
  pauseTrack,
  nextTrack,
  previousTrack,
  seekTrack,
  getTopTracks,
  getUserPlaylists,
  getRecentlyPlayed,
  searchSpotify,
  getUserProfile,
  getPlaylistTracks,
  getDevices,
  getQueue,
  addToQueue,
  setVolume,
  setShuffle,
  setRepeat,
  transferPlayback,
  callbackSchema,
  seekSchema,
  volumeSchema,
  shuffleSchema,
  repeatSchema,
  searchSchema,
  playSchema,
  queueSchema,
  transferSchema,
  playlistParamsSchema,
} from "../controllers/spotifyController";

const router = express.Router();

// The OAuth callback is reached by a browser redirect from Spotify and carries
// no Authorization header — the signed `state` parameter carries identity.
router.get(
  "/callback",
  validate({ query: callbackSchema }),
  asyncHandler(spotifyCallback),
);

// Everything below requires a session.
router.use(protect);

router.get("/login-url", asyncHandler(loginSpotify));
router.post("/disconnect", asyncHandler(disconnectSpotify));

// ─── Player (polled frequently; own rate-limit bucket) ───────────
router.get("/current-track", playbackLimiter, asyncHandler(getCurrentTrack));
router.post(
  "/play",
  playbackLimiter,
  validate({ body: playSchema }),
  asyncHandler(playTrack),
);
router.post("/pause", playbackLimiter, asyncHandler(pauseTrack));
router.post("/next", playbackLimiter, asyncHandler(nextTrack));
router.post("/previous", playbackLimiter, asyncHandler(previousTrack));
router.put(
  "/seek",
  playbackLimiter,
  validate({ query: seekSchema }),
  asyncHandler(seekTrack),
);

// ─── Player settings ─────────────────────────────────────────────
router.put(
  "/volume",
  playbackLimiter,
  validate({ query: volumeSchema }),
  asyncHandler(setVolume),
);
router.put(
  "/shuffle",
  playbackLimiter,
  validate({ query: shuffleSchema }),
  asyncHandler(setShuffle),
);
router.put(
  "/repeat",
  playbackLimiter,
  validate({ query: repeatSchema }),
  asyncHandler(setRepeat),
);
router.put(
  "/transfer",
  playbackLimiter,
  validate({ body: transferSchema }),
  asyncHandler(transferPlayback),
);

// ─── Data ────────────────────────────────────────────────────────
router.get("/profile", asyncHandler(getUserProfile));
router.get("/top-tracks", asyncHandler(getTopTracks));
router.get("/recently-played", asyncHandler(getRecentlyPlayed));
router.get("/devices", asyncHandler(getDevices));
router.get("/search", validate({ query: searchSchema }), asyncHandler(searchSpotify));

router.get("/playlists", asyncHandler(getUserPlaylists));
router.get(
  "/playlists/:id",
  validate({ params: playlistParamsSchema }),
  asyncHandler(getPlaylistTracks),
);

// ─── Queue ───────────────────────────────────────────────────────
router.get("/queue", playbackLimiter, asyncHandler(getQueue));
router.post(
  "/queue",
  playbackLimiter,
  validate({ query: queueSchema }),
  asyncHandler(addToQueue),
);

export default router;
