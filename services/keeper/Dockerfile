FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@10.33.4 --activate
WORKDIR /app

FROM base AS builder
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY services/indexer/package.json services/indexer/
COPY services/keeper/package.json services/keeper/
RUN pnpm install --frozen-lockfile --filter @pour/keeper...
COPY packages/shared packages/shared
COPY services/indexer services/indexer
COPY services/keeper services/keeper
RUN pnpm --filter @pour/shared build && pnpm --filter @pour/indexer build && pnpm --filter @pour/keeper build
RUN pnpm prune --prod

FROM node:22-alpine AS runner
ENV NODE_ENV=production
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
COPY --from=builder --chown=pour:pour /app/services/keeper/package.json ./services/keeper/
COPY --from=builder --chown=pour:pour /app/services/keeper/dist ./services/keeper/dist
COPY --from=builder --chown=pour:pour /app/services/keeper/node_modules ./services/keeper/node_modules
USER pour
CMD ["node", "services/keeper/dist/index.js"]
