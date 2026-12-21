import { createHash, randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { requireAuth } from "../middleware/require-auth.js";
import { resolveClientProfile } from "../middleware/resolve-client-profile.js";
import { requireSameOrigin } from "../middleware/require-same-origin.js";
import {
  OAuthState,
  type OAuthClient,
  type OAuthPlatform,
} from "../models/oauth-state.js";
import {
  completeFacebookPageSelection,
  connectFacebookOrInstagram,
  connectThreads,
  createAuthorizationUrl,
  createFacebookPageSelection,
  getFacebookPageSelection,
  getFrontendUrl,
  OAuthProviderError,
  type OAuthFailureReason,
} from "../services/social-oauth.js";
import {
  assertTokenEncryptionConfigured,
  OAuthConfigurationError,
} from "../services/token-vault.js";

const router = Router();
const platformSchema = z.enum(["Facebook", "Instagram", "Threads"]);
const startRequestSchema = z
  .object({
    platform: platformSchema,
    client: z.enum(["web", "mobile"]).default("web"),
  })
  .strict();
const selectionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const selectedPageIdsSchema = z
  .array(z.string().min(1).max(100))
  .min(1)
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length);
const stateLifetimeMs = 10 * 60 * 1000;

function hashState(state: string) {
  return createHash("sha256").update(state).digest("hex");
}

function queryString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function callbackClientFromState(state: string): OAuthClient {
  return state.startsWith("m.") ? "mobile" : "web";
}

function redirectToFrontend(
  response: Response,
  status: "connected" | "cancelled" | "failed" | "select",
  platform?: OAuthPlatform,
  reason?: OAuthFailureReason,
  selectionId?: string,
  client: OAuthClient = "web",
) {
  const url =
    client === "mobile" ? new URL("socialsync:///oauth") : getFrontendUrl();
  url.searchParams.set("socialConnect", status);
  if (platform) {
    url.searchParams.set("platform", platform);
  }
  if (reason) {
    url.searchParams.set("reason", reason);
  }
  if (selectionId) {
    url.searchParams.set("selectionId", selectionId);
  }
  response.redirect(url.toString());
}

router.post(
  "/start",
  requireAuth,
  resolveClientProfile,
  requireSameOrigin,
  async (request, response) => {
  const userId = request.authUser?.id;
  const isMobileRequest = request.get("x-socialsync-client") === "mobile";
  const parsedRequest = startRequestSchema.safeParse({
    ...request.body,
    ...(isMobileRequest ? { client: "mobile" } : {}),
  });
  if (!userId) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }
  if (!parsedRequest.success) {
    response.status(400).json({ error: "Choose a supported social platform." });
    return;
  }

  const { platform, client } = parsedRequest.data;
  const randomState = randomBytes(32).toString("base64url");
  const state = client === "mobile" ? `m.${randomState}` : randomState;

  try {
    if (client === "web") getFrontendUrl();
    assertTokenEncryptionConfigured();
    const authorizationUrl = createAuthorizationUrl(platform, state);
    await OAuthState.create({
      stateHash: hashState(state),
      userId: new Types.ObjectId(userId),
      clientProfileId: request.clientProfileId ?? null,
      platform,
      client,
      expiresAt: new Date(Date.now() + stateLifetimeMs),
    });
    response.json({ authorizationUrl });
  } catch (error) {
    console.error(
      "OAuth flow could not be started:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response
      .status(error instanceof OAuthConfigurationError ? 503 : 500)
      .json({
        error:
          error instanceof OAuthConfigurationError
            ? error.message
            : "Unable to start the social account connection.",
      });
  }
  },
);

router.get(
  "/facebook-pages/:selectionId",
  requireAuth,
  async (request, response) => {
    const userId = request.authUser?.id;
    const selectionId = selectionIdSchema.safeParse(
      request.params.selectionId,
    );
    if (!userId) {
      response.status(401).json({ error: "Authentication required." });
      return;
    }
    if (!selectionId.success) {
      response.status(400).json({ error: "Invalid Facebook Page selection." });
      return;
    }

    try {
      const pages = await getFacebookPageSelection(
        new Types.ObjectId(userId),
        selectionId.data,
      );
      if (!pages) {
        response.status(404).json({
          error: "This Facebook Page selection expired. Please connect again.",
        });
        return;
      }
      response.json({ pages });
    } catch (error) {
      console.error(
        "Facebook Page selection lookup failed:",
        error instanceof Error ? error.name : "Unknown error",
      );
      response.status(500).json({
        error: "Unable to load Facebook Pages for selection.",
      });
    }
  },
);

router.post(
  "/facebook-pages/:selectionId/connect",
  requireAuth,
  requireSameOrigin,
  async (request, response) => {
    const userId = request.authUser?.id;
    const selectionId = selectionIdSchema.safeParse(
      request.params.selectionId,
    );
    const pageIds = selectedPageIdsSchema.safeParse(request.body?.pageIds);
    if (!userId) {
      response.status(401).json({ error: "Authentication required." });
      return;
    }
    if (!selectionId.success || !pageIds.success) {
      response.status(400).json({
        error: "Choose at least one valid Facebook Page.",
      });
      return;
    }

    try {
      const result = await completeFacebookPageSelection(
        new Types.ObjectId(userId),
        selectionId.data,
        pageIds.data,
      );
      if (result.status === "not_found") {
        response.status(404).json({
          error: "This Facebook Page selection expired. Please connect again.",
        });
        return;
      }
      if (result.status === "invalid_selection") {
        response.status(400).json({
          error: "Select only Pages listed in this connection request.",
        });
        return;
      }
      if (result.status === "profile_conflict") {
        response.status(409).json({
          error:
            "One or more selected Pages are already connected to another SocialSync profile. Disconnect them there before connecting them here.",
        });
        return;
      }
      response.json({ connected: result.count });
    } catch (error) {
      console.error(
        "Facebook Page connection failed:",
        error instanceof Error ? error.name : "Unknown error",
      );
      if (
        error instanceof OAuthProviderError &&
        error.reason === "account_assigned_to_profile"
      ) {
        response.status(409).json({ error: error.message });
        return;
      }
      response.status(500).json({
        error: "Unable to connect the selected Facebook Pages.",
      });
    }
  },
);

async function finishCallback(
  request: Request,
  response: Response,
  callbackPlatform: "meta" | "threads",
) {
  const state = queryString(request.query.state);
  if (!state) {
    response
      .status(400)
      .type("text/plain")
      .send("OAuth state is missing. Start the connection again in SocialSync.");
    return;
  }

  const fallbackClient = callbackClientFromState(state);
  if (state.length > 200) {
    redirectToFrontend(
      response,
      "failed",
      undefined,
      undefined,
      undefined,
      fallbackClient,
    );
    return;
  }

  let oauthState;
  try {
    oauthState = await OAuthState.findOneAndDelete({
      stateHash: hashState(state),
      expiresAt: { $gt: new Date() },
    });
  } catch (error) {
    console.error(
      "OAuth state validation failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    redirectToFrontend(
      response,
      "failed",
      undefined,
      undefined,
      undefined,
      fallbackClient,
    );
    return;
  }

  if (!oauthState) {
    redirectToFrontend(
      response,
      "failed",
      undefined,
      undefined,
      undefined,
      fallbackClient,
    );
    return;
  }

  const platform = oauthState.platform;
  if (
    (callbackPlatform === "threads" && platform !== "Threads") ||
    (callbackPlatform === "meta" && platform === "Threads")
  ) {
    redirectToFrontend(
      response,
      "failed",
      platform,
      undefined,
      undefined,
      oauthState.client,
    );
    return;
  }

  const providerError = queryString(request.query.error);
  if (providerError) {
    redirectToFrontend(
      response,
      providerError === "access_denied" ? "cancelled" : "failed",
      platform,
      undefined,
      undefined,
      oauthState.client,
    );
    return;
  }

  const code = queryString(request.query.code);
  if (!code || code.length > 4096) {
    redirectToFrontend(
      response,
      "failed",
      platform,
      undefined,
      undefined,
      oauthState.client,
    );
    return;
  }

  try {
    if (platform === "Threads") {
      await connectThreads(
        oauthState.userId,
        oauthState.clientProfileId ?? null,
        code,
      );
    } else if (platform === "Facebook") {
      const selectionId = await createFacebookPageSelection(
        oauthState.userId,
        oauthState.clientProfileId ?? null,
        code,
      );
      redirectToFrontend(
        response,
        "select",
        platform,
        undefined,
        selectionId,
        oauthState.client,
      );
      return;
    } else {
      await connectFacebookOrInstagram(
        oauthState.userId,
        oauthState.clientProfileId ?? null,
        platform,
        code,
      );
    }
    redirectToFrontend(
      response,
      "connected",
      platform,
      undefined,
      undefined,
      oauthState.client,
    );
  } catch (error) {
    console.error(
      "OAuth callback failed:",
      error instanceof OAuthProviderError
        ? error.message
        : error instanceof Error
          ? error.name
          : "Unknown error",
    );
    redirectToFrontend(
      response,
      "failed",
      platform,
      error instanceof OAuthProviderError ? error.reason : "provider_error",
      undefined,
      oauthState.client,
    );
  }
}

router.get("/meta/callback", async (request, response) => {
  await finishCallback(request, response, "meta");
});

router.get("/threads/callback", async (request, response) => {
  await finishCallback(request, response, "threads");
});

export default router;
