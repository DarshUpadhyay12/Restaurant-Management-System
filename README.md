# FoodForest — QR Restaurant Management System

Full-stack restaurant ordering, individual table QR management, Kitchen Display System (KDS), and cash billing platform built with React, Vite, Tailwind CSS, Node.js, Express, TypeScript, PostgreSQL, Prisma, and Socket.IO.

## Key Features
- **Individual Cryptographic Table QRs:** Every dining table has a unique SHA-256 hashed + AES-256-GCM encrypted QR code (`/dine?t=<token>`) with regeneration, revocation, PNG/SVG downloads, ZIP bulk export, and printable table tent card sheets.
- **QR-First Customer Ordering:** Guests scan their table's QR code to unlock the menu bound strictly to that table (`INR ₹`, Cash Only), customize dishes, manage their tray from the top-right Cart, and track live order progress via Socket.IO (`/customer`).
- **Admin Dashboard & Kitchen Display (`/admin`, `/kds`):** Real-time order pipeline (`PENDING_CONFIRMATION → CONFIRMED → PREPARING → READY → SERVED`), station routing, inventory deduction, menu & photo management, staff RBAC, and cash payment settlement.

## Monorepo Structure
- `client/` — React + Vite frontend
- `server/` — Express + Prisma + Socket.IO backend API
- `shared/` — Shared TypeScript enums & Socket.IO contracts
- `vercel.json` — Vercel frontend build & SPA rewrite configuration

## Local Development
1. Start PostgreSQL (`docker compose up -d`).
2. Configure `server/.env` (see `.env.example`).
3. Install dependencies and prepare DB:
   ```bash
   npm install
   npm run build --workspace=@qrms/shared
   cd server && npx prisma migrate deploy && npm run prisma:seed
   ```
4. Run backend (`4000`) and frontend (`5173`):
   ```bash
   npm run dev:server
   npm run dev:client
   ```

## Production Deployment (Vercel + Node Host + PostgreSQL)
1. **PostgreSQL:** Provision a managed PostgreSQL database (e.g. Neon, Supabase, or Render PostgreSQL) and copy its `DATABASE_URL`.
2. **Backend + Socket.IO (`server/` + `shared/`):** Deploy to a persistent Node host (e.g. Render or Railway — required for Socket.IO WebSockets and uploaded assets):
   - **Build Command:** `npm install && npm run build --workspace=@qrms/shared && npm run build --workspace=@qrms/server && npx --workspace=@qrms/server prisma generate`
   - **Start Command:** `npx --workspace=@qrms/server prisma migrate deploy && npm run start --workspace=@qrms/server`
   - **Required Env Vars:** `NODE_ENV=production`, `DATABASE_URL`, `CORS_ORIGIN=https://<your-vercel-app>.vercel.app`, `JWT_ACCESS_SECRET` (>=32 chars), `JWT_REFRESH_SECRET` (>=32 chars), `GUEST_SESSION_SECRET` (>=32 chars).
   - Run `npm run prisma:seed --workspace=@qrms/server` once against the live database (or configure `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` first).
3. **Frontend (`client/`) on Vercel:**
   - Import this GitHub repo in Vercel (uses root `vercel.json`).
   - Add Environment Variable: `VITE_API_URL=https://<your-backend-domain>`
   - Deploy. Then open `/admin/qr-tables` on your live site to print/download QR codes pointing to your live Vercel URL (`CORS_ORIGIN`).
