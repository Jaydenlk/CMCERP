"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BigButton, Card, colors, spacing, typography } from "@mediahub/ui-mobile";
import { clearSession, readSession } from "../lib/session";
import type { MockSession } from "../lib/session";

/**
 * 角色对应首页占位（骨架阶段）。登录成功后的跳转目标；未登录访问直接重定向回 /login，
 * 呼应《架构》§4.1 与 T09 同构的"受保护路由"处理方式（此处为 mobile-portal 独立实现，
 * 不与 admin-console 共享代码）。业务模块页面随对应任务（T15 等）增量生成。
 */
export default function HomePage(): React.ReactElement {
  const router = useRouter();
  const [session, setSession] = useState<MockSession | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    const current = readSession();
    if (!current) {
      router.replace("/login");
      return;
    }
    setSession(current);
    setChecked(true);
  }, [router]);

  if (!checked || !session) {
    return (
      <main style={{ padding: spacing.xl, fontFamily: typography.fontFamily }}>
        <p style={{ color: colors.muted }}>加载中…</p>
      </main>
    );
  }

  return (
    <main
      style={{
        padding: spacing.xl,
        display: "flex",
        flexDirection: "column",
        gap: spacing.lg,
        fontFamily: typography.fontFamily,
        maxWidth: 480,
        marginLeft: "auto",
        marginRight: "auto",
      }}
    >
      <Card>
        <h1 style={{ margin: 0, fontSize: typography.size.xl, color: colors.foreground }}>
          欢迎回来，{session.member.name}
        </h1>
        <p style={{ color: colors.muted, marginBottom: 0 }}>
          排班等业务模块随对应任务增量生成。
        </p>
      </Card>
      <BigButton onClick={() => router.push("/tasks")}>查看我的任务</BigButton>
      <BigButton variant="secondary" onClick={() => router.push("/equipment")}>
        设备借还
      </BigButton>
      {/* D1-TIMETABLE：docs\12 §7.2"mobile-portal 增加'我的课表'页面"入口。 */}
      <BigButton variant="secondary" onClick={() => router.push("/timetable")}>
        我的课表
      </BigButton>
      {/* T33：系统级 ChatBot"总入口"（PRD §4.8），首页固定入口，干事高频场景可随时唤起。 */}
      <BigButton variant="secondary" onClick={() => router.push("/assistant")}>
        MediaHub 助手
      </BigButton>
      <BigButton
        variant="secondary"
        onClick={() => {
          clearSession();
          router.replace("/login");
        }}
      >
        退出登录
      </BigButton>
    </main>
  );
}
