// 登录后受保护路由的顶层导航骨架 — 《任务卡》T09 交付物（对应任务卡"顶层导航骨架"）。
// 未登录访问已由 `src/middleware.ts` 拦截重定向，本 layout 只在已确认存在会话的
// 前提下渲染（Server Component 读取 mock 会话，避免多一次客户端往返）。
import { Layout } from "@mediahub/ui-desktop";
import { DashboardNav } from "../../components/DashboardNav";
import { readMockSession, roleLabelOf } from "../../lib/mock-session";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.ReactElement> {
  const session = await readMockSession();
  const memberName = session?.name ?? "未登录成员";
  const roleLabel = session ? roleLabelOf(session.baseRole) : "";

  return (
    <Layout nav={<DashboardNav memberName={memberName} roleLabel={roleLabel} />}>{children}</Layout>
  );
}
