import type { Config } from "jest";

// 契约测试只覆盖 lib/bff-contracts 的纯断言函数，用 node 环境即可。
// Next.js app tsconfig 用 moduleResolution:Bundler / module:ESNext / noEmit
// 且未设 TS rootDir，ts-jest 默认全程序编译会报 TS5011 且 ESM emit 无法被
// CJS jest 消费。这里内联覆盖 tsconfig：isolatedModules 逐文件转译（剥离类型、
// 绕过 TS5011）、强制 CommonJS + 显式 rootDir，由 jest 自身解析模块
// （@mediahub/* 走 workspace node_modules）。node10 解析在 TS6 被标记弃用，
// 用 ignoreDeprecations:"6.0" 官方逃逸阀静默。
const config: Config = {
  testEnvironment: "node",
  rootDir: ".",
  roots: ["<rootDir>/src"],
  testMatch: ["**/*.contract.spec.ts"],
  moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json"],
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: {
          rootDir: ".",
          module: "CommonJS",
          moduleResolution: "Node10",
          isolatedModules: true,
          ignoreDeprecations: "6.0",
          verbatimModuleSyntax: false,
          noEmit: false,
          jsx: "react-jsx",
          esModuleInterop: true,
          skipLibCheck: true,
        },
      },
    ],
  },
};

export default config;
