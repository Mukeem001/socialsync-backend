import { model, models, Schema, type Model, type Types } from "mongoose";
import type { SocialPlatform } from "./social-account.js";

export type OAuthPlatform = Exclude<SocialPlatform, "LinkedIn">;

interface OAuthStateRecord {
  stateHash: string;
  userId: Types.ObjectId;
  clientProfileId: Types.ObjectId | null;
  platform: OAuthPlatform;
  expiresAt: Date;
}

const oauthStateSchema = new Schema<OAuthStateRecord>(
  {
    stateHash: { type: String, required: true, unique: true },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    clientProfileId: {
      type: Schema.Types.ObjectId,
      ref: "ClientProfile",
      default: null,
    },
    platform: {
      type: String,
      enum: ["Instagram", "Facebook", "Threads"],
      required: true,
    },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

oauthStateSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthState =
  (models.OAuthState as Model<OAuthStateRecord> | undefined) ??
  model<OAuthStateRecord>("OAuthState", oauthStateSchema);
