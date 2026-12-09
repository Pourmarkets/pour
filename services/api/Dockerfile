FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
WORKDIR /app

FROM base AS builder
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY services/indexer/package.json services/indexer/
COPY services/api/package.json services/api/
RUN pnpm install --frozen-lockfile --filter @pour/api...
COPY packages/shared packages/shared
COPY services/indexer services/indexer
COPY services/api services/api
RUN pnpm --filter @pour/shared build && pnpm --filter @pour/indexer build && pnpm --filter @pour/api build
RUN pnpm prune --prod

FROM node:22-alpine AS runner
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4000
WORKDIR /app
RUN addgroup -S pour && adduser -S pour -G pour
COPY --from=builder --chown=pour:pour /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder --chown=pour:pour /app/node_modules ./node_modules
COPY --from=builder --chown=pour:pour /app/packages/shared/package.json ./packages/shared/
COPY --from=builder --chown=pour:pour /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=pour:pour /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=builder --chown=pour:pour /app/services/indexer/package.json ./services/indexer/
COPY --from=builder --chown=pour:pour /app/services/indexer/dist ./services/indexer/dist
COPY --from=builder --chown=pour:pour /app/services/indexer/node_modules ./services/indexer/node_modules
COPY --from=builder --chown=pour:pour /app/services/api/package.json ./services/api/
COPY --from=builder --chown=pour:pour /app/services/api/dist ./services/api/dist
COPY --from=builder --chown=pour:pour /app/services/api/node_modules ./services/api/node_modules
USER pour
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "services/api/dist/index.js"]
