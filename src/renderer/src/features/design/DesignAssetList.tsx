import { useRef } from 'react'
import type { ChangeEvent, ReactElement } from 'react'
import type { DesignAsset } from '../../../../shared/design'
import { formatBytes } from '../../../../shared/design'

const ACCEPT = '.png,.jpg,.jpeg,.webp,.gif,.svg,.avif,.ico,.woff,.woff2,.ttf,.otf'

interface DesignAssetListProps {
  origin: string
  assets: DesignAsset[]
  busy: boolean
  onCopy: (asset: DesignAsset) => void
  onInsert: (asset: DesignAsset) => void
  onUpload: (files: File[]) => void
  onDelete: (asset: DesignAsset) => void
}

function assetUrl(origin: string, rel: string): string {
  return `${origin}/${rel.split('/').map(encodeURIComponent).join('/')}`
}

/** 设计素材：缩略图 + 复制路径 + 插入对话；上传落在 design/assets/，删除进 design/.trash/。 */
export function DesignAssetList(props: DesignAssetListProps): ReactElement {
  const { origin, assets, busy, onCopy, onInsert, onUpload, onDelete } = props
  const inputRef = useRef<HTMLInputElement | null>(null)

  const pick = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length) onUpload(files)
  }

  return (
    <section className="design-side-section">
      <h3>
        素材 <small>{assets.length}</small>
        <button
          type="button"
          className="design-asset-upload"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          title="上传图片或字体到 design/assets/"
        >
          上传
        </button>
        <input ref={inputRef} type="file" accept={ACCEPT} multiple hidden onChange={pick} />
      </h3>
      {assets.length ? (
        <div className="design-assets">
          {assets.map((asset) => (
            <div className="design-asset-row" key={asset.rel}>
              <button
                type="button"
                className="design-asset-main"
                onClick={() => onCopy(asset)}
                title={`${asset.rel} · 点击复制路径`}
              >
                {asset.type === 'image' ? (
                  <img src={assetUrl(origin, asset.rel)} alt="" loading="lazy" />
                ) : (
                  <span className="design-asset-font">Aa</span>
                )}
                <span className="design-asset-copy">
                  <span className="design-asset-name">{asset.name}</span>
                  <span className="design-asset-size">{formatBytes(asset.size)}</span>
                </span>
              </button>
              <button
                type="button"
                className="design-asset-insert"
                onClick={() => onInsert(asset)}
                title="把素材引用插入 DSH 输入框"
              >
                插入
              </button>
              <button
                type="button"
                className="design-asset-remove"
                onClick={() => onDelete(asset)}
                disabled={busy}
                title="移到 design/.trash/，可以从磁盘找回"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="design-muted">还没有素材</p>
      )}
    </section>
  )
}
