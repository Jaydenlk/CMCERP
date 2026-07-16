// 角色对应首页占位 — 《任务卡》T09 行 540:"登录成功后跳转到角色对应首页占位"。
// 真实首页内容随各业务任务（T14 任务模块/T21 设备项目/T22 贡献度/…）增量产出，
// 本任务只落地"登录成功确实到达了一个能证明身份识别正确的首页"这一验收锚点。
//
// 【B-AUTH 接线】改读真实会话（`real-session.ts#readRealCurrentUser`），
// 理由同 `(dashboard)/layout.tsx`。`session?.department` 的展示分支同步改用
// 真实 `member.department`（值域同为 `"photo"|"video"`，无 shape 差异）。
import { readRealCurrentUser, realRoleLabelOf } from "../../../lib/real-session";
import styles from "./home.module.css";

export default async function HomePage(): Promise<React.ReactElement> {
  const user = await readRealCurrentUser();

  if (!user) {
    // 理论上不可达（proxy.ts 已守卫，但真实 JWT 可能已过期/被拉黑），
    // 保留兜底文案而非直接崩溃。
    return (
      <main className={styles.container}>
        <p>登录状态过期了，重新登录一下</p>
      </main>
    );
  }

  return (
    <main className={styles.container}>
      <h1 className={styles.title}>欢迎回来，{user.member.name}</h1>
      <p className={styles.subtitle}>
        当前身份：{realRoleLabelOf(user.member.baseRole)} ·{" "}
        {user.member.department === "photo" ? "摄影组" : "摄像组"}
      </p>
      <p className={styles.hint}>首页内容将在后续任务逐步产出（任务/设备/贡献度/看板等模块）。</p>
    </main>
  );
}
