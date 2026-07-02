// 环境变量读取工具 — 强制"必填即报错，不静默用弱默认值"。
// 判据（《架构》§7）：`JWT_SECRET`/`FEISHU_APP_ID`/`FEISHU_APP_SECRET` 均登记为
// "必填"，缺失时应在模块装配阶段快速失败，而非带着空字符串悄悄跑起来。
export function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `环境变量 ${name} 未配置（见《架构》§7 .env 配置项总表），auth 模块无法启动`,
    );
  }
  return value;
}
