// 供 `files.spec.ts` 使用的最小合法/伪装文件字节样本——不依赖真实图片/视频
// 素材文件，纯手写字节数组构造，覆盖 `file-signature.util.ts` 四种白名单
// MIME 的真实文件头签名 + 一种"伪装文件"（`.jpg` 扩展名，字节实为可执行文件
// 头 `MZ`，模拟《任务卡》C-4 判据"伪装魔数拒"场景）。
export function validPngBuffer(): Buffer {
  // PNG 签名 8 字节 + 任意填充（校验只读文件头，不需要合法的 IHDR/IDAT/IEND）。
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("fake-png-body-for-test-fixture-only"),
  ]);
}

export function validJpegBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff]),
    Buffer.from("fake-jpeg-body-for-test-fixture-only"),
  ]);
}

export function validWebpBuffer(): Buffer {
  const riff = Buffer.from([0x52, 0x49, 0x46, 0x46]); // "RIFF"
  const size = Buffer.from([0x00, 0x00, 0x00, 0x00]); // 占位大小，签名校验不读取
  const webpTag = Buffer.from([0x57, 0x45, 0x42, 0x50]); // "WEBP"
  return Buffer.concat([riff, size, webpTag, Buffer.from("fake-webp-body")]);
}

export function validMp4Buffer(): Buffer {
  const boxSize = Buffer.from([0x00, 0x00, 0x00, 0x18]); // 占位 box size
  const ftyp = Buffer.from([0x66, 0x74, 0x79, 0x70]); // "ftyp"
  return Buffer.concat([boxSize, ftyp, Buffer.from("isommp42fake-mp4-body")]);
}

/**
 * 伪装文件——`.jpg`/`image/jpeg` 扩展名与声明 MIME，但真实字节是 Windows PE
 * 可执行文件头（`MZ` + DOS stub），《任务卡》C-4 判据"伪装魔数拒"场景。
 */
export function disguisedExeAsJpegBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]), // "MZ" DOS header
    Buffer.from("this-is-actually-an-executable-not-a-real-jpeg"),
  ]);
}
