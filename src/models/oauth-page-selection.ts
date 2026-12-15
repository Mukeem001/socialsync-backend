import { model, models, Schema, type Model, type Types } from "mongoose";
import type { EncryptedAccessToken } from "./social-account.js";

interface FacebookPageOption {
  providerAccountId: string;
  displayName: string;
  username: string;
  encryptedAccessToken: EncryptedAccessToken;
}

interface OAuthPageSelectionRecord {
  selectionHash: string;
  userId: Types.ObjectId;
  clientProfileId: Types.ObjectId | null;
  pages: FacebookPageOption[];
  expiresAt: Date;
}

const encryptedAccessTokenSchema = new Schema<EncryptedAccessToken>(
  {
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
    ciphertext: { type: String, required: true },
  },
  { _id: false },
);

const facebookPageOptionSchema = new Schema<FacebookPageOption>(
  {
    providerAccountId: { type: String, required: true },
    displayName: { type: String, required: true },
    username: { type: String, required: true },
    encryptedAccessToken: {
      type: encryptedAccessTokenSchema,
      required: true,
    },
  },
  { _id: false },
);

const oauthPageSelectionSchema = new Schema<OAuthPageSelectionRecord>(
  {
    selectionHash: { type: String, required: true, unique: true },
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
    },
    pages: { type: [facebookPageOptionSchema], required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

oauthPageSelectionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OAuthPageSelection =
  (models.OAuthPageSelection as Model<OAuthPageSelectionRecord> | undefined) ??
  model<OAuthPageSelectionRecord>(
    "OAuthPageSelection",
    oauthPageSelectionSchema,
  );
