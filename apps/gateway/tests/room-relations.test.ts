import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'

import { createDatabase } from '../src/infrastructure/database/client.js'
import {
  connectorEmails,
  documents as documentsTable,
  entities,
  ingestEvents,
  jobs,
  roomEntityFacts,
  roomEntityMentions,
  roomRelations,
  roomSourceMemberships,
  rooms,
} from '../src/infrastructure/database/schema.js'
import {
  ROOM_RELATION_INDEX_JOB_TYPE,
  RoomRelationRegistry,
  factFingerprint,
} from '../src/modules/knowledge/room-relations.js'
import { EntityRegistry } from '../src/modules/knowledge/entity-registry.js'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })))
})

async function harness() {
  const directory = await mkdtemp(join(tmpdir(), 'nxcore-room-relations-'))
  directories.push(directory)
  const database = createDatabase(join(directory, 'gateway.sqlite'), resolve('drizzle'))
  return { ...database, registry: new RoomRelationRegistry(database.db) }
}

function addRooms(db: Awaited<ReturnType<typeof harness>>['db'], count: number) {
  for (let index = 0; index < count; index += 1) {
    db.insert(rooms).values({
      id: `room-${index}`,
      title: index < 2 ? 'Same title' : `Room ${index}`,
      kind: '项目',
    }).run()
  }
}

function addIngest(
  db: Awaited<ReturnType<typeof harness>>['db'],
  input: {
    id: string
    sourceKind: 'file' | 'mail' | 'cloud-doc'
    filterStatus?: 'passed' | 'filtered' | 'bypassed'
    filterVerdict?: { informative: boolean; reason: string; category: string; confidence: number }
  },
) {
  db.insert(ingestEvents).values({
    id: `ing-${input.id}`,
    sourceKind: input.sourceKind,
    sourceId: input.id,
    sourceVersion: 1,
    dataType: input.sourceKind,
    detectedBy: 'explicit',
    title: input.id,
    contentHash: `hash-${input.id}`,
    parsedId: `parsed-${input.id}`,
    pipelines: { room: true, wiki: false, memory: false },
    filterStatus: input.filterStatus ?? 'passed',
    filterVerdict: input.filterVerdict ?? { informative: true, reason: 'useful', category: 'other', confidence: 0.99 },
  }).run()
}

function addMail(
  db: Awaited<ReturnType<typeof harness>>['db'],
  id: string,
  threadId: string,
  labels: string[] = [],
) {
  db.insert(connectorEmails).values({
    id,
    ownerId: 'owner',
    service: 'gmail',
    connectionName: 'main',
    sourceRecordId: id,
    syncedAt: new Date(),
    schemaVersion: 1,
    promptVersion: 1,
    contentHash: `hash-${id}`,
    messageId: `message-${id}`,
    threadId,
    senderAddress: 'person@example.com',
    recipients: [],
    subject: id,
    bodyText: id,
    labels,
  }).run()
}

describe('RoomRelationRegistry', () => {
  it('returns every live Room including isolated Rooms without heuristic edges', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 26)
    const graph = registry.graph()
    expect(graph.nodes).toHaveLength(26)
    expect(graph.edges).toEqual([])
    expect(graph.nodes.map((node) => node.id)).toContain('room-25')
    sqlite.close()
  })

  it('creates one shared-source edge, deduplicates mail threads, and excludes spam or uncertain evidence', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 2)
    addIngest(db, { id: 'doc-a', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'doc-a', sourceVersion: 1, sourceTitle: 'Design brief', roomIds: ['room-0', 'room-1'], mentions: [] })
    expect(registry.graph(undefined, { includeAuto: true }).edges[0]).toMatchObject({ score: 1.1, sharedSourceCount: 1, type: 'shared_evidence' })

    registry.removeSource('file', 'doc-a')
    addMail(db, 'mail-a', 'thread-a')
    addMail(db, 'mail-b', 'thread-a')
    addIngest(db, { id: 'mail-a', sourceKind: 'mail' })
    addIngest(db, { id: 'mail-b', sourceKind: 'mail' })
    registry.replaceSource({ sourceKind: 'mail', sourceId: 'mail-a', sourceVersion: 1, roomIds: ['room-0', 'room-1'], mentions: [] })
    registry.replaceSource({ sourceKind: 'mail', sourceId: 'mail-b', sourceVersion: 1, roomIds: ['room-0', 'room-1'], mentions: [] })
    expect(registry.graph(undefined, { includeAuto: true }).edges).toEqual([])

    addMail(db, 'mail-spam', 'thread-spam', ['SPAM'])
    addIngest(db, { id: 'mail-spam', sourceKind: 'mail' })
    registry.replaceSource({ sourceKind: 'mail', sourceId: 'mail-spam', sourceVersion: 1, roomIds: ['room-0', 'room-1'], mentions: [] })
    addIngest(db, {
      id: 'uncertain',
      sourceKind: 'cloud-doc',
      filterStatus: 'bypassed',
      filterVerdict: { informative: false, reason: 'filter unavailable', category: 'other', confidence: 0 },
    })
    registry.replaceSource({ sourceKind: 'cloud-doc', sourceId: 'uncertain', sourceVersion: 1, roomIds: ['room-0', 'room-1'], mentions: [] })
    expect(registry.graph(undefined, { includeAuto: true }).edges).toEqual([])
    sqlite.close()
  })

  it('uses independent normalized entity evidence and direct Room-entity mentions', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 2)
    db.insert(entities).values({ id: 'entity-third-party', name: 'Vendor', kind: '人物' }).run()
    db.update(rooms).set({ entityId: 'entity-room-1' }).where(eq(rooms.id, 'room-1')).run()
    db.insert(entities).values({ id: 'entity-room-1', name: 'Room 1', kind: '项目', status: 'room', roomId: 'room-1' }).run()

    addIngest(db, { id: 'left', sourceKind: 'file' })
    addIngest(db, { id: 'right', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'left', sourceVersion: 1, roomIds: ['room-0'], mentions: [{ entityId: 'entity-third-party', salience: 0.9 }] })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'right', sourceVersion: 1, roomIds: ['room-1'], mentions: [{ entityId: 'entity-third-party', salience: 0.9 }] })
    expect(registry.graph(undefined, { includeAuto: true }).edges).toEqual([])

    addIngest(db, { id: 'right-2', sourceKind: 'file' })
    addIngest(db, { id: 'left-2', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'right-2', sourceVersion: 1, roomIds: ['room-1'], mentions: [{ entityId: 'entity-third-party', salience: 0.9 }] })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'left-2', sourceVersion: 1, roomIds: ['room-0'], mentions: [{ entityId: 'entity-room-1', salience: 0.8, evidence: 'Room 1 owns the rollout' }] })
    expect(registry.graph(undefined, { includeAuto: true }).edges[0]).toMatchObject({
      score: 2.25,
      sharedEntityCount: 1,
      directMentionCount: 1,
      type: 'shared_entity',
    })
    sqlite.close()
  })

  it('FA 降噪：程序性实体（协议/仲裁）不作共现桥', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 2)
    db.insert(entities).values({ id: 'entity-nda', name: '保密协议', kind: '主题' }).run()
    db.insert(entities).values({ id: 'entity-arb', name: '中国国际经济贸易仲裁委员会', kind: '机构' }).run()
    addIngest(db, { id: 'l1', sourceKind: 'file' })
    addIngest(db, { id: 'l2', sourceKind: 'file' })
    addIngest(db, { id: 'r1', sourceKind: 'file' })
    addIngest(db, { id: 'r2', sourceKind: 'file' })
    // 两份不同资料里两个 Room 都提到程序性实体——若无黑名单会连出 shared_entity 边
    registry.replaceSource({ sourceKind: 'file', sourceId: 'l1', sourceVersion: 1, roomIds: ['room-0'], mentions: [{ entityId: 'entity-nda', salience: 0.9 }, { entityId: 'entity-arb', salience: 0.9 }] })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'l2', sourceVersion: 1, roomIds: ['room-0'], mentions: [{ entityId: 'entity-nda', salience: 0.9 }, { entityId: 'entity-arb', salience: 0.9 }] })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'r1', sourceVersion: 1, roomIds: ['room-1'], mentions: [{ entityId: 'entity-nda', salience: 0.9 }, { entityId: 'entity-arb', salience: 0.9 }] })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'r2', sourceVersion: 1, roomIds: ['room-1'], mentions: [{ entityId: 'entity-nda', salience: 0.9 }, { entityId: 'entity-arb', salience: 0.9 }] })
    expect(registry.graph(undefined, { includeAuto: true }).edges).toEqual([])
    sqlite.close()
  })

  it('FA 语义优先：纯共现边不上屏，语义边（manualType）不受限', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 3)
    db.update(rooms).set({ kind: '人物' }).where(eq(rooms.id, 'room-1')).run()
    db.update(rooms).set({ kind: '人物' }).where(eq(rooms.id, 'room-2')).run()
    db.insert(entities).values({ id: 'entity-bridge', name: '共同联系人', kind: '人物' }).run()
    // 高分共现桥：每个 Room 各三份资料提到同一人 → 每对边 3 分（超旧阈值 1）
    for (const room of ['room-0', 'room-1', 'room-2']) {
      for (const source of ['a', 'b', 'c']) {
        const id = `${room}-${source}`
        addIngest(db, { id, sourceKind: 'file' })
        registry.replaceSource({ sourceKind: 'file', sourceId: id, sourceVersion: 1, roomIds: [room], mentions: [{ entityId: 'entity-bridge', salience: 0.9 }] })
      }
    }
    // 默认视图：0 条（纯共现不上屏）
    expect(registry.graph().edges).toEqual([])
    // 诊断视图：共现边可见
    expect(registry.graph(undefined, { includeAuto: true }).edges.length).toBeGreaterThan(0)
    // 建语义边后：默认视图出现该边
    registry.createManual({ fromRoomId: 'room-1', toRoomId: 'room-0', type: 'founder_of', directed: true })
    const semantic = registry.graph().edges
    expect(semantic).toHaveLength(1)
    expect(semantic[0]).toMatchObject({ type: 'founder_of', origin: 'hybrid' })
    sqlite.close()
  })

  it('backfills room home entities after a graph rebuild and revives direct mentions', async () => {
    const { db, registry, sqlite } = await harness()
    const entityRegistry = new EntityRegistry(db)
    // 图谱重建后的现场：auto Room 丢失 entity_id，弱实体仍在别的 Room 的资料里被提及。
    db.insert(rooms).values({ id: 'room-auto', title: 'Nango', kind: '项目' }).run()
    db.insert(rooms).values({ id: 'room-other', title: 'Other', kind: '项目' }).run()
    db.insert(entities).values({ id: 'entity-nango', name: 'nango', kind: '项目', status: 'weak', sourceCount: 3 }).run()
    // 已绑定本 Room 的认领残留：应直接作为户口，不再认领或新建。
    db.insert(entities).values({ id: 'entity-bound', name: 'Other', kind: '项目', status: 'room', roomId: 'room-other', sourceCount: 1 }).run()

    addIngest(db, { id: 'doc-x', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'doc-x', sourceVersion: 1, sourceTitle: 'Nango notes', roomIds: ['room-other'], mentions: [{ entityId: 'entity-nango', salience: 0.8, evidence: 'Nango proxy setup' }] })
    // 户口未恢复：direct_mention 不生效，图上无边。
    expect(registry.graph(undefined, { includeAuto: true }).edges).toEqual([])

    expect(entityRegistry.backfillRoomHomeEntities()).toBe(2)
    expect(db.select({ entityId: rooms.entityId }).from(rooms).where(eq(rooms.id, 'room-auto')).get()?.entityId).toBe('entity-nango')
    expect(db.select().from(entities).where(eq(entities.id, 'entity-nango')).get()).toMatchObject({ status: 'room', roomId: 'room-auto' })
    expect(db.select({ entityId: rooms.entityId }).from(rooms).where(eq(rooms.id, 'room-other')).get()?.entityId).toBe('entity-bound')

    // 认领让既有 mention 立即成为 direct_mention 依据（+1.25 过可见阈值）。
    registry.recomputeAll()
    expect(registry.graph(undefined, { includeAuto: true }).edges[0]).toMatchObject({
      sourceRoomId: 'room-auto',
      targetRoomId: 'room-other',
      score: 1.25,
      directMentionCount: 1,
    })
    // 幂等：户口已就位的 Room 不再重复补种。
    expect(entityRegistry.backfillRoomHomeEntities()).toBe(0)
    sqlite.close()
  })

  it('returns all direct neighbors only, handles stale versions, and rolls back on deletion', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 23)
    for (let index = 1; index < 23; index += 1) {
      const sourceId = `shared-${index}`
      addIngest(db, { id: sourceId, sourceKind: 'file' })
      registry.replaceSource({ sourceKind: 'file', sourceId, sourceVersion: 2, roomIds: ['room-0', `room-${index}`], mentions: [] })
      expect(registry.replaceSource({ sourceKind: 'file', sourceId, sourceVersion: 1, roomIds: ['room-1'], mentions: [] })).toBe(false)
    }
    const detail = registry.relationsOfRoom('room-0', 'active', { includeAuto: true })!
    expect(detail.edges).toHaveLength(22)
    expect(detail.nodes).toHaveLength(23)
    expect(detail.edges.every((edge) => edge.sourceRoomId === 'room-0' || edge.targetRoomId === 'room-0')).toBe(true)

    registry.removeSource('file', 'shared-1')
    expect(registry.relationsOfRoom('room-0', 'active', { includeAuto: true })!.edges).toHaveLength(21)
    sqlite.close()
  })

  it('applies manual direction, pin, hide, restore, and override removal precedence', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 2)
    const manual = registry.createManual({ fromRoomId: 'room-1', toRoomId: 'room-0', type: 'blocks', directed: true, note: 'Waiting on approval' })!
    expect(manual).toMatchObject({ sourceRoomId: 'room-1', targetRoomId: 'room-0', directed: true, origin: 'manual', pinned: true })
    expect(registry.updateManual(manual.id, { hidden: true })!.hidden).toBe(true)
    expect(registry.graph(undefined, { includeAuto: true }).edges).toEqual([])
    expect(registry.graph('hidden').edges).toHaveLength(1)
    expect(registry.updateManual(manual.id, { hidden: false })!.hidden).toBe(false)
    expect(registry.removeManual(manual.id)).toBeNull()

    addIngest(db, { id: 'auto-manual', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'auto-manual', sourceVersion: 1, roomIds: ['room-0', 'room-1'], mentions: [] })
    const automatic = registry.graph(undefined, { includeAuto: true }).edges[0]!
    registry.updateManual(automatic.id, { type: 'supports', pinned: true })
    expect(registry.removeManual(automatic.id)).toMatchObject({ origin: 'auto', type: 'shared_evidence', score: 1.1 })
    sqlite.close()
  })

  it('projects facts per source with replace semantics and reports fact backfill', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 2)
    addIngest(db, { id: 'doc-a', sourceKind: 'file' })
    registry.replaceSource({
      sourceKind: 'file', sourceId: 'doc-a', sourceVersion: 1, sourceTitle: 'Brief',
      roomIds: ['room-0', 'room-1'], mentions: [],
      facts: [
        { content: '林薇负责视觉', type: '属性', entityIds: ['e-1'] },
        { content: '   ', type: '属性', entityIds: [] },
      ],
    })
    const factRows = () => db.select().from(roomEntityFacts).all()
    expect(factRows()).toHaveLength(2)
    for (const row of factRows()) {
      expect(row).toMatchObject({
        factId: factFingerprint('林薇负责视觉'),
        content: '林薇负责视觉',
        type: '属性',
        entityIds: ['e-1'],
        sourceKind: 'file',
        sourceId: 'doc-a',
        sourceVersion: 1,
      })
    }

    // 同源新版本整体替换：旧事实随来源消失。
    registry.replaceSource({
      sourceKind: 'file', sourceId: 'doc-a', sourceVersion: 2, roomIds: ['room-0'], mentions: [],
      facts: [{ content: '新版本事实', type: '关系', entityIds: [] }],
    })
    expect(factRows().map((row) => [row.sourceId, row.content])).toEqual([['doc-a', '新版本事实']])

    // removeSource 同步清理事实投影。
    registry.removeSource('file', 'doc-a')
    expect(factRows()).toHaveLength(0)

    // 存量回填：有成员关系但无事实行的来源报待回填；完成后清零。
    addIngest(db, { id: 'doc-b', sourceKind: 'file' })
    addIngest(db, { id: 'doc-c', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'doc-b', sourceVersion: 1, roomIds: ['room-0'], mentions: [], facts: [{ content: '已有事实', type: '属性', entityIds: [] }] })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'doc-c', sourceVersion: 1, roomIds: ['room-0', 'room-1'], mentions: [] })
    expect(registry.pendingFactBackfill()).toEqual([
      { sourceKind: 'file', sourceId: 'doc-c', sourceVersion: 1, roomIds: ['room-0', 'room-1'] },
    ])
    registry.markFactBackfillCompleted()
    expect(registry.pendingFactBackfill()).toEqual([])
    sqlite.close()
  })

  it('skips trashed documents in startup backfill scans and revives them on restore', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 1)
    const now = new Date()
    db.insert(documentsTable).values([
      { id: 'doc-live', title: 'Live doc', contentJson: { type: 'doc' }, version: 1 },
      { id: 'doc-trash', title: 'Trashed doc', contentJson: { type: 'doc' }, version: 1, deletedAt: now },
    ]).run()
    // 两个文档都建了可信成员关系但都没有事实行：回填扫描只报未删的那个。
    registry.replaceSource({ sourceKind: 'everroom-doc', sourceId: 'doc-live', sourceVersion: 1, roomIds: ['room-0'], mentions: [] })
    registry.replaceSource({ sourceKind: 'everroom-doc', sourceId: 'doc-trash', sourceVersion: 1, roomIds: ['room-0'], mentions: [] })
    expect(registry.pendingFactBackfill()).toEqual([
      { sourceKind: 'everroom-doc', sourceId: 'doc-live', sourceVersion: 1, roomIds: ['room-0'] },
    ])

    // 文档索引补建扫描（entityIndexed=false）同样跳过回收站文档。
    db.update(roomSourceMemberships).set({ entityIndexed: false }).run()
    expect(registry.pendingDocumentIndexes()).toEqual([
      { sourceId: 'doc-live', sourceVersion: 1, roomIds: ['room-0'] },
    ])

    // 恢复（清空 deletedAt）后重新进入待回填集合。
    db.update(documentsTable).set({ deletedAt: null }).where(eq(documentsTable.id, 'doc-trash')).run()
    expect(registry.pendingFactBackfill()).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: 'doc-live' }),
      expect.objectContaining({ sourceId: 'doc-trash' }),
    ]))
    sqlite.close()
  })

  it('reports building index state from relation-index jobs', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 1)
    db.insert(jobs).values({ id: 'job-index', type: ROOM_RELATION_INDEX_JOB_TYPE, status: 'pending', payload: {} }).run()
    expect(registry.graph().indexing).toEqual({ status: 'building', pendingSources: 1 })
    sqlite.close()
  })

  it('keeps pending-reindex mentions across rebuildFromFacts and only purges orphaned projections', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 2)
    db.update(rooms).set({ entityId: 'entity-room-0' }).where(eq(rooms.id, 'room-0')).run()
    db.insert(entities).values({ id: 'entity-room-0', name: 'Room 0', kind: '项目', status: 'room', roomId: 'room-0' }).run()

    addIngest(db, { id: 'doc-x', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'doc-x', sourceVersion: 1, sourceTitle: 'Rollout notes', roomIds: ['room-1'], mentions: [{ entityId: 'entity-room-0', salience: 0.8, evidence: 'Room 0 owns the rollout' }] })
    expect(registry.graph(undefined, { includeAuto: true }).edges[0]).toMatchObject({ directMentionCount: 1 })

    // 来源已更新（版本 2）而 relation-index 尚未跑完：启动回填不得清掉旧版本
    // 提及——否则依赖它的边跌破阈值被清，直到重索引完成后才回来。
    db.update(roomSourceMemberships).set({ sourceVersion: 2, entityIndexed: false }).where(eq(roomSourceMemberships.sourceId, 'doc-x')).run()
    registry.rebuildFromFacts()
    expect(db.select().from(roomEntityMentions).all()).toHaveLength(1)
    expect(registry.graph(undefined, { includeAuto: true }).edges[0]).toMatchObject({ directMentionCount: 1 })

    // membership 整体消失（来源与 Room 解绑）才回收孤儿提及。
    db.delete(roomSourceMemberships).where(eq(roomSourceMemberships.sourceId, 'doc-x')).run()
    registry.rebuildFromFacts()
    expect(db.select().from(roomEntityMentions).all()).toHaveLength(0)
    expect(registry.graph(undefined, { includeAuto: true }).edges).toEqual([])
    sqlite.close()
  })

  it('zero-hides disappeared auto relations instead of deleting and revives them when data returns', async () => {
    const { db, registry, sqlite } = await harness()
    addRooms(db, 4)
    addIngest(db, { id: 'doc-shared', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'doc-shared', sourceVersion: 1, sourceTitle: 'Shared brief', roomIds: ['room-2', 'room-3'], mentions: [] })
    const edge = registry.graph(undefined, { includeAuto: true }).edges[0]!
    expect(edge).toMatchObject({ score: 1.1, type: 'shared_evidence' })

    // 来源被移除：边在图上消失，但行保留置零（瞬时低谷不物化成删除）。
    registry.removeSource('file', 'doc-shared')
    expect(registry.graph(undefined, { includeAuto: true }).edges).toEqual([])
    const zeroed = db.select().from(roomRelations).all()
    expect(zeroed).toHaveLength(1)
    expect(zeroed[0]).toMatchObject({ id: edge.id, autoScore: 0 })

    // 数据回来：同一确定性 id 的行原地复活。
    addIngest(db, { id: 'doc-shared-2', sourceKind: 'file' })
    registry.replaceSource({ sourceKind: 'file', sourceId: 'doc-shared-2', sourceVersion: 1, sourceTitle: 'Shared brief', roomIds: ['room-2', 'room-3'], mentions: [] })
    expect(registry.graph(undefined, { includeAuto: true }).edges[0]).toMatchObject({ id: edge.id, score: 1.1 })
    expect(db.select().from(roomRelations).all()).toHaveLength(1)

    // 端点 Room 行彻底不存在后才真正清行。
    db.delete(rooms).where(eq(rooms.id, 'room-3')).run()
    registry.recomputeAll()
    expect(db.select().from(roomRelations).all()).toHaveLength(0)
    sqlite.close()
  })
})
