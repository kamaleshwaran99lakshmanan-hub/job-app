# syntax=docker/dockerfile:1
# Build from the repository root:  docker build -f apps/api/Dockerfile -t job-assistant-api .
#
# Stages: build (full toolchain) -> prune (production-only node_modules) -> runtime (alpine, non-root).
# The image does NOT run migrations on start (several replicas would race). Run them once per release:
#   node_modules/.bin/prisma migrate deploy      (see docs/DEPLOYMENT.md, "Release step")

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS build
RUN corepack enable
WORKDIR /repo

# Dependency layer: only manifests, so it is cached until a lockfile or package.json changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
# The workspace globs also match these; their manifests must exist for --frozen-lockfile to resolve.
COPY apps/web/package.json apps/web/
COPY apps/extension/package.json apps/extension/
COPY apps/agent/package.json apps/agent/
RUN --mount=type=cache,id=pnpm,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @job-assistant/api...

COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @job-assistant/shared build \
 && pnpm --filter @job-assistant/api build \
 && pnpm --filter @job-assistant/api deploy --legacy --prod /out \
 && cp -r apps/api/dist /out/dist \
 && cp -r apps/api/prisma /out/prisma \
 && cp apps/api/prisma.config.ts /out/prisma.config.ts

FROM node:${NODE_VERSION}-alpine AS runtime
ENV NODE_ENV=production \
    API_PORT=3001 \
    LOG_FORMAT=json
WORKDIR /app
COPY --from=build --chown=node:node /out ./
# The built-in unprivileged `node` user (uid 1000). /app itself is root-owned (WORKDIR creates it), so the
# local-disk resume directory is created up front and handed to `node`; without it every upload is a 500.
# This disk is ephemeral on most hosts: use Azure Blob Storage when resumes must survive a restart.
RUN mkdir -p /app/.data/resumes && chown -R node:node /app/.data
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.API_PORT+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
