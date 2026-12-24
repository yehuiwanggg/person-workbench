import { extname } from 'node:path'
import { LocalMediaServer } from '../media/local-media-server'

// 视频工作台素材的 MIME 兜底；实际文件扩展名来自工作台自己的素材目录。
const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.gif': 'image/gif',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
}

/** 视频工作台内部沿用旧名字，底层和文件预览共用同一个带 Range 的本地媒体服务。 */
export class VideoMediaServer extends LocalMediaServer {
  constructor() {
    super((filePath) => MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream')
  }
}
