import type { MockMember } from "./mock-auth-api";

const SESSION_KEY = "mediahub_mock_session";

export interface MockSession {
  token: string;
  member: MockMember;
}

/** 骨架阶段用 sessionStorage 落地登录态；真实 Token 存储策略随鉴权任务收口时统一替换。 */
export function readSession(): MockSession | null {
  if (typeof window === "undefined") return null;
  const raw = window.sessionStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as MockSession;
  } catch {
    return null;
  }
}

export function writeSession(session: MockSession): void {
  window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  window.sessionStorage.removeItem(SESSION_KEY);
}
