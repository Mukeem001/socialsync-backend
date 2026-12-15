import { readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import "dotenv/config";
import app from "./app.js";
import { connectDatabase, disconnectDatabase } from "./database.js";

const port = Number(process.env.PORT ?? 4000);
const host =
  process.env.HOST?.trim() ||
  (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
const httpsKeyPath = process.env.HTTPS_KEY_PATH?.trim();
const httpsCertPath = process.env.HTTPS_CERT_PATH?.trim();

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}
if (Boolean(httpsKeyPath) !== Boolean(httpsCertPath)) {
  throw new Error("HTTPS_KEY_PATH and HTTPS_CERT_PATH must be configured together.");
}

async function startServer() {
  await connectDatabase();

  const server =
    httpsKeyPath && httpsCertPath
      ? createHttpsServer(
          {
            key: readFileSync(httpsKeyPath),
            cert: readFileSync(httpsCertPath),
          },
          app,
        ).listen(port, host, () => {
          console.log(`SocialSync backend listening at https://${host}:${port}`);
        })
      : app.listen(port, host, () => {
          console.log(`SocialSync backend listening at http://${host}:${port}`);
        });

  async function shutdown(signal: string) {
    console.log(`${signal} received; closing the backend.`);
    server.close(async (error) => {
      if (error) {
        console.error("Failed to close the HTTP server cleanly:", error);
        process.exitCode = 1;
      }

      try {
        await disconnectDatabase();
      } catch (disconnectError) {
        console.error("Failed to disconnect from MongoDB:", disconnectError);
        process.exitCode = 1;
      }
    });
  }

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

void startServer().catch((error: unknown) => {
  console.error("Backend startup failed:", error);
  process.exitCode = 1;
});
