// 桌面端页面骨架布局 — 《任务卡》T09 交付物，波G 视觉收口改造。
//
// 旗舰页原型（`工作台首页.dc.html`/`任务详情.dc.html`）骨架：顶部窄条
// （`nav`）+ 下方"左侧竖排导航（`sidebar`，可选）+ 右侧滚动内容区"。
// `sidebar` 留空时退化为"顶栏+单栏内容"骨架（如会话读取失败的极简兜底页），
// 仍是"顶栏 + 内容区"的骨架结构，不感知路由/会话——`nav`/`sidebar` 由调用方
// 传入已经组装好的实例，保持本组件单一职责（开发原则第1条）。
export interface LayoutProps {
  nav: React.ReactNode;
  /** 左侧导航栏（通常是 `<Sidebar items={...} />`），不传则不渲染侧栏。 */
  sidebar?: React.ReactNode;
  children: React.ReactNode;
}

export function Layout({ nav, sidebar, children }: LayoutProps): React.ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100vh",
        background: "var(--color-background, #F4EEE4)",
      }}
    >
      {nav}
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        {sidebar}
        <main style={{ flex: 1, overflow: "auto", padding: "26px 30px 64px" }}>
          <div style={{ maxWidth: 1180, margin: "0 auto" }}>{children}</div>
        </main>
      </div>
    </div>
  );
}
