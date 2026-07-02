"use client";

// 桌面端顶层导航条 — 《任务卡》T09 交付物（`packages/ui-desktop/src/components/Nav.tsx`）。
// 含 `onClick`（退出登录按钮），标记 "use client"，允许被 Server Component
// 通过"渲染一个已注入回调的 Client Component 包装层"的方式间接使用
// （见 `apps/admin-console` 侧的 `DashboardNav` 包装组件，Server Component
// 不得直接把函数当 prop 传给它——Next.js RSC 边界限制）。
//
// 设计依据：《架构》§4.1 双端信息密度对照表，桌面端服务"部长/主席/管理层，批量与全局"
// 场景，导航条本身保持克制（品牌区 + 当前用户身份 + 退出），不在骨架阶段塞入尚不存在的
// 业务导航项——ui-ux-pro-max 审查意见（Interaction 反模式）："看起来能点但什么都不做的
// 控件"比没有控件更差；`items` 留空数组默认值，具体导航项由 T14/T21/T22/T27/T38/T41 等
// 业务页面任务落地时增量传入，本组件不预先编造。
export interface NavItem {
  label: string;
  href: string;
  active?: boolean;
}

export interface NavProps {
  /** 品牌区文案，默认 "MediaHub" */
  brand?: string;
  /** 顶层导航项（骨架阶段默认空，业务任务增量传入） */
  items?: NavItem[];
  /** 当前登录成员姓名，未登录态传 undefined 不渲染用户区 */
  memberName?: string;
  /** 当前登录成员角色展示文案（如 "部长"/"干事"），由调用方按《接口》§1.5 角色代码表映射后传入 */
  roleLabel?: string;
  /** 退出登录回调；ui-desktop 不感知具体的会话/Cookie 实现，由消费方（apps/admin-console）注入 */
  onLogout?: () => void;
}

export function Nav({
  brand = "MediaHub",
  items = [],
  memberName,
  roleLabel,
  onLogout,
}: NavProps): React.ReactElement {
  return (
    <header
      style={{
        height: 64,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "0 32px",
        background: "var(--color-card, #FFFFFF)",
        borderBottom: "1px solid var(--color-border, #E2E8F0)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 32 }}>
        <span style={{ fontWeight: 700, fontSize: 17, letterSpacing: 0.2 }}>{brand}</span>
        {items.length > 0 ? (
          <nav style={{ display: "flex", gap: 20 }}>
            {items.map((item) => (
              <a
                key={item.href}
                href={item.href}
                aria-current={item.active ? "page" : undefined}
                style={{
                  fontSize: 14,
                  fontWeight: item.active ? 600 : 500,
                  color: item.active
                    ? "var(--color-foreground, #020617)"
                    : "var(--color-muted-foreground, #64748B)",
                  textDecoration: "none",
                }}
              >
                {item.label}
              </a>
            ))}
          </nav>
        ) : null}
      </div>
      {memberName ? (
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ fontSize: 13, color: "var(--color-muted-foreground, #64748B)" }}>
            {memberName}
            {roleLabel ? `（${roleLabel}）` : ""}
          </span>
          {onLogout ? (
            <button
              type="button"
              onClick={onLogout}
              style={{
                fontSize: 13,
                fontWeight: 500,
                color: "var(--color-accent, #0369A1)",
                background: "transparent",
                border: "none",
                cursor: "pointer",
                padding: "6px 8px",
              }}
            >
              退出登录
            </button>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
