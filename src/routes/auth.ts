import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import {
  sessionCookieName,
  sessionCookieClearOptions,
  sessionCookieOptions,
} from "../config.js";
import { requireAuth } from "../middleware/require-auth.js";
import { requireSameOrigin } from "../middleware/require-same-origin.js";
import { User } from "../models/user.js";
import { UserSession } from "../models/user-session.js";

const router = Router();
const passwordSchema = z
  .string()
  .min(12)
  .max(72)
  .refine((password) => Buffer.byteLength(password, "utf8") <= 72);
const emailSchema = z.string().trim().email().max(254).transform((email) =>
  email.toLowerCase(),
);

const registerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: emailSchema,
  password: passwordSchema,
});

const loginSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many authentication attempts. Try again later." },
});

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

async function createSession(userId: string, response: Response) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionCookieOptions.maxAge);

  await UserSession.create({
    userId,
    tokenHash: hashToken(token),
    expiresAt,
  });

  response.cookie(sessionCookieName, token, sessionCookieOptions);
}

function sendUser(response: Response, user: { _id: unknown; name: string; email: string }) {
  response.json({
    user: {
      id: String(user._id),
      name: user.name,
      email: user.email,
    },
  });
}

function isDuplicateKeyError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === 11000
  );
}

function reportAuthFailure(operation: string, error: unknown, response: Response) {
  console.error(
    `${operation} failed:`,
    error instanceof Error ? error.name : "Unknown error",
  );
  response.status(500).json({ error: `Unable to ${operation}.` });
}

router.post("/register", authRateLimit, requireSameOrigin, async (request, response) => {
  const parsed = registerSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({
      error: "Invalid registration data.",
      details: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    });
    return;
  }

  try {
    const { name, email, password } = parsed.data;
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({ name, email, passwordHash });
    await createSession(user.id, response);
    response.status(201).json({
      user: { id: user.id, name: user.name, email: user.email },
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      response.status(409).json({ error: "An account with this email exists." });
      return;
    }
    reportAuthFailure("register account", error, response);
  }
});

router.post("/login", authRateLimit, requireSameOrigin, async (request, response) => {
  const parsed = loginSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({
      error: "Invalid login data.",
      details: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    });
    return;
  }

  try {
    const { email, password } = parsed.data;
    const user = await User.findOne({ email }).select("+passwordHash");

    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      response.status(401).json({ error: "Email or password is incorrect." });
      return;
    }

    await createSession(user.id, response);
    sendUser(response, user);
  } catch (error) {
    reportAuthFailure("log in", error, response);
  }
});

router.post("/logout", requireSameOrigin, async (request, response) => {
  const token: unknown = request.cookies?.[sessionCookieName];
  if (typeof token === "string" && token.length > 0) {
    try {
      await UserSession.deleteOne({ tokenHash: hashToken(token) });
    } catch (error) {
      reportAuthFailure("log out", error, response);
      return;
    }
  }

  response.clearCookie(sessionCookieName, sessionCookieClearOptions);
  response.status(204).end();
});

router.get("/me", requireAuth, (request, response) => {
  if (!request.authUser) {
    response.status(401).json({ error: "Authentication required." });
    return;
  }

  response.json({ user: request.authUser });
});

export default router;
