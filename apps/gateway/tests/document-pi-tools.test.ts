import { describe, expect, it, vi } from 'vitest'
import type { StartRuntimeRunInput } from '@nxcore/agent-runtime'
import type { DocumentMcpHost, DocumentMcpToolResult } from '../src/modules/documents/mcp-host.js'
import { createDocumentPiTools } from '../src/modules/documents/pi-tools.js'

function runtimeInput(originalPrompt: string): StartRuntimeRunInput {
  return {
    runId: 'run-notion-routing',
    sessionId: 'session-notion-routing',
    runtimeSessionRef: null,
    originalPrompt,
    prompt: `外部服务路由规则\n\n用户请求：\n${originalPrompt}`,
    pageLabel: '首页',
    roomId: null,
    availableRooms: [{ id: 'room-a', title: '产品规划' }],
  }
}

function harness() {
  const callTool = vi.fn(async (): Promise<DocumentMcpToolResult> => ({
    content: [{ type: 'text', text: '{"rooms":[]}' }],
    structuredContent: { rooms: [] },
  }))
  const host = {
    listTools: () => [{
      name: 'context_room_list',
      title: '列出 Context Rooms',
      description: '列出可选的 Context Room。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }],
    callTool,
  } as unknown as DocumentMcpHost
  const tool = createDocumentPiTools(host)[0]
  if (!tool) throw new Error('context_room_list tool was not created')
  return { callTool, tool }
}

describe('Document Pi tool routing', () => {
  it('rejects Context Room tools for an explicit Notion-only request', async () => {
    const { callTool, tool } = harness()
    const input = runtimeInput('使用 Notion 帮我创建一个标题为“父页面”的私有工作区页面。')

    let failure: unknown
    try {
      await tool.execute(input, {})
    } catch (error) {
      failure = error
    }

    expect(failure).toBeInstanceOf(Error)
    expect(String(failure)).toContain('Context Room tool route mismatch')
    expect(callTool).not.toHaveBeenCalled()
    expect(tool.classifyFailure?.(failure, input, {})).toMatchObject({
      category: 'route_mismatch',
      recoverable: true,
      recommendedTool: 'connector_search',
      maxAttempts: 1,
    })
  })

  it('allows Context Room tools when EverRoom is the explicit destination', async () => {
    const { callTool, tool } = harness()
    const input = runtimeInput('把 Notion 页面内容保存到 EverRoom Context Room 文档。')

    await expect(tool.execute(input, {})).resolves.toMatchObject({
      details: { rooms: [] },
    })
    expect(callTool).toHaveBeenCalledOnce()
  })

  it('allows Office generation tools and FA runs mentioning 云盘/日历/邮件 without false route mismatch', async () => {
    const callTool = vi.fn(async (): Promise<DocumentMcpToolResult> => ({
      content: [{ type: 'text', text: '{"ok":true}' }],
      structuredContent: { ok: true },
    }))
    const host = {
      listTools: () => [
        {
          name: 'sheets_create',
          title: '生成 Excel',
          description: '生成 Excel。',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
        {
          name: 'context_room_document_list',
          title: '列出文档',
          description: '列出文档。',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        },
      ],
      callTool,
    } as unknown as DocumentMcpHost
    const [sheetsCreateTool, roomListTool] = createDocumentPiTools(host)
    const faInput: StartRuntimeRunInput = {
      ...runtimeInput('读取云盘里的财务表和邮件纪要，生成财务预测 Excel 并参考日历'),
      pageLabel: 'FA 项目',
      roomId: 'room-fa-1',
    }

    await expect(sheetsCreateTool!.execute(faInput, {})).resolves.toMatchObject({ details: { ok: true } })
    await expect(roomListTool!.execute(faInput, {})).resolves.toMatchObject({ details: { ok: true } })
    expect(callTool).toHaveBeenCalledTimes(2)
  })

  it('binds an Agent-inferred available Room for the entire document creation run', async () => {
    const callTool = vi.fn(async (name: string, _params: Record<string, unknown>, context: { roomId: string | null }): Promise<DocumentMcpToolResult> => ({
      content: [{ type: 'text', text: JSON.stringify({ roomId: context.roomId, operationId: 'operation-1' }) }],
      structuredContent: { roomId: context.roomId, operationId: 'operation-1' },
    }))
    const host = {
      listTools: () => [
        {
          name: 'context_room_write_begin', title: 'Begin', description: 'Begin',
          inputSchema: { type: 'object', properties: { roomId: { type: 'string' } } },
        },
        {
          name: 'context_room_write_append', title: 'Append', description: 'Append',
          inputSchema: { type: 'object', properties: { operationId: { type: 'string' } } },
        },
      ],
      callTool,
    } as unknown as DocumentMcpHost
    const [begin, append] = createDocumentPiTools(host)
    const input = {
      ...runtimeInput('创建一份 Java 并发指南文档'),
      availableRooms: [
        { id: 'room-product', title: '产品规划' },
        { id: 'room-java', title: 'Java Space' },
      ],
    }

    await begin!.execute(input, { roomId: 'room-java', title: 'Java 并发指南' })
    await append!.execute(input, { operationId: 'operation-1', sequence: 1, text: '正文' })

    expect(callTool).toHaveBeenNthCalledWith(1, 'context_room_write_begin', expect.any(Object), expect.objectContaining({
      roomId: 'room-java',
    }))
    expect(callTool).toHaveBeenNthCalledWith(2, 'context_room_write_append', expect.any(Object), expect.objectContaining({
      roomId: 'room-java',
    }))
  })

  it('rejects an Agent-inferred Room outside the current available Room snapshot', async () => {
    const { callTool } = harness()
    const host = {
      listTools: () => [{
        name: 'context_room_write_begin', title: 'Begin', description: 'Begin',
        inputSchema: { type: 'object', properties: { roomId: { type: 'string' } } },
      }],
      callTool,
      roomExists: () => false,
    } as unknown as DocumentMcpHost
    const begin = createDocumentPiTools(host)[0]!

    await expect(begin.execute(runtimeInput('创建一份产品文档'), {
      roomId: 'room-forged',
      title: '产品文档',
    })).rejects.toThrow('ROOM_SELECTION_REQUIRED')
    expect(callTool).not.toHaveBeenCalled()
  })

  it('accepts a Room missing from the snapshot but present in the live registry (mid-run create)', async () => {
    const callTool = vi.fn(async (_name: string, _params: Record<string, unknown>, context: { roomId: string | null }): Promise<DocumentMcpToolResult> => ({
      content: [{ type: 'text', text: JSON.stringify({ roomId: context.roomId, operationId: 'operation-1' }) }],
      structuredContent: { roomId: context.roomId, operationId: 'operation-1' },
    }))
    const host = {
      listTools: () => [{
        name: 'context_room_write_begin', title: 'Begin', description: 'Begin',
        inputSchema: { type: 'object', properties: { roomId: { type: 'string' } } },
      }],
      callTool,
      roomExists: (roomId: string) => roomId === 'room-fresh',
    } as unknown as DocumentMcpHost
    const begin = createDocumentPiTools(host)[0]!

    await begin.execute(runtimeInput('创建一份文档'), { roomId: 'room-fresh', title: '文档' })

    expect(callTool).toHaveBeenCalledOnce()
    expect(callTool).toHaveBeenCalledWith('context_room_write_begin', expect.any(Object), expect.objectContaining({
      roomId: 'room-fresh',
    }))
  })

  describe('context_room_document_list selectionRequired 意图闸门', () => {
    function documentListHarness() {
      const callTool = vi.fn(async (): Promise<DocumentMcpToolResult> => ({
        content: [{ type: 'text', text: JSON.stringify({
          roomId: 'room-a',
          selectionRequired: true,
          documents: [{ id: 'doc-1', roomId: 'room-a', title: '第一篇', version: 1 }],
        }) }],
        structuredContent: {
          roomId: 'room-a',
          selectionRequired: true,
          documents: [{ id: 'doc-1', roomId: 'room-a', title: '第一篇', version: 1 }],
        },
      }))
      const host = {
        listTools: () => [{
          name: 'context_room_document_list',
          title: '列出当前 Room 的文档',
          description: '列出文档。',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        }],
        callTool,
      } as unknown as DocumentMcpHost
      const tool = createDocumentPiTools(host)[0]
      if (!tool) throw new Error('context_room_document_list tool was not created')
      return { callTool, tool }
    }

    it('无文档修改诉求的运行把 selectionRequired 压为 false（content 与 details 同步）', async () => {
      const { callTool, tool } = documentListHarness()
      const input = runtimeInput('总结一下这个房间里的所有文档')

      const result = await tool.execute(input, {})

      expect(callTool).toHaveBeenCalledOnce()
      expect(result.details).toMatchObject({ selectionRequired: false })
      expect(JSON.parse(result.content)).toMatchObject({ selectionRequired: false })
    })

    it('有修改诉求的运行保持 selectionRequired = true', async () => {
      const { tool } = documentListHarness()
      const input = runtimeInput('帮我修改一下房间里的文档')

      await expect(tool.execute(input, {})).resolves.toMatchObject({
        details: { selectionRequired: true },
      })
    })
  })
})
