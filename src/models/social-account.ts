import { model, models, Schema, type Model, type Types } from "mongoose";

export type SocialPlatform = "Instagram" | "Facebook" | "Threads" | "LinkedIn";
export type SocialAccountStatus = "connected" | "expired" | "revoked";

export interface EncryptedAccessToken {
  iv: string;
  authTag: string;
  ciphertext: string;
}

export interface SocialAccountRecord {
  userId: Types.ObjectId;
  clientProfileId: Types.ObjectId | null;
  platform: SocialPlatform;
  providerAccountId: string;
  displayName: string;
  username: string;
  status: SocialAccountStatus;
  connectedAt: Date;
  encryptedAccessToken: EncryptedAccessToken;
  tokenExpiresAt: Date | null;
}

const encryptedAccessTokenSchema = new Schema<EncryptedAccessToken>(
  {
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
    ciphertext: { type: String, required: true },
  },
  { _id: false },
);

const socialAccountSchema = new Schema<SocialAccountRecord>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    clientProfileId: {
      type: Schema.Types.ObjectId,
      ref: "ClientProfile",
      default: null,
      index: true,
    },
    platform: {
      type: String,
      enum: ["Instagram", "Facebook", "Threads", "LinkedIn"],
      required: true,
    },
    providerAccountId: {
      type: String,
      required: true,
      trim: true,
    },
    displayName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    username: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    status: {
      type: String,
      enum: ["connected", "expired", "revoked"],
      required: true,
      default: "connected",
    },
    connectedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    encryptedAccessToken: {
      type: encryptedAccessTokenSchema,
      required: true,
      select: false,
    },
    tokenExpiresAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

socialAccountSchema.index(
  { userId: 1, platform: 1, providerAccountId: 1 },
  { unique: true },
);

export const SocialAccount =
  (models.SocialAccount as Model<SocialAccountRecord> | undefined) ??
  model<SocialAccountRecord>("SocialAccount", socialAccountSchema);
