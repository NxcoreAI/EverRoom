/**
 * FA 数据 MCP 工具的定义，和参数校验。
 * 定义用普通的 JSON Schema 写：发给模型的就是这一份，不再转一道。
 * 校验用 ajv，出错时给模型一句中文说明。
 */
import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import type { FaMcpCaller } from "./scope.js";
import type { FaMcpResult } from "./result.js";

export interface FaMcpTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  /** 只读工具：不改数据，注解里标 readOnlyHint，可以并行调用。 */
  readonly readOnly: boolean;
  /** 只给总助手和本机客户端：项目对话里不出现。 */
  readonly generalOnly?: boolean;
  /** 只往里加、不改也不删已有记录的工具。注解里 destructiveHint 是 false。 */
  readonly additive?: boolean;
  readonly execute: (args: Record<string, unknown>, caller: FaMcpCaller) => Promise<FaMcpResult>;
}

export type JsonSchema = Record<string, unknown>;

/* 写参数定义的几个小函数。每个参数都带 description。 */

export const text = (description: string, extra: JsonSchema = {}): JsonSchema => ({ type: "string", description, ...extra });

export const integer = (description: string, extra: JsonSchema = {}): JsonSchema => ({ type: "integer", description, ...extra });

export const flag = (description: string): JsonSchema => ({ type: "boolean", description });

export const enumeration = (description: string, values: readonly string[]): JsonSchema => ({ type: "string", description, enum: [...values] });

/** 可以给 null。 */
export const nullable = (schema: JsonSchema): JsonSchema => ({ ...schema, type: [schema.type as string, "null"] });

export const list = (description: string, items: JsonSchema, extra: JsonSchema = {}): JsonSchema => ({
  type: "array", description, items, ...extra,
});

export const object = (description: string, properties?: Record<string, JsonSchema>, required?: readonly string[]): JsonSchema => ({
  type: "object",
  description,
  ...(properties ? { properties } : { additionalProperties: true }),
  ...(required ? { required: [...required] } : {}),
});

export const uuid = (description: string): JsonSchema => text(description, { format: "uuid" });

export const date = (description: string): JsonSchema => text(description, { format: "date" });

export const dateTime = (description: string): JsonSchema => text(description, { format: "date-time" });

const RESOURCE_DESCRIPTION = "资源名，例如 deals（项目）、deal_todos（待办）。全部名称见 fa_guide 的 start 篇。";

export const resourceArg = text(RESOURCE_DESCRIPTION);
export const optionalResourceArg = text(RESOURCE_DESCRIPTION);

/** 定义一个工具：补上 JSON Schema 的外壳。 */
export function defineTool(input: {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly params: Record<string, JsonSchema>;
  readonly required?: readonly string[];
  readonly readOnly?: boolean;
  readonly generalOnly?: boolean;
  readonly additive?: boolean;
  readonly execute: (args: Record<string, unknown>, caller: FaMcpCaller) => Promise<FaMcpResult>;
}): FaMcpTool {
  return {
    name: input.name,
    title: input.title,
    description: input.description,
    inputSchema: {
      type: "object",
      properties: input.params,
      ...(input.required && input.required.length > 0 ? { required: [...input.required] } : {}),
      additionalProperties: false,
    },
    readOnly: input.readOnly === true,
    ...(input.generalOnly ? { generalOnly: true } : {}),
    ...(input.additive ? { additive: true } : {}),
    execute: input.execute,
  };
}

/* ── 参数校验 ── */

// verbose：错误里带上出错的那一段定义，写中文说明时要看它。
const ajv = new Ajv({ strict: false, allErrors: true, coerceTypes: true, verbose: true });
// @ts-expect-error CJS 包在 NodeNext 下默认导入被推断为模块命名空间，运行时正常
addFormats(ajv);
const validators = new Map<string, ValidateFunction>();

/** ajv 的错误里，格式和类型是用英文写的。这里换成给模型看的说法。 */
const TYPE_WORDS: Readonly<Record<string, string>> = {
  string: "一段文字", integer: "整数", number: "数字", boolean: "true 或 false", null: "null", array: "一个数组", object: "一个对象",
};
const FORMAT_WORDS: Readonly<Record<string, string>> = {
  date: "要是 YYYY-MM-DD 格式的日期",
  "date-time": "要是带时区的时间，例如 2026-01-05T14:00:00+08:00",
  uuid: "要是 uuid",
};

/** 出错的参数叫什么。数组里的一项说成“某某的第几项”。 */
function nameOf(error: ErrorObject): string {
  const path = error.instancePath.split("/").filter(Boolean);
  if (path.length === 0) return "参数";
  if (path.length === 1) return path[0]!;
  const index = Number(path[path.length - 1]);
  return Number.isInteger(index) ? `${path[path.length - 2]!} 的第 ${String(index + 1)} 项` : path[path.length - 1]!;
}

/** 把 ajv 的第一条错误写成给模型看的一句话。 */
export function messageOf(error: ErrorObject): string {
  const name = nameOf(error);
  const params = error.params as Record<string, unknown>;
  const words = (table: Readonly<Record<string, string>>, key: unknown): string => table[String(key)] ?? "照工具定义里的说明写";
  switch (error.keyword) {
    case "required":
      return `缺少必填的参数：${String(params.missingProperty)}`;
    case "additionalProperties":
      return `没有这个参数：${String(params.additionalProperty)}。能用的是工具定义里列出的参数。`;
    case "enum":
      return `${name} 不在可选的范围里。可选：${((params.allowedValues as string[] | undefined) ?? []).join("、")}`;
    case "format":
      return `${name} 的格式不对，${words(FORMAT_WORDS, params.format)}`;
    case "type":
      return `${name} 的格式不对，${words(TYPE_WORDS, params.type)}`;
    case "maxLength":
      return `${name} 太长了，最多 ${String(params.limit)} 个字`;
    case "minLength":
      return `${name} 不能是空的`;
    case "minItems":
      return `${name} 至少要有 ${String(params.limit)} 项`;
    case "maxItems":
      return `${name} 最多 ${String(params.limit)} 项`;
    case "minimum":
      return `${name} 不能小于 ${String(params.limit)}`;
    default:
      return `${name} 的格式不对，照工具定义里的说明写`;
  }
}

/** 校验参数。有错时返回说明；没错返回 null。数字和真假写成文字的会被转成原本的类型。 */
export function checkArgs(tool: FaMcpTool, args: Record<string, unknown>): string | null {
  const validate = validators.get(tool.name) ?? ajv.compile(tool.inputSchema);
  validators.set(tool.name, validate);
  if (validate(args)) return null;
  return messageOf((validate.errors ?? [])[0]!);
}

/** 参数不对时的统一返回。 */
export function invalidArgs(message: string): FaMcpResult {
  return { status: "invalid_input", message, hint: "照工具定义里的参数改一下再试。" };
}
