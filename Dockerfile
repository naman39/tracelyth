# syntax=docker/dockerfile:1
# Single image: Bun API server that also serves the built dashboard.

FROM oven/bun:1.4 AS manifests
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

FROM manifests AS build
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM manifests AS prod-deps
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=4000 \
    WEB_DIST_DIR=/app/apps/web/dist
COPY --from=prod-deps /app /app
COPY packages/shared/src packages/shared/src
COPY apps/server/src apps/server/src
COPY apps/server/drizzle apps/server/drizzle
COPY --from=build /app/apps/web/dist apps/web/dist
USER bun
EXPOSE 4000
CMD ["bun", "apps/server/src/index.ts"]
