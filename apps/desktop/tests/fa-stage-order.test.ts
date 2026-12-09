/**
 * 换页时各层的次序和淡入淡出：换成整页不透明地滑进来以后，屏幕上不能同时出现两份半透明的字
 * （切项目时看到的重影）。这里只测类名这条规则，画面本身在浏览器验证页里逐帧看过。
 */
import { describe, expect, it } from 'vitest'
import { stageClass, type FaStageItem } from '../src/renderer/src/fa-workbench/rail/FaStage'

const item = (phase: FaStageItem['phase'], key = 'project:proj-xingxi'): FaStageItem => ({
  key,
  node: null,
  phase,
  exit: 'left',
})

describe('舞台各层的次序', () => {
  it('正在进来的一层带进场类，已在上面的层带 fa-st-above：两者都盖在底下各层之上', () => {
    // 正在进来：CSS 里 fa-st-enter 在上面（z-index 为正）。
    expect(stageClass(item('entering'), false)).toContain('fa-st-enter')
    // 已经压在上面：和底层的 .fa-st-below 区分开，不缩、不让开。
    const above = stageClass(item('above'), true)
    expect(above).toContain('fa-st-above')
    expect(above).not.toContain('fa-st-below')
  })

  it('退出去的一层和让开的一层都不带上面的类：它们在下面滑走，不跟新的一层抢', () => {
    const leaving = stageClass(item('leaving'), false)
    expect(leaving).toContain('fa-st-leave')
    expect(leaving).not.toContain('fa-st-above')
    expect(leaving).not.toContain('fa-st-enter')
    expect(stageClass(item('below'), false)).toContain('fa-st-below')
  })

  it('首页那一层照旧带 fa-st-general', () => {
    expect(stageClass(item('above', 'general'), true)).toContain('fa-st-general')
  })
})