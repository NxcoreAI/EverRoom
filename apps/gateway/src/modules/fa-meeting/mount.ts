/**
 * 组合根只调这一个函数：建好会议模块的两个平台来源、服务、队列处理器，挂上接口，开始巡检。
 * 命令行的配置由桌面端注入（NXCORE_TMEET_CLI_PATH、TMEET_CLI_CONFIG_DIR、NXCORE_LARK_CLI_PATH）。
 */
import { join } from "node:path";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import type { LarkCliConfig } from "../documents/agent-export/lark-cli.js";
import type { TmeetCliConfig } from "../documents/agent-export/tmeet-cli.js";
import { FaDataService } from "../fa-data/service.js";
import { FaInboxService } from "../fa-workbench/inbox.js";
import type { FaInboxKindHandler } from "../fa-workbench/inbox-handler.js";
import { systemTimezone } from "../fa-workbench/shared.js";
import { FaMeetingProviderError } from "./errors.js";
import { feishuProviderOf } from "./providers/feishu.js";
import type { FaMeetingSourceProvider, FaMeetingStatusResult } from "./providers/provider.js";
import { tencentProviderOf } from "./providers/tencent.js";
import { faMeetingRoutes } from "./routes.js";
import { FaMeetingService, type FaMeetingLogger, type FaMeetingServiceDeps } from "./service.js";
import type { FaMeetingProvider } from "./types.js";

export interface FaMeetingMountDeps {
  db: GatewayDatabase;
  /** 项目文档的写入。给会议记录文档用。 */
  documents: FaMeetingServiceDeps["documents"];
  larkCli: LarkCliConfig | null;
  tmeetCli: TmeetCliConfig | null;
  dataDir: string;
  /** 模型。没有配置时是 null。 */
  generate: ((prompt: string) => Promise<string>) | null;
  /** 现在有没有可用的模型。运行时的配置改了以后会变。 */
  modelAvailable: () => boolean;
  /** 导出简报用的 Word 引擎。桌面端注入才有。 */
  officeBridge?: FaMeetingServiceDeps["officeBridge"];
  logger?: FaMeetingLogger;
  timezone?: string;
}

/** 命令行没有配置时的来源：什么都做不了，状态里写明原因。 */
function unavailableProvider(provider: FaMeetingProvider, reason: string): FaMeetingSourceProvider {
  const refuse = async (): Promise<never> => { throw new FaMeetingProviderError("not_configured", reason); };
  return {
    provider,
    status: async (): Promise<FaMeetingStatusResult> => ({ ok: false, reason }),
    list: refuse,
    read: refuse,
    resolve: refuse,
  };
}

export interface FaMeetingModule {
  service: FaMeetingService;
  /** 交给待确认队列：会议条目的确认和驳回由它处理。工作台的接口、助手的工具、下面的接口都要带上它。 */
  inboxHandlers: FaInboxKindHandler[];
  /** 挂到网关上：登记接口，服务起来时开始巡检，关掉时停。 */
  plugin: FastifyPluginAsyncTypebox;
}

/**
 * 建好会议模块：两个平台的来源、服务、队列处理器，和一个待挂的插件。
 * 组合根建一次，把 inboxHandlers 交给所有建 FaInboxService 的地方，再 await app.register(plugin)。
 */
export function createFaMeetingModule(deps: FaMeetingMountDeps): FaMeetingModule {
  const timezone = deps.timezone ?? systemTimezone();
  const providers: Record<FaMeetingProvider, FaMeetingSourceProvider> = {
    "tencent-meeting": deps.tmeetCli ? tencentProviderOf(deps.tmeetCli) : unavailableProvider("tencent-meeting", "腾讯会议的命令行没有配置"),
    feishu: deps.larkCli
      ? feishuProviderOf(deps.larkCli, { outputDir: join(deps.dataDir, "fa-meeting", "transcripts"), timezone })
      : unavailableProvider("feishu", "飞书的命令行没有配置"),
  };
  const service = new FaMeetingService({
    db: deps.db,
    faData: new FaDataService(deps.db),
    documents: deps.documents,
    providers,
    generate: deps.generate,
    modelAvailable: deps.modelAvailable,
    timezone,
    ...(deps.officeBridge ? { officeBridge: deps.officeBridge } : {}),
    ...(deps.logger ? { logger: deps.logger } : {}),
  });
  const inboxHandlers: FaInboxKindHandler[] = [service.inboxHandler()];
  const inbox = new FaInboxService(deps.db, undefined, undefined, inboxHandlers);
  const plugin: FastifyPluginAsyncTypebox = async (app) => {
    void app.register(faMeetingRoutes({ db: deps.db, service, inbox }));
    app.addHook("onReady", async () => { service.initialize(); });
    app.addHook("onClose", async () => { await service.dispose(); });
  };
  return { service, inboxHandlers, plugin };
}
