import type { DetailedHTMLProps, HTMLAttributes } from 'react'

type WebviewElement = HTMLElement & {
  src: string
  reload?: () => void
  openDevTools?: () => void
  closeDevTools?: () => void
  isDevToolsOpened?: () => boolean
  getWebContentsId?: () => number
  stop?: () => void
  executeJavaScript?: (code: string) => Promise<unknown>
  insertCSS?: (css: string) => Promise<string>
  removeInsertedCSS?: (key: string) => Promise<void>
}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<
        HTMLAttributes<HTMLElement> & {
          src?: string
          partition?: string
          allowpopups?: string
          webpreferences?: string
        },
        WebviewElement
      >
    }
  }
}

export type { WebviewElement }
export {}