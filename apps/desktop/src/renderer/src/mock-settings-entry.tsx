// 临时入口：纯浏览器挂载 SettingsPage，mock 已登录账号态与各设置 API（验证后删除）。
import { createRoot } from 'react-dom/client'

import { AccountProvider } from './state/AccountContext'
import { SettingsPage } from './components/pages/SettingsPage'
import { FaSettingsDialog } from './fa-workbench/dialogs/FaSettingsDialog'
import { LocaleProvider } from './i18n/LocaleContext'
import { withSettingsMocks } from './mock-nxcore-settings'
import '@/styles/tokens.css'
import './styles.css'

const params = new URLSearchParams(window.location.search)
const authed = params.get('authed') !== '0'
// 免费账户态看兑换码入口：?plan=free；缺省 Pro（入口应隐藏）
const plan = params.get('plan') === 'free' ? 'free' : 'pro'

window.nxcore = withSettingsMocks((window.nxcore ?? {}) as Record<string, unknown>, plan, authed)


// ?dialog=1：把设置页装进工作台的设置弹窗里，验证弹窗里的排版。
const inDialog = params.get('dialog') === '1'
const page = inDialog
  ? <FaSettingsDialog open onOpenChange={() => { /* 验证页里不关 */ }} />
  : <SettingsPage onStartFullOnboarding={() => window.alert('start onboarding')} />

createRoot(document.getElementById('mock-root')!).render(
  <LocaleProvider>
    <AccountProvider>
      {page}
    </AccountProvider>
  </LocaleProvider>,
)
