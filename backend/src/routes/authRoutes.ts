import express from "express";
import {
  registerUser,
  loginUser,
  refreshToken,
  getMe,
  signupSchema,
  loginSchema,
} from "../controllers/authController";
import { protect } from "../middleware/authMiddleware";
import { validate } from "../middleware/validate";
import { authLimiter, signupLimiter } from "../middleware/rateLimit";
import asyncHandler from "../utils/asyncHandler";

const router = express.Router();

router.post(
  "/signup",
  signupLimiter,
  validate({ body: signupSchema }),
  asyncHandler(registerUser),
);

router.post(
  "/login",
  authLimiter,
  validate({ body: loginSchema }),
  asyncHandler(loginUser),
);

router.post("/refresh", authLimiter, asyncHandler(refreshToken));

router.get("/me", protect, asyncHandler(getMe));

export default router;
