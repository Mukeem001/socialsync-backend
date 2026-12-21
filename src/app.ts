import cors from "cors";
import cookieParser from "cookie-parser";
import express from "express";
import mongoose from "mongoose";
import { allowedOrigins } from "./config.js";
import authRouter from "./routes/auth.js";
import aiRouter from "./routes/ai.js";
import clientProfilesRouter from "./routes/client-profiles.js";
import dashboardRouter from "./routes/dashboard.js";
import oauthRouter from "./routes/oauth.js";
import postRouter from "./routes/posts.js";
import mediaRouter from "./routes/media.js";
import socialAccountRouter from "./routes/social-accounts.js";

const app = express();

app.use(
  cors({
    origin(origin, callback) {
      callback(null, !origin || allowedOrigins.includes(origin));
    },
    credentials: true,
  }),
);
app.use(cookieParser());

app.use("/api/ai", aiRouter);
app.use(express.json({ limit: "1mb" }));

app.use("/api/auth", authRouter);
app.use("/api/client-profiles", clientProfilesRouter);
app.use("/api/dashboard", dashboardRouter);
app.use("/api/oauth", oauthRouter);
app.use("/api/posts", postRouter);
app.use("/api/media", mediaRouter);
app.use("/api/social-accounts", socialAccountRouter);

app.get("/api/health", (_request, response) => {
  const databaseConnected = mongoose.connection.readyState === 1;

  response.status(databaseConnected ? 200 : 503).json({
    status: databaseConnected ? "ok" : "degraded",
    service: "socialsync-backend",
    database: databaseConnected ? "connected" : "disconnected",
  });
});

export default app;
