/**
 * 项目在界面上的房间记录。一个项目在两处各有一行、编号相同：知识库的 rooms 表，界面的 context_rooms 表。
 * 界面上新建的、助手新建的、从备份导入的项目都是这样。对话和助手写文档认的是界面那一行。
 * 这里的形状和界面新建项目时的空记录一样（渲染层 contextRoomFactory.ts），界面按这个形状认房间。
 */
export function emptyProjectRoom(id: string, title: string, now: Date): { id: string; title: string; kind: string; data: Record<string, unknown> } {
  return {
    id,
    title,
    kind: "项目",
    data: {
      id, title, kind: "项目", icon: "项目", tone: "zinc", status: "进行中", starred: false,
      updatedAt: now.toISOString(), lastViewed: "刚刚", roomCode: id.toUpperCase(),
      brief: { background: "", goal: "", status: "进行中", risks: [], decisions: [] },
      stats: { docs: 0, mails: 0, meetings: 0, events: 0, memories: 0, tasks: 0 },
      riskCount: 0, pendingMemoryCount: 0, people: [], timeline: [], materials: [], actionItems: [], graphEdges: [],
      pendingMemoryItems: [], memoryItems: [], fileItems: [], nextReverseRecall: "暂无",
      cloudDoc: { workspaceId: "local-placeholder", docId: `local-${id}`, title },
    },
  };
}
