import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/require-auth.js";
import { requireSameOrigin } from "../middleware/require-same-origin.js";
import {
  CloudinaryConfigurationError,
  createCloudinarySignature,
  getCloudinaryConfig,
} from "../services/cloudinary.js";

const router = Router();
const signatureRequestSchema = z
  .object({
    resourceType: z.enum(["image", "video"]),
  })
  .strict();

router.use(requireAuth);

router.post("/signature", requireSameOrigin, (request, response) => {
  const parsed = signatureRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: "Choose an image or video to upload." });
    return;
  }

  try {
    const config = getCloudinaryConfig();
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = "socialsync";
    const signature = createCloudinarySignature(
      { folder, timestamp },
      config.apiSecret,
    );

    response.json({
      cloudName: config.cloudName,
      apiKey: config.apiKey,
      timestamp,
      folder,
      resourceType: parsed.data.resourceType,
      signature,
    });
  } catch (error) {
    if (error instanceof CloudinaryConfigurationError) {
      response.status(503).json({ error: error.message });
      return;
    }
    console.error(
      "Cloudinary signature generation failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response.status(500).json({ error: "Unable to prepare the media upload." });
  }
});

export default router;
