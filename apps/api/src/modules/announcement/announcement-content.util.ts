// 公告内容/受众/时间约束校验 — docs/17 §4 ANN-1 领域模型逐字：
// "title≤120，bodyMarkdown≤5000 禁原始 HTML/javascript: URL 直接 400，
// audienceKind PUBLIC/ALL_MEMBERS/DEPARTMENTS/ROLES+audienceValues 约束，
// event 时间约束"。
//
// 归属决定：DEPARTMENTS 对应 `Member.department`（`MemberDepartment`，仅
// `photo`/`video` 两值，trap-8：禁止与 `Project.department` 的三值集合混用）；
// ROLES 对应 `Member.baseRole`（`MemberBaseRole`，`instructor`/`chair`/
// `department_head`/`staff`）——这是 `Member` 实体上仅有的两个"分类维度"，
// 卡文未进一步展开 audienceValues 的具体取值来源，取二者是唯一合理映射，
// 不属于需要 STOP 的产品语义空白。
import { MemberDepartment } from "../org/entities/member.entity";
import { MemberBaseRole } from "../org/entities/member.entity";
import { AnnouncementAudienceKind } from "./entities/announcement-revision.entity";

export const ANNOUNCEMENT_TITLE_MAX_LENGTH = 120;
export const ANNOUNCEMENT_BODY_MAX_LENGTH = 5000;

const MEMBER_DEPARTMENTS: readonly MemberDepartment[] = ["photo", "video"];
const MEMBER_BASE_ROLES: readonly MemberBaseRole[] = [
  "instructor",
  "chair",
  "department_head",
  "staff",
];

/** 原始 HTML 标签（`<tag ...>`/`</tag>`）检测，覆盖 script/img onerror 等常见 XSS 载体。 */
const HTML_TAG_PATTERN = /<\/?[a-zA-Z][^>]*>/;
/** `javascript:` URL scheme（大小写不敏感，允许前后空白）检测。 */
const JAVASCRIPT_URL_PATTERN = /javascript\s*:/i;

export class AnnouncementContentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AnnouncementContentValidationError";
  }
}

function fail(message: string): never {
  throw new AnnouncementContentValidationError(message);
}

/** 校验 `title`：非空、≤120 字符。 */
export function assertTitleValid(title: string): void {
  if (!title || title.trim().length === 0) fail("标题不能为空");
  if (title.length > ANNOUNCEMENT_TITLE_MAX_LENGTH) {
    fail(`标题最多 ${ANNOUNCEMENT_TITLE_MAX_LENGTH} 个字符`);
  }
}

/** 校验 `bodyMarkdown`：非空、≤5000 字符、禁原始 HTML 标签、禁 `javascript:` URL。 */
export function assertBodyMarkdownValid(bodyMarkdown: string): void {
  if (!bodyMarkdown || bodyMarkdown.trim().length === 0) fail("正文不能为空");
  if (bodyMarkdown.length > ANNOUNCEMENT_BODY_MAX_LENGTH) {
    fail(`正文最多 ${ANNOUNCEMENT_BODY_MAX_LENGTH} 个字符`);
  }
  if (HTML_TAG_PATTERN.test(bodyMarkdown)) {
    fail("正文不能包含原始 HTML 标签");
  }
  if (JAVASCRIPT_URL_PATTERN.test(bodyMarkdown)) {
    fail("正文不能包含 javascript: 链接");
  }
}

/** 校验 `audienceKind` + `audienceValues` 约束：PUBLIC/ALL_MEMBERS 须为空数组；DEPARTMENTS/ROLES 须为对应枚举子集且非空。 */
export function assertAudienceValid(
  audienceKind: AnnouncementAudienceKind,
  audienceValues: string[],
): void {
  if (audienceKind === "PUBLIC" || audienceKind === "ALL_MEMBERS") {
    if (audienceValues.length > 0) {
      fail(`${audienceKind} 受众类型不需要指定 audienceValues`);
    }
    return;
  }
  if (audienceValues.length === 0) {
    fail(`${audienceKind} 受众类型必须指定至少一个 audienceValues`);
  }
  if (audienceKind === "DEPARTMENTS") {
    const invalid = audienceValues.filter(
      (v) => !MEMBER_DEPARTMENTS.includes(v as MemberDepartment),
    );
    if (invalid.length > 0) {
      fail(`audienceValues 包含非法部门取值：${invalid.join(", ")}`);
    }
    return;
  }
  if (audienceKind === "ROLES") {
    const invalid = audienceValues.filter((v) => !MEMBER_BASE_ROLES.includes(v as MemberBaseRole));
    if (invalid.length > 0) {
      fail(`audienceValues 包含非法角色取值：${invalid.join(", ")}`);
    }
  }
}

/** 校验 event 时间约束：均可选；若都提供，`eventEndAt >= eventStartAt`。 */
export function assertEventTimeValid(
  eventStartAt: Date | null,
  eventEndAt: Date | null,
): void {
  if (eventStartAt && eventEndAt && eventEndAt.getTime() < eventStartAt.getTime()) {
    fail("活动结束时间不能早于开始时间");
  }
}
