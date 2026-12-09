type ClassValue = string | false | null | undefined | Record<string, boolean>

/** 拼类名：字符串原样、对象按值为真的键；空值跳过。 */
export function cn(...values: ClassValue[]): string {
  return values
    .flatMap((value) => {
      if (!value) return []
      if (typeof value === 'string') return [value]
      return Object.entries(value).filter(([, enabled]) => enabled).map(([name]) => name)
    })
    .join(' ')
}