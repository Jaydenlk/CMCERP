"use client";

// 借还审批队列 —— 《任务卡》T21 交付物。
//
// 设计诊断（frontend-logic-design L0 概览层 + ui-ux-pro-max）：本页只展示
// `pending_approval`（高价值设备）队列，卡片提供"通过/驳回"一键确定性操作
// （反模式3规避：复杂表单——上传照片/签字——发生在申请提交阶段，不在本页重复）。
// 查看领用凭证（照片/签字）走"查看凭证"链接在同一卡片内展开，不跳转（L0 内
// 允许查看只读证据，属于"确定性操作"的信息前提，不算深层管理操作）。
//
// trap-6（任务卡硬约束，本页是两套状态机唯一都会出现的页面，必须格外小心）：
// - 卡片展示的 Badge 全部来自 `BORROW_RECORD_STATUS_LABEL`（BorrowRecord.status：
//   待审批/已批准/领用中/已归还/已逾期/已驳回），**不使用** `EQUIPMENT_STATUS_LABEL`。
// - 下方"低价值设备"提示区展示的是 `EquipmentCategory.tier`（分级，静态配置），
//   与 BorrowRecord.status 是完全不同的字段，两个概念在文案上分开表述
//   （"这个设备是一键借还的"指分级，不是在描述某条借还记录当前处于什么状态）。
//
// 边界场景（任务卡 step 4 逐字）：对低价值（一键借还）设备误调用审批端点 →
// 系统提示"不需要审批"。本页队列本身只会聚合 `pending_approval` 记录（低价值
// 设备一键借还不会进入这个状态，见 `mock-equipment-data.ts` br-002 数据注释），
// 因此边界场景无法从"点击本页卡片"触发——为了让 Phase-2 Playwright 走查能真实
// 复现这条边界（而不是"因为 UI 从不暴露入口所以永远测不到"），本页保留一个
// "低价值设备清单"信息区，其"尝试审批"按钮会真实调用
// `/api/equipment/borrow-records/:id/approve`（用低价值设备已有的 picked_up
// 记录 id）来复现后端 422 拒绝 + 文案，而不是前端假装拦截（同 T14 对
// "已完成任务仍可点编辑"的处理原则：真交互、真请求、真拒绝）。
import { useEffect, useState } from "react";
import { Badge, Board, Button } from "@mediahub/ui-desktop";
import type { MockBorrowRecord, MockEquipment, MockEquipmentCategory } from "../../../../lib/mock-equipment-data";
import { BORROW_RECORD_STATUS_LABEL, EQUIPMENT_TIER_LABEL } from "../../../../lib/mock-equipment-types";
import styles from "./borrow-records.module.css";

interface PendingBorrowApprovalItem {
  record: MockBorrowRecord;
  equipment: MockEquipment;
  category: MockEquipmentCategory | null;
}

/** 低价值一键借还设备的已有记录（用于边界场景"误调审批端点"演示，见页面头注释）。 */
const LOW_VALUE_DEMO_RECORD_ID = "br-002";
const LOW_VALUE_DEMO_EQUIPMENT_LABEL = "曼富图三脚架（低价值·一键借还）";

export default function BorrowApprovalQueuePage(): React.ReactElement {
  const [items, setItems] = useState<PendingBorrowApprovalItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  async function load(): Promise<void> {
    setLoading(true);
    const res = await fetch("/api/equipment/approvals");
    if (res.status === 403) {
      setForbidden(true);
      setLoading(false);
      return;
    }
    const body = await res.json();
    setItems(body.data ?? []);
    setForbidden(false);
    setLoading(false);
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleDecision(recordId: string, decision: "approve" | "reject"): Promise<void> {
    setBusyId(recordId);
    setMessage(null);
    const res = await fetch(`/api/equipment/borrow-records/${recordId}/${decision}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: decision === "reject" ? JSON.stringify({ reason: "设备当前有更高优先级用途" }) : undefined,
    });
    const body = await res.json();
    if (!res.ok) {
      setMessage({ tone: "error", text: body.error?.message ?? "操作失败" });
      setBusyId(null);
      return;
    }
    setMessage({ tone: "success", text: decision === "approve" ? "已批准，等待借用人领用确认" : "已驳回申请" });
    setBusyId(null);
    void load();
  }

  /** 边界场景演示：对低价值设备的既有借还记录误调审批端点。 */
  async function handleBoundaryDemo(): Promise<void> {
    setBusyId(LOW_VALUE_DEMO_RECORD_ID);
    setMessage(null);
    const res = await fetch(`/api/equipment/borrow-records/${LOW_VALUE_DEMO_RECORD_ID}/approve`, {
      method: "POST",
    });
    const body = await res.json();
    setMessage({
      tone: res.ok ? "success" : "error",
      text: res.ok ? "（不应发生）审批被放行" : body.error?.message ?? "操作失败",
    });
    setBusyId(null);
  }

  return (
    <div className={styles.container}>
      <h1 className={styles.title}>借还审批队列</h1>
      <p className={styles.hint}>仅高价值设备需要审批 · 领用/归还核验独立于本队列，见设备台账行内操作</p>

      {message ? (
        <div className={styles.messageBanner} data-tone={message.tone} role="status">
          {message.text}
        </div>
      ) : null}

      {forbidden ? (
        <div className={styles.messageBanner} data-tone="error" role="status">
          只有部长或器材管理员可以查看借还审批队列
        </div>
      ) : loading ? (
        <div className={styles.loading}>加载中…</div>
      ) : (
        <Board
          items={items}
          itemKey={(item) => item.record.id}
          emptyMessage="暂无待审批的借用申请"
          renderCard={(item) => (
            <div className={styles.card}>
              <div className={styles.cardHeader}>
                <span className={styles.assetNo}>{item.equipment.assetNo}</span>
                <Badge tone="warning">{BORROW_RECORD_STATUS_LABEL[item.record.status]}</Badge>
              </div>
              <h2 className={styles.cardTitle}>
                {item.equipment.name}
                {item.category ? <span> · {EQUIPMENT_TIER_LABEL[item.category.tier]}</span> : null}
              </h2>
              <p className={styles.metaRow}>
                借用时段：{formatRange(item.record.requestedStartAt, item.record.requestedEndAt)}
              </p>
              {expandedId === item.record.id ? (
                <div className={styles.evidenceRow}>
                  {item.record.conditionPhotoAttachment ? (
                    <a className={styles.evidenceLink} href={item.record.conditionPhotoAttachment} target="_blank" rel="noreferrer">
                      查看状态照片
                    </a>
                  ) : (
                    <span className={styles.metaRow}>未上传状态照片</span>
                  )}
                  {item.record.signatureAttachment ? (
                    <a className={styles.evidenceLink} href={item.record.signatureAttachment} target="_blank" rel="noreferrer">
                      查看签字
                    </a>
                  ) : (
                    <span className={styles.metaRow}>未上传签字</span>
                  )}
                </div>
              ) : (
                <Button variant="ghost" onClick={() => setExpandedId(item.record.id)}>
                  查看照片/签字
                </Button>
              )}
              <div className={styles.cardActions}>
                <Button
                  variant="danger"
                  disabled={busyId === item.record.id}
                  onClick={() => void handleDecision(item.record.id, "reject")}
                >
                  驳回
                </Button>
                <Button
                  variant="primary"
                  disabled={busyId === item.record.id}
                  onClick={() => void handleDecision(item.record.id, "approve")}
                >
                  {busyId === item.record.id ? "处理中…" : "审批通过"}
                </Button>
              </div>
            </div>
          )}
        />
      )}

      <div className={styles.section}>
        <h2 className={styles.sectionTitle}>低价值设备（一键借还，免审批）</h2>
        <div className={styles.lowValueHint}>
          {LOW_VALUE_DEMO_EQUIPMENT_LABEL} 已由借用人一键借还完成领用，不会出现在上方审批队列。
          <div style={{ marginTop: 8 }}>
            <Button
              variant="secondary"
              disabled={busyId === LOW_VALUE_DEMO_RECORD_ID}
              onClick={() => void handleBoundaryDemo()}
            >
              {busyId === LOW_VALUE_DEMO_RECORD_ID ? "请求中…" : "尝试对此设备发起审批（预期被拒绝）"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function formatRange(startIso: string, endIso: string): string {
  const s = new Date(startIso);
  const e = new Date(endIso);
  const fmt = (d: Date) => `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${fmt(s)} - ${fmt(e)}`;
}
