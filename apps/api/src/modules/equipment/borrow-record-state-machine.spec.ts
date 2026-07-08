// `borrow-record-state-machine.spec.ts` — `BorrowRecord.status` 状态机守卫
// 单测（《数据模型》§7.3.1，trap-6：与 `equipment-status.util.ts` 互不导入）。
import {
  assertBorrowRecordStatusTransitionLegal,
  IllegalBorrowRecordStatusTransitionError,
} from "./borrow-record-state-machine";

describe("assertBorrowRecordStatusTransitionLegal", () => {
  it("低价值：picked_up -> returned 合法", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("picked_up", "returned"),
    ).not.toThrow();
  });

  it("高价值：pending_approval -> approved 合法", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("pending_approval", "approved"),
    ).not.toThrow();
  });

  it("高价值：approved -> picked_up 合法（领用确认）", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("approved", "picked_up"),
    ).not.toThrow();
  });

  it("高价值：pending_approval -> rejected 合法（驳回，终态）", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("pending_approval", "rejected"),
    ).not.toThrow();
  });

  it("任一分支：picked_up -> overdue 合法（超期未还）", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("picked_up", "overdue"),
    ).not.toThrow();
  });

  it("任一分支：overdue -> returned 合法（补办归还）", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("overdue", "returned"),
    ).not.toThrow();
  });

  it("rejected -> approved 非法（终态）", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("rejected", "approved"),
    ).toThrow(IllegalBorrowRecordStatusTransitionError);
  });

  it("returned -> picked_up 非法（终态）", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("returned", "picked_up"),
    ).toThrow(IllegalBorrowRecordStatusTransitionError);
  });

  it("pending_approval -> picked_up 非法（未经审批不可直接领用）", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("pending_approval", "picked_up"),
    ).toThrow(IllegalBorrowRecordStatusTransitionError);
  });

  it("approved -> rejected 非法（已通过不可再驳回）", () => {
    expect(() =>
      assertBorrowRecordStatusTransitionLegal("approved", "rejected"),
    ).toThrow(IllegalBorrowRecordStatusTransitionError);
  });
});
