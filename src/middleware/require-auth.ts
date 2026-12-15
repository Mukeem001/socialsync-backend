import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { sessionCookieName } from "../config.js";
import { User } from "../models/user.js";
import { UserSession } from "../models/user-session.js";

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function requireAuth(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  const token: unknown = request.cookies?.[sessionCookieName];

  if (typeof token !== "string" || token.length === 0) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }

  try {
    const session = await UserSession.findOne({
      tokenHash: hashToken(token),
      expiresAt: { $gt: new Date() },
    }).lean();

    if (!session) {
      response.status(401).json({ error: "Session is invalid or expired." });
      return;
    }

    const user = await User.findById(session.userId)
      .select("name email")
      .lean();

    if (!user) {
      response.status(401).json({ error: "Session user no longer exists." });
      return;
    }

    request.authUser = {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
    };
    next();
  } catch (error) {
    console.error(
      "Session validation failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response.status(500).json({ error: "Unable to validate the session." });
  }
}
