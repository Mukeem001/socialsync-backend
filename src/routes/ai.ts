import express, {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/require-auth.js";
import { requireSameOrigin } from "../middleware/require-same-origin.js";

const router = Router();
const maxRequestBytes = 5 * 1024 * 1024;
const maxFrameCharacters = 900_000;
const maxFrames = 3;
const platforms = ["Instagram", "Facebook", "LinkedIn", "Threads"] as const;
const platformEmojis: Record<(typeof platforms)[number], string> = {
  Instagram: "✨",
  Facebook: "🌟",
  LinkedIn: "💡",
  Threads: "💬",
};

type GeneratedContent = {
  title: string;
  description: string;
  hashtags: string[];
  platformCaptions: Record<(typeof platforms)[number], string>;
};

const analysisRequestSchema = z
  .object({
    frames: z
      .array(
        z
          .object({
            timestamp: z.string().max(24),
            image: z
              .string()
              .max(maxFrameCharacters)
              .regex(/^[A-Za-z0-9+/]+={0,2}$/),
          })
          .strict(),
      )
      .min(1)
      .max(maxFrames),
    variation: z.number().int().min(0).max(20).optional(),
  })
  .strict();

class OllamaConfigurationError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isGeneratedContent(value: unknown): value is GeneratedContent {
  if (!isRecord(value) || !isRecord(value.platformCaptions)) return false;
  const captions = value.platformCaptions;
  return (
    platforms.every((platform) => typeof captions[platform] === "string") &&
    typeof value.title === "string" &&
    typeof value.description === "string" &&
    Array.isArray(value.hashtags) &&
    value.hashtags.every((tag) => typeof tag === "string")
  );
}

function cleanCaption(caption: string) {
  return caption
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, " ")
    .replace(/\s+([,.;!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatCaption(
  caption: string,
  platform: (typeof platforms)[number],
  hashtags: string[],
) {
  const cleaned = cleanCaption(caption);
  const withEmoji =
    cleaned && !/\p{Extended_Pictographic}/u.test(cleaned)
      ? `${cleaned} ${platformEmojis[platform]}`
      : cleaned;
  const hashtagLine = hashtags.map((tag) => `#${tag}`).join(" ");
  return [withEmoji, hashtagLine].filter(Boolean).join("\n\n");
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

function getOllamaConfig() {
  const isProduction = process.env.NODE_ENV === "production";
  const configuredUrl = process.env.OLLAMA_BASE_URL?.trim();
  if (!configuredUrl && isProduction) {
    throw new OllamaConfigurationError(
      "Set OLLAMA_BASE_URL to the HTTPS Cloudflare Tunnel hostname in the backend environment.",
    );
  }

  let baseUrl: URL;
  try {
    baseUrl = new URL(configuredUrl || "http://127.0.0.1:11434");
  } catch {
    throw new OllamaConfigurationError(
      "OLLAMA_BASE_URL must be a valid absolute URL.",
    );
  }

  if (
    !["http:", "https:"].includes(baseUrl.protocol) ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.pathname !== "/" ||
    baseUrl.search ||
    baseUrl.hash
  ) {
    throw new OllamaConfigurationError(
      "OLLAMA_BASE_URL must be an HTTP(S) origin without credentials, path, or query.",
    );
  }

  if (
    isProduction &&
    (baseUrl.protocol !== "https:" || isLocalHostname(baseUrl.hostname))
  ) {
    throw new OllamaConfigurationError(
      "Production OLLAMA_BASE_URL must be a public HTTPS Cloudflare Tunnel hostname, not localhost.",
    );
  }

  const clientId = process.env.CLOUDFLARE_ACCESS_CLIENT_ID?.trim();
  const clientSecret = process.env.CLOUDFLARE_ACCESS_CLIENT_SECRET?.trim();
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new OllamaConfigurationError(
      "Set both Cloudflare Access service-token credentials in the backend environment.",
    );
  }
  if (isProduction && (!clientId || !clientSecret)) {
    throw new OllamaConfigurationError(
      "Cloudflare Access service-token credentials are required in production.",
    );
  }

  return {
    baseUrl,
    model: process.env.OLLAMA_MODEL?.trim() || "gemma3:4b",
    clientId,
    clientSecret,
  };
}

router.post(
  "/analyze-media",
  requireAuth,
  requireSameOrigin,
  express.json({ limit: "5mb" }),
  async (request, response) => {
    const contentLength = Number(request.get("content-length") ?? 0);
    if (contentLength > maxRequestBytes) {
      response.status(413).json({
        error: "The media preview is too large to analyze. Try a smaller file.",
      });
      return;
    }

    const parsedRequest = analysisRequestSchema.safeParse(request.body);
    if (!parsedRequest.success) {
      response.status(400).json({
        error: "The media frames are invalid or exceed the analysis limit.",
      });
      return;
    }

    const { frames, variation = 0 } = parsedRequest.data;
    if (
      frames.reduce((total, frame) => total + frame.image.length, 0) >
      maxRequestBytes
    ) {
      response.status(400).json({
        error: "The media frames are invalid or exceed the analysis limit.",
      });
      return;
    }

    let config: ReturnType<typeof getOllamaConfig>;
    try {
      config = getOllamaConfig();
    } catch (error) {
      if (error instanceof OllamaConfigurationError) {
        response.status(503).json({ error: error.message });
        return;
      }
      throw error;
    }

    const frameList = frames
      .map((frame, index) => `${index + 1}. ${frame.timestamp}`)
      .join("\n");
    const message = {
      role: "user",
      content: [
        "Analyze the attached media. The images are ordered video frames from first to last; use their timestamps to understand the sequence. If there is only one image, analyze that image.",
        `Frame timestamps:\n${frameList}`,
        "Write natural English social media content based only on what is visibly supported. Do not invent names, locations, events, or claims. Return a concise title, a descriptive summary, 3 to 6 relevant hashtags without # symbols, and distinct captions for Instagram, Facebook, LinkedIn, and Threads. Each platform caption must be ready to paste, use an appropriate emoji, and have a concise hook followed by a blank line and the hashtags. Keep the platform tone distinct.",
        variation > 0
          ? `Create alternative ${variation}: make the hooks and wording noticeably different from a standard first suggestion, while keeping every claim grounded in the media.`
          : "Create the strongest first caption option.",
      ].join("\n\n"),
      images: frames.map((frame) => frame.image),
    };
    const format = {
      type: "object",
      additionalProperties: false,
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        hashtags: { type: "array", items: { type: "string" } },
        platformCaptions: {
          type: "object",
          additionalProperties: false,
          properties: Object.fromEntries(
            platforms.map((platform) => [platform, { type: "string" }]),
          ),
          required: [...platforms],
        },
      },
      required: ["title", "description", "hashtags", "platformCaptions"],
    };

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (config.clientId && config.clientSecret) {
      headers["CF-Access-Client-Id"] = config.clientId;
      headers["CF-Access-Client-Secret"] = config.clientSecret;
    }

    let ollamaResponse: globalThis.Response;
    try {
      ollamaResponse = await fetch(new URL("/api/chat", config.baseUrl), {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: config.model,
          messages: [message],
          format,
          stream: false,
          options: { temperature: variation > 0 ? 0.85 : 0.7 },
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      response.status(timedOut ? 504 : 503).json({
        error: timedOut
          ? "Ollama took too long to analyze this media. Try a shorter video."
          : "The backend could not reach Ollama. Check the Mac service and Cloudflare Tunnel.",
      });
      return;
    }

    if (
      [301, 302, 303, 307, 308, 401, 403].includes(ollamaResponse.status)
    ) {
      response.status(502).json({
        error:
          "Cloudflare Access rejected the backend service token. Check its credentials and Access policy.",
      });
      return;
    }
    if (ollamaResponse.status === 404) {
      response.status(503).json({
        error: `Ollama model "${config.model}" was not found. Run: ollama pull ${config.model}`,
      });
      return;
    }
    if (!ollamaResponse.ok) {
      response.status(502).json({
        error: `Ollama could not analyze this media (HTTP ${ollamaResponse.status}).`,
      });
      return;
    }

    let result: unknown;
    try {
      result = await ollamaResponse.json();
    } catch {
      response.status(502).json({ error: "Ollama returned an unreadable response." });
      return;
    }

    if (
      !isRecord(result) ||
      !isRecord(result.message) ||
      typeof result.message.content !== "string"
    ) {
      response.status(502).json({ error: "Ollama returned an incomplete response." });
      return;
    }

    let content: unknown;
    try {
      content = JSON.parse(result.message.content);
    } catch {
      response.status(502).json({
        error: "Ollama did not return valid caption suggestions. Try again.",
      });
      return;
    }

    if (!isGeneratedContent(content)) {
      response.status(502).json({
        error: "Ollama returned incomplete caption suggestions. Try again.",
      });
      return;
    }

    const hashtags = [
      ...new Map(
        content.hashtags
          .map((tag) => tag.trim().replace(/^#+/, "").replace(/\s+/g, ""))
          .map((tag) => tag.replace(/[^\p{L}\p{N}_]/gu, ""))
          .filter(Boolean)
          .map((tag) => [tag.toLowerCase(), tag]),
      ).values(),
    ].slice(0, 6);
    const platformCaptions = Object.fromEntries(
      platforms.map((platform) => [
        platform,
        formatCaption(content.platformCaptions[platform], platform, hashtags),
      ]),
    );
    response.json({
      content: {
        ...content,
        hashtags,
        platformCaptions,
      },
    });
  },
);

router.use(
  (
    error: unknown,
    _request: Request,
    response: Response,
    next: NextFunction,
  ) => {
    if (isRecord(error) && error.type === "entity.too.large") {
      response.status(413).json({
        error: "The media preview is too large to analyze. Try a smaller file.",
      });
      return;
    }
    if (isRecord(error) && error.type === "entity.parse.failed") {
      response.status(400).json({ error: "Invalid analysis request." });
      return;
    }
    next(error);
  },
);

export default router;
