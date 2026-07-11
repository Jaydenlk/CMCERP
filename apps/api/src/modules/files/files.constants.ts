// `files/` 模块环境变量读取 — 《任务卡》C-4 判据⑥：`.env.example` 登记
// `UPLOAD_DIR`/`UPLOAD_MAX_BYTES`，两者均"有默认值"（非 `../auth/env.util.ts`
// `requiredEnv()` 那种必填即报错风格），故本文件单独实现，不复用该工具。
import path from "node:path";

const DEFAULT_UPLOAD_DIR = "./uploads";
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024; // 10MB

/** 上传文件落盘的根目录（绝对路径）。生产部署走 docker 卷挂载点。 */
export function resolveUploadDir(): string {
  const configured = process.env.UPLOAD_DIR?.trim() || DEFAULT_UPLOAD_DIR;
  return path.isAbsolute(configured) ? configured : path.resolve(process.cwd(), configured);
}

/** 单文件大小上限（字节）。 */
export function resolveMaxUploadBytes(): number {
  const raw = process.env.UPLOAD_MAX_BYTES?.trim();
  if (!raw) return DEFAULT_MAX_BYTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_MAX_BYTES;
  return parsed;
}
