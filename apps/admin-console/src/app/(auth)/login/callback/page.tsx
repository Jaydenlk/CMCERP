"use client";

// 飞书 OAuth 回调落地页 — 对应《接口》§2.1 `GET /auth/feishu/callback` 的前端消费方。
//
// 真实后端该端点直接返回 JSON（非重定向），故由本客户端页面发起 fetch 消费
// 结果，再决定后续跳转（token 写入 Cookie 的动作在
// `src/app/api/auth/feishu/callback/route.ts` 内完成，本页面只读取 JSON 结果）。
import { useEffect, useState } from "react";
import styles from "./callback.module.css";

type CallbackState =
  | { kind: "loading" }
  | { kind: "needs_registration" }
  | { kind: "error"; message: string };

export default function FeishuCallbackPage(): React.ReactElement {
  const [state, setState] = useState<CallbackState>({ kind: "loading" });

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get("code");
    const oauthState = params.get("state");
    const redirect = params.get("redirect") ?? "/home";

    async function run(): Promise<void> {
      try {
        const res = await fetch(
          `/api/auth/feishu/callback?code=${encodeURIComponent(code ?? "")}&state=${encodeURIComponent(oauthState ?? "")}`,
        );
        const data = (await res.json()) as {
          token?: string;
          needsRegistration?: true;
          error?: { message: string };
        };
        if (!res.ok) {
          setState({ kind: "error", message: data.error?.message ?? "登录链接失效了，重新点一下登录" });
          return;
        }
        if (data.needsRegistration) {
          setState({ kind: "needs_registration" });
          return;
        }
        window.location.href = redirect;
      } catch {
        setState({ kind: "error", message: "系统开小差了，请稍后再试，还不行就找系统管理员" });
      }
    }

    void run();
  }, []);

  return (
    <main className={styles.page}>
      <section className={styles.card}>
        {state.kind === "loading" ? (
          <>
            <h1 className={styles.title}>登录中…</h1>
            <p className={styles.desc}>正在验证飞书身份，马上就好</p>
          </>
        ) : null}
        {state.kind === "needs_registration" ? (
          <>
            <h1 className={styles.title}>这个飞书账号还没绑定成员身份</h1>
            <p className={styles.desc}>先用邀请码注册一个账号，或联系部长处理绑定</p>
            <a className={styles.link} href="/login">
              返回登录页，改用邀请码注册
            </a>
          </>
        ) : null}
        {state.kind === "error" ? (
          <>
            <h1 className={styles.title}>登录没成功</h1>
            <p className={styles.errorText} role="alert">
              {state.message}
            </p>
            <a className={styles.link} href="/login">
              返回登录页重试
            </a>
          </>
        ) : null}
      </section>
    </main>
  );
}
