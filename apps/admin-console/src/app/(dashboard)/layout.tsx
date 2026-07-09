// 登录后受保护路由的顶层导航骨架 — 《任务卡》T09 交付物（对应任务卡"顶层导航骨架"）。
// 未登录访问已由 `src/middleware.ts` 拦截重定向，本 layout 只在已确认存在会话的
// 前提下渲染（Server Component 读取 mock 会话，避免多一次客户端往返）。
import { ChatLauncher, Layout } from "@mediahub/ui-desktop";
import { DashboardNav } from "../../components/DashboardNav";
import { readMockSession, roleLabelOf } from "../../lib/mock-session";

// T33 增量：系统级 ChatBot 悬浮入口（PRD §4.8"总入口"）挂载在受保护路由的顶层
// layout，任意 dashboard 页面均可唤起，不依赖具体页面内容（`ChatLauncher` 自带
// 定位与层级，不影响 `Layout` 既有的顶栏+内容区骨架）。
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.ReactElement> {
  const session = await readMockSession();
  const memberName = session?.name ?? "未登录成员";
  const roleLabel = session ? roleLabelOf(session.baseRole) : "";

  return (
    <Layout nav={<DashboardNav memberName={memberName} roleLabel={roleLabel} />}>
      {children}
      <ChatLauncher />
    </Layout>
  );
}
