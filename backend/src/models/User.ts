import mongoose, { Document, Schema } from "mongoose";
import { decryptToken, encryptToken } from "../utils/crypto";

export interface IUser extends Document {
  name: string;
  email: string;
  passwordHash: string;
  /** Ciphertext at rest; use `getSpotifyTokens()` to read plaintext. */
  spotifyAccessToken?: string;
  spotifyRefreshToken?: string;
  spotifyConnectedAt?: Date;
  createdAt: Date;
  updatedAt: Date;

  getSpotifyTokens(): { accessToken: string | null; refreshToken: string | null };
  setSpotifyTokens(tokens: { accessToken?: string; refreshToken?: string }): void;
  clearSpotifyTokens(): void;
}

const UserSchema = new Schema<IUser>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      // Normalising on write is what makes the unique index meaningful:
      // without it 'A@b.com' and 'a@b.com' are two accounts.
      lowercase: true,
      maxlength: 254,
    },
    passwordHash: {
      type: String,
      required: true,
      // Never returned by a query unless explicitly selected, so a stray
      // `User.find()` in a response handler cannot leak hashes.
      select: false,
    },
    spotifyAccessToken: { type: String, select: false },
    spotifyRefreshToken: { type: String, select: false },
    spotifyConnectedAt: { type: Date },
  },
  { timestamps: true },
);

// ─── Transparent encryption ──────────────────────────────────────
// Sealing here rather than at each call site means no future controller can
// forget to encrypt.
const sealTokenFields = function (this: IUser, next: (err?: Error) => void) {
  if (this.isModified("spotifyAccessToken") && this.spotifyAccessToken) {
    this.spotifyAccessToken = encryptToken(this.spotifyAccessToken);
  }
  if (this.isModified("spotifyRefreshToken") && this.spotifyRefreshToken) {
    this.spotifyRefreshToken = encryptToken(this.spotifyRefreshToken);
  }
  next();
};

UserSchema.pre("save", sealTokenFields);

// `findOneAndUpdate` bypasses document middleware, so the OAuth callback path
// needs its own hook.
UserSchema.pre("findOneAndUpdate", function (next) {
  const update = this.getUpdate() as Record<string, unknown> | null;
  if (!update) return next();

  const target = (update.$set as Record<string, unknown>) ?? update;

  for (const field of ["spotifyAccessToken", "spotifyRefreshToken"]) {
    const value = target[field];
    if (typeof value === "string" && value) {
      target[field] = encryptToken(value);
    }
  }

  next();
});

// ─── Instance helpers ────────────────────────────────────────────
UserSchema.methods.getSpotifyTokens = function (this: IUser) {
  return {
    accessToken: decryptToken(this.spotifyAccessToken),
    refreshToken: decryptToken(this.spotifyRefreshToken),
  };
};

UserSchema.methods.setSpotifyTokens = function (
  this: IUser,
  tokens: { accessToken?: string; refreshToken?: string },
) {
  if (tokens.accessToken) this.spotifyAccessToken = tokens.accessToken;
  // Spotify may rotate the refresh token; when it does not, the response omits
  // it and the stored one must be left alone.
  if (tokens.refreshToken) this.spotifyRefreshToken = tokens.refreshToken;
  this.spotifyConnectedAt = new Date();
};

UserSchema.methods.clearSpotifyTokens = function (this: IUser) {
  this.spotifyAccessToken = undefined;
  this.spotifyRefreshToken = undefined;
  this.spotifyConnectedAt = undefined;
};

// No explicit `UserSchema.index({ email: 1 })` here: `unique: true` on the
// field already builds that index, and declaring both makes Mongoose warn about
// a duplicate on every boot.

export default mongoose.model<IUser>("User", UserSchema);
