// 文件真实类型校验（魔数/文件头字节）— 《任务卡》C-4 判据"伪装魔数拒"
// （如 `.jpg` 扩展名实为 exe 内容）。
//
// 选型说明（交付报告"魔数校验库选型"一节需登记，STOP 条件第2条覆盖此项，
// 已判定不构成需 STOP 的选型不清情况）：本仓库当前不依赖 `file-type`
// 之类的第三方魔数识别包（`package.json`/`pnpm-lock.yaml` 均未登记），
// 新增该依赖需走《行为纪律》披露流程且会引入较大的包体积（`file-type`
// 新版本是纯 ESM + 依赖链较长）。《任务卡》白名单只有 4 种 MIME
// （image/jpeg、image/png、image/webp、video/mp4），四者的文件头签名都是
// 公开、稳定、无需第三方库即可手写判断的定长字节序列，故采用轻量方案：
// 手写读取文件头字节数组比对已知魔数常量。若未来白名单扩展到签名不固定
// 长度前缀的复杂容器格式，再评估引入专用库。
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// WebP：RIFF????WEBP —— 前4字节 "RIFF"，第9-12字节 "WEBP"（中间4字节是
// 文件大小，随文件内容变化，不参与比对）。
const WEBP_RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP_TAG = [0x57, 0x45, 0x42, 0x50];
// MP4/ISO-BMFF：字节 4-8（0-indexed）通常是 "ftyp"（box type），前4字节是
// box size（随文件变化，不参与比对）。真实 mp4 文件（含 iPhone/安卓录屏、
// ffmpeg 输出）该 4 字节 box type 恒为 "ftyp"，是业界公认的 mp4 签名判断法。
const MP4_FTYP_TAG = [0x66, 0x74, 0x79, 0x70];

export const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
] as const;
export type AllowedMimeType = (typeof ALLOWED_MIME_TYPES)[number];

function bytesMatch(buf: Buffer, offset: number, magic: number[]): boolean {
  if (buf.length < offset + magic.length) return false;
  for (let i = 0; i < magic.length; i++) {
    if (buf[offset + i] !== magic[i]) return false;
  }
  return true;
}

/**
 * 校验文件真实内容（文件头字节）是否与声明的 `declaredMimeType` 一致。
 * 只认白名单内的 4 种类型，不做通用文件类型嗅探——伪装扩展名/伪装
 * `Content-Type` 但真实字节不匹配声明类型 → 返回 `false`。
 */
export function matchesDeclaredMimeType(
  buffer: Buffer,
  declaredMimeType: string,
): boolean {
  switch (declaredMimeType) {
    case "image/jpeg":
      return bytesMatch(buffer, 0, JPEG_MAGIC);
    case "image/png":
      return bytesMatch(buffer, 0, PNG_MAGIC);
    case "image/webp":
      return (
        bytesMatch(buffer, 0, WEBP_RIFF) && bytesMatch(buffer, 8, WEBP_TAG)
      );
    case "video/mp4":
      return bytesMatch(buffer, 4, MP4_FTYP_TAG);
    default:
      return false;
  }
}

export function isAllowedMimeType(mimeType: string): mimeType is AllowedMimeType {
  return (ALLOWED_MIME_TYPES as readonly string[]).includes(mimeType);
}
