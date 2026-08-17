# syntax=docker/dockerfile:1

# ─── Build ───────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

# package-lock.json is authored by npm 11, whose lockfile format node:20-alpine's
# bundled npm 10 reads as incomplete. Pinning the same major keeps `npm ci`
# reproducible instead of falling back to a differently-resolved tree.
RUN npm install -g npm@11.8.0

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src

RUN npm run build

# ─── Production dependencies ─────────────────────────────────────
# Installed in their own stage so the runtime image never contains the build
# toolchain or any devDependency.
FROM node:20-alpine AS deps

WORKDIR /app
ENV NODE_ENV=production

# package-lock.json is authored by npm 11, whose lockfile format node:20-alpine's
# bundled npm 10 reads as incomplete. Pinning the same major keeps `npm ci`
# reproducible instead of falling back to a differently-resolved tree.
RUN npm install -g npm@11.8.0

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ─── Runtime ─────────────────────────────────────────────────────
FROM node:20-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production

# `wget` backs the compose healthcheck; `tini` gives PID 1 correct signal
# handling so SIGTERM reaches Node and the graceful shutdown path actually runs.
RUN apk add --no-cache tini wget

# The node image ships an unprivileged `node` user. Running as root would mean a
# container escape starts with root on the host namespace.
COPY --chown=node:node package*.json ./
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist

USER node

EXPOSE 8888

HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8888/health/ready || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.js"]
