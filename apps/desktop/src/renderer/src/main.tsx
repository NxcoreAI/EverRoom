import * as Sentry from '@sentry/electron/renderer'
import React from 'react'
import ReactDOM from 'react-dom/client'

import { App } from '@/App'
import { GlobalErrorBoundary } from '@/components/GlobalErrorBoundary'
import { AccountProvider } from '@/state/AccountContext'
import { FaOwnershipProvider } from '@/fa-workbench/ownership/FaOwnershipContext'
import { ContextRoomStateProvider } from '@/fa-workbench/workspace/ContextRoomStateProvider'
import { RoomDocumentsProvider } from '@/fa-workbench/workspace/RoomDocumentsProvider'
import { LocaleProvider } from '@/i18n/LocaleContext'
import '@/styles/tokens.css'
import '@/styles.css'

Sentry.init({ beforeBreadcrumb: () => null })

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <GlobalErrorBoundary>
      <LocaleProvider>
        <AccountProvider>
          <FaOwnershipProvider>
            <ContextRoomStateProvider>
              <RoomDocumentsProvider>
                <App />
              </RoomDocumentsProvider>
            </ContextRoomStateProvider>
          </FaOwnershipProvider>
        </AccountProvider>
      </LocaleProvider>
    </GlobalErrorBoundary>
  </React.StrictMode>,
)