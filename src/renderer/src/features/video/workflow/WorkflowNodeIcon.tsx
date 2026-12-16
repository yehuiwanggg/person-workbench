import type { ReactElement } from 'react'
import type { WorkflowIconKey } from './workflow-layout'

export function WorkflowNodeIcon({ icon }: { icon: WorkflowIconKey }): ReactElement {
  const common = { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  switch (icon) {
    case 'input':
      return <svg {...common}><rect x="3" y="2" width="10" height="12" rx="2" /><path d="M5.5 6h5M5.5 9h3.5" /></svg>
    case 'script':
      return <svg {...common}><path d="M3 4h10M3 8h7M3 12h5" /></svg>
    case 'storyboard':
      return <svg {...common}><rect x="2.5" y="3" width="4.5" height="4.5" rx="1" /><rect x="9" y="3" width="4.5" height="4.5" rx="1" /><rect x="2.5" y="9" width="4.5" height="4.5" rx="1" /><rect x="9" y="9" width="4.5" height="4.5" rx="1" /></svg>
    case 'picture':
      return <svg {...common}><rect x="2" y="3.5" width="12" height="9" rx="2" /><path d="M6.6 6.2v3.6L10 8Z" fill="currentColor" stroke="none" /></svg>
    case 'voice':
      return <svg {...common}><rect x="6" y="2.5" width="4" height="7" rx="2" /><path d="M4 8.5a4 4 0 0 0 8 0M8 12.5V14" /></svg>
    case 'music':
      return <svg {...common}><path d="M6 12V4l6-1.5v8" /><circle cx="4.5" cy="12" r="1.7" /><circle cx="10.5" cy="10.5" r="1.7" /></svg>
    case 'subtitle':
      return <svg {...common}><rect x="2.5" y="4" width="11" height="8" rx="2" /><path d="M5 9h2.5M9 9h2" /></svg>
    case 'compose':
      return <svg {...common}><path d="M8 2.5 13.5 5.5 8 8.5 2.5 5.5Z" /><path d="M3 8.5 8 11.3l5-2.8" /></svg>
    default:
      return <svg {...common}><path d="M8 2.5v7M5 6.5 8 9.5l3-3M3 12.5h10" /></svg>
  }
}

export function nodeIconTone(icon: WorkflowIconKey): string {
  if (icon === 'input' || icon === 'voice' || icon === 'music') return ' alt'
  if (icon === 'script' || icon === 'storyboard') return ' plain'
  return ''
}
