import { Request, Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import ListeningHistory from "../models/ListeningHistory";
import {
  validatedBody,
  validatedQuery,
  spotifyTrackId,
  pagination,
} from "../middleware/validate";

// ─── Schemas ─────────────────────────────────────────────────────
export const logPlaySchema = z.object({
  spotifyTrackId,
  trackName: z.string().trim().min(1, "trackName is required").max(300),
  artistName: z.string().trim().min(1, "artistName is required").max(300),
  albumArt: z.string().trim().max(2000).optional().default(""),
  durationMs: z.coerce.number().int().min(0).max(24 * 60 * 60 * 1000).optional().default(0),
});

export const historyQuerySchema = pagination;

const userId = (req: Request): string => req.user!.id;

/**
 * Window within which a repeat of the same track is treated as the same play.
 *
 * The client logs a play whenever the visible track changes, which includes
 * every remount — reloading the player page ten times on one song previously
 * recorded ten plays and skewed every statistic derived from this collection.
 */
const DEDUPE_WINDOW_MS = 60 * 1000;

// @desc    Record a play event
// @route   POST /api/analytics/log
export const logPlay = async (req: Request, res: Response): Promise<void> => {
  const body = validatedBody<z.infer<typeof logPlaySchema>>(req);
  const uid = userId(req);
  const now = new Date();

  const recent = await ListeningHistory.findOne({
    userId: uid,
    spotifyTrackId: body.spotifyTrackId,
    playedAt: { $gte: new Date(now.getTime() - DEDUPE_WINDOW_MS) },
  })
    .select("_id")
    .lean();

  if (recent) {
    res.status(200).json({ deduplicated: true, id: recent._id });
    return;
  }

  const entry = await ListeningHistory.create({
    ...body,
    userId: uid,
    playedAt: now,
  });

  res.status(201).json(entry);
};

// @desc    Aggregated listening statistics
// @route   GET /api/analytics/stats
export const getStats = async (req: Request, res: Response): Promise<void> => {
  const uid = new mongoose.Types.ObjectId(userId(req));

  const [totalPlays, totalListeningTime, topArtists, topTracks, recentActivity] =
    await Promise.all([
      ListeningHistory.countDocuments({ userId: uid }),

      ListeningHistory.aggregate([
        { $match: { userId: uid } },
        { $group: { _id: null, total: { $sum: "$durationMs" } } },
      ]),

      ListeningHistory.aggregate([
        { $match: { userId: uid } },
        {
          $group: {
            _id: "$artistName",
            playCount: { $sum: 1 },
            lastPlayed: { $max: "$playedAt" },
          },
        },
        { $sort: { playCount: -1 } },
        { $limit: 5 },
        { $project: { artistName: "$_id", playCount: 1, lastPlayed: 1, _id: 0 } },
      ]),

      ListeningHistory.aggregate([
        { $match: { userId: uid } },
        {
          $group: {
            _id: { trackId: "$spotifyTrackId", trackName: "$trackName" },
            artistName: { $first: "$artistName" },
            albumArt: { $first: "$albumArt" },
            playCount: { $sum: 1 },
            lastPlayed: { $max: "$playedAt" },
          },
        },
        { $sort: { playCount: -1 } },
        { $limit: 5 },
        {
          $project: {
            spotifyTrackId: "$_id.trackId",
            trackName: "$_id.trackName",
            artistName: 1,
            albumArt: 1,
            playCount: 1,
            lastPlayed: 1,
            _id: 0,
          },
        },
      ]),

      ListeningHistory.aggregate([
        {
          $match: {
            userId: uid,
            playedAt: { $gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) },
          },
        },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$playedAt" } },
            count: { $sum: 1 },
            minutesListened: { $sum: { $divide: ["$durationMs", 60000] } },
          },
        },
        { $sort: { _id: 1 } },
        {
          $project: {
            date: "$_id",
            count: 1,
            minutesListened: { $round: ["$minutesListened", 0] },
            _id: 0,
          },
        },
      ]),
    ]);

  const totalMs = totalListeningTime[0]?.total ?? 0;
  const totalMinutes = Math.round(totalMs / 60000);

  res.json({
    totalPlays,
    totalMinutes,
    totalHours: Math.round(totalMinutes / 60),
    topArtists,
    topTracks,
    recentActivity,
  });
};

// @desc    Paginated listening history
// @route   GET /api/analytics/history
export const getHistory = async (req: Request, res: Response): Promise<void> => {
  // page/limit are schema-bounded, so `?limit=99999999` can no longer trigger
  // an unbounded collection scan and `?page=abc` can no longer produce NaN.
  const { page, limit } = validatedQuery<z.infer<typeof historyQuerySchema>>(req);
  const filter = { userId: userId(req) };

  const [history, total] = await Promise.all([
    ListeningHistory.find(filter)
      .sort({ playedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ListeningHistory.countDocuments(filter),
  ]);

  res.json({
    history,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
};
