import { Request, Response } from "express";
import { z } from "zod";
import Favorite from "../models/Favorite";
import ApiError from "../utils/ApiError";
import {
  validatedBody,
  validatedParams,
  validatedQuery,
  spotifyTrackId,
  pagination,
} from "../middleware/validate";

// ─── Schemas ─────────────────────────────────────────────────────
export const addFavoriteSchema = z.object({
  spotifyTrackId,
  trackName: z.string().trim().min(1, "trackName is required").max(300),
  artistName: z.string().trim().min(1, "artistName is required").max(300),
  albumName: z.string().trim().max(300).optional().default(""),
  albumArt: z.string().trim().max(2000).optional().default(""),
  trackUri: z.string().trim().max(200).optional().default(""),
  durationMs: z.coerce.number().int().min(0).max(24 * 60 * 60 * 1000).optional().default(0),
});

export const trackParamSchema = z.object({ trackId: spotifyTrackId });

export const favoritesQuerySchema = pagination;

/**
 * Bounded because it is the input to a single `$in` query — the client sends
 * every track id on screen at once.
 */
export const batchCheckSchema = z.object({
  trackIds: z.array(spotifyTrackId).min(1).max(100),
});

const userId = (req: Request): string => req.user!.id;

// @desc    Add a track to favorites
// @route   POST /api/favorites
export const addFavorite = async (req: Request, res: Response): Promise<void> => {
  const body = validatedBody<z.infer<typeof addFavoriteSchema>>(req);

  const favorite = await Favorite.findOneAndUpdate(
    { userId: userId(req), spotifyTrackId: body.spotifyTrackId },
    { $set: { ...body, userId: userId(req) } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  res.status(201).json(favorite);
};

// @desc    Remove a track from favorites
// @route   DELETE /api/favorites/:trackId
export const removeFavorite = async (req: Request, res: Response): Promise<void> => {
  const { trackId } = validatedParams<z.infer<typeof trackParamSchema>>(req);

  const result = await Favorite.findOneAndDelete({
    userId: userId(req),
    spotifyTrackId: trackId,
  });

  if (!result) throw ApiError.notFound("Favorite not found");

  res.json({ message: "Removed from favorites", spotifyTrackId: trackId });
};

// @desc    List favorites
// @route   GET /api/favorites
export const getFavorites = async (req: Request, res: Response): Promise<void> => {
  const { page, limit } = validatedQuery<z.infer<typeof favoritesQuerySchema>>(req);
  const filter = { userId: userId(req) };

  const [favorites, total] = await Promise.all([
    Favorite.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Favorite.countDocuments(filter),
  ]);

  res.json({
    favorites,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
};

// @desc    Check whether one track is favorited
// @route   GET /api/favorites/check/:trackId
export const checkFavorite = async (req: Request, res: Response): Promise<void> => {
  const { trackId } = validatedParams<z.infer<typeof trackParamSchema>>(req);

  const exists = await Favorite.exists({
    userId: userId(req),
    spotifyTrackId: trackId,
  });

  res.json({ isFavorited: Boolean(exists) });
};

// @desc    Check many tracks at once
// @route   POST /api/favorites/check
/**
 * Replaces the per-track check the UI used to fan out.
 *
 * Rendering a 20-track list issued 20 separate HTTP requests, each with its own
 * Mongo round trip — and browsers cap concurrent connections per host at six,
 * so they queued into several waves. This answers the same question with one
 * request and one indexed query.
 */
export const checkFavoritesBatch = async (req: Request, res: Response): Promise<void> => {
  const { trackIds } = validatedBody<z.infer<typeof batchCheckSchema>>(req);

  const found = await Favorite.find({
    userId: userId(req),
    spotifyTrackId: { $in: trackIds },
  })
    .select("spotifyTrackId")
    .lean<Array<{ spotifyTrackId: string }>>();

  const favorited = new Set(found.map((doc) => doc.spotifyTrackId));

  res.json({
    favorites: Object.fromEntries(
      trackIds.map((id) => [id, favorited.has(id)]),
    ),
  });
};
