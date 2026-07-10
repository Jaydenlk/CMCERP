import type { NextConfig } from "next";

// `output: "standalone"`（T44 新增）：生产 Docker 多阶段构建依赖 Next.js
// standalone 输出模式产出自包含的 `.next/standalone`（含裁剪后的
// node_modules 依赖树），避免运行时镜像需要携带完整 pnpm workspace。
// 纯构建产物配置项，不改变应用运行时行为/路由/业务逻辑。
const nextConfig: NextConfig = {
  output: "standalone",
};

export default nextConfig;
