import { Request, Response } from "express";
import { z } from "zod";
import { getLyrics } from "../services/lyricsService";
import Lyric from "../models/Lyric";
import ApiError from "../utils/ApiError";
import {
  validatedBody,
  validatedParams,
  validatedQuery,
  spotifyTrackId,
} from "../middleware/validate";

// ─── Schemas ─────────────────────────────────────────────────────
export const lyricsQuerySchema = z.object({
  trackName: z.string().trim().min(1, "trackName is required").max(300),
  artistName: z.string().trim().min(1, "artistName is required").max(300),
  spotifyTrackId,
  durationMs: z.coerce.number().int().min(0).max(24 * 60 * 60 * 1000).optional(),
});

export const manualSongSchema = z.object({
  trackName: z.string().trim().min(1, "trackName is required").max(300),
  artistName: z.string().trim().min(1, "artistName is required").max(300),
});

export const lyricIdSchema = z.object({
  id: z.string().regex(/^[0-9a-fA-F]{24}$/, "Invalid lyric id"),
});

/**
 * The dictionary view reads the whole cached corpus. Unbounded, that response
 * grew with the collection and was served to anonymous callers — a multi-megabyte
 * payload anyone could request repeatedly. Full lyric text is excluded here and
 * fetched per document on demand.
 */
export const catalogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
  includeLyrics: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

// @desc    Add a manual dictionary entry
// @route   POST /api/lyrics/manual
export const addManualSong = async (req: Request, res: Response): Promise<void> => {
  const { trackName, artistName } = validatedBody<z.infer<typeof manualSongSchema>>(req);

  const existing = await Lyric.findOne({
    trackName,
    artistName,
    isManual: true,
  }).lean();

  if (existing) throw ApiError.conflict("That song is already in the library");

  // `manual-` prefixed ids keep hand-entered rows out of the Spotify id space.
  const song = await Lyric.create({
    spotifyTrackId: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    trackName,
    artistName,
    syncedLyrics: null,
    plainLyrics: null,
    isManual: true,
  });

  res.status(201).json(song);
};

// @desc    List cached songs
// @route   GET /api/lyrics/all
export const getAllCachedSongs = async (req: Request, res: Response): Promise<void> => {
  const { limit, includeLyrics } = validatedQuery<z.infer<typeof catalogQuerySchema>>(req);

  // `hasLyrics` is computed server-side so a caller can show "how many of these
  // have lyrics" without downloading the lyric bodies to count them. Across the
  // current catalogue the text is ~90% of the response, and the common caller
  // (the dictionary tree) only reads the names.
  //
  // `spotifyTrackId` is included so a client can correlate a catalog entry with
  // the currently playing track — an inclusion projection drops every field not
  // named, and omitting it left the response with no usable external identifier.
  const songs = await Lyric.aggregate([
    { $sort: { createdAt: -1 } },
    { $limit: limit },
    {
      $project: {
        spotifyTrackId: 1,
        trackName: 1,
        artistName: 1,
        isManual: 1,
        hasLyrics: {
          $gt: [{ $strLenCP: { $ifNull: ["$plainLyrics", ""] } }, 0],
        },
        ...(includeLyrics ? { plainLyrics: 1 } : {}),
      },
    },
  ]);

  res.json(songs);
};

// @desc    One cached lyric document
// @route   GET /api/lyrics/:id
export const getLyricById = async (req: Request, res: Response): Promise<void> => {
  const { id } = validatedParams<z.infer<typeof lyricIdSchema>>(req);

  const lyric = await Lyric.findById(id).lean();
  if (!lyric) throw ApiError.notFound("Lyric not found");

  res.json(lyric);
};

// @desc    Lyrics for a specific track, fetching from the provider on a miss
// @route   GET /api/lyrics
export const getTrackLyrics = async (req: Request, res: Response): Promise<void> => {
  const params = validatedQuery<z.infer<typeof lyricsQuerySchema>>(req);

  const lyrics = await getLyrics(params);

  if (!lyrics?.syncedLyrics && !lyrics?.plainLyrics) {
    throw ApiError.notFound("Lyrics not found for this track");
  }

  res.json({
    spotifyTrackId: lyrics.spotifyTrackId,
    trackName: lyrics.trackName,
    artistName: lyrics.artistName,
    syncedLyrics: lyrics.syncedLyrics ?? null,
    plainLyrics: lyrics.plainLyrics ?? null,
  });
};
