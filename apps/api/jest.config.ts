import type { Config } from "jest";

// testRegex 只匹配 `*.spec.ts`，其余后缀一律不匹配。
// 依据《行为纪律》第1节第4条历史事故：裸 jest 默认 testRegex 曾误判命名为
// `-spec.ts`（无点）的文件为 0 匹配却仍报"全部通过"，此处显式收紧规则杜绝复现。
const config: Config = {
  preset: "ts-jest",
  testEnvironment: "node",
  rootDir: ".",
  testRegex: ".*\\.spec\\.ts$",
  moduleFileExtensions: ["ts", "js", "json"],
};

export default config;
