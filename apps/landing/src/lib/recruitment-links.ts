// 招新入口跳转目标 —— 《架构》§4.4 已拍板边界：报名表单本体使用飞书原生表单，
// `apps/landing` 不得重新实现报名表单字段逻辑，本文件只提供**外链跳转目标**，
// 不含任何表单字段/输入组件。
//
// `FEISHU_RECRUITMENT_FORM_URL`：飞书原生表单的公开填写链接，真实链接由部长/
// 管理员在飞书后台创建表单后获得，属实时联调期待用户提供的外部凭证类配置
// （同 EXT2 飞书四凭证性质），非本卡可自行编造；`.env.example` 已登记该变量名
// 但先给出可点击的占位跳转目标，避免链接为空导致按钮不可用（可点击性优先于
// 真实链接就绪，Phase-2 验收断言"点击后发生跳转"而非断言目标域名）。
//
// `INVITE_CODE_REGISTER_URL`：网站邀请码注册入口——真实的邀请码注册表单
// （姓名/学号/手机号/邮箱/密码/组别等字段）已经是 T09 admin-console 登录页
// `apps/admin-console/src/app/(auth)/login/page.tsx` 的"邀请码注册" tab 交付物，
// landing 不得重新实现同一套字段（同样违反《架构》§4.4"仅入口跳转"精神，且
// 违反 01·行为纪律 §3 第2条"最简代码原则"——同一套表单字段没有理由在两个
// app 里各写一遍）。landing 侧只做跳转，目标域名取自《架构》§7 已登记的
// `ADMIN_CONSOLE_DOMAIN`。
//
// 披露（TASKLOG 同步记录）：T40 worktree 无权改动 admin-console（超出本卡
// 交付范围），跳转链接不带 `?tab=invite` 深链参数——核实过
// `apps/admin-console/src/app/(auth)/login/page.tsx` 当前 `useState<TabKey>("feishu")`
// 并未读取任何 URL query 参数，即使带上该参数也会被忽略、落地仍是飞书 tab
// （不是邀请码 tab），带一个不生效的参数只会造成"看起来能跳转到对应 tab
// 实际没用"的假象，比诚实地跳转到登录页首屏更误导。已登记为跨任务待办：
// admin-console 登录页補讀 `?tab=invite` 才能让本链接真正落地到邀请码 tab。
const FALLBACK_FEISHU_FORM_URL = "https://www.feishu.cn/community/article/reception";
const FALLBACK_ADMIN_CONSOLE_ORIGIN = "https://console.example.com";

export const FEISHU_RECRUITMENT_FORM_URL: string =
  process.env.NEXT_PUBLIC_FEISHU_RECRUITMENT_FORM_URL?.trim() || FALLBACK_FEISHU_FORM_URL;

function inviteCodeRegisterUrl(): string {
  const origin = process.env.NEXT_PUBLIC_ADMIN_CONSOLE_ORIGIN?.trim() || FALLBACK_ADMIN_CONSOLE_ORIGIN;
  return `${origin.replace(/\/$/, "")}/login`;
}

export const INVITE_CODE_REGISTER_URL: string = inviteCodeRegisterUrl();
