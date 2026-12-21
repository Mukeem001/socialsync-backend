# SocialSync Backend

Standalone Node.js + TypeScript + Express API for the SocialSync frontend.

## Run locally

```sh
npm install
cp .env.example .env
npm run dev
```

The health endpoint is available at `https://localhost:4000/api/health` when
local HTTPS is configured, or `http://127.0.0.1:4000/api/health` otherwise.
The development frontend origin is allowed by default through `CORS_ORIGIN`.
The server binds to `127.0.0.1` by default. To allow a phone on the same
network to reach it, set `HOST=0.0.0.0` in `.env` and restart the backend.
Use a trusted HTTPS certificate that includes the machine's LAN IP in its
subject alternative names; a localhost-only certificate will not work from a
phone. The phone must trust the certificate authority as well.

On macOS, you can create a local certificate for both localhost and the
current Wi-Fi IP with `mkcert`:

```sh
brew install mkcert
mkcert -install
LAN_IP="$(ipconfig getifaddr en0)"
mkdir -p "$HOME/.local/share/socialsync/certs"
mkcert \
  -cert-file "$HOME/.local/share/socialsync/certs/mobile.pem" \
  -key-file "$HOME/.local/share/socialsync/certs/mobile-key.pem" \
  localhost 127.0.0.1 "$LAN_IP"
```

Set `HOST=0.0.0.0`, `HTTPS_CERT_PATH`, and `HTTPS_KEY_PATH` in the backend
`.env` to use these files. Start Next.js with the same certificate:

```sh
npm run dev -- --experimental-https \
  --experimental-https-cert "$HOME/.local/share/socialsync/certs/mobile.pem" \
  --experimental-https-key "$HOME/.local/share/socialsync/certs/mobile-key.pem"
```

For a physical iPhone, install the mkcert root certificate from
`mkcert -CAROOT` on the phone and enable full trust in **Settings → General →
About → Certificate Trust Settings**. Keep the private key on your computer;
do not copy it to the phone or commit it.

## MongoDB Atlas

1. Copy `.env.example` to `.env`.
2. Replace the `MONGODB_URI` placeholder with the connection string from Atlas.
3. Add the machine's public IP to the Atlas project's Network Access allowlist.
4. Ensure the Atlas database user has access to the `socialsync` database.
5. Start the API with `npm run dev`.

The backend fails to start when the URI is missing, still contains placeholders,
or cannot connect. The health endpoint reports the database connection state.
Never put MongoDB credentials in frontend environment variables or commit `.env`.

## Deploy to Render

1. In Render, create a **Web Service** from this repository with the Node
   runtime.
2. Use `npm ci --include=dev && npm run build` as the build command,
   `npm start` as the start command, and `/api/health` as the health-check path.
3. Configure these environment variables in Render:
   - `NODE_ENV=production`
   - `MONGODB_URI` — your MongoDB Atlas connection string
   - `CORS_ORIGIN` — the exact deployed frontend origin, without a trailing slash
   - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
     `CLOUDINARY_API_SECRET` for media uploads
   - `META_APP_ID`, `META_APP_SECRET`, `META_REDIRECT_URI`,
     `THREADS_APP_ID`, `THREADS_APP_SECRET`, `THREADS_REDIRECT_URI`, and
     `META_TOKEN_ENCRYPTION_KEY` for social OAuth
   - `SOCIALSYNC_WEB_URL` — the public frontend origin, required only when
     connecting social accounts from the web app; mobile-only deployments do
     not need it
   - `OLLAMA_BASE_URL` — the HTTPS hostname of the Cloudflare Access-protected
     Ollama Tunnel
   - `OLLAMA_MODEL` — the model installed on the Mac, for example `gemma3:4b`
   - `CLOUDFLARE_ACCESS_CLIENT_ID` and `CLOUDFLARE_ACCESS_CLIENT_SECRET` —
     the Cloudflare Access service token used only by the backend
4. Set `META_REDIRECT_URI` to
   `https://socialsync-backend-lza0.onrender.com/api/oauth/meta/callback` and
   `THREADS_REDIRECT_URI` to
   `https://socialsync-backend-lza0.onrender.com/api/oauth/threads/callback`.
   Add the Meta callback URL to the Meta developer settings as well. Production
   callback URLs must use the public HTTPS service URL; `localhost` only works
   for local development.
5. Add Render's outbound IP addresses to the MongoDB Atlas network allowlist.
   Do not use a local `.env` file or commit production secrets.

Render provides HTTPS at the public service URL and sets `PORT` automatically.
The server binds to `0.0.0.0` in production by default; do not configure local
HTTPS certificate paths on Render. Production sessions use `Secure` and
`SameSite=None` cookies so the separate web frontend can authenticate across
origins; keep `CORS_ORIGIN` restricted to your real frontend domain.

## Mobile AI captions with local Ollama

The mobile app sends media frames to the authenticated
`POST /api/ai/analyze-media` endpoint. The Express backend calls Ollama; the
mobile app never connects to port `11434` or receives the Cloudflare service
token.

For production, keep Ollama bound to localhost on the Mac and create a
Cloudflare Tunnel hostname that forwards to `http://127.0.0.1:11434`. Protect
that hostname with a Cloudflare Access application and a Service Auth policy
for a service token. Do not expose port `11434` directly to the internet.

Set these variables in Render:

```env
OLLAMA_BASE_URL=https://ollama.example.com
OLLAMA_MODEL=gemma3:4b
CLOUDFLARE_ACCESS_CLIENT_ID=<service-token-client-id>
CLOUDFLARE_ACCESS_CLIENT_SECRET=<service-token-client-secret>
```

Keep the Mac, Ollama, and `cloudflared` Tunnel running for captions to remain
available. In `mobile/.env`, set `EXPO_PUBLIC_BACKEND_URL` to the Render API
URL. Rebuild the APK after changing that mobile URL; never put the Cloudflare
service-token credentials in the mobile environment or repository.

## Authentication API

- `POST /api/auth/register` — create an account and start a session.
- `POST /api/auth/login` — authenticate and start a session.
- `POST /api/auth/logout` — revoke the current session.
- `GET /api/auth/me` — return the current authenticated user.
- `GET /api/client-profiles`, `POST /api/client-profiles` — list and create
  private client workspaces.
- `GET /api/dashboard` — return the current user's post counts, connected
  account count, and five most recent posts.
- `GET /api/social-accounts` — list the current user's connected accounts.
- `DELETE /api/social-accounts/:accountId` — remove one of the current user's accounts.
- `POST /api/media/signature` — create a short-lived signed Cloudinary upload request.
- `POST /api/ai/analyze-media` — generate authenticated AI caption suggestions.
- `POST /api/oauth/start` — start an authenticated Facebook, Instagram, or Threads connection.
- `GET /api/posts` — list the current user's posts (supports `page` and `limit`).
- `POST /api/posts` — create a draft or persist a future scheduled post.
- `POST /api/posts/publish` — publish an uploaded image or Reel to selected Facebook Pages and Instagram accounts.
- `GET /api/posts/:postId`, `PATCH /api/posts/:postId`, and
  `DELETE /api/posts/:postId` — manage a post owned by the current user.

Passwords are hashed before storage. Sessions use random opaque tokens in
HttpOnly cookies; only a SHA-256 token hash is stored in MongoDB. Auth attempts
are rate-limited, and state-changing auth requests must come from `CORS_ORIGIN`.
The initial version does not yet include email verification, password reset,
Google sign-in, or automatic publishing of scheduled posts.
Social account records are created by the Meta OAuth flow; the public API does
not allow clients to fake a connected account.

## Connect Meta accounts

The Overview can connect Facebook Pages, Instagram Professional accounts
(Business or Creator), and Threads profiles. Users must sign in through the
frontend first. LinkedIn is not part of this Meta connection flow.

1. Install `mkcert`, then generate a trusted localhost certificate:

   ```sh
   mkcert -install
   mkdir -p "$HOME/.local/share/socialsync/certs"
   mkcert \
     -cert-file "$HOME/.local/share/socialsync/certs/localhost.pem" \
     -key-file "$HOME/.local/share/socialsync/certs/localhost-key.pem" \
     localhost 127.0.0.1 ::1
   ```

2. Set the backend `.env` values to use HTTPS:

   ```dotenv
   CORS_ORIGIN=https://localhost:3000
   META_REDIRECT_URI=https://localhost:4000/api/oauth/meta/callback
   THREADS_REDIRECT_URI=https://localhost:4000/api/oauth/threads/callback
   SOCIALSYNC_WEB_URL=https://localhost:3000
   HTTPS_CERT_PATH=/path/to/localhost.pem
   HTTPS_KEY_PATH=/path/to/localhost-key.pem
   ```

   Set the certificate paths to the files generated above. In the frontend
   `.env`, set `NEXT_PUBLIC_BACKEND_URL=https://localhost:4000`.

3. Start the backend with `npm run dev`, then start the frontend with:

   ```sh
   npm run dev -- --experimental-https \
     --experimental-https-cert "$HOME/.local/share/socialsync/certs/localhost.pem" \
     --experimental-https-key "$HOME/.local/share/socialsync/certs/localhost-key.pem"
   ```

4. In Meta for Developers, add these exact valid OAuth redirect URIs:
   `https://localhost:4000/api/oauth/meta/callback` and
   `https://localhost:4000/api/oauth/threads/callback`.
   Add the Facebook Login permissions `pages_show_list`, `pages_read_engagement`,
   `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`, and
   `instagram_manage_contents`.
   Publishing permissions may require Meta app review/advanced access for users
   outside the app's development roles. While the app is in development mode,
   add the testing user as an app role.
5. Link any Instagram Business or Creator account to a Facebook Page that the
   user can manage. Consumer Instagram accounts are not eligible for this API.
6. Create/configure a separate Threads API app and set its valid OAuth redirect
   URI to `https://localhost:4000/api/oauth/threads/callback`. Add the testing user
   as an app role while the Threads app is in development mode.
7. Put the app IDs, app secrets, exact redirect URIs, HTTPS certificate paths,
   and the frontend origin (`https://localhost:3000`) in
   the backend `.env` using `.env.example` as a reference. Do not put app
   secrets or encryption keys in the frontend or share them in chat.
8. Generate `META_TOKEN_ENCRYPTION_KEY` locally with:

   ```sh
   node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64"))'
   ```

   Store the output only in the backend `.env`. The backend encrypts OAuth
   tokens with AES-256-GCM before saving them in MongoDB.
9. Restart the backend, open `https://localhost:3000`, sign in/register at
   `/login`, and choose Connect on the Overview. The Facebook/Instagram app
   uses Facebook Login; Threads uses its separate Threads OAuth app.

The OAuth state is random, single-use, expires after ten minutes, and is tied
to the signed-in SocialSync user. Provider tokens are never returned by the
social-account API. Reconnect any existing Facebook/Instagram accounts after
adding publishing permissions so the stored Page token has `pages_manage_posts`
and the Instagram authorization has `instagram_content_publish` and
`instagram_manage_contents` for deleting published Instagram media.
After Facebook authorization, choose one or more Pages in the SocialSync
selection dialog. Page tokens for this short-lived selection are encrypted at
rest and expire after ten minutes. Existing connected Pages remain connected
when adding more Pages. Mobile clients send `client: "mobile"` to
`POST /api/oauth/start`; completed authorization redirects to the app's
`socialsync://oauth` callback, where Facebook Page selection is completed
inside SocialSync.

## Client profiles

Client profiles are private to the signed-in SocialSync user. The active
profile scopes its connected accounts, posts, publishing targets, and dashboard
counts. Existing records without a client profile remain under **Your account**.
Creating a profile requires a name and contact email; the email is saved as
profile contact information and does not send an invitation.
Each connected social account can belong to one profile at a time; disconnect it
from its current profile before connecting it to another one.

## Media uploads and publishing

1. Create a Cloudinary account and copy its cloud name, API key, and API secret
   into `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and
   `CLOUDINARY_API_SECRET` in the backend `.env`. Never put the API secret in
   the frontend or share it in chat.
2. Restart the backend. The frontend uploads JPEG images (up to 8 MB) and MP4
   videos (up to 100 MB) to the configured Cloudinary account using a
   backend-signed request. Meta must be able to fetch the resulting public URL.
3. In Create Post, select the exact Facebook Page or Instagram account for each
   channel. The initial publishing flow supports JPEG photo posts and MP4 Reels.
   Meta validates media dimensions, duration, account permissions, and other
   platform-specific requirements.
4. Publish now sends the post through Meta and stores the per-account result.
   A schedule entry is currently saved in SocialSync only; it is not
   automatically published until a scheduler is configured.
