# Multi-stage Dockerfile for FieldOps IT Rebuild Application
# Base Image: Node 22 Alpine

# Stage 1: Build Frontend Production Assets
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
COPY frontend/package.json ./frontend/

RUN npm install

COPY frontend ./frontend
COPY scripts/verify-dist.mjs ./scripts/verify-dist.mjs
COPY tsconfig.json ./

RUN npm run build

# Stage 2: Production App Runtime Container
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY package.json package-lock.json* ./
COPY backend/package.json ./backend/

RUN npm install --omit=dev && mkdir -p /app/backups

COPY --from=builder /app/frontend/dist ./frontend/dist
COPY backend ./backend
COPY tsconfig.json ./

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npx", "tsx", "backend/src/server.ts"]
