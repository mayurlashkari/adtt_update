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

# The app reads PORT from the environment (defaults to 5030 via .env).
EXPOSE 5030

CMD ["node", "server.js"]
