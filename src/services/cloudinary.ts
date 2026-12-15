import { createHash } from "node:crypto";

export class CloudinaryConfigurationError extends Error {}

export function getCloudinaryConfig() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();

  if (
    !cloudName ||
    !/^[a-zA-Z0-9_-]+$/.test(cloudName) ||
    !apiKey ||
    !apiSecret
  ) {
    throw new CloudinaryConfigurationError(
      "Media uploads are not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in the backend environment.",
    );
  }

  return { cloudName, apiKey, apiSecret };
}

export function createCloudinarySignature(
  parameters: Record<string, string | number>,
  apiSecret: string,
) {
  const canonicalParameters = Object.entries(parameters)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");

  return createHash("sha1")
    .update(`${canonicalParameters}${apiSecret}`)
    .digest("hex");
}
