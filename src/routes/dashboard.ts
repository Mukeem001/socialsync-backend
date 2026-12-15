import { Router } from "express";
import { Types } from "mongoose";
import { requireAuth } from "../middleware/require-auth.js";
import { resolveClientProfile } from "../middleware/resolve-client-profile.js";
import { Post } from "../models/post.js";
import { SocialAccount } from "../models/social-account.js";

const router = Router();

interface DashboardPostCounts {
  totalPosts: number;
  publishedPosts: number;
  scheduledPosts: number;
  failedPosts: number;
}

router.get("/", requireAuth, resolveClientProfile, async (request, response) => {
  const userId = request.authUser?.id;
  if (!userId) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }

  try {
    const databaseUserId = new Types.ObjectId(userId);
    const clientScope = {
      userId: databaseUserId,
      clientProfileId: request.clientProfileId ?? null,
    };
    const [postCounts, recentPosts, connectedAccounts] = await Promise.all([
      Post.aggregate<DashboardPostCounts>([
        { $match: clientScope },
        {
          $group: {
            _id: null,
            totalPosts: { $sum: 1 },
            publishedPosts: {
              $sum: { $cond: [{ $eq: ["$status", "published"] }, 1, 0] },
            },
            scheduledPosts: {
              $sum: { $cond: [{ $eq: ["$status", "scheduled"] }, 1, 0] },
            },
            failedPosts: {
              $sum: { $cond: [{ $eq: ["$status", "failed"] }, 1, 0] },
            },
          },
        },
        { $project: { _id: 0 } },
      ]),
      Post.find(clientScope)
        .select("platformContent status scheduledAt createdAt")
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
      SocialAccount.countDocuments({
        ...clientScope,
        status: "connected",
      }),
    ]);

    response.json({
      stats: {
        totalPosts: postCounts[0]?.totalPosts ?? 0,
        publishedPosts: postCounts[0]?.publishedPosts ?? 0,
        scheduledPosts: postCounts[0]?.scheduledPosts ?? 0,
        failedPosts: postCounts[0]?.failedPosts ?? 0,
        connectedAccounts,
      },
      recentPosts: recentPosts.map((post) => ({
        id: post._id.toString(),
        caption: post.platformContent[0]?.caption ?? "",
        platforms: post.platformContent.map(({ platform }) => platform),
        status: post.status,
        createdAt: post.createdAt,
        scheduledAt: post.scheduledAt,
      })),
    });
  } catch (error) {
    console.error(
      "Dashboard data lookup failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response.status(500).json({ error: "Unable to load dashboard data." });
  }
});

export default router;
