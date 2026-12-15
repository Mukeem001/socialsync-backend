import type { PlatformPostContent } from "../models/post.js";
import { z } from "zod";
import type { SocialAccountRecord, SocialPlatform } from "../models/social-account.js";
import { getCloudinaryConfig } from "./cloudinary.js";
import { decryptAccessToken } from "./token-vault.js";

const metaResponseSchema = z
  .object({
    id: z.string().optional(),
    post_id: z.string().optional(),
    video_id: z.string().optional(),
    upload_url: z.string().url().optional(),
    success: z.boolean().optional(),
    status_code: z.string().optional(),
    error: z
      .object({
        message: z.string().optional(),
        error_user_msg: z.string().optional(),
      })
      .optional(),
  })
  .passthrough();

type MetaResponse = z.infer<typeof metaResponseSchema>;

export interface MetaPublishResult {
  accountId: string;
  platform: SocialPlatform;
  status: "published" | "failed";
  providerPostId?: string;
  error?: string;
}

export interface MetaDeleteResult {
  accountId?: string;
  platform: SocialPlatform;
  status: "deleted" | "failed";
  error?: string;
}

class MetaPublishingError extends Error {}

function getGraphVersion() {
  const graphVersion = process.env.META_GRAPH_API_VERSION?.trim() || "v27.0";
  if (!/^v\d+\.\d+$/.test(graphVersion)) {
    throw new Error("META_GRAPH_API_VERSION must use the format vX.Y.");
  }
  return graphVersion;
}

function getMetaError(payload: MetaResponse, status: number) {
  const message =
    payload.error?.error_user_msg ||
    payload.error?.message ||
    `Meta returned HTTP ${status}.`;
  return message.slice(0, 900);
}

async function requestMeta(
  url: URL,
  init: RequestInit,
  timeoutMs = 30_000,
): Promise<MetaResponse> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new MetaPublishingError("Meta could not be reached. Try again later.");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new MetaPublishingError("Meta returned an unreadable response.");
  }
  const parsed = metaResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new MetaPublishingError("Meta returned an unexpected response.");
  }
  const payload = parsed.data;

  if (!response.ok || payload.error) {
    throw new MetaPublishingError(getMetaError(payload, response.status));
  }
  return payload;
}

function graphUrl(path: string) {
  return new URL(
    `https://graph.facebook.com/${getGraphVersion()}/${path.replace(/^\/+/, "")}`,
  );
}

async function postGraphForm(path: string, fields: Record<string, string>) {
  const body = new URLSearchParams(fields);
  return requestMeta(graphUrl(path), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
}

function validateHostedMediaUrl(value: string) {
  const { cloudName } = getCloudinaryConfig();
  let mediaUrl: URL;
  try {
    mediaUrl = new URL(value);
  } catch {
    throw new MetaPublishingError("Upload the media before publishing.");
  }
  if (
    mediaUrl.protocol !== "https:" ||
    mediaUrl.hostname !== "res.cloudinary.com" ||
    !mediaUrl.pathname.startsWith(`/${cloudName}/`)
  ) {
    throw new MetaPublishingError(
      "Media must be uploaded to the configured Cloudinary account.",
    );
  }
  return mediaUrl.toString();
}

async function publishFacebook(
  content: PlatformPostContent,
  account: SocialAccountRecord & { _id: { toString(): string } },
  token: string,
) {
  const mediaUrl = validateHostedMediaUrl(content.mediaUrl ?? "");
  const pageId = encodeURIComponent(account.providerAccountId);

  if (content.format === "Post" && content.mediaType === "image") {
    const result = await postGraphForm(`${pageId}/photos`, {
      url: mediaUrl,
      caption: content.caption,
      access_token: token,
    });
    const providerPostId = result.post_id || result.id;
    if (!providerPostId) {
      throw new MetaPublishingError("Meta did not confirm the Facebook post.");
    }
    return providerPostId;
  }

  if (content.format !== "Reel" || content.mediaType !== "video") {
    throw new MetaPublishingError(
      "Facebook publishing currently supports JPEG photo posts and MP4 Reels.",
    );
  }

  const start = await postGraphForm(`${pageId}/video_reels`, {
    upload_phase: "start",
    access_token: token,
  });
  if (!start.video_id || !start.upload_url) {
    throw new MetaPublishingError("Meta did not start the Facebook Reel upload.");
  }

  let uploadUrl: URL;
  try {
    uploadUrl = new URL(start.upload_url);
  } catch {
    throw new MetaPublishingError("Meta returned an invalid Reel upload URL.");
  }
  if (uploadUrl.protocol !== "https:" || uploadUrl.hostname !== "rupload.facebook.com") {
    throw new MetaPublishingError("Meta returned an untrusted Reel upload URL.");
  }

  const uploadResponse = await requestMeta(uploadUrl, {
    method: "POST",
    headers: {
      Authorization: `OAuth ${token}`,
      file_url: mediaUrl,
    },
  });
  if (uploadResponse.success !== true) {
    throw new MetaPublishingError("Meta did not confirm the Reel upload.");
  }

  const finished = await postGraphForm(`${pageId}/video_reels`, {
    video_id: start.video_id,
    upload_phase: "finish",
    video_state: "PUBLISHED",
    description: content.caption,
    access_token: token,
  });
  if (finished.success !== true) {
    throw new MetaPublishingError("Meta did not confirm the Facebook Reel.");
  }
  return start.video_id;
}

async function publishInstagram(
  content: PlatformPostContent,
  account: SocialAccountRecord & { _id: { toString(): string } },
  token: string,
) {
  const mediaUrl = validateHostedMediaUrl(content.mediaUrl ?? "");
  const accountId = encodeURIComponent(account.providerAccountId);
  const fields: Record<string, string> = {
    caption: content.caption,
    access_token: token,
  };

  if (content.format === "Post" && content.mediaType === "image") {
    fields.image_url = mediaUrl;
    if (content.altText) fields.alt_text = content.altText;
  } else if (content.format === "Reel" && content.mediaType === "video") {
    fields.media_type = "REELS";
    fields.video_url = mediaUrl;
    fields.share_to_feed = String(content.shareToFeed ?? true);
  } else {
    throw new MetaPublishingError(
      "Instagram publishing currently supports JPEG photo posts and MP4 Reels.",
    );
  }

  const container = await postGraphForm(`${accountId}/media`, fields);
  if (!container.id) {
    throw new MetaPublishingError("Meta did not create an Instagram media container.");
  }

  const containerUrl = graphUrl(encodeURIComponent(container.id));
  containerUrl.searchParams.set("fields", "status_code");
  let ready = false;
  const processingDeadline = Date.now() + 90_000;
  while (Date.now() < processingDeadline) {
    const status = await requestMeta(containerUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    }, 10_000);
    if (status.status_code === "FINISHED") {
      ready = true;
      break;
    }
    if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
      throw new MetaPublishingError("Meta could not process the Instagram media.");
    }
    const remaining = processingDeadline - Date.now();
    if (remaining > 0) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(3_000, remaining)),
      );
    }
  }
  if (!ready) {
    throw new MetaPublishingError(
      "Instagram is still processing the media. Please try publishing again shortly.",
    );
  }

  const published = await postGraphForm(`${accountId}/media_publish`, {
    creation_id: container.id,
    access_token: token,
  });
  if (!published.id) {
    throw new MetaPublishingError("Meta did not confirm the Instagram post.");
  }
  return published.id;
}

export async function publishToMeta(
  content: PlatformPostContent,
  account: SocialAccountRecord & { _id: { toString(): string } },
): Promise<MetaPublishResult> {
  const accountId = account._id.toString();
  try {
    const token = decryptAccessToken(account.encryptedAccessToken);
    let providerPostId: string;
    if (content.platform === "Facebook") {
      providerPostId = await publishFacebook(content, account, token);
    } else if (content.platform === "Instagram") {
      providerPostId = await publishInstagram(content, account, token);
    } else {
      throw new MetaPublishingError("This platform is not supported for publishing.");
    }
    return {
      accountId,
      platform: content.platform,
      status: "published",
      providerPostId,
    };
  } catch (error) {
    return {
      accountId,
      platform: content.platform,
      status: "failed",
      error:
        error instanceof Error
          ? error.message
          : "Publishing failed unexpectedly.",
    };
  }
}

export async function deleteFromMeta(
  platform: SocialPlatform,
  providerPostId: string,
  account: SocialAccountRecord & { _id: { toString(): string } },
): Promise<MetaDeleteResult> {
  const accountId = account._id.toString();
  try {
    if (platform !== "Facebook" && platform !== "Instagram") {
      throw new MetaPublishingError(
        `Deleting published ${platform} posts is not supported yet.`,
      );
    }

    const token = decryptAccessToken(account.encryptedAccessToken);
    const result = await requestMeta(
      graphUrl(encodeURIComponent(providerPostId)),
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    if (result.success !== true) {
      throw new MetaPublishingError(
        `Meta did not confirm deleting the ${platform} post.`,
      );
    }

    return { accountId, platform, status: "deleted" };
  } catch (error) {
    return {
      accountId,
      platform,
      status: "failed",
      error:
        error instanceof Error
          ? error.message
          : "Deleting the platform post failed unexpectedly.",
    };
  }
}
