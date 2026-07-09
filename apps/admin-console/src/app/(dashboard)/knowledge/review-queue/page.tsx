"use client";

// 发布审核队列 —— 《任务卡》T27 交付物（正常流程 step④"知识库审核一篇待审
// 文档通过"）。
//
// 设计判断（frontend-logic-design L0 概览层，同 `approvals/page.tsx`（T14）
// 既定"Board 卡片队列"模式）：待审文档以卡片队列展示，每张卡片提供"通过/
// 驳回"一键确定性操作（L0 层允许的操作类型），不塞入完整正文编辑（复杂
// 操作留给详情页 `/knowledge/:id`，Board 卡片只做摘要+决策）。
//
// 权限：`DH+`——干事访问本页看到的是空队列（mock BFF `listPendingReviewItems()`
// 对非 DH+ 直接返回空数组，非 403），因为"审核队列为空"对干事而言是真实业务
// 结果（干事本就没有可审核的项，不是被拦截），与 draft 详情页 403 拦截语义
// 不同——同一模块内两种不同的"看不到"必须用不同的 UI 语言表达，不能混用。
import { useCallback, useEffect, useState } from "react";
import { Badge, Board, Button } from "@mediahub/ui-desktop";
import type { MockKnowledgeItem, MockKnowledgeItemType } from "../../../../lib/mock-knowledge-data";
import { KnowledgeTabs } from "../KnowledgeTabs";
import styles from "../knowledge.module.css";
import cardStyles from "./review-queue.module.css";

const TYPE_LABEL: Record<MockKnowledgeItemType, string> = {
  sop: "SOP",
  tutorial: "教程",
  portfolio: "作品",
  daily_digest: "日报",
};

export default function KnowledgeReviewQueuePage(): React.ReactElement {
  const [items, setItems] = useState<MockKnowledgeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionMessage, setActionMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await fetch("/api/knowledge/review-queue");
    const body = await res.json();
    setItems(body.data ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleDecision(id: string, decision: "approved" | "rejected"): Promise<void> {
    setActionMessage(null);
    setBusyId(id);
    const res = await fetch(`/api/knowledge/items/${id}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    });
    const body = await res.json();
    setBusyId(null);
    if (!res.ok) {
      setActionMessage({ tone: "error", text: body.error?.message ?? "操作失败" });
      return;
    }
    setActionMessage({
      tone: "success",
      text: decision === "approved" ? "已通过，文档已发布" : "已驳回，退回草稿状态",
    });
    void load();
  }

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>知识库</h1>
        <p className={styles.subtitle}>SOP · 教程 · 作品/素材库，支持全文搜索</p>
      </div>

      <KnowledgeTabs />

      {actionMessage ? (
        <div className={actionMessage.tone === "error" ? styles.errorBanner : styles.messageBanner} role="alert">
          {actionMessage.text}
        </div>
      ) : null}

      {loading ? (
        <div className={styles.loading}>加载中…</div>
      ) : (
        <Board
          items={items}
          itemKey={(item) => item.id}
          emptyMessage="暂无待审核文档"
          renderCard={(item) => (
            <div className={cardStyles.reviewCard}>
              <div className={cardStyles.reviewCardHeader}>
                <div>
                  <p className={cardStyles.reviewCardTitle}>{item.title}</p>
                  <p className={cardStyles.reviewCardMeta}>{TYPE_LABEL[item.itemType]}</p>
                </div>
                <Badge tone="danger">重要</Badge>
              </div>
              <p className={cardStyles.reviewCardSummary}>{item.contentSummary ?? "暂无摘要"}</p>
              <div className={cardStyles.reviewActions}>
                <Button
                  variant="primary"
                  disabled={busyId === item.id}
                  onClick={() => void handleDecision(item.id, "approved")}
                >
                  通过
                </Button>
                <Button
                  variant="danger"
                  disabled={busyId === item.id}
                  onClick={() => void handleDecision(item.id, "rejected")}
                >
                  驳回
                </Button>
              </div>
            </div>
          )}
        />
      )}
    </div>
  );
}
