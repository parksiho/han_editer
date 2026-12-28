/// <reference types="vite/client" />

import type { HanEditorApi } from '../../preload/index'

declare global {
  interface Window {
    hanEditor: HanEditorApi
  }
}

export {}
