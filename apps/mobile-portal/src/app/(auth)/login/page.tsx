"use client";

import { useEffect, useId, useState } from "react";
import type { CSSProperties, FormEvent, ReactElement, ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  BigButton,
  Card,
  TabBar,
  colors,
  radius,
  spacing,
  typography,
} from "@mediahub/ui-mobile";
import { useFeishuEnv } from "../../../components/FeishuShellProvider";
import {
  MockApiError,
  isInviteCodeFormatValid,
  mockFeishuSilentLogin,
  mockLogin,
  mockRegisterInviteCode,
  stripInvalidInviteCodeChars,
} from "../../../lib/mock-auth-api";
import type { MemberDepartment } from "../../../lib/mock-auth-api";
import { writeSession } from "../../../lib/session";

type LoginTabKey = "register" | "login";

/**
 * 登录页信息架构 —— frontend-logic-design 诊断结论落地：
 * 首屏是严格互斥的三态状态机 detecting → (feishu-auto-login | form)，任一时刻只渲染一种，
 * detecting 与 feishu-auto-login 共用同一套"品牌圆标+spinner+一行状态文案"的容器几何形状，
 * 只切换文案，避免飞书用户先看到表单再瞬间跳成免登页的视觉跳变（渐进式披露：先解决"是不是
 * 飞书环境"这个 L0 判断，再决定是否需要展示表单这一"更深"的交互层）。
 */
export default function LoginPage(): ReactElement {
  const router = useRouter();
  const { ready, isFeishuEnv } = useFeishuEnv();

  const [feishuAttemptFailed, setFeishuAttemptFailed] = useState(false);
  const [activeTab, setActiveTab] = useState<LoginTabKey>("register");
  const [misclickNotice, setMisclickNotice] = useState(false);

  // 飞书内嵌环境：静默尝试免登（对齐 PRD §2.5"网页后台默认登录：飞书 OAuth 免登"）。
  useEffect(() => {
    if (!ready || !isFeishuEnv) return;
    let cancelled = false;
    mockFeishuSilentLogin()
      .then((result) => {
        if (cancelled) return;
        if (result.status === "success" && result.token && result.member) {
          writeSession({ token: result.token, member: result.member });
          router.replace("/");
        } else {
          setFeishuAttemptFailed(true);
        }
      })
      .catch(() => {
        if (!cancelled) setFeishuAttemptFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [ready, isFeishuEnv, router]);

  // 误触"飞书免登"提示 3.2s 后自动消失（toast-dismiss 3-5s 惯例）。
  useEffect(() => {
    if (!misclickNotice) return;
    const timer = setTimeout(() => setMisclickNotice(false), 3200);
    return () => clearTimeout(timer);
  }, [misclickNotice]);

  if (!ready) {
    return <StatusShell statusText="正在检测运行环境…" />;
  }

  if (isFeishuEnv && !feishuAttemptFailed) {
    return <StatusShell statusText="正在通过飞书免登录，马上就好…" />;
  }

  return (
    <main style={pageStyle}>
      <BrandHeader />
      {feishuAttemptFailed ? (
        <Banner tone="warning">飞书免登暂时不可用，请使用邀请码或账号登录。</Banner>
      ) : null}

      <Card style={{ padding: 0 }}>
        <div style={{ padding: spacing.lg, paddingBottom: 0 }}>
          <TabBar<LoginTabKey>
            aria-label="登录方式"
            items={[
              { key: "register", label: "邀请码注册" },
              { key: "login", label: "账号登录" },
            ]}
            activeKey={activeTab}
            onChange={setActiveTab}
          />
        </div>
        <div style={{ padding: spacing.lg }}>
          {activeTab === "register" ? (
            <RegisterForm onSuccess={() => router.replace("/")} />
          ) : (
            <LoginForm onSuccess={() => router.replace("/")} />
          )}
        </div>
      </Card>

      <button type="button" style={feishuLinkStyle} onClick={() => setMisclickNotice(true)}>
        已经在飞书里打开？点此尝试飞书免登
      </button>
      {misclickNotice ? (
        <Banner tone="info">请在飞书里打开体验免登，当前浏览环境不是飞书内嵌容器。</Banner>
      ) : null}
    </main>
  );
}

// ---------------------------------------------------------------------------
// 布局级子组件
// ---------------------------------------------------------------------------

// maxWidth 只是给"独立域名桌面浏览器打开"这个边缘场景兜底（PRD §2.5 邀请码注册入口可能被
// 桌面浏览器访问），避免输入框在宽屏下被拉伸到整行；这不是"响应式适配 admin-console"的断点
// 组件，仍是同一套移动优先布局，只是限制最大宽度并居中（红线 R7 禁止的是共用组件，不是禁止限宽）。
const pageStyle: CSSProperties = {
  minHeight: "100dvh",
  display: "flex",
  flexDirection: "column",
  gap: spacing.lg,
  padding: spacing.xl,
  paddingBottom: spacing.xxl,
  fontFamily: typography.fontFamily,
  maxWidth: 480,
  marginLeft: "auto",
  marginRight: "auto",
};

const feishuLinkStyle: CSSProperties = {
  border: "none",
  background: "none",
  color: colors.primary,
  fontSize: typography.size.sm,
  minHeight: 44,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  cursor: "pointer",
  touchAction: "manipulation",
};

const textButtonStyle: CSSProperties = {
  border: "none",
  background: "none",
  color: colors.primary,
  fontSize: typography.size.xs,
  fontWeight: typography.weight.medium,
  padding: 0,
  minHeight: 44,
  display: "inline-flex",
  alignItems: "center",
  cursor: "pointer",
  touchAction: "manipulation",
};

function StatusShell({ statusText }: { statusText: string }): ReactElement {
  return (
    <main
      style={{
        minHeight: "100dvh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: spacing.lg,
        padding: spacing.xl,
        fontFamily: typography.fontFamily,
      }}
    >
      <BrandMark size={64} />
      <span
        aria-hidden="true"
        style={{
          width: 28,
          height: 28,
          borderRadius: "50%",
          border: `3px solid ${colors.border}`,
          borderTopColor: colors.primary,
          display: "inline-block",
          animation: "mediahub-spin 0.8s linear infinite",
        }}
      />
      <p style={{ color: colors.muted, fontSize: typography.size.sm, margin: 0 }}>
        {statusText}
      </p>
    </main>
  );
}

function BrandMark({ size }: { size: number }): ReactElement {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: radius.pill,
        backgroundColor: colors.primary,
        color: colors.onPrimary,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: typography.size.xl,
        fontWeight: typography.weight.bold,
      }}
    >
      M
    </div>
  );
}

function BrandHeader(): ReactElement {
  return (
    <div style={{ textAlign: "center", paddingTop: spacing.xl }}>
      <div style={{ display: "inline-block", marginBottom: spacing.md }}>
        <BrandMark size={56} />
      </div>
      {/* 唯一的"英文字标"场景（交接文档 §1）：仅这一处用 fontFamilyBrand(Caveat)+品牌朱红，
          不进正文/数字——其余页面标题一律走 fontFamilyDisplay(Noto Serif SC)。字号维持原 xl，
          本次只纠正字体角色映射，不做视觉尺寸改动。 */}
      <h1
        style={{
          margin: 0,
          fontSize: typography.size.xl,
          fontFamily: typography.fontFamilyBrand,
          fontWeight: typography.weight.bold,
          color: colors.primary,
        }}
      >
        MediaHub
      </h1>
      <p
        style={{
          margin: `${spacing.xs}px 0 0`,
          color: colors.muted,
          fontSize: typography.size.sm,
        }}
      >
        媒体中心 ERP · 干事端
      </p>
    </div>
  );
}

function Banner({
  tone,
  children,
}: {
  tone: "info" | "warning" | "danger";
  children: ReactNode;
}): ReactElement {
  const toneColor =
    tone === "danger" ? colors.danger : tone === "warning" ? colors.warning : colors.primary;
  return (
    <div
      role="status"
      style={{
        backgroundColor: `${toneColor}14`,
        border: `1px solid ${toneColor}55`,
        color: colors.foreground,
        borderRadius: radius.md,
        padding: `${spacing.sm}px ${spacing.md}px`,
        fontSize: typography.size.sm,
      }}
    >
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 表单字段
// ---------------------------------------------------------------------------

function Field({
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  required,
  helper,
  error,
  autoComplete,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  required?: boolean;
  helper?: string;
  error?: string;
  autoComplete?: string;
  inputMode?: "text" | "numeric" | "tel" | "email";
}): ReactElement {
  const inputId = useId();
  return (
    <label htmlFor={inputId} style={{ display: "block", marginBottom: spacing.md }}>
      <span
        style={{
          display: "block",
          fontSize: typography.size.sm,
          color: colors.foreground,
          fontWeight: typography.weight.medium,
          marginBottom: spacing.xs,
        }}
      >
        {label}
        {required ? <span style={{ color: colors.danger }}> *</span> : null}
      </span>
      <input
        id={inputId}
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete={autoComplete}
        inputMode={inputMode}
        onChange={(event) => onChange(event.target.value)}
        style={{
          width: "100%",
          minHeight: 44,
          borderRadius: radius.sm,
          border: `1.5px solid ${error ? colors.danger : colors.border}`,
          padding: `0 ${spacing.md}px`,
          fontSize: typography.size.md,
          color: colors.foreground,
          backgroundColor: colors.surface,
        }}
      />
      {error ? (
        <span
          style={{
            display: "block",
            color: colors.danger,
            fontSize: typography.size.xs,
            marginTop: spacing.xs,
          }}
        >
          {error}
        </span>
      ) : helper ? (
        <span
          style={{
            display: "block",
            color: colors.muted,
            fontSize: typography.size.xs,
            marginTop: spacing.xs,
          }}
        >
          {helper}
        </span>
      ) : null}
    </label>
  );
}

const selectStyle: CSSProperties = {
  width: "100%",
  minHeight: 44,
  borderRadius: radius.sm,
  border: `1.5px solid ${colors.border}`,
  padding: `0 ${spacing.md}px`,
  fontSize: typography.size.md,
  backgroundColor: colors.surface,
  color: colors.foreground,
};

// ---------------------------------------------------------------------------
// 邀请码注册表单（默认 tab，服务"尚未绑定飞书身份的成员"，PRD §2.5）
// ---------------------------------------------------------------------------

function RegisterForm({ onSuccess }: { onSuccess: () => void }): ReactElement {
  const [codeValue, setCodeValue] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [name, setName] = useState("");
  const [studentId, setStudentId] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [department, setDepartment] = useState<MemberDepartment | "">("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const codeValid = isInviteCodeFormatValid(codeValue);
  const canSubmit =
    codeValid &&
    name.trim().length > 0 &&
    studentId.trim().length > 0 &&
    phone.trim().length > 0 &&
    password.length >= 8 &&
    department !== "" &&
    !submitting;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (department === "") return;
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await mockRegisterInviteCode({
        codeValue,
        name: name.trim(),
        studentId: studentId.trim(),
        phone: phone.trim(),
        email: email.trim() || undefined,
        password,
        department,
      });
      writeSession({ token: result.token, member: result.member });
      onSuccess();
    } catch (err) {
      setSubmitError(err instanceof MockApiError ? err.message : "提交失败了，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <Field
        label="邀请码"
        required
        value={codeValue}
        onChange={(value) => {
          setCodeValue(stripInvalidInviteCodeChars(value));
          setCodeTouched(true);
        }}
        placeholder="部长/招新负责人发给你的邀请码"
        helper="只能是字母和数字，6-20位"
        error={
          codeTouched && codeValue.length > 0 && !codeValid
            ? "邀请码位数不对，检查一下"
            : undefined
        }
        autoComplete="off"
      />
      <Field label="姓名" required value={name} onChange={setName} autoComplete="name" />
      <Field
        label="学号"
        required
        value={studentId}
        onChange={setStudentId}
        inputMode="numeric"
        autoComplete="off"
      />
      <Field
        label="手机号"
        required
        type="tel"
        inputMode="tel"
        value={phone}
        onChange={setPhone}
        autoComplete="tel"
      />
      <Field
        label="邮箱（选填）"
        type="email"
        inputMode="email"
        value={email}
        onChange={setEmail}
        autoComplete="email"
      />
      <div style={{ marginBottom: spacing.md }}>
        <span
          style={{
            display: "block",
            fontSize: typography.size.sm,
            fontWeight: typography.weight.medium,
            marginBottom: spacing.xs,
          }}
        >
          部门 <span style={{ color: colors.danger }}>*</span>
        </span>
        <select
          value={department}
          onChange={(event) => setDepartment(event.target.value as MemberDepartment)}
          style={selectStyle}
        >
          <option value="" disabled>
            请选择部门
          </option>
          <option value="photo">摄影部</option>
          <option value="video">摄像部</option>
        </select>
      </div>
      <div style={{ marginBottom: spacing.md }}>
        <Field
          label="密码"
          required
          type={showPassword ? "text" : "password"}
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          helper="至少8位"
        />
        <button type="button" style={textButtonStyle} onClick={() => setShowPassword((s) => !s)}>
          {showPassword ? "隐藏密码" : "显示密码"}
        </button>
      </div>
      {submitError ? <Banner tone="danger">{submitError}</Banner> : null}
      <div style={{ marginTop: spacing.lg }}>
        <BigButton type="submit" loading={submitting} disabled={!canSubmit}>
          注册并登录
        </BigButton>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// 账号登录表单（服务已通过邀请码注册、尚未绑定飞书身份的老成员，PRD §2.5）
// ---------------------------------------------------------------------------

function LoginForm({ onSuccess }: { onSuccess: () => void }): ReactElement {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const canSubmit = identifier.trim().length > 0 && password.length > 0 && !submitting;

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await mockLogin({ identifier: identifier.trim(), password });
      writeSession({ token: result.token, member: result.member });
      onSuccess();
    } catch (err) {
      setSubmitError(err instanceof MockApiError ? err.message : "登录失败了，请稍后再试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <Field
        label="手机号/邮箱"
        required
        value={identifier}
        onChange={setIdentifier}
        autoComplete="username"
      />
      <div style={{ marginBottom: spacing.md }}>
        <Field
          label="密码"
          required
          type={showPassword ? "text" : "password"}
          value={password}
          onChange={setPassword}
          autoComplete="current-password"
        />
        <button type="button" style={textButtonStyle} onClick={() => setShowPassword((s) => !s)}>
          {showPassword ? "隐藏密码" : "显示密码"}
        </button>
      </div>
      {submitError ? <Banner tone="danger">{submitError}</Banner> : null}
      <div style={{ marginTop: spacing.lg }}>
        <BigButton type="submit" loading={submitting} disabled={!canSubmit}>
          登录
        </BigButton>
      </div>
    </form>
  );
}
