# Playwright official image already has Chromium + system deps installed.
FROM mcr.microsoft.com/playwright:v1.47.0-jammy

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

COPY server.js ./
COPY src ./src

# Persistent state lives under /data; mount a volume here on the host.
ENV STATE_FILE=/data/state.json
RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 3000
CMD ["node", "server.js"]
