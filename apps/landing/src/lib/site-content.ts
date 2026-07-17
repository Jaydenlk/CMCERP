// Landing 静态站点文案 —— 波G 视觉收口：文案语气对齐设计基准
// 《landing 招新.dc.html》（旗舰原型，逐字/逐句取自该文件，非自创风格）。
//
// 任务卡 T40 既有决定（本卡保留，非本卡改动）：往期活动/成员风采/加入理由
// 这类"运营文案"没有对应的 `KnowledgeItem.itemType` 枚举值（《数据模型》
// §9.1 只定义了 `sop`/`tutorial`/`portfolio`/`daily_digest` 四种），走**静态**
// 内容而非知识库驱动，超出前端视觉卡范围，非遗漏。
export interface EventItem {
  id: string;
  title: string;
  date: string;
  location: string;
  summary: string;
}

export interface Department {
  id: string;
  kind: "photo" | "video";
  name: string;
  code: string;
  tagline: string;
  description: string;
  tags: string[];
}

export interface MemberHighlight {
  id: string;
  name: string;
  role: string;
  quote: string;
}

/** 设计稿 `#why`「Your First Year」时间线的单个步骤。 */
export interface WhyStep {
  id: string;
  title: string;
  description: string;
}

export const CENTER_INTRO = {
  name: "浙江理工大学全媒体中心 · 摄影 × 摄像",
  tagline: "把青春，拍成作品。",
  description:
    "面向 26 届招新——不限专业、零基础也能上手。给你真机、大场面，和一群拍照拍片的同伙。",
};

export const DEPARTMENTS_INTRO = {
  eyebrow: "先认识一下 · 我们是谁",
  title: "两个部门，一件事：把校园拍好。",
  description:
    "全媒体中心分摄影、摄像两个部门——一边定格瞬间，一边讲成故事。合起来，就是浙理的一整套影像。",
};

export const DEPARTMENTS: Department[] = [
  {
    id: "photo",
    kind: "photo",
    name: "摄影部",
    code: "PHOTOGRAPHY",
    tagline: "定格每一个高光时刻",
    description:
      "活动跟拍、人像写真、新闻纪实、公众号图集——哪里有故事，哪里就有我们的快门。",
    tags: ["活动跟拍", "人像", "纪实", "修图"],
  },
  {
    id: "video",
    kind: "video",
    name: "摄像部",
    code: "VIDEOGRAPHY",
    tagline: "把故事，拍成一部片子",
    description:
      "宣传片、活动记录、创意短视频、Vlog——从脚本、拍摄到剪辑调色，全流程一手包办。",
    tags: ["宣传片", "创意短片", "Vlog", "剪辑调色"],
  },
];

export const WORKS_INTRO = {
  eyebrow: "作品墙 · 近期精选",
  title: "我们拍过的浙理",
};

export const TRANSITION_LINE = {
  lead: "认识我们最快的方式，",
  emphasis: "是看我们拍过什么。",
};

export const EVENTS_INTRO = {
  eyebrow: "往期活动 · 我们在场",
  title: "一张照片是一个瞬间，一场活动我们全程都在。",
};

// 设计稿 `#events` 卡片只展示「图 + 标题 + 一句话概述」，不展示日期/地点
// 徽标（`EventsSection` 对 `tone="past"` 也据此不渲染 date/location）；
// 这里仍据实保留 date/location 字段取值（非展示所需也不编造占位文案）。
export const PAST_EVENTS: EventItem[] = [
  {
    id: "event-past-1",
    title: "校运会全程跟拍",
    date: "2025-04-20",
    location: "田径场",
    summary: "多机位记录赛场高光，产出图集 200+，公众号阅读 10w+。",
  },
  {
    id: "event-past-2",
    title: "迎新晚会 4K 直播",
    date: "2025-09-12",
    location: "大礼堂",
    summary: "导播、摄像、剪辑一条龙，一晚把气氛拉满。",
  },
  {
    id: "event-past-3",
    title: "毕业季 · 光影浙理",
    date: "2025-06-15",
    location: "校园各处",
    summary: "人像 + 短片，把最后一个夏天留成作品。",
  },
];

export const UPCOMING_EVENTS_INTRO = {
  eyebrow: "近期活动预告",
  title: "接下来，我们还会在场。",
};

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

export const MANIFESTO = {
  eyebrow: "拍了这么多，我们想说的是",
  titleLead: "我们不只是记录者，",
  titleRest: "是校园记忆的",
  titleEmphasis: "作者",
  titleEnd: "。",
  body: "别人在台下鼓掌，我们在找角度；灯光暗下来、人群散场，画面却留了下来。四年很快，可被定格的那些瞬间不会走——这就是我们一直做这件事的理由。",
  points: [
    { id: "in-scene", title: "在场", description: "别人在看，我们在拍。" },
    { id: "stays", title: "留下", description: "瞬间会散，作品会留。" },
    { id: "become", title: "成为", description: "从旁观者，到按下快门的人。" },
  ],
  closingLead: "所以——如果你也想成为",
  closingEmphasis: "按下快门的那个人",
  closingScript: "往下看，这是你的第一年。",
};

export const WHY_INTRO = {
  eyebrow: "加入之后 · Your First Year",
  title: "你的第一年，大概是这样。",
  description: "不需要基础，也不用自带设备。你要做的只是走进来——剩下的，我们一步步带你走。",
  outroLead: "四步走完，你就是我们的一员。",
  outroSub: "而这一切，从一次报名开始 ↓",
};

/** 设计稿 `#why` 时间线内容，对外仍以 `JOIN_REASONS` 命名导出（历史命名，
 * `JoinReasons.tsx`/`join/page.tsx` 均引用此符号，改名需同步两处引用，
 * 保留旧名以最简代码收口视觉、不做无谓的重命名重构）。 */
export const JOIN_REASONS: WhyStep[] = [
  {
    id: "reason-1",
    title: "第一次摸到真机",
    description:
      "领到相机的那天，有人手把手带你：光圈快门、构图、借还流程，一次讲明白。设备管够，不用怕拍坏。",
  },
  {
    id: "reason-2",
    title: "第一次站上大场面",
    description: "校运会、迎新晚会、毕业季……大型活动的一线机位，很快就会有你一个。紧张一次，就上手了。",
  },
  {
    id: "reason-3",
    title: "第一次作品被看见",
    description: "你拍的进图集、上公众号、署你的名字；每份产出都算进贡献，成长看得见、也带得走。",
  },
  {
    id: "reason-4",
    title: "找到一群同路人",
    description: "一起追光、一起熬夜剪片、一起玩梗——影像之外，你还会带走一整个夏天的朋友。",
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

export const JOIN_SECTION = {
  eyebrow: "Join Us · 26 届招新",
  title: "来一起，拍点东西？",
  description: "两种方式任选其一。零基础也欢迎——我们缺的从来不是设备，是想按下快门的你。",
};
