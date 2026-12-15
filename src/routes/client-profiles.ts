import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { requireAuth } from "../middleware/require-auth.js";
import { requireSameOrigin } from "../middleware/require-same-origin.js";
import { ClientProfile } from "../models/client-profile.js";
import { SocialAccount } from "../models/social-account.js";

const router = Router();
const createProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    contactEmail: z.string().trim().email().max(254),
  })
  .strict();

interface AccountCount {
  _id: Types.ObjectId | null;
  count: number;
}

router.use(requireAuth);

router.get("/", async (request, response) => {
  const userId = request.authUser?.id;
  if (!userId) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }

  try {
    const databaseUserId = new Types.ObjectId(userId);
    const [profiles, accountCounts] = await Promise.all([
      ClientProfile.find({ userId: databaseUserId })
        .select("name")
        .sort({ createdAt: 1 })
        .lean(),
      SocialAccount.aggregate<AccountCount>([
        {
          $match: {
            userId: databaseUserId,
            status: "connected",
            $or: [
              { tokenExpiresAt: null },
              { tokenExpiresAt: { $gt: new Date() } },
            ],
          },
        },
        {
          $group: {
            _id: "$clientProfileId",
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const countsByProfileId = new Map(
      accountCounts.map((entry) => [
        entry._id?.toString() ?? "personal",
        entry.count,
      ]),
    );
    response.json({
      profiles: profiles.map((profile) => ({
        id: profile._id.toString(),
        name: profile.name,
        accountCount: countsByProfileId.get(profile._id.toString()) ?? 0,
      })),
      personalAccountCount: countsByProfileId.get("personal") ?? 0,
    });
  } catch (error) {
    console.error(
      "Client profile lookup failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response.status(500).json({ error: "Unable to load client profiles." });
  }
});

router.post("/", requireSameOrigin, async (request, response) => {
  const userId = request.authUser?.id;
  if (!userId) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }

  const parsed = createProfileSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({
      error:
        "Enter a profile name up to 80 characters and a valid contact email.",
    });
    return;
  }

  try {
    const profile = await ClientProfile.create({
      userId: new Types.ObjectId(userId),
      name: parsed.data.name,
      contactEmail: parsed.data.contactEmail,
    });
    response.status(201).json({
      profile: {
        id: profile._id.toString(),
        name: profile.name,
        accountCount: 0,
      },
    });
  } catch (error) {
    console.error(
      "Client profile creation failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response.status(500).json({ error: "Unable to create the client profile." });
  }
});

export default router;
