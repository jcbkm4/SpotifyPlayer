import express from "express";
import { protect, optionalAuth } from "../middleware/authMiddleware";
import { validate } from "../middleware/validate";
import { lyricsLimiter } from "../middleware/rateLimit";
import asyncHandler from "../utils/asyncHandler";
import {
  getTrackLyrics,
  getLyricById,
  addManualSong,
  getAllCachedSongs,
  lyricsQuerySchema,
  manualSongSchema,
  lyricIdSchema,
  catalogQuerySchema,
} from "../controllers/lyricsController";

const router = express.Router();

/**
 * The dictionary is intentionally a public feature, so the catalogue listing
 * stays readable without a session. It is bounded and rate limited instead: the
 * previous handler returned every cached document with full lyric text to any
 * anonymous caller.
 */
router.get(
  "/all",
  lyricsLimiter,
  optionalAuth,
  validate({ query: catalogQuerySchema }),
  asyncHandler(getAllCachedSongs),
);

/**
 * Lookup reaches an external provider and can create a database row, so it
 * requires a session. Left open, it was an unauthenticated write path and a way
 * to drive third-party traffic from this server's IP.
 */
router.get(
  "/",
  protect,
  lyricsLimiter,
  validate({ query: lyricsQuerySchema }),
  asyncHandler(getTrackLyrics),
);

router.post(
  "/manual",
  protect,
  lyricsLimiter,
  validate({ body: manualSongSchema }),
  asyncHandler(addManualSong),
);

// Declared last so `/all` is not captured by the `:id` pattern.
router.get(
  "/:id",
  lyricsLimiter,
  optionalAuth,
  validate({ params: lyricIdSchema }),
  asyncHandler(getLyricById),
);

export default router;
