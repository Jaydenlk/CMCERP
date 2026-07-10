# apps/landing/Dockerfile — 生产多阶段构建（Next.js standalone，pnpm workspace）
#
# 构建上下文必须是仓库根（见 docker-compose.prod.yml 的 `build.context: .`），
# pnpm workspace 内部依赖（@mediahub/config）需要根目录 workspace 配置才能
# 正确解析。

# ---- Stage 1: pruner —— 用 turbo prune 裁出 landing 及其内部依赖 ----
FROM node:22-slim AS pruner
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.2.2 --activate
COPY . .
RUN pnpm dlx turbo@2.10.4 prune landing --docker

# ---- Stage 2: installer —— 先装依赖（缓存友好），再拷全量源码并构建 ----
FROM node:22-slim AS installer
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.2.2 --activate
COPY --from=pruner /app/out/json/ .
RUN pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
# 用 turbo（而非直接 `pnpm --filter landing build`）：landing 虽只显式依赖
# @mediahub/config（devDependency，配置类包无需构建），但统一用 turbo 调用
# 与其余两个前端 Dockerfile 保持一致，且对未来新增 workspace 依赖具备前向兼容性
# （turbo.json build 任务 `"dependsOn": ["^build"]` 会自动先构建任何新增的上游包）。
RUN pnpm dlx turbo@2.10.4 run build --filter=landing

# ---- Stage 3: runner —— 生产运行时镜像（仅 standalone 产物，体积最小） ----
FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs

COPY --from=installer --chown=nextjs:nodejs /app/apps/landing/.next/standalone ./
COPY --from=installer --chown=nextjs:nodejs /app/apps/landing/.next/static ./apps/landing/.next/static

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
CMD ["node", "apps/landing/server.js"]
