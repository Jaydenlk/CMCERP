// 登录后受保护路由的顶层导航骨架 — 《任务卡》T09 交付物（对应任务卡"顶层导航骨架"）。
// 未登录访问已由 `src/proxy.ts` 拦截重定向，本 layout 只在已确认存在会话的
// 前提下渲染（Server Component 读取会话，避免多一次客户端往返）。
//
// 【B-AUTH 接线】改读真实会话（`real-session.ts#readRealCurrentUser`，内部
// 转发真实 `GET /auth/me`），不再读 `mock-session.ts` 的 `mh_token` Cookie——
// `proxy.ts` 双轨门禁下持有 `mh_real_jwt`（无 `mh_token`）的真实用户此前会
// 通过中间件但落到这里读不到 mock session，显示"未登录成员"假占位；改真后
// 两条 cookie 路径都能正确显示身份。`mock-session.ts` 本身不删除（仍有其余
// 未接线路由依赖，见 docs/23 §3），仅本文件切换消费源。
import { ChatLauncher, Layout } from "@mediahub/ui-desktop";
import { DashboardNav } from "../../components/DashboardNav";
import { DashboardTopbar } from "../../components/DashboardTopbar";
import { readRealCurrentUser, realRoleLabelOf } from "../../lib/real-session";

// T33 增量：系统级 ChatBot 悬浮入口（PRD §4.8"总入口"）挂载在受保护路由的顶层
// layout，任意 dashboard 页面均可唤起，不依赖具体页面内容（`ChatLauncher` 自带
// 定位与层级，不影响 `Layout` 既有的顶栏+内容区骨架）。
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.ReactElement> {
  const user = await readRealCurrentUser();
  const memberName = user?.member.name ?? "未登录成员";
  const roleLabel = user ? realRoleLabelOf(user.member.baseRole) : "";

  return (
    <Layout
      nav={<DashboardTopbar memberName={memberName} roleLabel={roleLabel} />}
      sidebar={<DashboardNav />}
    >
      {children}
      <ChatLauncher />
    </Layout>
  );
}
