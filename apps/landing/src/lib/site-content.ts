// Landing 静态站点文案 —— 任务卡 T40 step2 "往期活动/成员风采/活动预告：静态或
// 知识库驱动"二选一，本卡选择**静态**（KISS 原则 + 单一职责：knowledge 模块的
// 真实用途是 SOP/教程/作品/日报的结构化归档与审核流转，往期活动/成员风采/
// 活动预告这类"运营文案"没有对应的 `KnowledgeItem.itemType` 枚举值（《数据模型》
// §9.1 只定义了 `sop`/`tutorial`/`portfolio`/`daily_digest` 四种，没有"活动"/
// "成员风采"类型），强行塞进 knowledge 模块需要新增枚举值与迁移，超出 T40 前端卡
// 范围；作品墙有明确契约（`itemType='portfolio'`）则按卡走真实 mock BFF 调用）。
// 此为已披露的设计决定，非遗漏。
export interface EventItem {
  id: string;
  title: string;
  date: string;
  location: string;
  summary: string;
}

export interface MemberHighlight {
  id: string;
  name: string;
  role: string;
  quote: string;
}

export interface JoinReason {
  id: string;
  title: string;
  description: string;
}

export const CENTER_INTRO = {
  name: "中心传媒中心（CMC）",
  tagline: "用镜头记录校园，用剪辑讲好故事",
  description:
    "中心传媒中心由摄影部与视频部组成，承担校内活动记录、宣传物料制作与校园文化传播工作，是一支由学生自主运营的创作团队。",
};

export const DEPARTMENTS = [
  {
    id: "photo",
    name: "摄影部",
    responsibilities: ["活动现场跟拍", "人像与场景摄影", "图片精修与归档"],
  },
  {
    id: "video",
    name: "视频部",
    responsibilities: ["宣传片/纪录片拍摄剪辑", "活动短视频制作", "航拍与运镜"],
  },
];

export const PAST_EVENTS: EventItem[] = [
  {
    id: "event-past-1",
    title: "2025 迎新晚会全程记录",
    date: "2025-09-12",
    location: "大礼堂",
    summary: "摄影部+视频部联合作业，覆盖开场到闭幕全流程影像记录。",
  },
  {
    id: "event-past-2",
    title: "校园文化节舞台纪实",
    date: "2025-05-18",
    location: "中心广场",
    summary: "多机位联动拍摄文化节各类舞台节目，产出精剪合集。",
  },
  {
    id: "event-past-3",
    title: "运动会开幕式航拍",
    date: "2025-04-20",
    location: "田径场",
    summary: "首次启用无人机航拍呈现方阵入场全貌，获校方好评。",
  },
];

export const UPCOMING_EVENTS: EventItem[] = [
  {
    id: "event-upcoming-1",
    title: "招新宣讲会",
    date: "2026-09-05",
    location: "线上直播 + 中心楼 201",
    summary: "介绍中心两部门日常工作与作品案例，现场答疑加入流程。",
  },
  {
    id: "event-upcoming-2",
    title: "新学期第一次外拍活动",
    date: "2026-09-20",
    location: "校园东区",
    summary: "面向新老成员的实战训练外拍活动，老成员带新成员实操。",
  },
];

export const MEMBER_HIGHLIGHTS: MemberHighlight[] = [
  {
    id: "member-1",
    name: "林同学",
    role: "视频部部长",
    quote: "在这里从零基础学会剪辑，现在能独立带队完成一整支宣传片。",
  },
  {
    id: "member-2",
    name: "陈同学",
    role: "摄影部成员",
    quote: "加入两年，作品集从空白到能直接用于个人简历，收获很实在。",
  },
  {
    id: "member-3",
    name: "赵同学",
    role: "视频部成员",
    quote: "团队氛围很好，遇到技术问题随时有人带，进步很快。",
  },
];

export const JOIN_REASONS: JoinReason[] = [
  {
    id: "reason-1",
    title: "从零到能独立产出",
    description: "系统化的老带新培养，摄影/剪辑技能从基础到进阶都有人指导。",
  },
  {
    id: "reason-2",
    title: "真实项目积累作品集",
    description: "参与的每个活动都产出可放进个人作品集/简历的真实成片。",
  },
  {
    id: "reason-3",
    title: "跨部门协作与团队归属感",
    description: "摄影部与视频部紧密协作，认识更多志同道合的伙伴。",
  },
];
