import { memo } from 'react'
import { FaConnectDialog } from './FaConnectDialog'
import { FaSettingsDialog } from './FaSettingsDialog'
import { FaNewProjectDialog } from './FaNewProjectDialog'
import { FaLockedHidden } from '../ownership/FaLockedHidden'
import { closeFaDialog, useFaDialogKind } from './store'

export { closeFaDialog, faDialogKind, openFaDialog, type FaDialogKind } from './store'

/**
 * 弹窗的宿主，自己拿着开和关的状态。开关不经过应用根组件的状态，
 * 所以开和关都不重画工作台。它没有任何属性，外面重画时也不跟着重画。
 * 新建项目要用工作台的数据，所以渲染在数据提供方里面。
 */
export const FaDialogs = memo(function FaDialogs() {
  const kind = useFaDialogKind()
  return (
    <>
      <FaSettingsDialog open={kind === 'settings'} onOpenChange={(open) => { if (!open) closeFaDialog() }} />
      <FaConnectDialog open={kind === 'connect'} onOpenChange={(open) => { if (!open) closeFaDialog() }} />
      <FaLockedHidden>
        <FaNewProjectDialog open={kind === 'new-project'} onOpenChange={(open) => { if (!open) closeFaDialog() }} />
      </FaLockedHidden>
    </>
  )
})