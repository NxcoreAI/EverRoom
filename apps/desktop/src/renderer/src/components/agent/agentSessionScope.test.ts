import { describe, expect, it } from 'vitest'

import {
  isUserSession,
  sessionCreateTarget,
  sessionListQuery,
  sessionStorageKeyBase,
  sessionScopeKey,
  type AgentSessionScope,
} from './agentSessionScope'

const project: AgentSessionScope = { key: 'fa-project:room-a', session: { pageLabel: 'FA 项目', roomId: 'room-a' } }

describe('agent session scope', () => {
  it('keeps the global scope exactly as before: same key, every session, no Room on create', () => {
    expect(sessionScopeKey(undefined)).toBe('global')
    expect(sessionScopeKey(null)).toBe('global')
    expect(sessionStorageKeyBase(undefined)).toBe('nxcore-ce:agent-session')
    expect(sessionListQuery(undefined)).toEqual([undefined, undefined])
    expect(sessionCreateTarget(undefined)).toEqual({ pageLabel: 'Agent', roomId: null })
  })

  it('gives a project its own storage key, listing and create target', () => {
    expect(sessionScopeKey(project)).toBe('fa-project:room-a')
    expect(sessionStorageKeyBase(project)).toBe('nxcore-ce:agent-session:fa-project:room-a')
    expect(sessionListQuery(project)).toEqual(['FA 项目', 'room-a'])
    expect(sessionCreateTarget(project)).toEqual({ pageLabel: 'FA 项目', roomId: 'room-a' })
  })

  it('hides project conversations from the global scope and shows them only in their own project', () => {
    const globalSession = { pageLabel: 'Agent', roomId: null }
    const projectSession = { pageLabel: 'FA 项目', roomId: 'room-a' }
    const otherProjectSession = { pageLabel: 'FA 项目', roomId: 'room-b' }

    expect(isUserSession(globalSession)).toBe(true)
    expect(isUserSession(projectSession)).toBe(false)
    expect(isUserSession(projectSession, project)).toBe(true)
    expect(isUserSession(otherProjectSession, project)).toBe(false)
  })

  it('never treats remote commands or AI background jobs as user conversations', () => {
    expect(isUserSession({ pageLabel: 'Remote Agent', roomId: null })).toBe(false)
    expect(isUserSession({ pageLabel: 'AI 标题', roomId: null }, project)).toBe(false)
  })

  it('keeps the general assistant conversation out of the global panel and lists it on its own', () => {
    const general: AgentSessionScope = { key: 'fa-general', session: { pageLabel: 'FA 总助手', roomId: null } }
    const generalSession = { pageLabel: 'FA 总助手', roomId: null }
    const globalSession = { pageLabel: 'Agent', roomId: null }
    const projectSession = { pageLabel: 'FA 项目', roomId: 'room-a' }

    expect(sessionScopeKey(general)).toBe('fa-general')
    expect(sessionStorageKeyBase(general)).toBe('nxcore-ce:agent-session:fa-general')
    expect(sessionListQuery(general)).toEqual(['FA 总助手', null])
    expect(sessionCreateTarget(general)).toEqual({ pageLabel: 'FA 总助手', roomId: null })
    expect(isUserSession(generalSession)).toBe(false)
    expect(isUserSession(generalSession, general)).toBe(true)
    expect(isUserSession(globalSession, general)).toBe(false)
    expect(isUserSession(projectSession, general)).toBe(false)
  })
})
