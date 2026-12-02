import type { Translate } from '@/i18n/LocaleContext'

/** 在文件里选中一段写下的一条批注，等着和下一句话一起发给助手。 */
export interface FaChatNote {
  id: string
  /** 用户写的那句话；在文件里改过以后是最新的。 */
  instruction?: string
  /** 选中的原文。 */
  excerpt?: string
  title?: string
  /** 发给助手的整句：带着文件名和选区的位置。 */
  message: string
  displayMessage?: string
}

/** 外壳记着的待发送批注：多一项它属于哪个项目。 */
export interface FaNoteDraft extends FaChatNote {
  roomId: string
}

const MARKS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩']

/** 气泡里显示的那句话：用户自己写的原话。 */
export function noteWords(note: FaChatNote): string {
  return (note.instruction ?? note.displayMessage ?? note.message).trim()
}

/** 原文压成一行给清单用。 */
export function noteExcerpt(excerpt: string | undefined): string {
  const flat = (excerpt ?? '').replace(/\s+/gu, ' ').trim()
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat
}

/**
 * 攒下的批注和输入框里的话合成一轮。发给助手的是每条带位置的整句，后面跟用户的话；
 * 气泡里只留用户看得懂的原话。没有批注时原样返回。
 */
export function withNotes(prompt: string, notes: readonly FaChatNote[], t: Translate): { prompt: string; display: string } {
  if (!notes.length) return { prompt, display: prompt }
  const typed = prompt.trim()
  const batch = notes.length === 1
    ? notes[0]!.message
    : `我在打开的文件的 ${String(notes.length)} 处内容上做了批注，请逐条看原话处理：\n${notes.map((note, index) => `${String(index + 1)}) ${note.message}`).join('\n')}`
  const said = notes.length === 1
    ? noteWords(notes[0]!)
    : t('faWorkbench:chat.notesSent', {
      notes: notes.map((note, index) => `${MARKS[index] ?? `(${String(index + 1)})`} ${noteWords(note).replace(/[。.]$/u, '')}`).join(' '),
    })
  return {
    prompt: typed ? `${typed}\n\n${batch}` : batch,
    display: typed ? `${typed} ${said}` : said,
  }
}
