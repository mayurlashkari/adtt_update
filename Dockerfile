# syntax=docker/dockerfile:1

# ---- Base ----
FROM node:20-alpine AS base
WORKDIR /app
ENV NODE_ENV=production

# ---- Dependencies ----
# Install production dependencies using the lockfile for reproducible builds.
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---- Runtime ----
FROM base AS runtime

# Copy installed dependencies and application source.
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Run as the non-root user that the node image provides.
USER node

# Non-secret runtime defaults baked into the image so a plain `docker run`
# starts sensibly. DB connection settings (DB_HOST/DB_USER/DB_PASS/DB_NAME)
# are intentionally NOT set here — they are deployment-specific and DB_PASS is
# a secret, so pass them at runtime with -e or --env-file.
ENV PORT=5030 \
    POLL_MS=500 \
    CLIENT_ORIGIN=*

# The app reads PORT from the environment (defaults to 5030).
EXPOSE 5030

CMD ["node", "server.js"]
