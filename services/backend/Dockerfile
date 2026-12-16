FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV CI=true
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
WORKDIR /app

FROM base AS builder
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY services/indexer/package.json services/indexer/
COPY services/keeper/package.json services/keeper/
COPY services/api/package.json services/api/
COPY services/backend/package.json services/backend/
RUN pnpm install --frozen-lockfile --filter @pour/backend...
COPY packages/shared packages/shared
COPY services/indexer services/indexer
COPY services/keeper services/keeper
COPY services/api services/api
COPY services/backend services/backend
RUN pnpm --filter @pour/shared build \
  && pnpm --filter @pour/indexer build \
  && pnpm --filter @pour/keeper build \
  && pnpm --filter @pour/api build \
  && pnpm --filter @pour/backend build

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY services/indexer/package.json services/indexer/
COPY services/keeper/package.json services/keeper/
COPY services/api/package.json services/api/
COPY services/backend/package.json services/backend/
RUN pnpm install --prod --frozen-lockfile --filter @pour/backend...

FROM node:22-alpine AS runner
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4000
WORKDIR /app
RUN addgroup -S pour && adduser -S pour -G pour
COPY --from=prod-deps --chown=pour:pour /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=prod-deps --chown=pour:pour /app/node_modules ./node_modules
COPY --from=prod-deps --chown=pour:pour /app/packages/shared/package.json ./packages/shared/
COPY --from=prod-deps --chown=pour:pour /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=builder --chown=pour:pour /app/packages/shared/dist ./packages/shared/dist
COPY --from=prod-deps --chown=pour:pour /app/services/indexer/package.json ./services/indexer/
COPY --from=prod-deps --chown=pour:pour /app/services/indexer/node_modules ./services/indexer/node_modules
COPY --from=builder --chown=pour:pour /app/services/indexer/dist ./services/indexer/dist
COPY --from=prod-deps --chown=pour:pour /app/services/keeper/package.json ./services/keeper/
COPY --from=prod-deps --chown=pour:pour /app/services/keeper/node_modules ./services/keeper/node_modules
COPY --from=builder --chown=pour:pour /app/services/keeper/dist ./services/keeper/dist
COPY --from=prod-deps --chown=pour:pour /app/services/api/package.json ./services/api/
COPY --from=prod-deps --chown=pour:pour /app/services/api/node_modules ./services/api/node_modules
COPY --from=builder --chown=pour:pour /app/services/api/dist ./services/api/dist
COPY --from=prod-deps --chown=pour:pour /app/services/backend/package.json ./services/backend/
COPY --from=prod-deps --chown=pour:pour /app/services/backend/node_modules ./services/backend/node_modules
COPY --from=builder --chown=pour:pour /app/services/backend/dist ./services/backend/dist
USER pour
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const p = process.env.PORT || 4000; fetch('http://127.0.0.1:' + p + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "--max-old-space-size=320", "services/backend/dist/index.js"]
