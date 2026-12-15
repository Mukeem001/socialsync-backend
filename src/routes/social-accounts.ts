import { Router } from "express";
import mongoose from "mongoose";
import { requireAuth } from "../middleware/require-auth.js";
import { resolveClientProfile } from "../middleware/resolve-client-profile.js";
import { requireSameOrigin } from "../middleware/require-same-origin.js";
import { SocialAccount } from "../models/social-account.js";

const router = Router();

router.use(requireAuth, resolveClientProfile);

router.get("/", async (request, response) => {
  const userId = request.authUser?.id;
  if (!userId) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }

  try {
    const accounts = await SocialAccount.find({
      userId,
      clientProfileId: request.clientProfileId ?? null,
    })
      .select("platform providerAccountId displayName username status connectedAt tokenExpiresAt")
      .sort({ connectedAt: -1 })
      .lean();
    response.json({
      accounts: accounts.map((account) => ({
        id: account._id.toString(),
        platform: account.platform,
        providerAccountId: account.providerAccountId,
        displayName: account.displayName,
        username: account.username,
        status:
          account.status === "connected" &&
          account.tokenExpiresAt &&
          account.tokenExpiresAt <= new Date()
            ? "expired"
            : account.status,
        connectedAt: account.connectedAt,
        tokenExpiresAt: account.tokenExpiresAt,
      })),
    });
  } catch (error) {
    console.error(
      "Social account lookup failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response.status(500).json({ error: "Unable to load social accounts." });
  }
});

router.delete("/:accountId", requireSameOrigin, async (request, response) => {
  const userId = request.authUser?.id;
  if (!userId) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }

  const { accountId } = request.params;
  if (!mongoose.isValidObjectId(accountId)) {
    response.status(400).json({ error: "Invalid social account ID." });
    return;
  }

  try {
    const deleted = await SocialAccount.findOneAndDelete({
      _id: accountId,
      userId,
      clientProfileId: request.clientProfileId ?? null,
    });

    if (!deleted) {
      response.status(404).json({ error: "Social account not found." });
      return;
    }

    response.status(204).end();
  } catch (error) {
    console.error(
      "Social account deletion failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response.status(500).json({ error: "Unable to remove social account." });
  }
});

export default router;
