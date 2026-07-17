// 单轮询者租约 — W1 硬约束"每个 bot_token 只能有一个轮询者"（leader 实测：
// 两个进程抢同一 token 会随机分走消息，docs/26 任务书原文）。
//
// 复用 ANN-2 已落地的 claim-lease 模式（`claimedBy`/`leaseUntil` 字段 + 原子
// `UPDATE ... WHERE` 抢占，docs/17d §6.2/§9），字段直接落在
// `member_wechat_bindings` 行本身（`pollerLeaseOwner`/`pollerLeaseExpiresAt`），
// 未新造 Redis 锁——一个绑定本来就只对应一条轮询流，租约状态天然属于该行，
// 用 Postgres 行级原子 `UPDATE` 表达比引入第二套锁存储更简单（KISS）。
//
// 抢占条件：租约当前为空、已过期、或已被同一 owner 持有（续租）——三者任一
// 成立才允许写入；否则 `affected=0`，调用方必须放弃本次抢占，不得强行发起
// 第二条轮询（见 `wechat-longpoll-worker.service.ts`）。
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";

/** 租约时长——需覆盖单次 `getUpdates` 长轮询的最长 hold 时间（35s）并留出
 * 续租调用往返余量，取 90 秒（worker 每轮迭代都会续租，正常运行时租约
 * 不会真的过期；只有持有者进程异常终止未释放时，这个窗口决定另一个进程
 * 最多要等多久才能接手）。 */
export const POLLER_LEASE_SECONDS = 90;

@Injectable()
export class WechatPollLeaseService {
  constructor(
    @InjectRepository(MemberWechatBinding)
    private readonly bindingRepo: Repository<MemberWechatBinding>,
  ) {}

  /**
   * 原子抢占（或续租）指定绑定的轮询租约。返回 `true`=抢占成功，调用方获得
   * 本次迭代的轮询资格；`false`=另一个 owner 正持有未过期租约，调用方必须
   * 放弃，不得继续发起 `getUpdates`。
   */
  async claim(bindingId: string, ownerId: string, leaseSeconds = POLLER_LEASE_SECONDS): Promise<boolean> {
    if (!Number.isInteger(leaseSeconds) || leaseSeconds <= 0) {
      throw new Error("leaseSeconds 必须是正整数");
    }
    const result = await this.bindingRepo
      .createQueryBuilder()
      .update(MemberWechatBinding)
      .set({
        pollerLeaseOwner: ownerId,
        pollerLeaseExpiresAt: () => `now() + interval '${leaseSeconds} seconds'`,
      })
      .where("id = :id", { id: bindingId })
      .andWhere("status = 'ACTIVE'")
      .andWhere(
        '("pollerLeaseOwner" IS NULL OR "pollerLeaseExpiresAt" < now() OR "pollerLeaseOwner" = :ownerId)',
        { ownerId },
      )
      .execute();
    return (result.affected ?? 0) > 0;
  }

  /** 仅释放自己持有的租约（`WHERE pollerLeaseOwner = :ownerId`）——防止释放
   * 逻辑意外清空别的 owner 刚刚抢到的新租约（如释放调用延迟到达时）。 */
  async release(bindingId: string, ownerId: string): Promise<void> {
    await this.bindingRepo
      .createQueryBuilder()
      .update(MemberWechatBinding)
      .set({ pollerLeaseOwner: null, pollerLeaseExpiresAt: null })
      .where("id = :id", { id: bindingId })
      .andWhere('"pollerLeaseOwner" = :ownerId', { ownerId })
      .execute();
  }
}
