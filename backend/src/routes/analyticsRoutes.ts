import express from "express";
import { protect } from "../middleware/authMiddleware";
import { validate } from "../middleware/validate";
import asyncHandler from "../utils/asyncHandler";
import {
  logPlay,
  getStats,
  getHistory,
  logPlaySchema,
  historyQuerySchema,
} from "../controllers/analyticsController";

const router = express.Router();

router.use(protect);

router.post("/log", validate({ body: logPlaySchema }), asyncHandler(logPlay));

router.get("/stats", asyncHandler(getStats));

router.get(
  "/history",
  validate({ query: historyQuerySchema }),
  asyncHandler(getHistory),
);

export default router;
