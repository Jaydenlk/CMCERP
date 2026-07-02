// packages/field-types：飞书多维表格字段类型对照定义，前后端共享的唯一事实源。
//
// 依据：《数据模型》§0 类型对照表（`E:\Agent program\CMC_ERP\docs\04-数据模型.md` §0）。
// 红线（T01 禁止触碰清单，逐字）：本包只落地类型对照表中的"类型代码"
// （`TXT-S`/`NUM`/`ENUM-1`/...）对应的 TS 类型别名/工具类型，不得提前定义
// 具体业务枚举值（如 `Task.status` 的枚举）——业务枚举值归属各业务任务，
// 在各自的实体/DTO 定义处通过本包导出的泛型工具类型（`Enum1<T>`/`EnumN<T>`）
// 传入具体字面量联合类型。

/** `TXT-S`：单行文本（短文本，业务层自行约束长度上限） */
export type TxtS = string;

/** `TXT-L`：多行文本 */
export type TxtL = string;

/** `NUM`：数字 */
export type Num = number;

/**
 * `ENUM-1`：单选。TS 侧为字面量联合类型；具体枚举值由业务模块在使用处通过
 * 泛型参数传入（如 `Enum1<'active' | 'on_leave'>`），本包不预置任何业务枚举值。
 */
export type Enum1<TValue extends string = string> = TValue;

/**
 * `ENUM-N`：多选。TS 侧为字符串数组；具体枚举值同 `Enum1`，由业务模块传入。
 */
export type EnumN<TValue extends string = string> = TValue[];

/** `DATE`：日期，仅日期精度（不含时间） */
export type DateOnly = Date;

/** `DATETIME`：日期（含时间），精确到小时/分钟 */
export type DateTime = Date;

/** `BOOL`：复选框 */
export type Bool = boolean;

/** `PERSON`：人员（单选人员），外键指向 `Member.id` */
export type Person = string;

/** `PERSON-N`：人员（多选人员），外键多对多指向 `Member.id` */
export type PersonN = string[];

/** `ATTACH`：附件引用（存储对象 key 数组），实际二进制走对象存储，本类型仅存引用 */
export type Attach = string[];

/** `URL`：超链接，字符串需经 URL 格式校验（校验逻辑由业务层实现） */
export type Url = string;

/** `PHONE`：电话号码，需经 E.164 或国内手机号格式校验（校验逻辑由业务层实现） */
export type Phone = string;

/** `RATING`：评分，0-5 整数 */
export type Rating = number;

/** `LINK`：关联记录（单向或双向关联），外键引用其他实体 `id` */
export type Link = string;

/**
 * `LOOKUP`：查找引用，计算属性、不落库，由关联记录带出；不作为可写字段。
 * 泛型参数为该查找引用实际派生出的值类型，默认 `unknown`。
 */
export type Lookup<TValue = unknown> = TValue;

/** `AUTO-NO`：自动编号，服务端生成的业务编号 */
export type AutoNo = string;

/**
 * `JSON-DEGRADE`：对应 `jsonb`，飞书无直接对应字段类型，同步到飞书时降级为
 * "多行文本存 JSON 字符串"。任何使用此类型的字段，其所属模块 `README.md`
 * 必须标注 `[能力缺口]`（依据《架构》§3.1 权限门槛处理第 2 条）。
 * 泛型参数为该字段实际承载的 JSON 结构类型，默认 `unknown`。
 */
export type JsonDegrade<TValue = unknown> = TValue;

/**
 * 《数据模型》§0 类型对照表全部类型代码的字符串字面量联合，
 * 供需要在运行时引用/校验类型代码取值的场景使用（如对照表一致性校验脚本）。
 */
export type FieldTypeCode =
  | "TXT-S"
  | "TXT-L"
  | "NUM"
  | "ENUM-1"
  | "ENUM-N"
  | "DATE"
  | "DATETIME"
  | "BOOL"
  | "PERSON"
  | "PERSON-N"
  | "ATTACH"
  | "URL"
  | "PHONE"
  | "RATING"
  | "LINK"
  | "LOOKUP"
  | "AUTO-NO"
  | "JSON-DEGRADE";
