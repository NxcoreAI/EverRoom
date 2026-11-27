/**
 * 读的工具：操作指南、字段说明、列出、取一条、待确认项。
 * 这一层是分级加载的入口：模型先在这里读说明，再去写。
 */
import type { FaQuery } from "../fa-data/service.js";
import { guideCatalog, guideText, isGuideTopic } from "./guides.js";
import { failure } from "./result.js";
import { schemaText } from "./schema-text.js";
import { rejectGeneralOnly, scopeOf } from "./scope.js";
import {
  boundProject,
  compactRow,
  failOf,
  guideDataOf,
  loadResource,
  type FaDataMcpDeps,
} from "./shared.js";
import { defineTool, enumeration, integer, list, object, resourceArg, text } from "./tool.js";

const OUT_OF_PROJECT = "这个对话只能看当前项目。要查别的项目，请用户到那个项目的对话里做。";

export function readTools(deps: FaDataMcpDeps) {
  return [
    defineTool({
      name: "fa_guide",
      title: "操作指南",
      description: "读一份操作指南：这类数据是什么意思、相关工具怎么配合、有哪些规则。第一次处理某一类事以前先读。不带 topic 时返回全部指南的目录。",
      params: {
        topic: text("指南的主题，例如 start、project、tracklog。名字见目录。"),
      },
      readOnly: true,
      execute: async (args) => {
        if (args.topic === undefined) return { status: "ok", text: guideCatalog() };
        if (!isGuideTopic(args.topic)) {
          return failure("invalid_input", `没有这一篇指南：${String(args.topic)}。`, { field: "topic", hint: guideCatalog() });
        }
        return { status: "ok", text: guideText(args.topic, guideDataOf(deps)) };
      },
    }),

    defineTool({
      name: "fa_schema",
      title: "字段说明",
      description: "查一类记录的字段：每个字段的含义、格式、是否必填、可选的值，以及能筛选、搜索、排序的列。写这类记录以前必须先查一次。",
      params: {
        resource: resourceArg,
      },
      required: ["resource"],
      readOnly: true,
      execute: async (args) => {
        const loaded = loadResource(args.resource);
        if ("failure" in loaded) return loaded.failure;
        return { status: "ok", text: schemaText(loaded.value, deps) };
      },
    }),

    defineTool({
      name: "fa_list",
      title: "列出记录",
      description: "按条件列出一类记录，每行只带常用字段。用来看现状、按名称找编号。要看一条记录的全部字段用 fa_get。",
      params: {
        resource: resourceArg,
        filters: object('按列筛选，取相等的值，例如 {"deal_id":"…","status":"执行中"}。时间列可以加 _gte（不早于）、_lte（不晚于）。'),
        search: text("模糊搜索，匹配名称、标题这类列。"),
        sort: text("按哪一列排序。"),
        order: enumeration("排法。", ["asc", "desc"]),
        page: integer("第几页，从 1 起。", { minimum: 1 }),
        page_size: integer("一页几条。默认 20。", { minimum: 1, maximum: 100 }),
        fields: list('只要这些列，写列名。不带是常用字段；写 ["all"] 是全部字段。', text("列名，或者 all"), { maxItems: 80 }),
      },
      required: ["resource"],
      readOnly: true,
      execute: async (args, caller) => {
        const loaded = loadResource(args.resource);
        if ("failure" in loaded) return loaded.failure;
        const resource = loaded.value;
        const query: FaQuery = { pageSize: 20 };
        const filters = (args.filters ?? {}) as Record<string, unknown>;
        for (const key of ["page", "page_size", "sort", "order"]) {
          const value = args[key];
          if (typeof value === "string" || typeof value === "number") query[key === "page_size" ? "pageSize" : key] = value;
        }
        if (typeof args.search === "string") query.q = args.search;
        for (const [key, value] of Object.entries(filters)) {
          if (value === null || value === undefined) continue;
          if (typeof value === "string" || typeof value === "number") query[key] = value;
        }

        let project: string | null = null;
        if (scopeOf(caller).mode === "project" && resource.projectScoped) {
          const bound = boundProject(deps, scopeOf(caller));
          if ("failure" in bound) return bound.failure;
          const key = resource.name === "deals" ? "id" : "deal_id";
          if (typeof filters[key] === "string" && filters[key] !== bound.value.dealId) return failure("scope_blocked", OUT_OF_PROJECT);
          query[key] = bound.value.dealId;
          project = bound.value.title;
        }

        let page;
        try {
          page = deps.service.list(resource.name, query);
        } catch (error) {
          return failOf(error, resource);
        }
        if (page.items.length === 0) {
          return { status: "empty", message: "没有查到记录。", hint: "换个条件，或者去掉筛选再查。", data: { total: 0 } };
        }

        const fields = Array.isArray(args.fields) ? (args.fields as string[]) : [];
        const picked = fields.filter((name) => name !== "all");
        const items = page.items.map((row) => {
          if (fields.includes("all")) return row;
          if (picked.length === 0) return compactRow(resource, row);
          const out: Record<string, unknown> = { id: row.id, updated_at: row.updated_at };
          for (const name of picked) if (name in row) out[name] = row[name];
          return out;
        });
        const rest = page.total - page.items.length - (page.page - 1) * page.pageSize;
        return {
          status: "ok",
          ...(rest > 0 ? { hint: `还有 ${String(rest)} 条没列出。用 page 翻页，或者加筛选条件。` } : {}),
          data: { total: page.total, page: page.page, page_size: page.pageSize, items, ...(project ? { project } : {}) },
        };
      },
    }),

    defineTool({
      name: "fa_get",
      title: "取一条记录",
      description: "按编号取一条记录的全部字段，长文字不截断。改一条记录以前、要向用户复述细节时用它。",
      params: {
        resource: resourceArg,
        id: text("记录的编号。从 fa_list 的结果里取。", { format: "uuid" }),
      },
      required: ["resource", "id"],
      readOnly: true,
      execute: async (args, caller) => {
        const loaded = loadResource(args.resource);
        if ("failure" in loaded) return loaded.failure;
        const resource = loaded.value;
        let row;
        try {
          row = deps.service.get(resource.name, String(args.id));
        } catch (error) {
          return failOf(error, resource);
        }
        const scope = scopeOf(caller);
        if (scope.mode === "project" && resource.projectScoped) {
          const bound = boundProject(deps, scope);
          if ("failure" in bound) return bound.failure;
          const dealId = resource.name === "deals" ? row.id : row.deal_id;
          if (typeof dealId === "string" && dealId !== bound.value.dealId) return failure("scope_blocked", OUT_OF_PROJECT);
        }
        return { status: "ok", data: row };
      },
    }),

    defineTool({
      name: "fa_inbox_list",
      title: "待确认项",
      description: "列出等用户确认的记录。用户问有什么等着确认时用它。",
      params: {},
      readOnly: true,
      generalOnly: true,
      execute: async (_args, caller) => {
        const offScope = rejectGeneralOnly(caller);
        if (offScope) return offScope;
        if (!deps.inbox) return failure("failed", "待确认项现在用不了。");
        const rows = deps.inbox.list({ status: "pending" }).slice(0, 100);
        if (rows.length === 0) return { status: "empty", message: "现在没有等用户确认的记录。" };
        return {
          status: "ok",
          data: {
            total: rows.length,
            items: rows.map((row) => ({
              id: row.id,
              kind: row.kind,
              tier: row.tier,
              title: row.title,
              project_room_id: row.projectRoomId,
              occurred_at: row.occurredAt instanceof Date ? row.occurredAt.toISOString() : row.occurredAt,
            })),
          },
        };
      },
    }),
  ];
}
