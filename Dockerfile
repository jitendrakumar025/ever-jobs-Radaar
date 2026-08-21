# ── Build stage ────────────────────────────
# Node 24 to match local dev's npm resolution (was node:20-alpine — npm 10.8.2
# there resolved deps differently than local npm 11.x, causing `npm ci` to
# reject locally-generated lock files as "out of sync". Also independently
# required: @scalar/* packages declare engines.node >=22, which node:20
# never satisfied — this wasn't just a lockfile fluke, the base image was
# genuinely behind the dependency graph.
#
# node:24-slim (Debian, glibc), NOT alpine — BrowserPool (packages/common/
# src/browser/browser-pool.ts, shared by 9 plugins: wellfound, naukri,
# simplyhired, monster, stepstone, dice, careerbuilder, company-tiktok,
# ats-icims) launches with `channel: 'chrome'`, i.e. real Google Chrome, not
# Playwright's bundled Chromium — deliberate, to avoid the fingerprint
# differences bundled Chromium exposes to anti-bot systems. Google ships no
# Chrome build for musl/Alpine at all (not a missing-package problem, the
# package doesn't exist for that libc), so this was structurally impossible
# to fix on alpine regardless of any install step — confirmed live via the
# exact production error: "Chromium distribution 'chrome' is not found at
# /opt/google/chrome/chrome".
FROM node:24-slim AS builder

WORKDIR /app

# Native-build toolchain for `better-sqlite3` (and any other node-gyp deps).
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy dependency manifests
COPY package*.json ./

# Install ALL dependencies (needed for build)
RUN npm ci

# Copy full source
COPY . .

# Build the API application
RUN npx nest build

# ── Runtime stage ──────────────────────────
FROM node:24-slim AS runtime

WORKDIR /app

# Install curl for healthcheck + ca-certificates — node:24-slim ships
# without a CA trust store at all, so `npx playwright install chrome`
# below (which curls google-chrome-stable_current_amd64.deb over HTTPS)
# fails with "error setting certificate file: /etc/ssl/certs/ca-certificates.crt"
# without this. Confirmed live via an actual `az acr build` failure.
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Copy production deps from builder
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package*.json ./

# Copy built output
COPY --from=builder /app/dist ./dist

# Real Google Chrome for BrowserPool's `channel: 'chrome'` launches (see the
# builder-stage comment above) — `--with-deps` also installs the OS-level
# libraries headless Chrome needs (fonts, libnss3, libatk-bridge2.0-0,
# libgtk-3-0, etc.), not just the browser binary, via apt-get on this
# Debian-based image. Must run in THIS stage, not the builder — the runtime
# stage starts fresh from `node:24-slim` and only inherits what's explicitly
# COPY'd from builder.
RUN npx playwright install --with-deps chrome

# Create logs directory
RUN mkdir -p /app/logs

# ── Environment defaults ──────────────────
# These can be overridden by docker-compose or runtime env
ENV NODE_ENV=production
ENV PORT=3001

# API Security
ENV ENABLE_API_KEY_AUTH=false
ENV API_KEYS=""
ENV API_KEY_HEADER_NAME=x-api-key

# Rate Limiting
ENV RATE_LIMIT_ENABLED=false
ENV RATE_LIMIT_REQUESTS=100
ENV RATE_LIMIT_TIMEFRAME=3600

# Caching
ENV ENABLE_CACHE=true
ENV CACHE_EXPIRY=3600

# Logging
ENV LOG_LEVEL=info

# CORS
ENV CORS_ORIGINS=*

# Search Defaults
ENV DEFAULT_SITE_NAMES=linkedin,indeed,zip_recruiter,glassdoor,google,bayt,naukri,bdjobs,internshala,exa,upwork
ENV DEFAULT_RESULTS_WANTED=20
ENV DEFAULT_DISTANCE=50
ENV DEFAULT_DESCRIPTION_FORMAT=markdown
ENV DEFAULT_COUNTRY=INDIA

# Swagger
ENV ENABLE_SWAGGER=true
ENV SWAGGER_PATH=api/docs

EXPOSE ${PORT}

# Health check (every 30s, 10s timeout, 5s start, 3 retries)
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD curl -f http://localhost:${PORT}/health || exit 1

CMD ["node", "dist/apps/api/main.js"]
