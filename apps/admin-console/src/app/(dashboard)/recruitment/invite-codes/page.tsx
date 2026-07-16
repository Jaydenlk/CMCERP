"use client";

// 邀请码管理页 —— 《任务卡》T41 交付物（PRD §4.13"网站邀请码注册"，
// 《数据模型》§12.2/§12.2.1/§12.3）。
//
// 设计诊断（frontend-logic-design + ui-ux-pro-max，任务卡 step 1 强制项）：
// - 生成表单复杂度低（codeType/maxUses/expiresAt 三字段）→ 就地 inline 表单
//   （容器决策树：单步操作、无需保持背景数据对比 → 不用 Modal/独立页）。
// - 渐进式披露：`maxUses` 仅在选择"批量"时才展示输入框；选择"单人"时展示
//   静态文字"单人码固定 1 次"，不展示可编辑但会被后端静默覆盖的字段
//   （ui-ux-pro-max `progressive-disclosure`/`error-clarity`）。
// - 使用记录查看：点击行内"查看使用记录"就地展开（同 T21"查看凭证"就地展开
//   模式），不跳转独立页——记录数量少，无需 L2 全量管理页。
//
// 硬约束（任务卡"禁止触碰清单"第1条，《数据模型》§12.2.1 状态机）：
// `exhausted`/`expired`/`revoked` 三个终态**无任何**回到 `active` 的状态迁移。
// 本页从两层防线杜绝"重新激活"入口：
//   1）数据层：真实 `recruitment.service.ts revokeInviteCode()` 只有
//      "active → revoked"一条合法出弧（`assertInviteCodeStatusTransition()`
//      守卫），不存在任何写 `status='active'` 的分支。
//   2）UI 层（本文件）：操作列只在 `status === 'active'` 时渲染"作废"按钮；
//      三个终态行的操作列渲染纯文字状态说明，**不渲染任何按钮**——不是
//      disabled 置灰（那仍暗示"这个操作存在，只是暂时点不了"），而是该单元格
//      物理上不生成按钮节点，从 JSX 分支上排除"重新激活"被误加的可能性。
//
// 边界场景（任务卡 step 4，《接口》§3.11 行6 错误语义）：作废已用尽邀请码
// →409 拦截提示。由于上一条硬约束已让终态行不出现任何按钮，正常操作路径
// 无法触发这条 409（同 T21"低价值设备尝试审批"手法的设计困境与解法一致）。
// 为了让 Phase-2 Playwright 走查能真实复现这条边界，本页保留一个独立的
// "边界场景演示区"，对列表中第一条已用尽（`exhausted`）邀请码发起真实的
// `PATCH /invite-codes/:id/revoke` 请求，展示后端返回的真实 409 拒绝文案——
// 真交互、真请求、真拒绝，不是前端假装拦截。真实数据库无固定 id/codeValue
// 可硬编码（旧 mock `invcode-003`/`USEDUP2025` 不再存在），演示区改为从当前
// 已加载列表里动态查找第一条 `exhausted` 记录，没有则隐藏该区块（不编造）。
//
// 【已知契约差异】真实 `InviteCode` 实体（`apps/api/src/modules/auth/
// entities/invite-code.entity.ts`）只有 `createdByMemberId`（FK），后端
// `recruitment.service.ts` 未 join `Member` 关系，响应体不含创建人姓名
// （旧 mock 的 `createdByMemberName` 是臆造字段）。本页"创建人"列改显示
// `createdByMemberId` 截断或"—"，见 DELIVERY 报告缺口登记节。
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Table, type TableColumn } from "@mediahub/ui-desktop";
import type { InviteCodeUsageRecordItem } from "../../../../lib/bff-contracts/invite-usage-records";
import styles from "./invite-codes.module.css";

/** `InviteCode`（真实后端实体形状，见
 * `apps/api/src/modules/auth/entities/invite-code.entity.ts`）。 */
export type InviteCodeType = "single_use" | "batch";
export type InviteCodeStatus = "active" | "exhausted" | "expired" | "revoked";

export interface InviteCode {
  id: string;
  codeValue: string;
  codeType: InviteCodeType;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  createdByMemberId: string;
  status: InviteCodeStatus;
  revokedAt: string | null;
  createdAt: string;
}

const INVITE_CODE_STATUS_LABEL: Record<InviteCodeStatus, string> = {
  active: "生效中",
  exhausted: "已用尽",
  expired: "已过期",
  revoked: "已作废",
};

const STATUS_TONE: Record<InviteCodeStatus, "neutral" | "success"> = {
  active: "success",
  exhausted: "neutral",
  expired: "neutral",
  revoked: "neutral",
};

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function toDateInputValue(iso: string): string {
  return iso.slice(0, 10);
}

export default function InviteCodesPage(): React.ReactElement {
  const router = useRouter();
  const [codes, setCodes] = useState<InviteCode[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const [codeType, setCodeType] = useState<InviteCodeType>("single_use");
  const [maxUses, setMaxUses] = useState(10);
  const [expiresAt, setExpiresAt] = useState(() => toDateInputValue(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()));
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [usageRecords, setUsageRecords] = useState<Record<string, InviteCodeUsageRecordItem[]>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const [demoBusy, setDemoBusy] = useState(false);
  const [demoResult, setDemoResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function load(): Promise<void> {
    setLoading(true);
    const res = await fetch("/api/invite-codes");
    const body = await res.json();
    if (res.status === 403) {
      setForbidden(body.error?.message ?? "需要部长/主席/指导老师权限");
      setLoading(false);
      return;
    }
    setForbidden(null);
    setCodes(body.data ?? []);
    setLoading(false);
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleGenerate(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setGenerateError(null);
    setGenerating(true);
    const res = await fetch("/api/invite-codes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        codeType,
        maxUses: codeType === "batch" ? maxUses : undefined,
        expiresAt: new Date(`${expiresAt}T23:59:59.000Z`).toISOString(),
      }),
    });
    const body = await res.json();
    setGenerating(false);
    if (!res.ok) {
      setGenerateError(body.error?.message ?? "生成失败");
      return;
    }
    setMessage({ tone: "success", text: `已生成邀请码 ${body.inviteCode.codeValue}` });
    void load();
  }

  async function handleToggleUsageRecords(codeId: string): Promise<void> {
    if (expandedId === codeId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(codeId);
    if (!usageRecords[codeId]) {
      const res = await fetch(`/api/invite-codes/${codeId}/usage-records`);
      const body = await res.json();
      setUsageRecords((prev) => ({ ...prev, [codeId]: body.data ?? [] }));
    }
  }

  async function handleRevoke(codeId: string): Promise<void> {
    setBusyId(codeId);
    setMessage(null);
    const res = await fetch(`/api/invite-codes/${codeId}/revoke`, { method: "PATCH" });
    const body = await res.json();
    if (!res.ok) {
      setMessage({ tone: "error", text: body.error?.message ?? "作废失败" });
      setBusyId(null);
      return;
    }
    setMessage({ tone: "success", text: "邀请码已作废，立即失效" });
    setBusyId(null);
    void load();
  }

  /** 边界场景演示：对当前已加载列表里第一条已用尽的邀请码发起真实作废请求，
   * 验证 409 拦截。真实数据库没有固定 id/codeValue 可硬编码，从当前列表动态
   * 查找（找不到则该演示区隐藏，见 JSX 渲染条件）。 */
  const exhaustedDemoCode = codes.find((c) => c.status === "exhausted") ?? null;

  async function handleBoundaryDemo(): Promise<void> {
    if (!exhaustedDemoCode) return;
    setDemoBusy(true);
    setDemoResult(null);
    const res = await fetch(`/api/invite-codes/${exhaustedDemoCode.id}/revoke`, { method: "PATCH" });
    const body = await res.json();
    setDemoResult({
      ok: res.ok,
      text: res.ok ? "（不应发生）作废被放行" : `${res.status} ${body.error?.code}：${body.error?.message}`,
    });
    setDemoBusy(false);
  }

  const columns: TableColumn<InviteCode>[] = [
    { key: "codeValue", header: "邀请码", width: "170px", render: (c) => <span className={styles.codeValue}>{c.codeValue}</span> },
    {
      key: "codeType",
      header: "类型",
      width: "80px",
      render: (c) => (c.codeType === "single_use" ? "单人" : "批量"),
    },
    { key: "uses", header: "使用情况", width: "100px", render: (c) => `${c.usedCount} / ${c.maxUses}` },
    { key: "expiresAt", header: "有效期至", width: "150px", render: (c) => formatDateTime(c.expiresAt) },
    {
      key: "status",
      header: "状态",
      width: "100px",
      render: (c) => <Badge tone={STATUS_TONE[c.status]}>{INVITE_CODE_STATUS_LABEL[c.status]}</Badge>,
    },
    {
      key: "createdBy",
      header: "创建人",
      width: "110px",
      // 【已知契约差异】真实响应不含创建人姓名（见文件头部注释），只有
      // `createdByMemberId`；显示截断 id 而非编造姓名（docs/15 §8 决策树
      // 第1条：mock 独有字段无真实来源时按真 shape 渲染，不 hardcode 兜底）。
      render: (c) => (
        <span title={c.createdByMemberId} className={styles.staticValue}>
          {c.createdByMemberId.slice(0, 8)}…
        </span>
      ),
    },
    {
      key: "actions",
      header: "操作",
      width: "180px",
      render: (c) => (
        <div className={styles.rowActions}>
          <button type="button" className={styles.actionLink} onClick={() => void handleToggleUsageRecords(c.id)}>
            {expandedId === c.id ? "收起使用记录" : "查看使用记录"}
          </button>
          {/* 硬约束：仅 active 状态渲染作废按钮；三个终态（exhausted/expired/
              revoked）不渲染任何按钮，从代码层面杜绝"重新激活"类操作入口
              （见页面头部注释"两层防线"说明）。 */}
          {c.status === "active" ? (
            <button
              type="button"
              className={styles.actionLinkDanger}
              disabled={busyId === c.id}
              onClick={() => void handleRevoke(c.id)}
            >
              {busyId === c.id ? "作废中…" : "作废"}
            </button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>邀请码管理</h1>
        <button type="button" className={styles.actionLink} onClick={() => router.push("/recruitment/applications")}>
          ← 招新报名
        </button>
      </div>
      <p className={styles.hint}>网站邀请码注册渠道，与飞书原生入职码并存 · 新人凭邀请码在网页端自助注册</p>

      {message ? (
        <div className={styles.messageBanner} data-tone={message.tone} role="status">
          {message.text}
        </div>
      ) : null}

      {forbidden ? (
        <div className={styles.messageBanner} data-tone="error" role="status">
          {forbidden}
        </div>
      ) : (
        <>
          <form className={styles.generateForm} onSubmit={handleGenerate}>
            <h2 className={styles.sectionTitle}>生成邀请码</h2>
            <div className={styles.formFields}>
              <label className={styles.filterField}>
                <span>类型</span>
                <select value={codeType} onChange={(e) => setCodeType(e.target.value as InviteCodeType)}>
                  <option value="single_use">单人（限用 1 次）</option>
                  <option value="batch">批量</option>
                </select>
              </label>

              {codeType === "batch" ? (
                <label className={styles.filterField}>
                  <span>使用次数上限</span>
                  <input
                    type="number"
                    min={1}
                    value={maxUses}
                    onChange={(e) => setMaxUses(Number(e.target.value))}
                  />
                </label>
              ) : (
                <div className={styles.filterField}>
                  <span>使用次数上限</span>
                  <p className={styles.staticValue}>单人码固定 1 次</p>
                </div>
              )}

              <label className={styles.filterField}>
                <span>有效期至</span>
                <input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
              </label>
            </div>

            {generateError ? (
              <p className={styles.errorText} role="alert">
                {generateError}
              </p>
            ) : null}

            <div>
              <Button type="submit" variant="primary" disabled={generating}>
                {generating ? "生成中…" : "生成邀请码"}
              </Button>
            </div>
          </form>

          {loading ? (
            <div className={styles.loading}>加载中…</div>
          ) : (
            <>
              <Table columns={columns} rows={codes} rowKey={(c) => c.id} emptyMessage="尚未生成任何邀请码" />

              {expandedId ? (
                <div className={styles.usageRecordsPanel}>
                  <h3 className={styles.sectionTitle}>使用记录</h3>
                  {usageRecords[expandedId] === undefined ? (
                    <p className={styles.hint}>加载中…</p>
                  ) : usageRecords[expandedId]!.length === 0 ? (
                    <p className={styles.hint}>这个邀请码还没有人使用过</p>
                  ) : (
                    <ul className={styles.usageList}>
                      {usageRecords[expandedId]!.map((r) => (
                        <li key={r.id}>
                          {r.usedByMemberName} · {formatDateTime(r.usedAt)}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}
            </>
          )}

          {exhaustedDemoCode ? (
            <div className={styles.section}>
              <h2 className={styles.sectionTitle}>边界场景演示</h2>
              <div className={styles.boundaryHint}>
                邀请码 {exhaustedDemoCode.codeValue} 已用尽（{INVITE_CODE_STATUS_LABEL.exhausted}），列表中该行已不再展示
                "作废"按钮。此处仍保留一个真实请求入口，用于验证后端对"作废已终态邀请码"的拦截行为。
                <div style={{ marginTop: 8 }}>
                  <Button variant="secondary" disabled={demoBusy} onClick={() => void handleBoundaryDemo()}>
                    {demoBusy ? "请求中…" : "尝试作废这个已用尽的邀请码（预期被拒绝）"}
                  </Button>
                </div>
                {demoResult ? (
                  <p className={demoResult.ok ? styles.hint : styles.errorText} style={{ marginTop: 8 }}>
                    {demoResult.text}
                  </p>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
