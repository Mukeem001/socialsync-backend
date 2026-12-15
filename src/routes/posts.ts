import { Router, type Request, type Response } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { requireAuth } from "../middleware/require-auth.js";
import { resolveClientProfile } from "../middleware/resolve-client-profile.js";
import { requireSameOrigin } from "../middleware/require-same-origin.js";
import { Post } from "../models/post.js";
import { SocialAccount } from "../models/social-account.js";
import type { SocialPlatform } from "../models/social-account.js";
import { CloudinaryConfigurationError, getCloudinaryConfig } from "../services/cloudinary.js";
import {
  deleteFromMeta,
  publishToMeta,
  type MetaDeleteResult,
  type MetaPublishResult,
} from "../services/meta-publishing.js";

const router = Router();
const platformContentSchema = z
  .object({
    platform: z.enum(["Instagram", "Facebook", "Threads", "LinkedIn"]),
    format: z.enum(["Post", "Reel", "Video"]),
    caption: z.string().trim().min(1).max(63_000),
    accountIds: z
      .array(z.string().regex(/^[a-f\d]{24}$/i))
      .min(1)
      .max(10)
      .optional(),
    mediaUrl: z.string().url().max(2048).optional(),
    mediaType: z.enum(["image", "video"]).optional(),
    altText: z.string().trim().max(2200).optional(),
    location: z.string().trim().max(120).optional(),
    coverImageUrl: z.string().url().max(2048).optional(),
    shareToFeed: z.boolean().optional(),
    audience: z.enum(["Public", "Friends", "Only me"]).optional(),
    topic: z.string().trim().max(100).optional(),
    replyControl: z
      .enum(["Everyone", "People you follow", "Mentioned only"])
      .optional(),
    visibility: z.enum(["Anyone", "Connections"]).optional(),
    linkUrl: z.string().url().max(2048).optional(),
  })
  .strict()
  .superRefine((content, context) => {
    const allowedFormats: Record<SocialPlatform, readonly string[]> = {
      Instagram: ["Post", "Reel"],
      Facebook: ["Post", "Reel"],
      Threads: ["Post", "Video"],
      LinkedIn: ["Post", "Video"],
    };

    if (!allowedFormats[content.platform].includes(content.format)) {
      context.addIssue({
        code: "custom",
        path: ["format"],
        message: `${content.format} is not valid for ${content.platform}.`,
      });
    }

    const captionLimits: Record<SocialPlatform, number> = {
      Instagram: 2200,
      Facebook: 63_000,
      Threads: 500,
      LinkedIn: 3000,
    };
    if (content.caption.length > captionLimits[content.platform]) {
      context.addIssue({
        code: "custom",
        path: ["caption"],
        message: `${content.platform} caption is too long.`,
      });
    }

    const invalidFields: Partial<Record<SocialPlatform, (keyof typeof content)[]>> =
      {
        Instagram: ["audience", "topic", "replyControl", "visibility", "linkUrl"],
        Facebook: ["location", "topic", "replyControl", "visibility", "linkUrl"],
        Threads: [
          "location",
          "coverImageUrl",
          "shareToFeed",
          "audience",
          "visibility",
          "linkUrl",
        ],
        LinkedIn: [
          "location",
          "coverImageUrl",
          "shareToFeed",
          "audience",
          "topic",
          "replyControl",
        ],
      };

    for (const field of invalidFields[content.platform] ?? []) {
      if (content[field] !== undefined) {
        context.addIssue({
          code: "custom",
          path: [field],
          message: `${field} is not supported for ${content.platform}.`,
        });
      }
    }

    if (content.shareToFeed !== undefined && content.format !== "Reel") {
      context.addIssue({
        code: "custom",
        path: ["shareToFeed"],
        message: "shareToFeed is only valid for Reels.",
      });
    }
  });

const platformContentListSchema = z
  .array(platformContentSchema)
  .min(1)
  .max(4)
  .superRefine((platformContent, context) => {
    const platforms = platformContent.map(({ platform }) => platform);
    if (new Set(platforms).size !== platforms.length) {
      context.addIssue({
        code: "custom",
        path: [],
        message: "Each platform may only appear once per post.",
      });
    }
  });

const postFieldsSchema = z
  .object({
    platformContent: platformContentListSchema,
    scheduledAt: z.string().datetime().nullable().optional(),
  })
  .strict();

const publishRequestSchema = z
  .object({
    platformContent: platformContentListSchema,
  })
  .strict()
  .superRefine(({ platformContent }, context) => {
    const accountIds = platformContent.flatMap((content) => content.accountIds ?? []);
    if (new Set(accountIds).size !== accountIds.length) {
      context.addIssue({
        code: "custom",
        path: ["platformContent"],
        message: "Each connected account may only be selected once.",
      });
    }

    platformContent.forEach((content, index) => {
      if (content.platform !== "Facebook" && content.platform !== "Instagram") {
        context.addIssue({
          code: "custom",
          path: ["platformContent", index, "platform"],
          message: "Only Facebook and Instagram publishing are currently supported.",
        });
      }
      if (!content.accountIds?.length) {
        context.addIssue({
          code: "custom",
          path: ["platformContent", index, "accountIds"],
          message: "Choose at least one connected account.",
        });
      }
      if (!content.mediaUrl || !content.mediaType) {
        context.addIssue({
          code: "custom",
          path: ["platformContent", index, "mediaUrl"],
          message: "Upload an image or video before publishing.",
        });
      }
      const expectedMediaType = content.format === "Post" ? "image" : "video";
      if (content.mediaType && content.mediaType !== expectedMediaType) {
        context.addIssue({
          code: "custom",
          path: ["platformContent", index, "mediaType"],
          message: `${content.format} requires ${expectedMediaType} media.`,
        });
      }
      if (content.format === "Video") {
        context.addIssue({
          code: "custom",
          path: ["platformContent", index, "format"],
          message: "Video posts are not supported for Facebook or Instagram.",
        });
      }
    });
  });

const postUpdateSchema = postFieldsSchema
  .partial()
  .refine((fields) => Object.keys(fields).length > 0, {
    message: "At least one post field must be provided.",
  });

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z
    .enum(["all", "draft", "scheduled", "publishing", "published", "failed"])
    .default("all"),
});

const deletePostSchema = z
  .object({
    deleteFromPlatforms: z.boolean().default(false),
  })
  .strict();

function getUserId(request: Request, response: Response) {
  const userId = request.authUser?.id;
  if (!userId) {
    response.status(401).json({ error: "Authentication required." });
    return null;
  }
  return userId;
}

function respondWithValidationError(
  response: Response,
  message: string,
  issues: { path: PropertyKey[]; message: string }[],
) {
  response.status(400).json({
    error: message,
    details: issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    })),
  });
}

function parseScheduledAt(value: string | null | undefined) {
  if (value == null) return null;
  const scheduledAt = new Date(value);
  if (scheduledAt.getTime() <= Date.now()) return undefined;
  return scheduledAt;
}

function logPostError(operation: string, error: unknown, response: Response) {
  console.error(
    `${operation} failed:`,
    error instanceof Error ? error.name : "Unknown error",
  );
  response.status(500).json({ error: `Unable to ${operation}.` });
}

router.use(requireAuth, resolveClientProfile);

router.get("/", async (request, response) => {
  const userId = getUserId(request, response);
  if (!userId) return;

  const parsed = listQuerySchema.safeParse(request.query);
  if (!parsed.success) {
    respondWithValidationError(response, "Invalid pagination.", parsed.error.issues);
    return;
  }

  const { page, limit, status } = parsed.data;
  const clientScope = {
    userId,
    clientProfileId: request.clientProfileId ?? null,
  };
  const query = status === "all" ? clientScope : { ...clientScope, status };
  try {
    const [posts, total] = await Promise.all([
      Post.find(query)
        .select("-__v")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Post.countDocuments(query),
    ]);

    response.json({
      posts,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    logPostError("load posts", error, response);
  }
});

router.post("/publish", requireSameOrigin, async (request, response) => {
  const userId = getUserId(request, response);
  if (!userId) return;

  const parsed = publishRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    respondWithValidationError(response, "Invalid publishing data.", parsed.error.issues);
    return;
  }

  let cloudinaryConfig: ReturnType<typeof getCloudinaryConfig>;
  try {
    cloudinaryConfig = getCloudinaryConfig();
  } catch (error) {
    if (error instanceof CloudinaryConfigurationError) {
      response.status(503).json({ error: error.message });
      return;
    }
    logPostError("prepare publishing", error, response);
    return;
  }

  const platformContent = parsed.data.platformContent;
  for (const content of platformContent) {
    if (!content.mediaUrl) {
      response.status(400).json({ error: "Upload the media before publishing." });
      return;
    }
    let mediaUrl: URL;
    try {
      mediaUrl = new URL(content.mediaUrl);
    } catch {
      response.status(400).json({ error: "Upload the media before publishing." });
      return;
    }
    if (
      mediaUrl.protocol !== "https:" ||
      mediaUrl.hostname !== "res.cloudinary.com" ||
      !mediaUrl.pathname.startsWith(`/${cloudinaryConfig.cloudName}/`)
    ) {
      response.status(400).json({
        error: "Media must be uploaded to the configured Cloudinary account.",
      });
      return;
    }
  }

  const requestedAccountIds = platformContent.flatMap(
    (content) => content.accountIds ?? [],
  );
  try {
    const accounts = await SocialAccount.find({
      userId,
      clientProfileId: request.clientProfileId ?? null,
      _id: { $in: requestedAccountIds },
    })
      .select("+encryptedAccessToken")
      .lean();
    const accountsById = new Map(
      accounts.map((account) => [account._id.toString(), account]),
    );
    const invalidTarget = platformContent.some((content) =>
      (content.accountIds ?? []).some((accountId) => {
        const account = accountsById.get(accountId);
        return (
          !account ||
          account.status !== "connected" ||
          account.platform !== content.platform ||
          (account.tokenExpiresAt !== null &&
            account.tokenExpiresAt <= new Date())
        );
      }),
    );
    if (invalidTarget) {
      response.status(400).json({
        error: "One or more selected accounts are unavailable. Reload your connected accounts and try again.",
      });
      return;
    }

    const post = await Post.create({
      userId,
      clientProfileId: request.clientProfileId ?? null,
      platformContent,
      scheduledAt: null,
      status: "publishing",
    });
    const results: MetaPublishResult[] = [];
    for (const content of platformContent) {
      if (content.platform !== "Facebook" && content.platform !== "Instagram") {
        throw new Error("Unsupported platform reached the publishing service.");
      }
      for (const accountId of content.accountIds ?? []) {
        const account = accountsById.get(accountId);
        if (!account) {
          throw new Error("A selected social account could not be loaded.");
        }
        results.push(await publishToMeta(content, account));
      }
    }

    const allPublished = results.every((result) => result.status === "published");
    post.publishResults = results;
    post.status = allPublished ? "published" : "failed";
    await post.save();

    response.status(allPublished ? 201 : 207).json({ post, results });
  } catch (error) {
    logPostError("publish post", error, response);
  }
});

router.post("/", requireSameOrigin, async (request, response) => {
  const userId = getUserId(request, response);
  if (!userId) return;

  const parsed = postFieldsSchema.safeParse(request.body);
  if (!parsed.success) {
    respondWithValidationError(response, "Invalid post data.", parsed.error.issues);
    return;
  }

  const scheduledAt = parseScheduledAt(parsed.data.scheduledAt);
  if (parsed.data.scheduledAt && !scheduledAt) {
    response.status(400).json({ error: "Scheduled time must be in the future." });
    return;
  }

  try {
    const post = await Post.create({
      userId,
      clientProfileId: request.clientProfileId ?? null,
      platformContent: parsed.data.platformContent,
      scheduledAt,
      status: scheduledAt ? "scheduled" : "draft",
    });
    response.status(201).json({ post });
  } catch (error) {
    logPostError("create post", error, response);
  }
});

router.get("/:postId", async (request, response) => {
  const userId = getUserId(request, response);
  if (!userId) return;

  const { postId } = request.params;
  if (!mongoose.isValidObjectId(postId)) {
    response.status(400).json({ error: "Invalid post ID." });
    return;
  }

  try {
    const post = await Post.findOne({
      _id: postId,
      userId,
      clientProfileId: request.clientProfileId ?? null,
    })
      .select("-__v")
      .lean();
    if (!post) {
      response.status(404).json({ error: "Post not found." });
      return;
    }
    response.json({ post });
  } catch (error) {
    logPostError("load post", error, response);
  }
});

router.patch("/:postId", requireSameOrigin, async (request, response) => {
  const userId = getUserId(request, response);
  if (!userId) return;

  const { postId } = request.params;
  if (!mongoose.isValidObjectId(postId)) {
    response.status(400).json({ error: "Invalid post ID." });
    return;
  }

  const parsed = postUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    respondWithValidationError(response, "Invalid post update.", parsed.error.issues);
    return;
  }

  try {
    const existing = await Post.findOne({
      _id: postId,
      userId,
      clientProfileId: request.clientProfileId ?? null,
    });
    if (!existing) {
      response.status(404).json({ error: "Post not found." });
      return;
    }

    if (existing.status !== "draft" && existing.status !== "scheduled") {
      response.status(409).json({ error: "This post can no longer be edited." });
      return;
    }

    let scheduledAt = existing.scheduledAt;
    let status = existing.status;
    if (parsed.data.scheduledAt !== undefined) {
      const nextScheduledAt = parseScheduledAt(parsed.data.scheduledAt);
      if (parsed.data.scheduledAt !== null && nextScheduledAt === undefined) {
        response.status(400).json({ error: "Scheduled time must be in the future." });
        return;
      }
      scheduledAt = nextScheduledAt ?? null;
      status = scheduledAt ? "scheduled" : "draft";
    }

    if (parsed.data.platformContent) {
      existing.platformContent = parsed.data.platformContent;
    }
    existing.scheduledAt = scheduledAt;
    existing.status = status;
    await existing.save();

    response.json({ post: existing });
  } catch (error) {
    logPostError("update post", error, response);
  }
});

router.delete("/:postId", requireSameOrigin, async (request, response) => {
  const userId = getUserId(request, response);
  if (!userId) return;

  const { postId } = request.params;
  if (!mongoose.isValidObjectId(postId)) {
    response.status(400).json({ error: "Invalid post ID." });
    return;
  }

  const parsed = deletePostSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    respondWithValidationError(response, "Invalid post deletion request.", parsed.error.issues);
    return;
  }

  try {
    const post = await Post.findOne({
      _id: postId,
      userId,
      clientProfileId: request.clientProfileId ?? null,
    });
    if (!post) {
      response.status(404).json({ error: "Post not found." });
      return;
    }
    if (post.status === "publishing") {
      response.status(409).json({
        error: "Wait for publishing to finish before deleting this post.",
      });
      return;
    }

    const platformResults: MetaDeleteResult[] = [];
    if (parsed.data.deleteFromPlatforms) {
      const publishedResults = (post.publishResults ?? []).filter(
        (result) => result.status === "published",
      );
      if (post.status === "published" && publishedResults.length === 0) {
        const targets = post.platformContent.flatMap((content) =>
          (content.accountIds ?? []).map((accountId) => ({
            accountId,
            platform: content.platform,
          })),
        );
        const unavailableTargets =
          targets.length > 0
            ? targets
            : post.platformContent.map((content) => ({
                platform: content.platform,
              }));
        platformResults.push(
          ...unavailableTargets.map((target) => ({
            ...target,
            status: "failed" as const,
            error:
              "No platform post ID was saved, so the published copy could not be deleted.",
          })),
        );
      } else if (publishedResults.length > 0) {
        const validAccountIds = [
          ...new Set(
            publishedResults
              .map((result) => result.accountId)
              .filter(mongoose.isValidObjectId),
          ),
        ];
        const accounts =
          validAccountIds.length > 0
            ? await SocialAccount.find({
                userId,
                clientProfileId: request.clientProfileId ?? null,
                _id: { $in: validAccountIds },
              })
                .select("+encryptedAccessToken")
                .lean()
            : [];
        const accountsById = new Map(
          accounts.map((account) => [account._id.toString(), account]),
        );

        for (const result of publishedResults) {
          if (!result.providerPostId) {
            platformResults.push({
              accountId: result.accountId,
              platform: result.platform,
              status: "failed",
              error:
                "No platform post ID was saved, so this published copy could not be deleted.",
            });
            continue;
          }
          if (result.platform !== "Facebook" && result.platform !== "Instagram") {
            platformResults.push({
              accountId: result.accountId,
              platform: result.platform,
              status: "failed",
              error: `Deleting published ${result.platform} posts is not supported yet.`,
            });
            continue;
          }
          if (!mongoose.isValidObjectId(result.accountId)) {
            platformResults.push({
              accountId: result.accountId,
              platform: result.platform,
              status: "failed",
              error: "The connected account could not be identified.",
            });
            continue;
          }

          const account = accountsById.get(result.accountId);
          if (!account || account.platform !== result.platform) {
            platformResults.push({
              accountId: result.accountId,
              platform: result.platform,
              status: "failed",
              error:
                "The connected account is no longer available. Reconnect it and delete the post from the platform.",
            });
            continue;
          }
          if (
            account.status !== "connected" ||
            (account.tokenExpiresAt !== null &&
              account.tokenExpiresAt <= new Date())
          ) {
            platformResults.push({
              accountId: result.accountId,
              platform: result.platform,
              status: "failed",
              error:
                "The connected account is unavailable or its access token has expired. Reconnect it and try again.",
            });
            continue;
          }

          platformResults.push(
            await deleteFromMeta(result.platform, result.providerPostId, account),
          );
        }
      }
    }

    const failedPlatformResults = platformResults.filter(
      (result) => result.status === "failed",
    );
    if (failedPlatformResults.length > 0) {
      response.status(207).json({
        deleted: false,
        platformResults,
      });
      return;
    }

    const deleted = await Post.findOneAndDelete({
      _id: postId,
      userId,
      clientProfileId: request.clientProfileId ?? null,
    });
    if (!deleted) {
      response.status(404).json({ error: "Post not found." });
      return;
    }
    response.json({ deleted: true, platformResults });
  } catch (error) {
    logPostError("delete post", error, response);
  }
});

export default router;
