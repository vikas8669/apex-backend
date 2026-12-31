# APEX SCHOOLER Backend Deployment & Production Guide

## 1. Environment Variables

Copy `backend/.env.example` to `backend/.env` (never commit `.env` or secrets):

- `NODE_ENV=production`
- `PORT=4000`
- `INSTITUTE_TIMEZONE=Asia/Kolkata`
- `MONGODB_URI=mongodb+srv://...` (Use a MongoDB replica set so multi-document ACID transactions operate natively)
- `JWT_ACCESS_SECRET=<min 32 random chars>`
- `JWT_REFRESH_SECRET=<min 32 random chars>`
- `JWT_ACCESS_EXPIRES_IN=15m`
- `JWT_REFRESH_EXPIRES_IN=30d`
- `CORS_ALLOWED_ORIGINS=https://app.example.com,https://admin.example.com`
- `CLOUDINARY_CLOUD_NAME=...`
- `CLOUDINARY_API_KEY=...`
- `CLOUDINARY_API_SECRET=...`
- `CLOUDINARY_UPLOAD_FOLDER=apex-schooler`
- `RATE_LIMIT_WINDOW_MS=900000`
- `RATE_LIMIT_MAX_REQUESTS=300`
- `AUTH_RATE_LIMIT_MAX=15`

In production (`NODE_ENV=production`), startup fails fast if `JWT_ACCESS_SECRET` or `JWT_REFRESH_SECRET` is missing, shorter than 32 characters, or uses a dev placeholder.

## 2. Install, Typecheck, Build & Test

```bash
cd backend
npm ci
npm run typecheck
npm run test
npm run build
NODE_ENV=production npm start
```

## 3. Health Checks & Graceful Shutdown

- **Liveness**: `GET /health` -> `200 { success: true, data: { status: "ok", ... } }`
- **Readiness**: `GET /ready` -> `200` when Mongoose `readyState === 1`, `503` while connecting/disconnected.
- **Signals**: `SIGINT` and `SIGTERM` stop accepting new TCP connections (`httpServer.close()`), wait for inflight responses, disconnect Mongoose cleanly, and force-exit after 10 seconds if stalled.

## 4. Database Indexes

Mongoose schemas define all unique and compound query indexes. Run `await mongoose.syncIndexes()` via a one-off admin release task (or allow automatic creation in staging) to guarantee every compound index in `models/*.model.ts` exists before production traffic switches over.

## 5. Security & Reverse Proxy Checklist

- Terminate TLS 1.2+ at your reverse proxy / load balancer (Nginx, Cloudflare, Render, Railway, AWS ALB) and keep `trust proxy = 1` configured in `server.ts`.
- Restrict `CORS_ALLOWED_ORIGINS` strictly to production web domains; native mobile requests without an `Origin` header remain permitted while unauthorized web origins are rejected with HTTP 403.
- Do not enable `autoIndex` on massive collections if managing zero-downtime migrations separately.
- Keep `CLOUDINARY_API_SECRET`, `JWT_*_SECRET`, and `MONGODB_URI` exclusively in your host secret manager.
