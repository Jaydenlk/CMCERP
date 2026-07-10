# apps/mobile-portal/Dockerfile — 生产多阶段构建（Next.js standalone，pnpm workspace）
#
# 构建上下文必须是仓库根（见 docker-compose.prod.yml 的 `build.context: .`），
# pnpm workspace 内部依赖（@mediahub/ui-mobile / @mediahub/ui-shared /
# @mediahub/config）需要根目录 workspace 配置才能正确解析。

# ---- Stage 1: pruner —— 用 turbo prune 裁出 mobile-portal 及其内部依赖 ----
FROM node:22-slim AS pruner
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.2.2 --activate
COPY . .
RUN pnpm dlx turbo@2.10.4 prune mobile-portal --docker

# ---- Stage 2: installer —— 先装依赖（缓存友好），再拷全量源码并构建 ----
FROM node:22-slim AS installer
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.2.2 --activate
COPY --from=pruner /app/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
RUN pnpm --filter mobile-portal build

# ---- Stage 3: runner —— 生产运行时镜像（仅 standalone 产物，体积最小） ----
FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs

COPY --from=installer --chown=nextjs:nodejs /app/apps/mobile-portal/.next/standalone ./
COPY --from=installer --chown=nextjs:nodejs /app/apps/mobile-portal/.next/static ./apps/mobile-portal/.next/static

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
CMD ["node", "apps/mobile-portal/server.js"]
