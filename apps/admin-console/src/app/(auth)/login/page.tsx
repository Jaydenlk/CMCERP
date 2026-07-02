"use client";

// 登录页 — 《任务卡》T09 交付物。
//
// 信息架构依据（frontend-logic-design 诊断结论，详见任务交付报告）：
// 飞书 OAuth 为主入口（默认展示、视觉权重最高），邀请码注册为次入口——
// 用二选一 tab 承载"切换到邀请码注册 tab"这一任务卡指定交互（行 539/541），
// 但两个 tab 恒定保持视觉不对等（`.tabFeishu` 恒为粗体大字号、`.tabInvite`
// 恒为文字链接观感），不做成平权 segmented control，避免用户误判两条路径
// 权重相同（PRD §2.5：飞书 OAuth 是默认方式，邀请码是补充路径）。
//
// 错误反馈依据：全部 inline 贴在触发字段下方（ui-ux-pro-max `error-placement`/
// `inline-validation` 指南），不使用 modal/toast——填表纠错场景用户注意力已在
// 字段上，就近反馈最短路径命中问题（防呆设计"错误拦在发生前"，PRD §7）。
import { useState } from "react";
import styles from "./login.module.css";

type TabKey = "feishu" | "invite";

interface RegisterFormState {
  codeValue: string;
  name: string;
  studentId: string;
  phone: string;
  email: string;
  password: string;
  department: "" | "photo" | "video";
}

const INITIAL_FORM: RegisterFormState = {
  codeValue: "",
  name: "",
  studentId: "",
  phone: "",
  email: "",
  password: "",
  department: "",
};

const REQUIRED_LABELS: Record<keyof Omit<RegisterFormState, "email">, string> = {
  codeValue: "邀请码",
  name: "姓名",
  studentId: "学号",
  phone: "手机号",
  password: "密码",
  department: "组别",
};

function getRedirectTarget(): string {
  if (typeof window === "undefined") {
    return "/home";
  }
  return new URLSearchParams(window.location.search).get("redirect") ?? "/home";
}

export default function LoginPage(): React.ReactElement {
  const [tab, setTab] = useState<TabKey>("feishu");

  // -- 飞书登录 tab 状态 --
  const [feishuLoading, setFeishuLoading] = useState(false);
  const [feishuError, setFeishuError] = useState<string | null>(null);

  // -- 邀请码注册 tab 状态 --
  const [form, setForm] = useState<RegisterFormState>(INITIAL_FORM);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof RegisterFormState, string>>>({});
  const [codeStatus, setCodeStatus] = useState<{ kind: "idle" | "checking" | "valid" | "invalid"; message?: string }>({
    kind: "idle",
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleFeishuLogin(): Promise<void> {
    setFeishuError(null);
    setFeishuLoading(true);
    try {
      const redirect = getRedirectTarget();
      const res = await fetch(`/api/auth/feishu/authorize-url?redirect=${encodeURIComponent(redirect)}`);
      const data = (await res.json()) as { url?: string; error?: { message: string } };
      if (!res.ok || !data.url) {
        setFeishuError(data.error?.message ?? "系统开小差了，请稍后再试，还不行就找系统管理员");
        setFeishuLoading(false);
        return;
      }
      window.location.href = data.url;
    } catch {
      setFeishuError("系统开小差了，请稍后再试，还不行就找系统管理员");
      setFeishuLoading(false);
    }
  }

  function updateField<K extends keyof RegisterFormState>(key: K, value: RegisterFormState[K]): void {
    setForm((prev) => ({ ...prev, [key]: value }));
    setFieldErrors((prev) => ({ ...prev, [key]: undefined }));
    if (key === "codeValue") {
      setCodeStatus({ kind: "idle" });
    }
  }

  function runClientValidation(): boolean {
    const errors: Partial<Record<keyof RegisterFormState, string>> = {};
    for (const key of Object.keys(REQUIRED_LABELS) as (keyof typeof REQUIRED_LABELS)[]) {
      if (!form[key] || form[key].trim().length === 0) {
        errors[key] = `《${REQUIRED_LABELS[key]}》还没填，写一下再提交`;
      }
    }
    if (form.password && form.password.length > 0 && form.password.length < 8) {
      errors.password = "密码至少要 8 位，再长一点";
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      const firstKey = Object.keys(errors)[0];
      document.getElementById(`invite-${firstKey}`)?.focus();
      return false;
    }
    return true;
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setFormError(null);

    // 防呆红线：邀请码（及其余必填项）留空时前端直接拦截，不发任何请求。
    if (!runClientValidation()) {
      return;
    }

    setSubmitting(true);
    setCodeStatus({ kind: "checking" });
    try {
      const validateRes = await fetch("/api/auth/invite-code/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ codeValue: form.codeValue }),
      });
      const validateData = (await validateRes.json()) as {
        valid: boolean;
        remainingUses?: number;
        message?: string;
      };
      if (!validateData.valid) {
        setCodeStatus({ kind: "invalid", message: validateData.message });
        setFieldErrors((prev) => ({ ...prev, codeValue: validateData.message }));
        setSubmitting(false);
        return;
      }
      setCodeStatus({
        kind: "valid",
        message: `邀请码有效，剩余 ${validateData.remainingUses ?? 0} 次可用`,
      });

      const registerRes = await fetch("/api/auth/invite-code/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          codeValue: form.codeValue,
          name: form.name,
          studentId: form.studentId,
          phone: form.phone,
          email: form.email || undefined,
          password: form.password,
          department: form.department,
        }),
      });
      const registerData = (await registerRes.json()) as {
        token?: string;
        error?: { code: string; message: string };
      };
      if (!registerRes.ok || !registerData.token) {
        const message = registerData.error?.message ?? "系统开小差了，请稍后再试，还不行就找系统管理员";
        if (message.includes("邀请码")) {
          setFieldErrors((prev) => ({ ...prev, codeValue: message }));
        } else if (message.includes("手机号")) {
          setFieldErrors((prev) => ({ ...prev, phone: message }));
        } else {
          setFormError(message);
        }
        setSubmitting(false);
        return;
      }

      window.location.href = getRedirectTarget();
    } catch {
      setFormError("系统开小差了，请稍后再试，还不行就找系统管理员");
      setSubmitting(false);
    }
  }

  return (
    <main className={styles.page}>
      <div className={styles.brand}>
        MediaHub <span className={styles.brandSub}>媒体中心 ERP · 网页后台</span>
      </div>

      <section className={styles.card}>
        <div role="tablist" aria-label="登录方式" className={styles.tablist}>
          <button
            type="button"
            role="tab"
            id="tab-feishu"
            aria-selected={tab === "feishu"}
            aria-controls="panel-feishu"
            className={`${styles.tabFeishu} ${tab === "feishu" ? styles.tabActive : ""}`}
            onClick={() => setTab("feishu")}
          >
            飞书登录
          </button>
          <button
            type="button"
            role="tab"
            id="tab-invite"
            aria-selected={tab === "invite"}
            aria-controls="panel-invite"
            className={styles.tabInvite}
            onClick={() => setTab("invite")}
          >
            没有飞书账号？使用邀请码注册
          </button>
        </div>

        {tab === "feishu" ? (
          <div role="tabpanel" id="panel-feishu" aria-labelledby="tab-feishu">
            <h1 className={styles.title}>欢迎回来</h1>
            <p className={styles.subtitle}>用飞书账号一键登录，管理媒体中心的日常工作</p>
            <button
              type="button"
              className={styles.feishuButton}
              onClick={handleFeishuLogin}
              disabled={feishuLoading}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M4 5.5C4 4.67 4.67 4 5.5 4h13c.83 0 1.5.67 1.5 1.5v9c0 .83-.67 1.5-1.5 1.5H9l-4 4v-4H5.5A1.5 1.5 0 0 1 4 14.5v-9Z"
                  fill="currentColor"
                />
              </svg>
              {feishuLoading ? "正在跳转飞书授权页…" : "使用飞书账号登录"}
            </button>
            {feishuError ? (
              <p className={styles.errorText} role="alert">
                {feishuError}
              </p>
            ) : null}
            <p className={styles.devBadge}>
              [待EXT2] 当前开发环境未配置真实飞书应用凭证，点击后会进入站内模拟授权页；真实环境将跳转飞书官方登录页。
            </p>
          </div>
        ) : (
          <div role="tabpanel" id="panel-invite" aria-labelledby="tab-invite">
            <h1 className={styles.title}>邀请码注册</h1>
            <p className={styles.subtitle}>还没绑定飞书身份？用部长给的邀请码建个账号</p>
            <form className={styles.form} onSubmit={handleSubmit} noValidate>
              <div className={styles.field}>
                <label htmlFor="invite-codeValue" className={`${styles.label} ${styles.required}`}>
                  邀请码
                </label>
                <input
                  id="invite-codeValue"
                  className={`${styles.input} ${fieldErrors.codeValue ? styles.inputError : ""}`}
                  value={form.codeValue}
                  onChange={(e) => updateField("codeValue", e.target.value)}
                  autoComplete="off"
                  placeholder="部长发给你的一串邀请码"
                />
                {fieldErrors.codeValue ? (
                  <p className={styles.errorText} role="alert">
                    {fieldErrors.codeValue}
                  </p>
                ) : codeStatus.kind === "valid" ? (
                  <p className={`${styles.codeStatus} ${styles.codeStatusValid}`}>{codeStatus.message}</p>
                ) : (
                  <p className={styles.helperText}>试试 WELCOME2026</p>
                )}
              </div>

              <div className={styles.field}>
                <label htmlFor="invite-name" className={`${styles.label} ${styles.required}`}>
                  姓名
                </label>
                <input
                  id="invite-name"
                  className={`${styles.input} ${fieldErrors.name ? styles.inputError : ""}`}
                  value={form.name}
                  onChange={(e) => updateField("name", e.target.value)}
                  autoComplete="name"
                />
                {fieldErrors.name ? (
                  <p className={styles.errorText} role="alert">
                    {fieldErrors.name}
                  </p>
                ) : null}
              </div>

              <div className={styles.field}>
                <label htmlFor="invite-studentId" className={`${styles.label} ${styles.required}`}>
                  学号
                </label>
                <input
                  id="invite-studentId"
                  className={`${styles.input} ${fieldErrors.studentId ? styles.inputError : ""}`}
                  value={form.studentId}
                  onChange={(e) => updateField("studentId", e.target.value)}
                  autoComplete="off"
                />
                {fieldErrors.studentId ? (
                  <p className={styles.errorText} role="alert">
                    {fieldErrors.studentId}
                  </p>
                ) : null}
              </div>

              <div className={styles.field}>
                <label htmlFor="invite-phone" className={`${styles.label} ${styles.required}`}>
                  手机号
                </label>
                <input
                  id="invite-phone"
                  type="tel"
                  className={`${styles.input} ${fieldErrors.phone ? styles.inputError : ""}`}
                  value={form.phone}
                  onChange={(e) => updateField("phone", e.target.value)}
                  autoComplete="tel"
                />
                {fieldErrors.phone ? (
                  <p className={styles.errorText} role="alert">
                    {fieldErrors.phone}
                  </p>
                ) : null}
              </div>

              <div className={styles.field}>
                <label htmlFor="invite-email" className={styles.label}>
                  邮箱（选填）
                </label>
                <input
                  id="invite-email"
                  type="email"
                  className={styles.input}
                  value={form.email}
                  onChange={(e) => updateField("email", e.target.value)}
                  autoComplete="email"
                />
              </div>

              <div className={styles.field}>
                <label htmlFor="invite-department" className={`${styles.label} ${styles.required}`}>
                  组别
                </label>
                <select
                  id="invite-department"
                  className={`${styles.select} ${fieldErrors.department ? styles.inputError : ""}`}
                  value={form.department}
                  onChange={(e) => updateField("department", e.target.value as RegisterFormState["department"])}
                >
                  <option value="">请选择组别</option>
                  <option value="photo">摄影组</option>
                  <option value="video">摄像组</option>
                </select>
                {fieldErrors.department ? (
                  <p className={styles.errorText} role="alert">
                    {fieldErrors.department}
                  </p>
                ) : null}
              </div>

              <div className={styles.field}>
                <label htmlFor="invite-password" className={`${styles.label} ${styles.required}`}>
                  密码
                </label>
                <div className={styles.passwordRow}>
                  <input
                    id="invite-password"
                    type={showPassword ? "text" : "password"}
                    className={`${styles.input} ${fieldErrors.password ? styles.inputError : ""}`}
                    value={form.password}
                    onChange={(e) => updateField("password", e.target.value)}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className={styles.togglePassword}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? "隐藏" : "显示"}
                  </button>
                </div>
                {fieldErrors.password ? (
                  <p className={styles.errorText} role="alert">
                    {fieldErrors.password}
                  </p>
                ) : (
                  <p className={styles.helperText}>至少 8 位</p>
                )}
              </div>

              {formError ? (
                <p className={styles.errorText} role="alert">
                  {formError}
                </p>
              ) : null}

              <button type="submit" className={styles.submitButton} disabled={submitting}>
                {submitting ? "提交中…" : "提交注册"}
              </button>
            </form>
          </div>
        )}
      </section>
    </main>
  );
}
