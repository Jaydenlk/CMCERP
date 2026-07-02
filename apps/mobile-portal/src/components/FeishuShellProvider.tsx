"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { resolveFeishuEnv } from "../lib/feishu-env";
import type { FeishuEnvSource } from "../lib/feishu-env";

export interface FeishuEnvContextValue {
  /**
   * 环境检测是否已完成一次。检测本身依赖 `window.navigator`/`window.location`，
   * 只能在客户端 mount 后执行，`ready=false` 期间调用方必须渲染中性态（不闪烁地"检测中"），
   * 不得提前假设某一分支，避免飞书用户先看到表单又瞬间跳变为免登页（首屏状态机诊断结论，
   * 见 frontend-logic-design 设计记录）。
   */
  ready: boolean;
  isFeishuEnv: boolean;
  source: FeishuEnvSource;
}

const FeishuEnvContext = createContext<FeishuEnvContextValue | null>(null);

export function FeishuShellProvider({ children }: { children: ReactNode }): ReactElement {
  const [value, setValue] = useState<FeishuEnvContextValue>({
    ready: false,
    isFeishuEnv: false,
    source: "none",
  });

  useEffect(() => {
    const result = resolveFeishuEnv(window);
    setValue({ ready: true, isFeishuEnv: result.isFeishuEnv, source: result.source });
  }, []);

  return (
    <FeishuEnvContext.Provider value={value}>
      <div className="mediahub-safe-area">{children}</div>
    </FeishuEnvContext.Provider>
  );
}

export function useFeishuEnv(): FeishuEnvContextValue {
  const ctx = useContext(FeishuEnvContext);
  if (!ctx) {
    throw new Error("useFeishuEnv 必须在 FeishuShellProvider 内使用");
  }
  return ctx;
}
