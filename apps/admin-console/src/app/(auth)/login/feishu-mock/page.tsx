// 模拟飞书授权页 — [待EXT2 补充真实联调]。
//
// 任务卡 T09 STOP 点（行 543）：开发环境无真实 `FEISHU_APP_ID`/`FEISHU_APP_SECRET`，
// 无法触发真实飞书 OAuth 回调，用站内模拟授权页替代真实飞书官方登录页，
// 模拟"用户在飞书授权页点击同意"这一步，不阻塞本任务其余部分。
// 纯 Server Component（无需 JS 交互，链接直接导航），保持 KISS。
import styles from "./feishu-mock.module.css";

interface FeishuMockPageProps {
  searchParams: Promise<{ state?: string; redirect?: string }>;
}

export default async function FeishuMockPage({
  searchParams,
}: FeishuMockPageProps): Promise<React.ReactElement> {
  const { state, redirect } = await searchParams;
  const successParams = new URLSearchParams({
    code: "mock_success_code",
    state: state ?? "",
    redirect: redirect ?? "/home",
  });
  const systemAdminParams = new URLSearchParams({
    code: "mock_success_code_sa",
    state: state ?? "",
    redirect: redirect ?? "/home",
  });
  const staffParams = new URLSearchParams({
    code: "mock_success_code_staff",
    state: state ?? "",
    redirect: redirect ?? "/home",
  });
  const needsRegistrationParams = new URLSearchParams({
    code: "mock_needs_registration",
    state: state ?? "",
    redirect: redirect ?? "/home",
  });

  return (
    <main className={styles.page}>
      <section className={styles.card}>
        <p className={styles.badge}>[待EXT2] 模拟飞书授权页</p>
        <h1 className={styles.title}>飞书 · 授权登录</h1>
        <p className={styles.desc}>MediaHub 请求获取你的飞书身份信息以完成登录（真实环境将展示飞书官方授权页）</p>
        <a className={styles.primaryLink} href={`/login/callback?${successParams.toString()}`}>
          同意并登录（部长）
        </a>
        {/* T22 增量：贡献度模块权重配置页要求 `+SA`、排行榜脱敏要求区分干事视角，
            这两个身份分支供开发/Playwright 验收直接切换，不新增登录方式本身。 */}
        <a className={styles.secondaryLink} href={`/login/callback?${systemAdminParams.toString()}`}>
          模拟：以系统管理员（+SA）身份登录
        </a>
        <a className={styles.secondaryLink} href={`/login/callback?${staffParams.toString()}`}>
          模拟：以干事身份登录
        </a>
        <a className={styles.secondaryLink} href={`/login/callback?${needsRegistrationParams.toString()}`}>
          模拟：这个飞书账号还没绑定成员
        </a>
        <a className={styles.cancelLink} href="/login">
          取消，返回登录
        </a>
      </section>
    </main>
  );
}
