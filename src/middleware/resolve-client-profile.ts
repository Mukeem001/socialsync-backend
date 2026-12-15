import type { NextFunction, Request, Response } from "express";
import { ClientProfile } from "../models/client-profile.js";

const objectIdPattern = /^[a-f\d]{24}$/i;

export async function resolveClientProfile(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  const userId = request.authUser?.id;
  if (!userId) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }

  const requestedProfileId = request.get("x-client-profile-id");
  if (!requestedProfileId) {
    request.clientProfileId = null;
    next();
    return;
  }
  if (!objectIdPattern.test(requestedProfileId)) {
    response.status(400).json({ error: "Invalid client profile ID." });
    return;
  }

  try {
    const profile = await ClientProfile.findOne({
      _id: requestedProfileId,
      userId,
    })
      .select("_id")
      .lean();
    if (!profile) {
      response.status(404).json({ error: "Client profile not found." });
      return;
    }

    request.clientProfileId = profile._id;
    next();
  } catch (error) {
    console.error(
      "Client profile validation failed:",
      error instanceof Error ? error.name : "Unknown error",
    );
    response.status(500).json({ error: "Unable to validate the client profile." });
  }
}
