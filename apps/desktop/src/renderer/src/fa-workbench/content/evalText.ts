/**
 * 档案和立项评估里的一段文字：线上库导入的几段纪要存的是网页格式（<p>…</p>），
 * 显示时去掉标签，只留文字。空段落（<p></p>）去掉以后这一段就当没填。
 * 这一份只给显示用，写回去的仍是原来的值，编辑时看到的也是原来的值。
 */
const BLOCK_END = /<\/(?:p|div|li|tr|h[1-6]|blockquote)>/giu
const LINE_BREAK = /<br\s*\/?>/giu

export function evalText(value: string | null | undefined): string {
  if (!value) return ''
  return value
    .replace(LINE_BREAK, '\n')
    .replace(BLOCK_END, '\n')
    .replace(/<[^>]+>/gu, '')
    .replace(/&nbsp;/gu, ' ')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&amp;/gu, '&')
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{2,}/gu, '\n')
    .trim()
}