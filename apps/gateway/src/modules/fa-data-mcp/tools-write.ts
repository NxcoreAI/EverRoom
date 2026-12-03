/**
 * 写的工具：新增、修改、删除、批量。
 * 都走 FaDataService，所以权限、规则、动态和界面上完全一样。
 * 这里加的是三样界面上没有的保护：范围、并发（expected_updated_at）、删除确认。
 */
import { FaDataError } from "../fa-data/errors.js";
import { resourceOf, type FaResource } from "../fa-data/resources.js";
import type { FaRow } from "../fa-data/rows.js";
import { isUuid } from "../fa-data/values.js";
import { FA_RESOURCE_LABELS } from "./dictionary.js";
import { failure, isErrorResult, type FaMcpResult } from "./result.js";
import { rejectNonFaRun, scopeOf, type FaMcpCaller } from "./scope.js";
import {
  boundProject,
  compactRow,
  failOf,
  loadResource,
  recordInsightOf,
  writeContextOf,
  type FaDataMcpDeps,
} from "./shared.js";
import { defineTool, enumeration, flag, list, object, resourceArg, text, uuid } from "./tool.js";

/** 删除要连带删别的记录，或者别处还引用着它的，要先确认。 */
const DELETE_NEEDS_CONFIRM: Readonly<Record<string, string>> = {
  deals: "删除项目会连带删除它下面的全部记录，删了不能恢复。",
  investment_firms: "删除机构以后不能恢复：它在各项目里的对接记录和它的机构页会一起删掉。",
  investor_contacts: "删除投资人以后不能恢复：对接记录和会议里不再带着这位联系人。",
  investment_events: "删除投资事件会连带删除它的融资记录，删了不能恢复。",
};

const CONFIRM_HINT = "用户明确同意删除以后，带上 confirm=true 再调一次。";
const OUT_OF_PROJECT = "这个对话只能改当前项目。要改别的项目，请用户到那个项目的对话里做。";
const TO_PROJECT_CHAT = "写进某个项目的事，请用户到那个项目的对话里做。";
const MAX_BATCH = 50;

/** 写入成功时的返回：精简的一行，加上“数据只在本地”这个标记。 */
function saved(resource: FaResource, row: FaRow, message: string): FaMcpResult {
  return { status: "ok", message, data: { ...compactRow(resource, row), sync: "local" } };
}

function conflict(resource: FaResource, before: FaRow): FaMcpResult {
  return {
    status: "conflict",
    message: "这条记录在你读过以后被别人改过，这次没有写入。",
    hint: "用 fa_get 重新读一次，看还要不要改。",
    data: compactRow(resource, before),
  };
}

/** 记录和调用方读到的不一样了。没有 updated_at 的记录没有版本可比，不拦。 */
function stale(before: FaRow, expected: unknown): boolean {
  if (expected === undefined || expected === null) return false;
  const current = before.updated_at;
  if (typeof current !== "string") return false;
  return current !== expected && new Date(current).getTime() !== new Date(expected as string).getTime();
}

/** 写入改了项目资料，工作底稿要重算：按写入碰到的每个项目各按一次。 */
function kickDrafts(deps: FaDataMcpDeps, resource: FaResource, row: FaRow | null, patch: Record<string, unknown>): void {
  if (!deps.draftKick) return;
  try {
    for (const dealId of projectsTouched(deps, resource, row, patch)) deps.draftKick(dealId, "write");
  } catch {
    // 底稿晚一点重写没关系，写入本身不能因为这件事失败。
  }
}

/** 这次写入碰到的项目：记录原来归的项目、这次要挂上去的项目。都不归项目时是空数组。 */
function projectsTouched(deps: FaDataMcpDeps, resource: FaResource, row: FaRow | null, patch: Record<string, unknown>): string[] {
  const dealIds = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === "string" && value) dealIds.add(value);
  };
  if (resource.name === "deals") {
    add(row?.id);
    return [...dealIds];
  }
  if (resource.name === "watermark_logs") {
    // 分发记录不记项目编号，项目跟着项目文件走。
    const documentId = typeof patch.document_id === "string" ? patch.document_id : row?.document_id;
    const document = typeof documentId === "string" ? deps.service.list("deal_documents", { id: documentId }).items[0] : undefined;
    add(document?.deal_id);
    return [...dealIds];
  }
  add(row?.deal_id);
  add(patch.deal_id);
  return [...dealIds];
}

/**
 * 看这次写入在不在范围里。不在就返回原因，在就返回 null。
 * 首页不碰项目档案：记录归某个项目，或者这次要挂到某个项目上，都算。
 */
function guardWrite(
  deps: FaDataMcpDeps,
  caller: FaMcpCaller,
  resource: FaResource,
  row: FaRow | null,
  patch: Record<string, unknown>,
  creating: boolean,
): FaMcpResult | null {
  const scope = scopeOf(caller);
  const dealIds = projectsTouched(deps, resource, row, patch);
  if (scope.mode === "general") {
    if (resource.name === "deals" && creating) {
      return failure("scope_blocked", "首页里新建项目用 fa_project_create。", { hint: "改某个项目的资料，请用户到那个项目的对话里做。" });
    }
    // 项目下的记录（日程除外，日程可以不归项目）都是项目档案。
    const projectRecord = resource.projectScoped && resource.name !== "calendar_events";
    if (resource.name === "deals" || dealIds.length > 0 || (creating && projectRecord)) {
      return failure("scope_blocked", "首页不改项目档案。", { hint: TO_PROJECT_CHAT });
    }
    return null;
  }
  if (scope.mode !== "project") return null;
  if (resource.name === "deals" && creating) return failure("scope_blocked", "项目对话里不能再新建项目。", { hint: "请用户到首页里说。" });
  const bound = boundProject(deps, scope, writeContextOf(caller));
  if ("failure" in bound) return bound.failure;
  if (dealIds.some((dealId) => dealId !== bound.value.dealId)) return failure("scope_blocked", OUT_OF_PROJECT);
  return null;
}

/** 新增时撞上的那一条已有的记录。按编号，或者按“一个项目一家机构”这样的唯一组合找。 */
function duplicateOf(deps: FaDataMcpDeps, resource: FaResource, fields: Record<string, unknown>): FaRow | null {
  try {
    if (typeof fields.id === "string" && isUuid(fields.id)) return deps.service.get(resource.name, fields.id);
    const dealId = typeof fields.deal_id === "string" ? fields.deal_id : null;
    if (resource.name === "deals" && typeof fields.room_id === "string") return deps.service.list("deals", { room_id: fields.room_id }).items[0] ?? null;
    if (resource.name === "deal_progress" && dealId && typeof fields.phase === "string") {
      return deps.service.list("deal_progress", { deal_id: dealId, phase: fields.phase }).items[0] ?? null;
    }
    if (resource.name === "deal_tracklog" && dealId && typeof fields.firm_id === "string") {
      return deps.service.list("deal_tracklog", { deal_id: dealId, firm_id: fields.firm_id }).items[0] ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function readOnlyFailure(resource: FaResource, verb: string): FaMcpResult {
  return failure("rule_blocked", `${FA_RESOURCE_LABELS[resource.name]}只能看，不能${verb}。`);
}

export async function createRecord(
  deps: FaDataMcpDeps,
  caller: FaMcpCaller,
  resource: FaResource,
  input: { fields: Record<string, unknown>; id?: string },
): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  if (resource.readOnly) return readOnlyFailure(resource, "新增");
  const fields: Record<string, unknown> = { ...input.fields };
  if (input.id !== undefined) fields.id = input.id;
  if (fields.id !== undefined && !isUuid(fields.id)) return failure("invalid_input", "id 要是不带前缀的 uuid。", { field: "id" });
  if (scopeOf(caller).mode === "project" && resource.projectScoped && resource.name !== "deals") {
    // 项目对话里新增项目下的记录：项目编号自动补上当前项目。
    const bound = boundProject(deps, scopeOf(caller), writeContextOf(caller));
    if ("failure" in bound) return bound.failure;
    if (typeof fields.deal_id === "string" && fields.deal_id && fields.deal_id !== bound.value.dealId) return failure("scope_blocked", OUT_OF_PROJECT);
    fields.deal_id = bound.value.dealId;
  }
  const guard = guardWrite(deps, caller, resource, null, fields, true);
  if (guard) return guard;

  try {
    const row = deps.service.create(resource.name, fields, writeContextOf(caller));
    if (scopeOf(caller).mode === "project" && resource.name === "deal_documents") {
      recordInsightOf(deps, caller, String(row.deal_id), {
        kind: "file",
        title: String(row.file_name),
        body: "登记了项目文件",
        documentId: String(row.id),
      });
    }
    kickDrafts(deps, resource, row, fields);
    return saved(resource, row, `已新增${FA_RESOURCE_LABELS[resource.name]}。`);
  } catch (error) {
    if (error instanceof FaDataError && error.code === "duplicate") {
      const existing = duplicateOf(deps, resource, fields);
      if (existing) return { status: "duplicate", message: "已经有这样的一条记录，没有再建。", hint: "直接用这一条。", data: compactRow(resource, existing) };
    }
    return failOf(error, resource);
  }
}

export async function updateRecord(
  deps: FaDataMcpDeps,
  caller: FaMcpCaller,
  resource: FaResource,
  id: string,
  input: { fields: Record<string, unknown>; expected_updated_at?: string | null },
): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  if (resource.readOnly) return readOnlyFailure(resource, "修改");
  if ("id" in input.fields) return failure("invalid_input", "编号不能改。", { field: "id" });
  let before: FaRow;
  try {
    before = deps.service.get(resource.name, id);
  } catch (error) {
    return failOf(error, resource);
  }
  const guard = guardWrite(deps, caller, resource, before, input.fields, false);
  if (guard) return guard;
  if (stale(before, input.expected_updated_at)) return conflict(resource, before);
  const renamed = resource.name === "deals"
    && typeof input.fields.short_name === "string" && input.fields.short_name !== before.short_name;

  try {
    const row = deps.service.update(resource.name, id, input.fields, writeContextOf(caller));
    if (renamed && deps.rooms) syncProjectTitle(deps.rooms, String(before.room_id), String(row.short_name));
    kickDrafts(deps, resource, row, input.fields);
    return saved(resource, row, `已修改${FA_RESOURCE_LABELS[resource.name]}。`);
  } catch (error) {
    return failOf(error, resource);
  }
}

/** 界面上改简称时，项目房间和房间状态里的名字一起改。这里保持一致。 */
function syncProjectTitle(rooms: NonNullable<FaDataMcpDeps["rooms"]>, roomId: string, title: string): void {
  try {
    rooms.upsertRoom({ id: roomId, title, kind: "项目" });
    rooms.renameRoom(roomId, title);
  } catch {
    // 房间的名字没同步上不影响项目那一行。界面下次打开这个项目时会再对一次。
  }
}

export async function deleteRecord(
  deps: FaDataMcpDeps,
  caller: FaMcpCaller,
  resource: FaResource,
  id: string,
  input: { expected_updated_at?: string | null; confirm?: boolean },
): Promise<FaMcpResult> {
  const offScope = rejectNonFaRun(caller);
  if (offScope) return offScope;
  if (resource.readOnly) return readOnlyFailure(resource, "删除");
  let before: FaRow;
  try {
    before = deps.service.get(resource.name, id);
  } catch (error) {
    return failOf(error, resource);
  }
  const guard = guardWrite(deps, caller, resource, before, {}, false);
  if (guard) return guard;
  if (stale(before, input.expected_updated_at)) return conflict(resource, before);
  const danger = DELETE_NEEDS_CONFIRM[resource.name];
  if (danger && input.confirm !== true) {
    return { status: "needs_confirm", message: `${danger}这次没有删除。`, hint: CONFIRM_HINT, data: compactRow(resource, before) };
  }
  try {
    deps.service.remove(resource.name, id, writeContextOf(caller));
    return { status: "ok", message: `已删除${FA_RESOURCE_LABELS[resource.name]}。`, data: { id, sync: "local" } };
  } catch (error) {
    return failOf(error, resource);
  }
}

const FIELDS = object("要写入或修改的字段，键是列名。这一列允许为空时，给 null 就是清空。");
const EXPECTED = text("你读到这条记录时的 updated_at。带上它：记录在这期间被别人改过，这次写入会被拦下，不会盖掉新的内容。", { format: "date-time" });

export function writeTools(deps: FaDataMcpDeps) {
  return [
    defineTool({
      name: "fa_create",
      title: "新增记录",
      description: "新增一条记录。先调 fa_schema 查必填的字段和可选的值。项目、项目状态、工作项、对接记录的勾和反馈有专门的工具。",
      params: {
        resource: resourceArg,
        fields: FIELDS,
        id: uuid("你生成的 uuid。带上它，重试同一次新增不会多出一条。"),
      },
      required: ["resource", "fields"],
      additive: true,
      execute: async (args, caller) => {
        const loaded = loadResource(args.resource);
        if ("failure" in loaded) return loaded.failure;
        return createRecord(deps, caller, loaded.value, {
          fields: (args.fields ?? {}) as Record<string, unknown>,
          ...(typeof args.id === "string" ? { id: args.id } : {}),
        });
      },
    }),

    defineTool({
      name: "fa_update",
      title: "修改记录",
      description: "修改一条记录，只改给出的字段，其余不动。先调 fa_get 看现在的值。项目状态、工作项、对接记录的勾和反馈有专门的工具。",
      params: {
        resource: resourceArg,
        id: uuid("记录的编号。"),
        fields: FIELDS,
        expected_updated_at: EXPECTED,
      },
      required: ["resource", "id", "fields"],
      execute: async (args, caller) => {
        const loaded = loadResource(args.resource);
        if ("failure" in loaded) return loaded.failure;
        return updateRecord(deps, caller, loaded.value, String(args.id), {
          fields: (args.fields ?? {}) as Record<string, unknown>,
          ...(typeof args.expected_updated_at === "string" ? { expected_updated_at: args.expected_updated_at } : {}),
        });
      },
    }),

    defineTool({
      name: "fa_delete",
      title: "删除记录",
      description: "删除一条记录，删了不能恢复。只在用户明确要求删除时调用。删除项目会连带删除它下面的全部记录。",
      params: {
        resource: resourceArg,
        id: uuid("记录的编号。"),
        expected_updated_at: EXPECTED,
        confirm: flag("删除项目、机构、投资人、投资事件时必须带 true。用户明确同意删除以后才传。"),
      },
      required: ["resource", "id"],
      execute: async (args, caller) => {
        const loaded = loadResource(args.resource);
        if ("failure" in loaded) return loaded.failure;
        return deleteRecord(deps, caller, loaded.value, String(args.id), {
          ...(typeof args.expected_updated_at === "string" ? { expected_updated_at: args.expected_updated_at } : {}),
          ...(args.confirm === true ? { confirm: true } : {}),
        });
      },
    }),

    defineTool({
      name: "fa_project_summary",
      title: "写一条成果到项目概览",
      description: "在项目对话里做完一件事以后，把结果写成一段话放进项目的概览页。概览页只放助手做完的事。它不替代回复。同一件事只写一条。",
      params: {
        kind: enumeration("做成的是哪一类事。", ["summary", "eval", "document", "file", "task"]),
        title: text("一句话说做成了什么。用户扫一眼就知道。", { maxLength: 80 }),
        body: text("结果本身：关键数字、结论、还有哪些没做。几句话，不超过 300 字。", { maxLength: 300 }),
        document_id: uuid("结果就在某一份项目文件里时带上它的编号，概览上点开能回到那份文件。"),
      },
      required: ["kind", "title"],
      additive: true,
      execute: async (args, caller) => createRecord(deps, caller, resourceOf("deal_insights"), {
        fields: {
          kind: String(args.kind),
          title: String(args.title),
          body: typeof args.body === "string" ? args.body : "",
          ...(typeof args.document_id === "string" ? { document_id: args.document_id } : {}),
        },
      }),
    }),

    defineTool({
      name: "fa_batch",
      title: "批量写入",
      description: "按顺序一次做多条新增或修改，最多 50 条。适合一次加多家机构、建多条待办。遇到第一条失败就停下并返回已完成的条数，做完的不撤回。",
      params: {
        ops: list("要做的操作，按顺序执行。", object("一条操作。", {
          op: enumeration("create 是新增，update 是修改。", ["create", "update"]),
          resource: resourceArg,
          id: uuid("记录的编号。update 必填；create 可不给。"),
          fields: object("要写入或修改的字段，键是列名。"),
        }, ["op", "resource", "fields"]), { minItems: 1, maxItems: MAX_BATCH }),
      },
      required: ["ops"],
      execute: async (args, caller) => {
        const ops = args.ops as Array<Record<string, unknown>>;
        const results: Array<Record<string, unknown>> = [];
        for (const [index, op] of ops.entries()) {
          const loaded = loadResource(op.resource);
          let result: FaMcpResult;
          if ("failure" in loaded) result = loaded.failure;
          else if (op.op === "create") {
            result = await createRecord(deps, caller, loaded.value, {
              fields: (op.fields ?? {}) as Record<string, unknown>,
              ...(typeof op.id === "string" ? { id: op.id } : {}),
            });
          } else if (typeof op.id === "string") {
            result = await updateRecord(deps, caller, loaded.value, op.id, { fields: (op.fields ?? {}) as Record<string, unknown> });
          } else {
            result = failure("invalid_input", "修改时要给记录的编号 id。", { field: "id" });
          }
          const data = result.data;
          const rowId = data && typeof data === "object" && "id" in data ? (data as FaRow).id : undefined;
          results.push({ index: index + 1, status: result.status, ...(typeof rowId === "string" ? { id: rowId } : {}) });
          if (isErrorResult(result)) {
            return {
              status: "partial",
              message: `做到第 ${String(index + 1)} 条时停下了。前面 ${String(index)} 条已经做完，没有撤回。`,
              data: { done: index, results, failed: { index: index + 1, ...result } },
            };
          }
        }
        return { status: "ok", message: `做完了 ${String(ops.length)} 条。`, data: { results } };
      },
    }),
  ];
}
