# syntax=docker/dockerfile:1

# ─── Build ───────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

# package-lock.json is authored by npm 11, whose lockfile format node:20-alpine's
# bundled npm 10 reads as incomplete — it fails with "Missing: yaml@… from lock
# file". Pinning the same major keeps `npm ci` reproducible instead of falling
# back to `npm install`, which would silently resolve a different tree.
RUN npm install -g npm@11.8.0

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY public ./public
COPY src ./src

ARG REACT_APP_API_BASE_URL=/api
ENV REACT_APP_API_BASE_URL=$REACT_APP_API_BASE_URL

# Warnings are failures here: CRA emits unused variables and broken hook
# dependencies as warnings, and those are exactly the defects worth catching
# before an image ships.
ENV CI=true
RUN npm run build

# ─── Runtime ─────────────────────────────────────────────────────
FROM nginx:1.27-alpine AS runner

RUN apk add --no-cache wget

COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/build /usr/share/nginx/html

# nginx binds port 80 as root before dropping to `nginx` for workers. Moving the
# listener to 8080 lets the whole process tree run unprivileged.
RUN sed -i 's/listen 80;/listen 8080;/' /etc/nginx/conf.d/default.conf \
  && sed -i 's|^pid .*|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf \
  && sed -i '/^user /d' /etc/nginx/nginx.conf \
  && chown -R nginx:nginx /usr/share/nginx/html /var/cache/nginx /var/log/nginx

USER nginx

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1

CMD ["nginx", "-g", "daemon off;"]
