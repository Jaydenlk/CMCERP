import { redirect } from "next/navigation";

// 根路径不做任何业务展示——未登录访问已由 `src/middleware.ts` 重定向到 `/login`，
// 走到这里说明会话有效，统一转去角色对应首页占位（`(dashboard)/home`）。
export default function RootPage(): never {
  redirect("/home");
}
