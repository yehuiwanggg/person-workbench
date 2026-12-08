import type { ReactElement, ReactNode } from 'react'

// 工具栏按钮统一用 24 栅格内联图标。系统字体对 ⤢、⌘ 这类符号的字宽和基线
// 不一致，直接摆字符会出现高矮不齐，个别字符还会被字体回退成空白。
const COMMON = {
  viewBox: '0 0 24 24',
  'aria-hidden': true,
  focusable: false,
} as const

function Glyph({ children }: { children: ReactNode }): ReactElement {
  return <svg {...COMMON}>{children}</svg>
}

export function MaximizeIcon(): ReactElement {
  return (
    <Glyph>
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </Glyph>
  )
}

export function RestoreIcon(): ReactElement {
  return (
    <Glyph>
      <rect x="8" y="8" width="13" height="13" rx="2" />
      <path d="M5 16H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v1" />
    </Glyph>
  )
}

export function RefreshIcon(): ReactElement {
  return (
    <Glyph>
      <polyline points="23 4 23 10 17 10" />
      <polyline points="1 20 1 14 7 14" />
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
    </Glyph>
  )
}

export function DevtoolsIcon(): ReactElement {
  return (
    <Glyph>
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </Glyph>
  )
}

export function ExternalIcon(): ReactElement {
  return (
    <Glyph>
      <path d="M7 17 17 7" />
      <polyline points="7 7 17 7 17 17" />
    </Glyph>
  )
}

export function CloseIcon(): ReactElement {
  return (
    <Glyph>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </Glyph>
  )
}