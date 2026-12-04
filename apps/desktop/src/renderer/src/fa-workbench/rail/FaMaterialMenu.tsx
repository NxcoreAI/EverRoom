/**
 * 资料清单文件行的右键菜单：在访达（Windows 叫文件夹）里找到文件本体。
 * 网页剪藏没有原文件，不给菜单。
 */
import * as ContextMenu from '@radix-ui/react-context-menu'
import type { ReactNode } from 'react'
import { useLocale } from '@/i18n/LocaleContext'
import type { FaMaterialItem } from '../../../../shared/fa-workbench'

/**
 * 在系统文件管理器中找到文件本体。对象库里存的是哈希文件名，直接定位会看到一个看不懂的名字，
 * 所以按原文件名复制一份到“下载/EverRoom/”再定位，访达里看到的就是原来的名字。
 */
export async function revealMaterial(item: FaMaterialItem): Promise<void> {
  const files = window.nxcore?.files
  if (!files || typeof files.exportReveal !== 'function') {
    throw new Error('应用的文件通道不可用，重启应用后生效')
  }
  await files.exportReveal(item.id, item.title)
}

/** 右键菜单里的那一项；内容单独成件，测试环境的 React 树里也能看到它。 */
export function FaMaterialMenuContent({ item, onOpened }: { item: FaMaterialItem; onOpened: (message: string) => void }) {
  const { t } = useLocale()
  return (
    <ContextMenu.Content className="fa-menu">
      <ContextMenu.Item onSelect={() => {
        // 先清掉上一次的提示，免得按了没反应还留着旧字。
        onOpened('')
        void revealMaterial(item).catch((error: unknown) => {
          onOpened(t('faWorkbench:mat.revealFailed', { message: error instanceof Error ? error.message : String(error) }))
        })
      }}>
        {t(window.nxcore?.platform === 'darwin' ? 'faWorkbench:mat.revealInFinder' : 'faWorkbench:mat.revealInFolder')}
      </ContextMenu.Item>
    </ContextMenu.Content>
  )
}

/** 右键、Shift+F10、键盘菜单键都能打开。 */
export function FaMaterialMenu({ item, onOpened, children }: { item: FaMaterialItem; onOpened: (message: string) => void; children: ReactNode }) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <FaMaterialMenuContent item={item} onOpened={onOpened} />
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}