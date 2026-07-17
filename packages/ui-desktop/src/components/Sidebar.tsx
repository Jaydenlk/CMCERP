"use client";

// 桌面端左侧导航栏 — 波G 视觉收口新增（拆分自 `Nav.tsx`）。
//
// 背景：此前 `Nav.tsx` 把"品牌区/用户区"与"导航项"糅合在同一条顶部横条里，
// 11 个导航项挤在一行，与旗舰页原型（`工作台首页.dc.html`/`任务详情.dc.html`）
// 的"顶部窄条（品牌+用户）+ 左侧竖排导航栏"两栏式骨架不符，信息密度也和
// admin-console 折中密度定位（《架构》§4.1）不匹配。拆分为 `Nav`（顶栏身份区）
// + `Sidebar`（左侧导航）两个组件，单一职责（开发原则第1条），与原型骨架对齐。
export interface SidebarItem {
  label: string;
  href: string;
  active?: boolean;
  /** 导航图标（18x18 描边 SVG），可选——缺省不占位，保持纯文字导航仍可用。 */
  icon?: React.ReactNode;
  /** 分组标签：与上一项 group 不同时，本项前渲染一条分隔线+组名（旗舰页原型
      "管理 / 配置" 分组），同组内相邻项不重复渲染分隔线。 */
  group?: string;
}

export interface SidebarProps {
  items: SidebarItem[];
}

export function Sidebar({ items }: SidebarProps): React.ReactElement {
  return (
    <nav
      style={{
        width: 224,
        flex: "none",
        background: "var(--color-card, #FFFDF8)",
        borderRight: "1px solid var(--color-border, #E5DACB)",
        padding: "14px 12px",
        overflow: "auto",
        display: "flex",
        flexDirection: "column",
        gap: 3,
      }}
    >
      {items.map((item, idx) => {
        const prevGroup = idx > 0 ? items[idx - 1]?.group : undefined;
        const showDivider = !!item.group && item.group !== prevGroup;
        return (
          <div key={item.href}>
            {showDivider ? (
              <>
                <div
                  aria-hidden="true"
                  style={{ height: 1, background: "var(--color-border, #E5DACB)", margin: "9px 6px" }}
                />
                <div
                  style={{
                    fontFamily: "var(--font-mono, monospace)",
                    fontSize: 10,
                    fontWeight: 700,
                    letterSpacing: "0.12em",
                    color: "var(--color-muted-foreground, #6B6053)",
                    opacity: 0.75,
                    padding: "2px 11px 4px",
                  }}
                >
                  {item.group}
                </div>
              </>
            ) : null}
            <a
              href={item.href}
              aria-current={item.active ? "page" : undefined}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 11,
                padding: "9px 11px",
                borderRadius: "var(--radius-md, 10px)",
                color: item.active ? "var(--color-primary, #D8452B)" : "var(--color-muted-foreground, #6B6053)",
                background: item.active ? "var(--color-primary-surface, #FBE9E4)" : "transparent",
                fontSize: 13,
                fontWeight: item.active ? 700 : 600,
                textDecoration: "none",
              }}
            >
              {item.icon ? (
                <span aria-hidden="true" style={{ display: "flex", flex: "none" }}>
                  {item.icon}
                </span>
              ) : null}
              {item.label}
            </a>
          </div>
        );
      })}
    </nav>
  );
}
