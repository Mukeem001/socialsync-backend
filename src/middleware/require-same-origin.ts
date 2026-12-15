import type { NextFunction, Request, Response } from "express";
import { allowedOrigins } from "../config.js";

export function requireSameOrigin(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  const origin = request.get("origin");
  const isMobileJsonRequest =
    request.get("x-socialsync-client") === "mobile" &&
    request.is("application/json");

  if (
    origin
      ? !allowedOrigins.includes(origin)
      : !isMobileJsonRequest
  ) {
    response.status(403).json({ error: "Request origin is not allowed." });
    return;
  }

  next();
}
