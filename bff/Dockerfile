# Container image for the TeddyCloud BFF sidecar (Bun + Hono).
#
# Build from the repository root:   docker build -t teddycloud-bff bff
# or from inside bff/:              docker build -t teddycloud-bff .
FROM oven/bun:1.3-slim AS deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.3-slim
WORKDIR /app
ENV NODE_ENV=production \
    BFF_PORT=3001 \
    BFF_DATA_DIR=/data/bff \
    BFF_CONFIG_DIR=/data/config \
    BFF_CUSTOM_IMG_DIR=/data/custom_img

COPY --from=deps /app/node_modules ./node_modules
COPY package.json bun.lock tsconfig.json LICENSE ./
COPY src ./src

# Reason: run unprivileged. The image's "bun" user has uid/gid 1000; the mounted
# data directories must be writable by that uid (or override with `user:`).
RUN mkdir -p /data/bff && chown -R bun:bun /data/bff
USER bun

EXPOSE 3001
VOLUME ["/data/bff"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["bun", "-e", "const r = await fetch('http://127.0.0.1:' + (Bun.env.BFF_PORT || 3001) + '/health'); process.exit(r.ok ? 0 : 1)"]

CMD ["bun", "src/index.ts"]
