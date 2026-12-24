import { useEffect, useState } from 'react'
import type { FilePreviewResult } from '../../../../../shared/file-preview'

interface Props {
  preview: FilePreviewResult
  onExternal: () => void
}

// 音视频播放：Chromium 原生解码，经主进程本地媒体服务按 Range 取流，不整份读入内存。
export function MediaPreview({ preview, onExternal }: Props): JSX.Element {
  const [failed, setFailed] = useState(false)
  const url = preview.url ?? ''
  const isVideo = preview.kind === 'video'

  useEffect(() => {
    setFailed(false)
  }, [url])

  if (!url) {
    return (
      <div className="dev-file-empty">
        <span>{preview.reason ?? '没有可用的媒体地址'}</span>
        <button type="button" onClick={onExternal}>用默认程序打开</button>
      </div>
    )
  }
  if (failed) {
    return (
      <div className="dev-file-empty">
        <span>
          浏览器无法播放这个{isVideo ? '视频' : '音频'}，格式或编码可能不受支持。
        </span>
        <button type="button" onClick={onExternal}>用默认程序打开</button>
      </div>
    )
  }
  return (
    <div className={`dev-file-media${isVideo ? '' : ' is-audio'}`}>
      {isVideo ? (
        <video
          key={url}
          src={url}
          controls
          preload="metadata"
          aria-label={preview.name}
          onError={() => setFailed(true)}
        />
      ) : (
        <audio
          key={url}
          src={url}
          controls
          preload="metadata"
          aria-label={preview.name}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  )
}
