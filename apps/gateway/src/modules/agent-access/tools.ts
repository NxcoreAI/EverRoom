import type { AgentAccessService } from "./service.js";
import type { ResolvedAgentConnection } from "./types.js";
import type { AgentAccessTool, AgentAccessToolDeps } from "./tools-read.js";
import { createCloudDriveAccessTools } from "./tools-cloud-drive.js";
import { createContextTools } from "./tools-context.js";
import { createFaDomainTools } from "./tools-extensions.js";
import { createReadTools } from "./tools-read.js";
import { createWriteTools } from "./tools-write.js";

/** 对外工具全集 = 基础读/检索 + Context 聚合层工具 + 云盘工具 + 业务域代理 + 回写三件套（host 按 capabilities 过滤可见性）。 */
export function createAgentAccessTools(
  deps: AgentAccessToolDeps,
  connection: ResolvedAgentConnection,
  service: AgentAccessService,
  registerArtifact: (input: {
    filename: string;
    buffer: Buffer;
    roomId: string | null;
    sourceKey: string;
  }) => Promise<{ fileEntryId: string; contentHash: string; filename: string }>,
): AgentAccessTool[] {
  return [
    ...createReadTools(deps, connection),
    ...createContextTools(deps, connection),
    ...createCloudDriveAccessTools(deps.cloudDrive, connection),
    ...createFaDomainTools(deps.faData, connection),
    ...createWriteTools(connection, service, registerArtifact),
  ];
}

export type { AgentAccessTool, AgentAccessToolDeps } from "./tools-read.js";
