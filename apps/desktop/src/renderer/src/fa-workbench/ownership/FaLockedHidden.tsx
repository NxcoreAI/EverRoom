import type { ReactNode } from 'react'
import { useFaOwnership } from './FaOwnershipContext'

/**
 * 数据被锁住时不让开“新建项目”这类要写数据的弹窗：现在开出来，点创建只会失败。
 * 包住弹窗的外壳一层，锁住就什么都不画。
 */
export function FaLockedHidden({ children }: { children: ReactNode }) {
  const { ownership } = useFaOwnership()
  if (ownership && !ownership.canUse) return null
  return <>{children}</>
}