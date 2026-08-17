import express from "express";
import { protect } from "../middleware/authMiddleware";
import { validate } from "../middleware/validate";
import asyncHandler from "../utils/asyncHandler";
import {
  addFavorite,
  removeFavorite,
  getFavorites,
  checkFavorite,
  checkFavoritesBatch,
  addFavoriteSchema,
  trackParamSchema,
  favoritesQuerySchema,
  batchCheckSchema,
} from "../controllers/favoritesController";

const router = express.Router();

router.use(protect);

router.get("/", validate({ query: favoritesQuerySchema }), asyncHandler(getFavorites));

router.post("/", validate({ body: addFavoriteSchema }), asyncHandler(addFavorite));

// Declared before `/check/:trackId` so the literal path wins the match.
router.post(
  "/check",
  validate({ body: batchCheckSchema }),
  asyncHandler(checkFavoritesBatch),
);

router.get(
  "/check/:trackId",
  validate({ params: trackParamSchema }),
  asyncHandler(checkFavorite),
);

router.delete(
  "/:trackId",
  validate({ params: trackParamSchema }),
  asyncHandler(removeFavorite),
);

export default router;
