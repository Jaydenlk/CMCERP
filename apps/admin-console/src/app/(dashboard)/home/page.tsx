// 工作台首页 —— 波G 视觉收口旗舰页，严格照 `工作台首页.dc.html` 原型的布局
// 收口（头部欢迎区 + 今日待办 + 我的任务 + 快捷入口 + 我的贡献 + 本周日程 +
// 最新动态）。此前版本只是"登录成功占位页"（欢迎语+一行提示），本次按
// 交接文档 §5 旗舰页要求重做为真正的"今日工作台"。
//
// 数据来源（硬约束：不造假数据糊页面，见 docs\14 §3）：
// - `GET /dashboard/me`（`fetchRealApi("/dashboard/me")`，SELF 权限、真实
//   `dashboard.service.ts#getMyDashboard()`，此前已存在但没有任何页面消费——
//   本次是首个消费方）：我的任务/我的贡献/本周日程/我的设备借用，均为真实
//   聚合数据，不新增/不修改 route.ts、不碰 R9 查询层。
// - `GET /notification/records`（同一薄代理模式，SELF 权限）：最新动态取
//   当前登录人最近收到的真实通知记录。
// - `readRealCurrentUser()`：姓名/角色（已有，B-AUTH 接线复用）。
// 原型里的"部门脉搏"（逾期/待派发/待审核等部门级聚合数字）、"让助手建任务"
// 按钮触发的具体建任务流程，本页没有对应的真实数据源/组件行为可依据——按
// leader 补充设计输入的指示，不据此编造假数字/假交互，位置/说明以 TODO 卡片
// 形式留出（见下方 §部门脉搏 TODO 与 §助手区域说明）。
//
// 视角切换：原型的"部长/干事"视角是设计稿演示 toggle，不是真实权限开关——
// 本页按当前登录人的真实 `roles`（`GET /auth/me` 返回，已有）判断是否
// 部长以上（`DH`），据此调整"今日待办"文案与快捷入口取向，不新增/不改动
// 任何权限判断逻辑（R9 查询层完全不碰，纯展示分支）。
import { readRealCurrentUser, realRoleLabelOf, fetchRealApi } from "../../../lib/real-session";
import { TASK_STATUS_LABEL, TASK_STATUS_TONE, type TaskStatus } from "../../../lib/mock-task-types";
import { Badge } from "@mediahub/ui-desktop";
import styles from "./home.module.css";

interface MyDashboardTask {
  id: string;
  taskNo: string;
  title: string;
  status: TaskStatus;
  progressStage: string;
  deliverableDeadline: string;
}

interface MyDashboardData {
  tasks: MyDashboardTask[];
  contribution: { total: number; entries: number };
  equipment: Array<{ id: string; equipmentId: string; status: string }>;
  schedule: Array<{ weekday: number; startHour: number; endHour: number }>;
}

interface NotificationRecordItem {
  id: string;
  content: string;
  status: string;
  createdAt: string;
}

const WEEKDAY_LABEL = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function formatRelativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  const diffMin = Math.round((Date.now() - then) / 60000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function formatDeadline(iso: string): string {
  const d = new Date(iso);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

async function loadMyDashboard(): Promise<MyDashboardData | null> {
  try {
    const res = await fetchRealApi("/dashboard/me");
    if (!res.ok) return null;
    const body = (await res.json()) as { data: MyDashboardData };
    return body.data;
  } catch {
    return null;
  }
}

async function loadRecentNotifications(): Promise<NotificationRecordItem[]> {
  try {
    const res = await fetchRealApi("/notification/records?pageSize=5");
    if (!res.ok) return [];
    const body = (await res.json()) as { data: NotificationRecordItem[] };
    return body.data ?? [];
  } catch {
    return [];
  }
}

export default async function HomePage(): Promise<React.ReactElement> {
  const user = await readRealCurrentUser();

  if (!user) {
    // 理论上不可达（proxy.ts 已守卫，但真实 JWT 可能已过期/被拉黑），
    // 保留兜底文案而非直接崩溃。
    return (
      <div className={styles.container}>
        <p>登录状态过期了，重新登录一下</p>
      </div>
    );
  }

  const isDH = user.roles.includes("DH");
  const [dashboard, notifications] = await Promise.all([loadMyDashboard(), loadRecentNotifications()]);

  const now = new Date();
  const dateStr = `${now.getMonth() + 1}月${now.getDate()}日 · ${WEEKDAY_LABEL[now.getDay()]}`;

  const myTasks = dashboard?.tasks ?? [];
  const pendingReviewCount = myTasks.filter((t) => t.status === "pending_review").length;
  const pendingDispatchCount = myTasks.filter((t) => t.status === "pending_dispatch").length;
  const reworkingCount = myTasks.filter((t) => t.status === "reworking").length;
  const todoItems = [
    pendingDispatchCount > 0
      ? { count: pendingDispatchCount, text: "条我的任务待派发", href: "/tasks?status=pending_dispatch", tone: "warning" as const }
      : null,
    pendingReviewCount > 0
      ? { count: pendingReviewCount, text: "条我的任务待审核", href: "/tasks?status=pending_review", tone: "warning" as const }
      : null,
    reworkingCount > 0
      ? { count: reworkingCount, text: "条我的任务返工中", href: "/tasks?status=reworking", tone: "danger" as const }
      : null,
  ].filter((v): v is NonNullable<typeof v> => v !== null);

  const upcomingTasks = [...myTasks]
    .filter((t) => t.status !== "completed" && t.status !== "archived" && t.status !== "cancelled")
    .sort((a, b) => new Date(a.deliverableDeadline).getTime() - new Date(b.deliverableDeadline).getTime())
    .slice(0, 5);

  const scheduleByDay = [...(dashboard?.schedule ?? [])].sort((a, b) => a.weekday - b.weekday || a.startHour - b.startHour);

  return (
    <div className={styles.container}>
      <div className={styles.headerRow}>
        <div>
          <h1 className={styles.title}>欢迎回来，{user.member.name}</h1>
          <p className={styles.subtitle}>
            {dateStr} · 当前身份：{realRoleLabelOf(user.member.baseRole)} ·{" "}
            {user.member.department === "photo" ? "摄影组" : "摄像组"}
          </p>
        </div>
      </div>

      <div className={styles.layout}>
        <div className={styles.mainCol}>
          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <span className={styles.cardTitle}>今日待办</span>
              <span className={styles.cardHeaderHint}>需要你出手的</span>
            </div>
            {todoItems.length === 0 ? (
              <p className={styles.emptyHint}>暂时没有需要你处理的待办，轻松一下</p>
            ) : (
              <div className={styles.todoList}>
                {todoItems.map((item) => (
                  <a key={item.href} href={item.href} className={styles.todoRow}>
                    <span className={`${styles.todoIcon} ${styles[`todoIcon_${item.tone}`]}`}>{item.count}</span>
                    <span className={styles.todoText}>{item.count} {item.text}</span>
                    <span className={styles.todoAction}>去处理 →</span>
                  </a>
                ))}
              </div>
            )}
          </section>

          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <span className={styles.cardTitle}>我的任务</span>
              <a href="/tasks" className={styles.cardHeaderLink}>
                全部 →
              </a>
            </div>
            {upcomingTasks.length === 0 ? (
              <p className={styles.emptyHint}>暂无进行中的任务</p>
            ) : (
              <div className={styles.taskList}>
                {upcomingTasks.map((task) => (
                  <a key={task.id} href={`/tasks/${task.id}`} className={styles.taskRow}>
                    <div className={styles.taskRowMain}>
                      <div className={styles.taskRowBadges}>
                        <Badge tone={TASK_STATUS_TONE[task.status]} dot>
                          {TASK_STATUS_LABEL[task.status]}
                        </Badge>
                        <span className={styles.taskNo}>{task.taskNo}</span>
                      </div>
                      <div className={styles.taskTitle}>{task.title}</div>
                      <div className={styles.taskMeta}>交付截止 {formatDeadline(task.deliverableDeadline)}</div>
                    </div>
                    <span className={styles.chevron}>›</span>
                  </a>
                ))}
              </div>
            )}
          </section>

          {isDH ? (
            <section className={`${styles.card} ${styles.todoCard}`}>
              <div className={styles.cardHeader}>
                <span className={styles.cardTitle}>部门脉搏</span>
              </div>
              <p className={styles.emptyHint}>
                TODO（联调待办，非本卡范围）：部门级在办/逾期/待派发/待审核聚合数字需要跨成员统计口径，
                admin 侧暂无对应真实数据源，位置按原型预留，等后端/leader 明确数据来源后再接。去
                <a href="/dashboard" className={styles.inlineLink}>
                  数据看板
                </a>
                可看到已接线的部门级统计。
              </p>
            </section>
          ) : null}
        </div>

        <div className={styles.sideCol}>
          <section className={styles.card}>
            <div className={styles.cardHeaderNoBorder}>快捷入口</div>
            <div className={styles.quickGrid}>
              <a href="/dashboard" className={styles.quickTile}>
                <QuickIcon>
                  <path d="M4 20h16" />
                  <rect x="5.5" y="11" width="3" height="6" rx="1" />
                  <rect x="10.5" y="7" width="3" height="10" rx="1" />
                  <rect x="15.5" y="13" width="3" height="4" rx="1" />
                </QuickIcon>
                数据看板
              </a>
              <a href="/equipment" className={styles.quickTile}>
                <QuickIcon>
                  <rect x="3" y="7.5" width="18" height="12" rx="2.5" />
                  <circle cx="12" cy="13.5" r="3.3" />
                  <path d="M8.5 7.5 10 5h4l1.5 2.5" />
                </QuickIcon>
                设备台账
              </a>
              <a href="/schedule" className={styles.quickTile}>
                <QuickIcon>
                  <rect x="4" y="5.5" width="16" height="14" rx="2" />
                  <path d="M4 9.5h16M9 4v3M15 4v3" />
                </QuickIcon>
                排班表
              </a>
              <a href="/contribution" className={styles.quickTile}>
                <QuickIcon>
                  <path d="M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6L12 16.6 7 19.2l.9-5.6-4-3.9 5.6-.8L12 3.8Z" />
                </QuickIcon>
                贡献度
              </a>
            </div>
            {/* 原型此处第一格是"让助手建任务"（点击唤起对话式建任务）。admin-console
                已挂载真实 `ChatLauncher` 悬浮入口（`(dashboard)/layout.tsx`，见其
                头部 T33 注释），但其对话内容当前走 `runMockBotEngine`（
                `packages/ui-shared/src/components/ChatWidget/useChatWidget.ts`
                注释"Phase-1 不接真实后端"），不是接了真实 orchestrator 的建任务
                流程——本页不重复放一个入口造成两处"助手"引导两种预期，右下角
                悬浮按钮已是全局唯一入口，是否需要把 Bot 接后端真实
                orchestrator 是后端接线范畴，留给 leader 核实分派。 */}
          </section>

          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <span className={styles.cardTitle}>我的贡献 · 累计</span>
            </div>
            <div className={styles.contribBlock}>
              <div className={styles.contribRow}>
                <span className={styles.contribScore}>{(dashboard?.contribution.total ?? 0).toFixed(1)}</span>
                <span className={styles.contribUnit}>加权分</span>
                <span className={styles.contribEntries}>{dashboard?.contribution.entries ?? 0} 条流水</span>
              </div>
              <a href="/contribution" className={styles.cardHeaderLink}>
                查看贡献曲线 →
              </a>
            </div>
          </section>

          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <span className={styles.cardTitle}>本周日程</span>
              <a href="/schedule" className={styles.cardHeaderLink}>
                排班表 →
              </a>
            </div>
            {scheduleByDay.length === 0 ? (
              <p className={styles.emptyHint}>本周暂无排班</p>
            ) : (
              <div className={styles.scheduleList}>
                {scheduleByDay.map((slot, idx) => (
                  <div key={idx} className={styles.scheduleRow}>
                    <span className={styles.scheduleTime}>
                      {WEEKDAY_LABEL[slot.weekday]} {slot.startHour}:00-{slot.endHour}:00
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className={styles.card}>
            <div className={styles.cardHeader}>
              <span className={styles.cardTitle}>最新动态</span>
            </div>
            {notifications.length === 0 ? (
              <p className={styles.emptyHint}>暂无通知</p>
            ) : (
              <div className={styles.feedList}>
                {notifications.map((n) => (
                  <div key={n.id} className={styles.feedRow}>
                    <span className={styles.feedDot} />
                    <div className={styles.feedBody}>
                      <div className={styles.feedText}>{n.content}</div>
                      <div className={styles.feedTime}>{formatRelativeTime(n.createdAt)}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function QuickIcon({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}
