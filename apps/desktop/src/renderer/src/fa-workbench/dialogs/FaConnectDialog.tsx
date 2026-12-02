import { SourcesPage } from '@/components/pages/SourcesPage'
import { CONNECT_DIALOG_TITLE_ID } from '@/components/pages/sources/connectFilter'
import { FaDialog } from './FaDialog'

/** “连接应用”弹窗：里面是原来的数据源页，排成已连接、待连接、最近进入三段。 */
export function FaConnectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <FaDialog open={open} onOpenChange={onOpenChange} className="fa-dlg-connect" labelledBy={CONNECT_DIALOG_TITLE_ID}>
      <SourcesPage embedded />
    </FaDialog>
  )
}
