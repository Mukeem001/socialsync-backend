import { createHash, randomBytes } from "node:crypto";
import { Types } from "mongoose";
import { z } from "zod";
import { allowedOrigins } from "../config.js";
import { OAuthPageSelection } from "../models/oauth-page-selection.js";
import { SocialAccount, type SocialPlatform } from "../models/social-account.js";
import type { OAuthPlatform } from "../models/oauth-state.js";
import {
  decryptAccessToken,
  encryptAccessToken,
  OAuthConfigurationError,
} from "./token-vault.js";

const FACEBOOK_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "instagram_basic",
].join(",");
const INSTAGRAM_SCOPES = `${FACEBOOK_SCOPES},instagram_content_publish,instagram_manage_contents,business_management`;

const facebookTokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive().optional(),
});

const facebookPagesSchema = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().optional(),
      access_token: z.string().min(1),
      instagram_business_account: z
        .object({
          id: z.string().min(1),
          username: z.string().optional(),
        })
        .nullable()
        .optional(),
    }),
  ),
});

const facebookBusinessesSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1) })),
});

const facebookPermissionsSchema = z.object({
  data: z.array(
    z.object({
      permission: z.string().min(1),
      status: z.string().min(1),
    }),
  ),
});

const threadsShortTokenSchema = z.object({
  access_token: z.string().min(1),
  user_id: z.union([z.string(), z.number()]),
});

const threadsLongTokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().int().positive(),
});

const threadsProfileSchema = z.object({
  id: z.union([z.string(), z.number()]),
  username: z.string().min(1),
});

export type OAuthFailureReason =
  | "no_facebook_pages"
  | "no_instagram_professional_account"
  | "account_assigned_to_profile"
  | "threads_token_exchange_failed"
  | "threads_long_token_exchange_failed"
  | "threads_profile_lookup_failed"
  | "provider_error";

export class OAuthProviderError extends Error {
  constructor(
    message: string,
    readonly reason: OAuthFailureReason = "provider_error",
  ) {
    super(message);
  }
}

export interface FacebookPageSelectionOption {
  id: string;
  displayName: string;
  username: string;
}

export type FacebookPageSelectionResult =
  | { status: "not_found" }
  | { status: "invalid_selection" }
  | { status: "profile_conflict" }
  | { status: "connected"; count: number };

interface MetaOAuthConfig {
  appId: string;
  appSecret: string;
  redirectUri: string;
  graphVersion: string;
}

interface ThreadsOAuthConfig {
  appId: string;
  appSecret: string;
  redirectUri: string;
}

function requiredEnvironmentValue(name: string, label: string) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new OAuthConfigurationError(`${label} is not configured in the backend.`);
  }
  return value;
}

function validateRedirectUri(value: string, label: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OAuthConfigurationError(`${label} must be a valid absolute URL.`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new OAuthConfigurationError(`${label} must use HTTP or HTTPS.`);
  }
  if (process.env.NODE_ENV === "production" && url.protocol !== "https:") {
    throw new OAuthConfigurationError(`${label} must use HTTPS in production.`);
  }
  if (process.env.NODE_ENV === "production" && isLocalHostname(url.hostname)) {
    throw new OAuthConfigurationError(
      `${label} must use the public backend URL in production; localhost is only for local development.`,
    );
  }
  return url.toString();
}

function isLocalHostname(hostname: string) {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.startsWith("127.") ||
    normalized === "[::1]"
  );
}

export function getFrontendUrl() {
  const configuredUrl = requiredEnvironmentValue(
    "SOCIALSYNC_WEB_URL",
    "SOCIALSYNC_WEB_URL",
  );
  let frontendUrl: URL;
  try {
    frontendUrl = new URL(configuredUrl);
  } catch {
    throw new OAuthConfigurationError(
      "SOCIALSYNC_WEB_URL must be a valid absolute URL.",
    );
  }

  if (
    !["http:", "https:"].includes(frontendUrl.protocol) ||
    (process.env.NODE_ENV === "production" &&
      frontendUrl.protocol !== "https:") ||
    (process.env.NODE_ENV === "production" &&
      isLocalHostname(frontendUrl.hostname)) ||
    !allowedOrigins.includes(frontendUrl.origin) ||
    frontendUrl.pathname !== "/" ||
    frontendUrl.search ||
    frontendUrl.hash
  ) {
    throw new OAuthConfigurationError(
      "SOCIALSYNC_WEB_URL must be a public frontend origin allowed by CORS_ORIGIN; localhost is only for local development.",
    );
  }

  return frontendUrl;
}

function getMetaConfig(): MetaOAuthConfig {
  const graphVersion = process.env.META_GRAPH_API_VERSION?.trim() || "v27.0";
  if (!/^v\d+\.\d+$/.test(graphVersion)) {
    throw new OAuthConfigurationError(
      "META_GRAPH_API_VERSION must use the format vX.Y.",
    );
  }

  getFrontendUrl();
  return {
    appId: requiredEnvironmentValue("META_APP_ID", "Facebook/Instagram OAuth"),
    appSecret: requiredEnvironmentValue(
      "META_APP_SECRET",
      "Facebook/Instagram OAuth",
    ),
    redirectUri: validateRedirectUri(
      requiredEnvironmentValue("META_REDIRECT_URI", "META_REDIRECT_URI"),
      "META_REDIRECT_URI",
    ),
    graphVersion,
  };
}

function getThreadsConfig(): ThreadsOAuthConfig {
  getFrontendUrl();
  return {
    appId: requiredEnvironmentValue("THREADS_APP_ID", "Threads OAuth"),
    appSecret: requiredEnvironmentValue("THREADS_APP_SECRET", "Threads OAuth"),
    redirectUri: validateRedirectUri(
      requiredEnvironmentValue(
        "THREADS_REDIRECT_URI",
        "THREADS_REDIRECT_URI",
      ),
      "THREADS_REDIRECT_URI",
    ),
  };
}

export function createAuthorizationUrl(platform: OAuthPlatform, state: string) {
  if (platform === "Threads") {
    const config = getThreadsConfig();
    const url = new URL("https://threads.com/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: config.appId,
      redirect_uri: config.redirectUri,
      response_type: "code",
      scope: "threads_basic",
      state,
    }).toString();
    return url.toString();
  }

  const config = getMetaConfig();
  const url = new URL(
    `https://www.facebook.com/${config.graphVersion}/dialog/oauth`,
  );
  url.search = new URLSearchParams({
    client_id: config.appId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: platform === "Instagram" ? INSTAGRAM_SCOPES : FACEBOOK_SCOPES,
    auth_type: "rerequest",
    state,
  }).toString();
  return url.toString();
}

async function requestProviderJson(
  url: URL,
  init?: RequestInit,
  failureReason: OAuthFailureReason = "provider_error",
) {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new OAuthProviderError(
      `The social platform could not be reached during ${url.pathname}.`,
      failureReason,
    );
  }

  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    let providerCode: string | undefined;
    if (typeof payload === "object" && payload !== null) {
      if ("error_code" in payload && typeof payload.error_code === "number") {
        providerCode = String(payload.error_code);
      } else if ("code" in payload && typeof payload.code === "number") {
        providerCode = String(payload.code);
      } else if (
        "error" in payload &&
        typeof payload.error === "object" &&
        payload.error !== null &&
        "code" in payload.error &&
        typeof payload.error.code === "number"
      ) {
        providerCode = String(payload.error.code);
      }
    }

    throw new OAuthProviderError(
      `The social platform rejected the ${url.pathname} request (HTTP ${response.status}${providerCode ? `, provider code ${providerCode}` : ""}).`,
      failureReason,
    );
  }

  const payload: unknown = await response.json();
  return payload;
}

function parseThreadsResponse<T>(
  schema: z.ZodType<T>,
  payload: unknown,
  stage: string,
  failureReason: OAuthFailureReason,
) {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new OAuthProviderError(
      `Threads returned an unexpected response during ${stage}.`,
      failureReason,
    );
  }
  return parsed.data;
}

function getTokenExpiry(expiresIn: number | undefined) {
  return expiresIn ? new Date(Date.now() + expiresIn * 1000) : null;
}

async function saveSocialAccount({
  userId,
  clientProfileId,
  platform,
  providerAccountId,
  displayName,
  username,
  accessToken,
  tokenExpiresAt,
}: {
  userId: Types.ObjectId;
  clientProfileId: Types.ObjectId | null;
  platform: Exclude<SocialPlatform, "LinkedIn">;
  providerAccountId: string;
  displayName: string;
  username: string;
  accessToken: string;
  tokenExpiresAt: Date | null;
}) {
  await SocialAccount.updateOne(
    { userId, clientProfileId, platform, providerAccountId },
    {
      $set: {
        clientProfileId,
        displayName,
        username,
        status: "connected",
        encryptedAccessToken: encryptAccessToken(accessToken),
        tokenExpiresAt,
      },
      $setOnInsert: { connectedAt: new Date() },
    },
    { upsert: true, runValidators: true },
  );
}

async function assertAccountsBelongToProfile(
  userId: Types.ObjectId,
  clientProfileId: Types.ObjectId | null,
  platform: Exclude<SocialPlatform, "LinkedIn">,
  providerAccountIds: string[],
) {
  const existingAccounts = await SocialAccount.find({
    userId,
    platform,
    providerAccountId: { $in: providerAccountIds },
  })
    .select("clientProfileId")
    .lean();
  const selectedProfileId = clientProfileId?.toString() ?? null;
  if (
    existingAccounts.some(
      (account) =>
        (account.clientProfileId?.toString() ?? null) !== selectedProfileId,
    )
  ) {
    throw new OAuthProviderError(
      "This social account is already connected to another SocialSync profile. Disconnect it there before connecting it to this profile.",
      "account_assigned_to_profile",
    );
  }
}

async function exchangeFacebookCode(code: string, config: MetaOAuthConfig) {
  const shortTokenUrl = new URL(
    `https://graph.facebook.com/${config.graphVersion}/oauth/access_token`,
  );
  shortTokenUrl.search = new URLSearchParams({
    client_id: config.appId,
    client_secret: config.appSecret,
    redirect_uri: config.redirectUri,
    code,
  }).toString();

  const shortToken = facebookTokenSchema.parse(
    await requestProviderJson(shortTokenUrl),
  );
  const longTokenUrl = new URL(
    `https://graph.facebook.com/${config.graphVersion}/oauth/access_token`,
  );
  longTokenUrl.search = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: config.appId,
    client_secret: config.appSecret,
    fb_exchange_token: shortToken.access_token,
  }).toString();

  return facebookTokenSchema.parse(
    await requestProviderJson(longTokenUrl),
  );
}

function hashSelectionId(selectionId: string) {
  return createHash("sha256").update(selectionId).digest("hex");
}

export async function createFacebookPageSelection(
  userId: Types.ObjectId,
  clientProfileId: Types.ObjectId | null,
  code: string,
) {
  const config = getMetaConfig();
  const userToken = await exchangeFacebookCode(code, config);
  const pagesUrl = new URL(
    `https://graph.facebook.com/${config.graphVersion}/me/accounts`,
  );
  pagesUrl.search = new URLSearchParams({
    fields: "id,name,access_token",
    limit: "100",
    access_token: userToken.access_token,
  }).toString();
  const pages = facebookPagesSchema.parse(await requestProviderJson(pagesUrl));

  if (pages.data.length === 0) {
    throw new OAuthProviderError(
      "No Facebook Pages were found for this account.",
      "no_facebook_pages",
    );
  }

  const selectionId = randomBytes(32).toString("base64url");
  await OAuthPageSelection.create({
    selectionHash: hashSelectionId(selectionId),
    userId,
    clientProfileId,
    pages: pages.data.map((page) => ({
      providerAccountId: page.id,
      displayName: page.name || page.id,
      username: page.name || page.id,
      encryptedAccessToken: encryptAccessToken(page.access_token),
    })),
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });

  return selectionId;
}

export async function getFacebookPageSelection(
  userId: Types.ObjectId,
  selectionId: string,
) {
  const selection = await OAuthPageSelection.findOne({
    selectionHash: hashSelectionId(selectionId),
    userId,
    expiresAt: { $gt: new Date() },
  })
    .select("pages.providerAccountId pages.displayName pages.username")
    .lean();

  if (!selection) {
    return null;
  }

  return selection.pages.map((page) => ({
    id: page.providerAccountId,
    displayName: page.displayName,
    username: page.username,
  }));
}

export async function completeFacebookPageSelection(
  userId: Types.ObjectId,
  selectionId: string,
  selectedPageIds: string[],
): Promise<FacebookPageSelectionResult> {
  const selection = await OAuthPageSelection.findOne({
    selectionHash: hashSelectionId(selectionId),
    userId,
    expiresAt: { $gt: new Date() },
  });

  if (!selection) {
    return { status: "not_found" };
  }

  const uniquePageIds = new Set(selectedPageIds);
  const selectedPages = selection.pages.filter((page) =>
    uniquePageIds.has(page.providerAccountId),
  );
  if (
    uniquePageIds.size === 0 ||
    uniquePageIds.size !== selectedPageIds.length ||
    selectedPages.length !== uniquePageIds.size
  ) {
    return { status: "invalid_selection" };
  }

  try {
    await assertAccountsBelongToProfile(
      userId,
      selection.clientProfileId ?? null,
      "Facebook",
      selectedPages.map((page) => page.providerAccountId),
    );
  } catch (error) {
    if (
      error instanceof OAuthProviderError &&
      error.reason === "account_assigned_to_profile"
    ) {
      return { status: "profile_conflict" };
    }
    throw error;
  }

  await Promise.all(
    selectedPages.map((page) =>
      saveSocialAccount({
        userId,
        clientProfileId: selection.clientProfileId ?? null,
        platform: "Facebook",
        providerAccountId: page.providerAccountId,
        displayName: page.displayName,
        username: page.username,
        accessToken: decryptAccessToken(page.encryptedAccessToken),
        tokenExpiresAt: null,
      }),
    ),
  );
  await OAuthPageSelection.deleteOne({ _id: selection._id });

  return { status: "connected", count: selectedPages.length };
}

async function getFacebookPermissionDiagnostics(
  accessToken: string,
  graphVersion: string,
) {
  const permissionsUrl = new URL(
    `https://graph.facebook.com/${graphVersion}/me/permissions`,
  );
  permissionsUrl.searchParams.set("access_token", accessToken);
  const permissions = facebookPermissionsSchema.parse(
    await requestProviderJson(permissionsUrl),
  );
  const relevantPermissions = [
    "pages_show_list",
    "pages_read_engagement",
    "pages_manage_posts",
    "instagram_basic",
    "instagram_content_publish",
    "instagram_manage_contents",
    "business_management",
  ];

  return relevantPermissions
    .map((permission) => {
      const status = permissions.data.find(
        (entry) => entry.permission === permission,
      )?.status;
      return `${permission}=${status ?? "not_returned"}`;
    })
    .join(", ");
}

async function getBusinessOwnedFacebookPages(
  accessToken: string,
  graphVersion: string,
) {
  const businessesUrl = new URL(
    `https://graph.facebook.com/${graphVersion}/me/businesses`,
  );
  businessesUrl.search = new URLSearchParams({
    fields: "id",
    limit: "100",
    access_token: accessToken,
  }).toString();
  const businesses = facebookBusinessesSchema.parse(
    await requestProviderJson(businessesUrl),
  );
  const pagesByBusiness = await Promise.all(
    businesses.data.map(async ({ id }) => {
      const pagesUrl = new URL(
        `https://graph.facebook.com/${graphVersion}/${id}/owned_pages`,
      );
      pagesUrl.search = new URLSearchParams({
        fields:
          "id,name,access_token,instagram_business_account{id,username}",
        limit: "100",
        access_token: accessToken,
      }).toString();
      return facebookPagesSchema.parse(await requestProviderJson(pagesUrl));
    }),
  );

  return pagesByBusiness.flatMap(({ data }) => data);
}

export async function connectFacebookOrInstagram(
  userId: Types.ObjectId,
  clientProfileId: Types.ObjectId | null,
  platform: "Facebook" | "Instagram",
  code: string,
) {
  const config = getMetaConfig();
  const userToken = await exchangeFacebookCode(code, config);
  const pagesUrl = new URL(
    `https://graph.facebook.com/${config.graphVersion}/me/accounts`,
  );
  pagesUrl.search = new URLSearchParams({
    fields:
      "id,name,access_token,instagram_business_account{id,username}",
    limit: "100",
    access_token: userToken.access_token,
  }).toString();
  const pages = facebookPagesSchema.parse(await requestProviderJson(pagesUrl));
  const businessOwnedPages =
    platform === "Instagram" && pages.data.length === 0
      ? await getBusinessOwnedFacebookPages(
          userToken.access_token,
          config.graphVersion,
        )
      : [];
  const candidatePages =
    businessOwnedPages.length > 0 ? businessOwnedPages : pages.data;
  const pagesWithInstagramAccount = candidatePages.filter(
    (page) => page.instagram_business_account,
  ).length;
  const eligibleAccounts =
    platform === "Facebook"
      ? pages.data.map((page) => ({
          providerAccountId: page.id,
          displayName: page.name || page.id,
          username: page.name || page.id,
          accessToken: page.access_token,
        }))
      : candidatePages.flatMap((page) => {
          const instagramAccount = page.instagram_business_account;
          if (!instagramAccount) {
            return [];
          }
          return [
            {
              providerAccountId: instagramAccount.id,
              displayName: instagramAccount.username || page.name || page.id,
              username: instagramAccount.username || instagramAccount.id,
              accessToken: page.access_token,
            },
          ];
        });

  if (eligibleAccounts.length === 0) {
    const permissionDiagnostics =
      platform === "Instagram" && candidatePages.length === 0
        ? ` Granted permissions: ${await getFacebookPermissionDiagnostics(
            userToken.access_token,
            config.graphVersion,
          )}.`
        : "";
    throw new OAuthProviderError(
      platform === "Instagram"
        ? `No linked Instagram Professional accounts were found. Meta returned ${pages.data.length} accessible Pages, ${businessOwnedPages.length} business-owned Pages, and ${pagesWithInstagramAccount} Pages with Instagram account data.${permissionDiagnostics}`
        : "No Facebook Pages were found for this account.",
      platform === "Instagram"
        ? "no_instagram_professional_account"
        : "no_facebook_pages",
    );
  }

  await assertAccountsBelongToProfile(
    userId,
    clientProfileId,
    platform,
    eligibleAccounts.map((account) => account.providerAccountId),
  );
  await Promise.all(
    eligibleAccounts.map((account) =>
      saveSocialAccount({
        userId,
        clientProfileId,
        platform,
        ...account,
        tokenExpiresAt: null,
      }),
    ),
  );
}

export async function connectThreads(
  userId: Types.ObjectId,
  clientProfileId: Types.ObjectId | null,
  code: string,
) {
  const config = getThreadsConfig();
  const shortTokenUrl = new URL("https://graph.threads.com/oauth/access_token");
  const body = new URLSearchParams({
    client_id: config.appId,
    client_secret: config.appSecret,
    grant_type: "authorization_code",
    redirect_uri: config.redirectUri,
    code,
  });
  const shortToken = parseThreadsResponse(
    threadsShortTokenSchema,
    await requestProviderJson(shortTokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    }, "threads_token_exchange_failed"),
    "authorization-code exchange",
    "threads_token_exchange_failed",
  );

  const longTokenUrl = new URL("https://graph.threads.com/access_token");
  longTokenUrl.search = new URLSearchParams({
    grant_type: "th_exchange_token",
    client_secret: config.appSecret,
    access_token: shortToken.access_token,
  }).toString();
  const longToken = parseThreadsResponse(
    threadsLongTokenSchema,
    await requestProviderJson(
      longTokenUrl,
      undefined,
      "threads_long_token_exchange_failed",
    ),
    "long-lived token exchange",
    "threads_long_token_exchange_failed",
  );

  const profileUrl = new URL("https://graph.threads.com/v1.0/me");
  profileUrl.search = new URLSearchParams({
    fields: "id,username",
    access_token: longToken.access_token,
  }).toString();
  const profile = parseThreadsResponse(
    threadsProfileSchema,
    await requestProviderJson(
      profileUrl,
      undefined,
      "threads_profile_lookup_failed",
    ),
    "profile lookup",
    "threads_profile_lookup_failed",
  );
  const username = profile.username;

  await assertAccountsBelongToProfile(
    userId,
    clientProfileId,
    "Threads",
    [String(profile.id)],
  );
  await saveSocialAccount({
    userId,
    clientProfileId,
    platform: "Threads",
    providerAccountId: String(profile.id),
    displayName: `@${username}`,
    username,
    accessToken: longToken.access_token,
    tokenExpiresAt: getTokenExpiry(longToken.expires_in),
  });
}
