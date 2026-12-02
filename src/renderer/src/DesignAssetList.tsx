import type { ReactElement } from 'react'
import type { DesignAsset } from '../../shared/design'
import { formatBytes } from '../../shared/design'

interface DesignAssetListProps {
  origin: string
  assets: DesignAsset[]
  onCopy: (asset: DesignAsset) => void
  onInsert: (asset: DesignAsset) => void
}

function assetUrl(origin: string, rel: string): string {
  return `${origin}/${rel.split('/').map(encodeURIComponent).join('/')}`
}

/** 设计素材只读列表：图片给缩略图，字体给字形标记；点击复制路径。 */
export function DesignAssetList(props: DesignAssetListProps): ReactElement {
  const { origin, assets, onCopy, onInsert } = props
  return (
    <section className="design-side-section">
      <h3>素材 <small>{assets.length}</small></h3>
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
            </div>
          ))}
        </div>
      ) : (
        <p className="design-muted">还没有素材</p>
      )}
    </section>
  )
}