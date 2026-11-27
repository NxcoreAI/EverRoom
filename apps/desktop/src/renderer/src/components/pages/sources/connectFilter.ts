/** “连接应用”弹窗里可见标题的 id，弹窗外壳用它做读屏标题。 */
export const CONNECT_DIALOG_TITLE_ID = 'src-connect-title'

export type ConnectGroupFilter = 'all' | 'local' | 'cloud' | 'import'

/** 名称和分类都符合才算匹配：分类选了“全部”就不限分类，搜索词为空就不限名称。 */
export function matchesConnectFilter(
  names: string[],
  group: 'local' | 'cloud' | 'import',
  filter: { query: string; group: ConnectGroupFilter },
): boolean {
  if (filter.group !== 'all' && group !== filter.group) return false
  const query = filter.query.trim().toLowerCase()
  if (!query) return true
  return names.some((name) => name.toLowerCase().includes(query))
}
