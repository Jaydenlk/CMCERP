"use client";

// 桌面端顶部身份条 — 《任务卡》T09 交付物，波G 视觉收口改造（拆分见 `Sidebar.tsx` 头注释）。
//
// 此前版本把品牌区 + 全部导航项 + 用户区揉进同一条横向 header；旗舰页原型
// （`工作台首页.dc.html`/`任务详情.dc.html`）的骨架是"顶部窄条只放品牌 +
// 用户身份，导航项移到左侧竖排 `Sidebar`"，本组件收窄为纯粹的顶栏身份区
// （品牌 + 当前登录人 + 退出），导航职责整体移交 `Sidebar.tsx`（单一职责，
// 开发原则第1条）。
export interface NavProps {
  /** 品牌区文案，默认 "MediaHub" */
  brand?: string;
  /** 当前登录成员姓名，未登录态传 undefined 不渲染用户区 */
  memberName?: string;
  /** 当前登录成员角色展示文案（如 "部长"/"干事"），由调用方按《接口》§1.5 角色代码表映射后传入 */
  roleLabel?: string;
  /** 退出登录回调；ui-desktop 不感知具体的会话/Cookie 实现，由消费方（apps/admin-console）注入 */
  onLogout?: () => void;
}

/** 品牌标记（镜头圆环 + 播放三角 = 摄影＋摄像，占位标记，见交接文档 §6，待替换正式标识）。 */
function BrandMark(): React.ReactElement {
  return (
    <svg width="34" height="34" viewBox="0 0 46 46" fill="none" aria-hidden="true">
      <rect width="46" height="46" rx="12" fill="var(--color-primary, #D8452B)" />
      <circle cx="23" cy="23" r="12" stroke="var(--color-on-primary, #FFF7F0)" strokeWidth="2.6" />
      <path d="M19.5 17.5 L30 23 L19.5 28.5 Z" fill="var(--color-on-primary, #FFF7F0)" />
    </svg>
  );
}

export function Nav({ brand = "MediaHub", memberName, roleLabel, onLogout }: NavProps): React.ReactElement {
  const initial = memberName ? memberName.slice(0, 1) : "";

  return (
    <header
      style={{
        display: "flex",
        alignItems: "center",
        gap: 14,
        height: 60,
        flex: "none",
        padding: "0 20px",
        background: "var(--color-card, #FFFDF8)",
        borderBottom: "1px solid var(--color-border, #E5DACB)",
        zIndex: 10,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <BrandMark />
        {/* 交接文档 §1：英文字标专用 Caveat 手写体（宿主 app 经 `next/font/google`
            构建期自托管注入 `--font-caveat` → `--font-logotype`，见
            `apps/admin-console/src/app/layout.tsx`/`globals.css` 头注释），
            仅本处使用，不用于正文/数字。 */}
        <span
          style={{
            fontFamily: "var(--font-logotype, cursive)",
            fontWeight: 700,
            fontSize: 27,
            lineHeight: 1,
            color: "var(--color-primary, #D8452B)",
          }}
        >
          {brand}
        </span>
      </div>
      <div style={{ flex: 1 }} />
      {memberName ? (
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <div
            aria-hidden="true"
            style={{
              width: 34,
              height: 34,
              borderRadius: "50%",
              background: "var(--color-primary, #D8452B)",
              color: "var(--color-on-primary, #FFFFFF)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 14,
              fontWeight: 700,
              flex: "none",
            }}
          >
            {initial}
          </div>
          <div style={{ lineHeight: 1.25 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--color-foreground, #201C16)" }}>
              {memberName}
            </div>
            <div style={{ fontSize: 11, color: "var(--color-muted-foreground, #8A7C68)" }}>{roleLabel}</div>
          </div>
          {onLogout ? (
            <button
              type="button"
              onClick={onLogout}
              style={{
                fontSize: 12,
                fontWeight: 600,
                color: "var(--color-muted-foreground, #6B6053)",
                background: "transparent",
                border: "1px solid var(--color-border, #E5DACB)",
                borderRadius: "var(--radius-sm, 8px)",
                cursor: "pointer",
                padding: "6px 10px",
                marginLeft: 4,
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
