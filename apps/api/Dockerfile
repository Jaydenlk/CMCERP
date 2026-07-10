# apps/api/Dockerfile — 生产多阶段构建（NestJS + TypeORM，pnpm workspace）
#
# 构建上下文（build context）必须是仓库根（见 docker-compose.prod.yml 的
# `build.context: .`），因为 pnpm workspace 依赖需要根目录的
# pnpm-workspace.yaml / pnpm-lock.yaml，以及 packages/* 下的内部依赖包
# （@mediahub/config）。
#
# 迁移命令（`node scripts/migrate.js run`）在运行时通过 ts-node 动态加载
# `src/data-source.ts`（TS 源码，非编译产物），因此本镜像不做“只保留
# dist/ 精简产物”的纯生产裁剪，运行阶段保留完整源码 + 全部依赖
# （含 devDependencies 的 ts-node/typescript），以保证容器内可直接执行
# `pnpm --filter api migration:run` 等价命令。

# ---- Stage 1: pruner —— 用 turbo prune 裁出 api 及其内部依赖 ----
FROM node:22-slim AS pruner
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.2.2 --activate
COPY . .
RUN pnpm dlx turbo@2.10.4 prune api --docker

# ---- Stage 2: installer —— 先装依赖（缓存友好），再拷全量源码 ----
FROM node:22-slim AS installer
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.2.2 --activate
# 先只拷贝 package.json 骨架层，命中 Docker layer cache（依赖不变则不重装）
COPY --from=pruner /app/out/json/ .
RUN pnpm install --frozen-lockfile
# 再拷贝裁剪后的全量源码（覆盖 node_modules 之外的实际业务代码）
COPY --from=pruner /app/out/full/ .
RUN pnpm --filter api build

# ---- Stage 3: runner —— 生产运行时镜像 ----
FROM node:22-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nestjs
COPY --from=installer /app .
USER nestjs
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
