import { SettingsPage } from '@/components/pages/SettingsPage'
import { useLocale } from '@/i18n/LocaleContext'
import { FaDialog } from './FaDialog'

/** 设置弹窗：里面是原来的设置页，左边导航加当前分区。功能一个不少。 */
export function FaSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useLocale()
  return (
    <FaDialog open={open} onOpenChange={onOpenChange} className="fa-dlg-settings" title={t('surface:settings.settings')}>
      {/* 只画打开过的分区：第一次打开只画第一节，不必把十一个分区都画出来。 */}
      <SettingsPage lazySections />
    </FaDialog>
  )
}
