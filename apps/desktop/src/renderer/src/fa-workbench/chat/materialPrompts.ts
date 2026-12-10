import type { Translate } from '@/i18n/LocaleContext'

/**
 * 项目对话输入框上方的一排材料快捷按钮：点一个等于发一条预置意图的句子。
 * 按钮是固定的八项，和空对话时由模型生成的开场建议（starterPrompts.ts）是两套东西。
 * 每项都写清产物形态和落库方式，助手按 agents/main/SYSTEM.md 里的直出规范执行。
 * 只在项目对话用；首页没有固定的项目，不挂。
 */
export const MATERIAL_PROMPT_IDS = [
  'bp',
  'teaser',
  'brief',
  'onepager',
  'highlights',
  'press',
  'qa',
  'ic',
] as const

export type MaterialPromptId = (typeof MATERIAL_PROMPT_IDS)[number]

/** 按钮上显示的字，同时是文案键 faWorkbench:chat.materials.<id>。 */
export function materialLabel(id: MaterialPromptId, t: Translate): string {
  return t(`faWorkbench:chat.materials.${id}`)
}

/** 点按钮时发出去的句子。句子用「请……」开头，带着产物要求和落库位置。 */
export function materialPrompt(id: MaterialPromptId, t: Translate): string {
  return t(`faWorkbench:chat.materialPrompts.${id}`)
}