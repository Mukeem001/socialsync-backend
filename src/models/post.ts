import { model, models, Schema, type Model, type Types } from "mongoose";
import type { SocialPlatform } from "./social-account.js";

export type PostFormat = "Post" | "Reel" | "Video";
export type PostStatus = "draft" | "scheduled" | "publishing" | "published" | "failed";

export interface PlatformPostContent {
  platform: SocialPlatform;
  format: PostFormat;
  caption: string;
  accountIds?: string[];
  mediaUrl?: string;
  mediaType?: "image" | "video";
  altText?: string;
  location?: string;
  coverImageUrl?: string;
  shareToFeed?: boolean;
  audience?: "Public" | "Friends" | "Only me";
  topic?: string;
  replyControl?: "Everyone" | "People you follow" | "Mentioned only";
  visibility?: "Anyone" | "Connections";
  linkUrl?: string;
}

interface PostRecord {
  userId: Types.ObjectId;
  clientProfileId: Types.ObjectId | null;
  platformContent: PlatformPostContent[];
  scheduledAt: Date | null;
  status: PostStatus;
  publishResults: {
    accountId: string;
    platform: SocialPlatform;
    status: "published" | "failed";
    providerPostId?: string;
    error?: string;
  }[];
  createdAt: Date;
  updatedAt: Date;
}

const platformPostContentSchema = new Schema<PlatformPostContent>(
  {
    platform: {
      type: String,
      enum: ["Instagram", "Facebook", "Threads", "LinkedIn"],
      required: true,
    },
    format: {
      type: String,
      enum: ["Post", "Reel", "Video"],
      required: true,
    },
    caption: { type: String, required: true, maxlength: 63_000 },
    accountIds: [{ type: String, maxlength: 24 }],
    mediaUrl: { type: String, maxlength: 2048 },
    mediaType: { type: String, enum: ["image", "video"] },
    altText: { type: String, maxlength: 2200 },
    location: { type: String, maxlength: 120 },
    coverImageUrl: { type: String, maxlength: 2048 },
    shareToFeed: Boolean,
    audience: { type: String, enum: ["Public", "Friends", "Only me"] },
    topic: { type: String, maxlength: 100 },
    replyControl: {
      type: String,
      enum: ["Everyone", "People you follow", "Mentioned only"],
    },
    visibility: { type: String, enum: ["Anyone", "Connections"] },
    linkUrl: { type: String, maxlength: 2048 },
  },
  { _id: false },
);

const postSchema = new Schema<PostRecord>(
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
    platformContent: {
      type: [platformPostContentSchema],
      required: true,
      validate: {
        validator: (content: PlatformPostContent[]) =>
          content.length > 0 && content.length <= 4,
        message: "A post must target between one and four platforms.",
      },
    },
    scheduledAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ["draft", "scheduled", "publishing", "published", "failed"],
      required: true,
      default: "draft",
    },
    publishResults: {
      type: [
        new Schema(
          {
            accountId: { type: String, required: true, maxlength: 24 },
            platform: {
              type: String,
              enum: ["Instagram", "Facebook", "Threads", "LinkedIn"],
              required: true,
            },
            status: {
              type: String,
              enum: ["published", "failed"],
              required: true,
            },
            providerPostId: { type: String, maxlength: 200 },
            error: { type: String, maxlength: 1000 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true },
);

postSchema.index({ userId: 1, clientProfileId: 1, createdAt: -1 });
postSchema.index({ status: 1, scheduledAt: 1 });

export const Post =
  (models.Post as Model<PostRecord> | undefined) ??
  model<PostRecord>("Post", postSchema);
