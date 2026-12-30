FROM node:22-slim

ARG APP_REPO=""
ARG APP_BRANCH="main"
ARG APP_COMMIT=""

# Install git and CA certificates so the Node server can pull in-app updates directly from GitHub
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install dependencies (includes Vite for building the frontend bundle)
COPY package*.json ./
RUN npm install --legacy-peer-deps

# Copy source and build production frontend into /app/dist
COPY . .
RUN npm run build \
  && chmod +x /app/docker-entrypoint.sh \
  && node -e 'const fs=require("node:fs"); fs.writeFileSync("/app/.eave-build.json", JSON.stringify({ repo: process.env.APP_REPO || "", branch: process.env.APP_BRANCH || "main", commit: process.env.APP_COMMIT || "", builtAt: Date.now() }, null, 2));'

# Create persistent data directory for saved schedules, scenes, Matter fabrics, and live updates
RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data
ENV EAVE_UPDATE_REPO=${APP_REPO}
ENV EAVE_UPDATE_BRANCH=${APP_BRANCH}
ENV EAVE_BUILD_COMMIT=${APP_COMMIT}

EXPOSE 3000

CMD ["/app/docker-entrypoint.sh"]
