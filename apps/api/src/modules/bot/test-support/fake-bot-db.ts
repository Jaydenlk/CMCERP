// `orchestrator.spec.ts` 专用测试替身 — 不接入真实 Postgres，与
// `../../notification/test-support/fake-notification-db.ts`/
// `../../task/test-support/fake-task-db.ts` 同一设计思路：独立成一份
// 自包含文件，覆盖 `OrchestratorService` 实际调用到的仓储方法面
// （`find`/`findOne`/`findOneBy`/`create`/`save`/`update`）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { ConversationSession } from "../entities/conversation-session.entity";
import { ConversationMessage } from "../entities/conversation-message.entity";
import { BotActionLog } from "../entities/bot-action-log.entity";
import { Delegation } from "../delegation/entities/delegation.entity";
// W2（docs/26 §5 生活化只读接入大脑）：`OrchestratorService.resolveMember()`
// 微信通道分支需要 `MemberWechatBinding` 假仓储，同 `delegations` 数组一样
// 的既有扩展手法（T48b 注释"供…组装共享数据的集成 harness"）。
import { MemberWechatBinding } from "../../im-gateway/wechat/entities/member-wechat-binding.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null || row[key] === undefined;
      }
      throw new Error(`FakeBotDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeBotDb {
  members: Member[] = [];
  imAccountBindings: ImAccountBinding[] = [];
  sessions: ConversationSession[] = [];
  messages: ConversationMessage[] = [];
  actionLogs: BotActionLog[] = [];
  /** T48b：`DelegationService`/`DelegationOrchestratorService` 共用同一份
   * 假仓储，供 `delegation-orchestration.spec.ts` 组装
   * `OrchestratorService`+`DelegationOrchestratorService` 共享数据的集成
   * harness（同本文件既有 `members`/`sessions` 等数组的一贯手法）。 */
  delegations: Delegation[] = [];
  /** W2：微信通道 `resolveMember()` 分支的假仓储，见文件头注释。 */
  wechatBindings: MemberWechatBinding[] = [];
}

/** 与 TypeORM `UpdateResult` 对齐的最小子集——`OrchestratorService.updateIfStatus()` 依赖 `.affected` 判断条件更新是否命中（T28 返修：确认卡片二次交互原子化）。 */
export interface FakeUpdateResult {
  affected: number;
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T>; order?: Record<string, "ASC" | "DESC"> }): Promise<T[]>;
  findOne(opts: { where: Partial<T> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
  update(criteria: Partial<T>, patch: Partial<T>): Promise<FakeUpdateResult>;
}

export function makeFakeRepo<T extends { id: string }>(store: T[]): FakeRepo<T> {
  return {
    async find(opts = {}) {
      let rows = store.filter((row) => matchesPartial(row, opts.where ?? ({} as Partial<T>)));
      const orderEntries = opts.order ? Object.entries(opts.order) : [];
      if (orderEntries.length > 0) {
        const [field, direction] = orderEntries[0] as [string, "ASC" | "DESC"];
        rows = rows.slice().sort((a, b) => {
          const av = (a as unknown as Record<string, unknown>)[field];
          const bv = (b as unknown as Record<string, unknown>)[field];
          const cmp = String(av).localeCompare(String(bv));
          return direction === "DESC" ? -cmp : cmp;
        });
      }
      return rows;
    },
    async findOne(opts) {
      return store.find((row) => matchesPartial(row, opts.where)) ?? null;
    },
    async findOneBy(where) {
      return store.find((row) => matchesPartial(row, where)) ?? null;
    },
    create(data) {
      return {
        id: randomUUID(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      } as unknown as T;
    },
    async save(entity) {
      const idx = store.findIndex((row) => row.id === entity.id);
      if (idx >= 0) {
        store[idx] = entity;
      } else {
        store.push(entity);
      }
      return entity;
    },
    async update(criteria, patch) {
      // 真实 TypeORM `Repository.update(criteria, patch)` 的 `criteria`
      // 是 WHERE 条件（可含多字段，如 `{id, status}` 条件更新），会更新
      // 所有匹配行；`matchesPartial` 天然支持多字段精确匹配（用于模拟
      // T28 返修新增的 `updateIfStatus()` 条件更新语义）。
      let affected = 0;
      store.forEach((row, idx) => {
        if (matchesPartial(row, criteria)) {
          store[idx] = { ...row, ...patch } as T;
          affected += 1;
        }
      });
      return { affected };
    },
  };
}
