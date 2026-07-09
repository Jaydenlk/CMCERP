// `submit_timetable_ocr` 的 `TimetableOcrParser` 最小可用实现 — 供
// `bot.module.ts` 真实 DI 装配占位（《任务卡》T30 goal 明示"GLM 配额：mock，
// 不真调 GLM"，真实 OCR/GLM 识别服务留待后续任务接入，本文件不做该范围）。
//
// 行为：永远返回 `ambiguousNotes: ["OCR 识别服务尚未接入，请手动录入课表"]`，
// 使 `SubmitTimetableOcrAction.execute()` 按§4.7决策测试场景红线的强制拦截
// 路径拒绝静默提交（同一份代码路径本文件的测试专用假实现——`*.spec.ts`
// 内会另行 new 一个可控 fake 实现覆盖具体测试场景，不依赖本文件的固定
// 拒绝行为）。
import type {
  TimetableOcrParser,
  TimetableOcrParseResult,
} from "./submit-timetable-ocr.action";

export const NOOP_TIMETABLE_OCR_PARSER: TimetableOcrParser = {
  async parse(rawImageAttachment: string): Promise<TimetableOcrParseResult> {
    void rawImageAttachment; // 占位实现刻意不解析附件内容，见文件头注释。
    return {
      ocrRawResult: null,
      structuredSlotsPreview: [],
      ambiguousNotes: ["OCR 识别服务尚未接入，请手动录入课表"],
    };
  },
};
