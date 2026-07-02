// 桌面端页面骨架布局 — 《任务卡》T09 交付物（`packages/ui-desktop/src/components/Layout.tsx`）。
//
// 只负责"顶栏 + 内容区"的骨架结构，不感知路由/会话——`nav` 由调用方传入已经
// 组装好的 `<Nav />` 实例（或未来替换的其他导航实现），保持本组件单一职责
// （开发原则第1条）。
export interface LayoutProps {
  nav: React.ReactNode;
  children: React.ReactNode;
}

export function Layout({ nav, children }: LayoutProps): React.ReactElement {
  return (
    <div style={{ minHeight: "100vh", background: "var(--color-background, #F8FAFC)" }}>
      {nav}
      <main
        style={{
          maxWidth: 1280,
          margin: "0 auto",
          padding: "32px 32px 64px",
        }}
      >
        {children}
      </main>
    </div>
  );
}
