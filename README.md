# MediaVault

A private hybrid personal streaming platform combining local library playback with cloud-hosted streaming.

## Architecture

- **`frontend/`** — React 19 + Vite + React Router + `hls.js` single-page app
  - Responsive cinema library UI (Desktop sidebar + Mobile quick-tabs & menu)
  - Custom Cinema Player supporting adaptive/transcoded HLS playback, multi-audio track switching, synced WebVTT/SRT subtitle styling & offset adjustment, resume playback tracking, picture-in-picture, keyboard shortcuts, and mobile touch gestures
  - Owner lock/unlock mode for library scanning, metadata & poster lookup, subtitle uploads, and storage quota management
- **`backend/`** — Local Spring Boot server (Java 27, Spring Boot 4.2.0, MongoDB, FFmpeg/FFprobe)
  - Scans registered local media folders, extracts metadata/thumbnails/subtitles, and serves byte-range direct streams plus multi-tier FFmpeg HLS transcoding
  - Designed to run locally on port `8081` (optionally exposed over Tailscale Funnel)
- **`cloud-backend/`** — Cloud Spring Boot server (Java 21, Spring Boot 3.5.6, MongoDB, AWS S3 SDK for Cloudflare R2)
  - Manages cloud video uploads (multipart R2 presigned uploads), poster/subtitle assets, watch progress sync, watchlist state, and free-tier storage quota limits
  - Packaged via `cloud-backend/Dockerfile` for Render deployment

## Local Development

### Frontend
```bash
cd frontend
npm install
npm run dev
```

Build & lint:
```bash
cd frontend
npm run lint
npm run build
```

Optional environment variables (`frontend/.env`):
- `VITE_API_URL` — Local/Tailscale backend URL (falls back to Vite proxy `/api` in local dev)
- `VITE_CLOUD_API_URL` — Cloud backend URL

### Local Backend
Configure MongoDB and optional owner key via environment variables or `backend/src/main/resources/application-local.properties` (gitignored), then run:
```bash
cd backend
./mvnw spring-boot:run
```

### Cloud Backend Environment Variables
- `SPRING_DATA_MONGODB_URI`
- `MEDIAVAULT_ADMIN_KEY`
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
