"use client";

// 设备台账页 —— 《任务卡》T21 交付物。
//
// 设计诊断（frontend-logic-design + ui-ux-pro-max，任务卡 step 1 强制项）：
// - MECE 检查：设备台账表格的两个"状态类"列必须互斥——`分级`（EquipmentCategory.tier，
//   静态配置属性，不随借还变化）与`状态`（Equipment.status，随借还/维修动态变化）
//   是两个不同维度，各占一列，不得合并成一个 Badge（否则用户无法同时看清"这是不是
//   贵重设备"和"它现在能不能借"）。
// - 分级标注信息密度：高价值设备用 `danger` 色调徽标（视觉权重最高，提示"需要
//   走审批流程，别自行处置"），低价值用 `neutral` 色调（弱化，呼应其"一键借还"
//   的低摩擦定位）——色调差异编码"业务重要性"而非"当前是否异常"，与状态列的
//   `success`/`warning` 色调语义各自独立（ui-ux-pro-max `color-not-only`：色调
//   旁必须配文字，本页两列都用 Badge 组件，天然满足）。
// - trap-6（任务卡硬约束）：本页表格只展示 `Equipment.status`（可借用/已预留/
//   已借出/维修中/已报废），**不展示** `BorrowRecord.status`（待审批/已批准等）—
//   借还记录状态在借还审批队列页（`/equipment/borrow-records`）单独展示，两个
//   页面各自只用各自的 LABEL 映射，物理上不共享同一个 Badge 渲染路径。
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Table, type TableColumn } from "@mediahub/ui-desktop";
import type { MockEquipment } from "../../../lib/mock-equipment-data";
import {
  EQUIPMENT_STATUS_LABEL,
  EQUIPMENT_TIER_LABEL,
  type EquipmentStatus,
  type EquipmentTier,
} from "../../../lib/mock-equipment-types";
import styles from "./equipment.module.css";

interface CategoryOption {
  id: string;
  name: string;
  tier: EquipmentTier;
}

const STATUS_OPTIONS: { value: EquipmentStatus | ""; label: string }[] = [
  { value: "", label: "全部状态" },
  { value: "available", label: "可借用" },
  { value: "reserved", label: "已预留" },
  { value: "borrowed", label: "已借出" },
  { value: "maintenance", label: "维修中" },
  { value: "retired", label: "已报废" },
];

const EQUIPMENT_STATUS_TONE: Record<EquipmentStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  available: "success",
  reserved: "info",
  borrowed: "warning",
  maintenance: "danger",
  retired: "neutral",
};

const TIER_TONE: Record<EquipmentTier, "neutral" | "danger"> = {
  high_value: "danger",
  low_value: "neutral",
};

export default function EquipmentLedgerPage(): React.ReactElement {
  const router = useRouter();
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState<EquipmentStatus | "">("");
  const [equipment, setEquipment] = useState<MockEquipment[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/equipment/categories")
      .then((res) => res.json())
      .then((body) => setCategories(body.data ?? []));
  }, []);

  useEffect(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (categoryId) params.set("categoryId", categoryId);
    if (status) params.set("status", status);
    fetch(`/api/equipment?${params.toString()}`)
      .then((res) => res.json())
      .then((body) => setEquipment(body.data ?? []))
      .finally(() => setLoading(false));
  }, [categoryId, status]);

  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const highValueCount = useMemo(
    () => equipment.filter((e) => categoryById.get(e.categoryId)?.tier === "high_value").length,
    [equipment, categoryById],
  );

  const columns: TableColumn<MockEquipment>[] = useMemo(
    () => [
      { key: "assetNo", header: "编号", width: "130px", render: (e) => <span className={styles.assetNo}>{e.assetNo}</span> },
      { key: "name", header: "设备名称", render: (e) => e.name },
      {
        key: "category",
        header: "类别",
        width: "120px",
        render: (e) => categoryById.get(e.categoryId)?.name ?? "—",
      },
      {
        key: "tier",
        header: "分级",
        width: "110px",
        render: (e) => {
          const tier = categoryById.get(e.categoryId)?.tier;
          if (!tier) return "—";
          return <Badge tone={TIER_TONE[tier]}>{EQUIPMENT_TIER_LABEL[tier]}</Badge>;
        },
      },
      {
        key: "status",
        header: "设备状态",
        width: "110px",
        render: (e) => <Badge tone={EQUIPMENT_STATUS_TONE[e.status]}>{EQUIPMENT_STATUS_LABEL[e.status]}</Badge>,
      },
      { key: "location", header: "位置", width: "120px", render: (e) => e.location ?? "—" },
    ],
    [categoryById],
  );

  return (
    <div className={styles.container}>
      <div className={styles.header}>
        <h1 className={styles.title}>设备台账</h1>
      </div>
      <p className={styles.hint}>
        分级标注区分高价值（借用需审批+影像/签字）与低价值（一键借还）设备 · 详见借还审批队列
      </p>

      <div className={styles.summaryRow}>
        <div className={styles.summaryCard}>
          <div className={styles.summaryLabel}>设备总数</div>
          <div className={styles.summaryValue}>{equipment.length}</div>
        </div>
        <div className={styles.summaryCard}>
          <div className={styles.summaryLabel}>高价值设备</div>
          <div className={styles.summaryValue}>{highValueCount}</div>
        </div>
        <div className={styles.summaryCard}>
          <div className={styles.summaryLabel}>可借用</div>
          <div className={styles.summaryValue}>{equipment.filter((e) => e.status === "available").length}</div>
        </div>
      </div>

      <div className={styles.filters}>
        <label className={styles.filterField}>
          <span>类别</span>
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            <option value="">全部类别</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}（{EQUIPMENT_TIER_LABEL[c.tier]}）
              </option>
            ))}
          </select>
        </label>
        <label className={styles.filterField}>
          <span>设备状态</span>
          <select value={status} onChange={(e) => setStatus(e.target.value as EquipmentStatus | "")}>
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {loading ? (
        <div className={styles.loading}>加载中…</div>
      ) : (
        <Table
          columns={columns}
          rows={equipment}
          rowKey={(e) => e.id}
          onRowClick={(e) => router.push(`/equipment/borrow-records?equipmentId=${e.id}`)}
          emptyMessage="没有符合条件的设备"
        />
      )}
    </div>
  );
}
