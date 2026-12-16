import TestRenderer, { act } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaDataApi, FaListQuery, FaResourceName } from '../src/shared/fa-data'
import { FaOwnershipProvider } from '../src/renderer/src/fa-workbench/ownership/FaOwnershipContext'
import { FaLibraryProvider, useFaLibrary } from '../src/renderer/src/fa-workbench/content/FaLibrary'

function Probe() {
  const { rows } = useFaLibrary()
  return <div data-loaded={rows ? 'yes' : 'no'}>{rows ? rows.activity_log.length : -1}</div>
}

describe('FaLibrary activity_log pagination', () => {
  beforeEach(() => {
    vi.stubGlobal('window', {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('loads only the first page of activity_log even when total is huge', async () => {
    const calls: Array<{ resource: FaResourceName; query?: FaListQuery }> = []
    const stub: FaDataApi = {
      list: vi.fn(async (resource: FaResourceName, query?: FaListQuery) => {
        calls.push({ resource, query })
        if (resource === 'activity_log') {
          return {
            items: [{ id: 'a1' }, { id: 'a2' }] as never[],
            total: 500_000,
            page: query?.page ?? 1,
            pageSize: query?.pageSize ?? 500,
          }
        }
        return { items: [], total: 0, page: 1, pageSize: 2000 }
      }) as FaDataApi['list'],
      get: vi.fn() as FaDataApi['get'],
      create: vi.fn() as FaDataApi['create'],
      update: vi.fn() as FaDataApi['update'],
      remove: vi.fn() as FaDataApi['remove'],
      save: vi.fn() as FaDataApi['save'],
      confirmInbox: vi.fn() as FaDataApi['confirmInbox'],
      confirmWithEdits: vi.fn() as FaDataApi['confirmWithEdits'],
      registerRoom: vi.fn() as FaDataApi['registerRoom'],
      moveOnBoard: vi.fn() as FaDataApi['moveOnBoard'],
      pickImportBackup: vi.fn() as FaDataApi['pickImportBackup'],
      runImport: vi.fn() as FaDataApi['runImport'],
      lastImport: vi.fn() as FaDataApi['lastImport'],
    }

    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FaOwnershipProvider initial={{ status: 'ready', canUse: true, ownerUserId: 'u1', currentUserId: 'u1' }}>
          <FaLibraryProvider data={stub}>
            <Probe />
          </FaLibraryProvider>
        </FaOwnershipProvider>,
      )
      await Promise.resolve()
      await Promise.resolve()
    })

    const div = renderer.root.findByType('div')
    expect(div.props['data-loaded']).toBe('yes')
    expect(div.children).toEqual(['2'])

    const activityCalls = calls.filter((call) => call.resource === 'activity_log')
    expect(activityCalls).toHaveLength(1)
    expect(activityCalls[0]?.query).toEqual({ pageSize: 500 })
    await act(async () => { renderer.unmount() })
  })
})
