import type { PersonWorkbenchApi } from '../../shared/types'

declare global {
  interface Window {
    personWorkbench: PersonWorkbenchApi
  }
}

export {}