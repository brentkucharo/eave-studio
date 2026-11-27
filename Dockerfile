FROM node:22-slim

WORKDIR /app

# Install dependencies (includes Vite for building the frontend bundle)
COPY package*.json ./
RUN npm install --legacy-peer-deps

# Copy source and build production frontend into /app/dist
COPY . .
RUN npm run build

# Create persistent data directory for saved schedules, scenes, and device config
RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=3000
ENV DATA_DIR=/app/data

EXPOSE 3000

CMD ["node", "server.ts"]
