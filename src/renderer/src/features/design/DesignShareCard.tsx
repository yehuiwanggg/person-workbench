import type { ReactElement } from 'react'
import type { DesignShareState } from '../../../../shared/design'

interface DesignShareCardProps {
  share: DesignShareState | null
  busy: boolean
  onStart: () => void
  onStop: () => void
  onCopy: () => void
  onClose: () => void
}

/** 手机预览浮层：二维码 + 局域网地址；二维码由插件生成 SVG 路径，不依赖外部图片服务。 */
export function DesignShareCard(props: DesignShareCardProps): ReactElement {
  const { share, busy, onStart, onStop, onCopy, onClose } = props
  const live = Boolean(share?.on && share?.url)
  return (
    <div className="design-share">
      <header className="design-share-head">
        <strong>手机预览</strong>
        <button type="button" className="design-share-close" onClick={onClose} title="收起">
          ×
        </button>
      </header>
      {live && share?.qr ? (
        <>
          <svg
            className="design-share-qr"
            viewBox={`0 0 ${share.qr.size} ${share.qr.size}`}
            role="img"
            aria-label="手机预览二维码"
          >
            <rect width={share.qr.size} height={share.qr.size} fill="#fff" />
            <path d={share.qr.path} fill="#1f2321" />
          </svg>
          <code className="design-share-url" title={share.url}>{share.url}</code>
          <div className="design-share-actions">
            <button type="button" onClick={onCopy}>复制链接</button>
            <button type="button" onClick={onStop} disabled={busy} title="关闭局域网入口">停止</button>
          </div>
        </>
      ) : (
        <>
          <p className="design-share-hint">
            {share?.on ? '正在生成二维码…' : '手机和电脑连同一个网络，扫码即可预览。'}
          </p>
          <div className="design-share-actions">
            <button type="button" className="primary" onClick={onStart} disabled={busy}>
              {busy ? '正在开启…' : '开始分享'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
