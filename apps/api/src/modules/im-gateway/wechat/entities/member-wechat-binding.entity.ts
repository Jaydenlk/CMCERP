// `MemberWechatBinding`（成员 ↔ 微信个人号 ClawBot 绑定）实体 — W1。
//
// **为什么不复用 `ImAccountBinding`（`org/entities/im-account-binding.entity.ts`）**：
// 1. 产品语义不同：`ImAccountBinding` 是"组织级 IM 渠道"绑定（飞书/钉钉/企微，
//    一个成员一个渠道一条身份映射，不持有渠道凭据本身——鉴权凭据是应用级
//    `appId`/`appSecret`，存在 `.env`）。微信个人号 ClawBot 是**每人一个专属
//    bot**（W0 真机实测确认 1:1），每条绑定**必须持有一份成员专属的敏感凭据**
//    （`bot_token`，等于替成员保管其微信登录态）——这是 `ImAccountBinding`
//    完全没有的字段维度，硬塞进去会污染该表的既有查询假设与索引设计。
// 2. trap-5 纪律延续（《任务卡》§0.3"同名不同义"）：渠道枚举各自独立，微信
//    个人号绑定不是 `ImAccountBinding.imChannel` 的第四个值，是独立新实体。
// 3. 状态机语义不同：`ImAccountBinding` 无状态机（绑定即生效）；本实体需要
//    表达"扫码即绑定"后的生命周期（生效中/已解绑）+ 长轮询编排所需的运行期
//    字段（游标/轮询者租约/-14 冷却截止时间），这些字段对飞书/钉钉/企微
//    完全无意义。
//
// **绑定模型（扫码即绑定，非绑定码两步确认）**：docs/27 §2.-1"架构纠正"——
// ClawBot 是 1:1 专属（bot 只服务创建者），成员在 MediaHub 登录态下扫码，
// 服务端从 `get_qrcode_status` 的 `confirmed` 响应里拿到 `bot_token` +
// `ilink_user_id`，当场知道这个 bot 属于哪个 `Member`（发起扫码会话时已携带
// `memberId`）——不需要加好友/绑定码/群，见 `wechat-binding.service.ts`。
//
// **唯一性（1:1，双向）**：
//   - 一个微信号（`wechatUserId`）同时只能绑定一个生效中的 `Member`
//     （`idx_member_wechat_bindings_wechat_user_active` 部分唯一索引）。
//   - 一个 `Member` 同时只能有一个生效中的微信绑定
//     （`idx_member_wechat_bindings_member_active` 部分唯一索引）。
//   两条约束都只约束 `status='ACTIVE'` 的行——`REVOKED` 历史行允许任意重复
//   （审计留痕，同一微信号/成员可以反复解绑重绑）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { Member } from "../../../org/entities/member.entity";

/**
 * 两态：`ACTIVE`=当前生效（工作线程应为其维持长轮询）、`REVOKED`=已解绑
 * （历史行，供审计与"该微信号/成员此前绑过谁"排查，不参与运行期轮询）。
 * 不设"待确认"中间态——"扫码即绑定"是原子的（`get_qrcode_status` 返回
 * `confirmed` 这一步本身已经是微信侧确认 + 携带 MediaHub 登录态即 ERP 侧
 * 确认，不需要旧"绑定码两步确认"设计里的 `PENDING_*` 过渡态，见
 * docs/27 §2.-1 对 docs/26 原六态设计的推翻）。
 */
export type MemberWechatBindingStatus = "ACTIVE" | "REVOKED";

@Entity("member_wechat_bindings")
@Index("idx_member_wechat_bindings_wechat_user_active", ["wechatUserId"], {
  unique: true,
  where: "\"status\" = 'ACTIVE'",
})
@Index("idx_member_wechat_bindings_member_active", ["memberId"], {
  unique: true,
  where: "\"status\" = 'ACTIVE'",
})
export class MemberWechatBinding {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  /** 单向关系，故意不在 `Member` 实体上补反向 `@OneToMany`——`entities.ts`
   * 头部注释记录过"任何装配 Member 的模块隐式要求其反向关系链一并加载"的
   * 历史事故，本卡不给全仓装配 Member 的既有模块（数量众多）新增一个必须
   * 同步登记的依赖面，单向 `@ManyToOne` 已完整表达业务语义。 */
  @ManyToOne(() => Member, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  /** 即 `ilink_user_id`（形如 `xxx@im.wechat`），扫码即绑定的稳定锚点
   * （W0 真机实测：同一微信号三次扫码 `ilink_user_id` 完全一致）。 */
  @Column({ type: "varchar", length: 150 })
  wechatUserId!: string;

  /** AES-256-GCM 加密后的 `bot_token`（base64 blob，见 `bot-token-cipher.ts`）。
   * 明文 `bot_token` 禁止出现在本实体任何字段、日志或异常信息中。 */
  @Column({ type: "text" })
  botTokenCiphertext!: string;

  /** IDC 重定向后服务端下发的专属 baseUrl（`get_qrcode_status`/`confirmed`
   * 响应的 `baseurl` 字段）；为 `null` 时使用 `WECHAT_API_BASE_URL` 默认值。 */
  @Column({ type: "varchar", length: 255, nullable: true })
  apiBaseUrl!: string | null;

  @Column({
    type: "enum",
    enum: ["ACTIVE", "REVOKED"],
    enumName: "member_wechat_binding_status_enum",
    default: "ACTIVE",
  })
  status!: MemberWechatBindingStatus;

  /** `getUpdates` 的 `get_updates_buf` 游标，持久化在绑定行上（不用内存变量/
   * 全局单行配置表——每个绑定就是独立一条轮询流，游标天然属于该行，禁止
   * 进程重启后从空游标重新开始，见 `wechat-longpoll-worker.service.ts`）。 */
  @Column({ type: "text", default: "" })
  getUpdatesCursor!: string;

  /** -14（bot_token/会话过期）冷却截止时间——官方客户端策略=冷却 1 小时后
   * 用同一 token 直接重试（无 refresh 端点），本字段持久化冷却截止时刻，
   * 供 worker 重启后不丢失冷却状态。 */
  @Column({ type: "timestamptz", nullable: true })
  pollingPausedUntil!: Date | null;

  /**
   * "单轮询者"租约字段（DB 原子 claim-lease，同 ANN-2 `claimedBy`/`leaseUntil`
   * 既有模式，未新造 Redis 锁——docs/26 §6 已有先例"复用 ANN-2 claim-lease
   * 模式"）。任一进程要为本绑定发起长轮询前必须先原子抢占本字段（`UPDATE
   * ... WHERE pollerLeaseOwner IS NULL OR pollerLeaseExpiresAt < now() OR
   * pollerLeaseOwner = $self`），抢占失败必须放弃、不得强行发起第二条轮询
   * （leader 实测：两个进程抢同一 token 会随机分走消息）。
   */
  @Column({ type: "varchar", length: 100, nullable: true })
  pollerLeaseOwner!: string | null;

  @Column({ type: "timestamptz", nullable: true })
  pollerLeaseExpiresAt!: Date | null;

  @Column({ type: "timestamptz" })
  boundAt!: Date;

  @Column({ type: "timestamptz", nullable: true })
  revokedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
