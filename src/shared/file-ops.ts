/**
 * 壳层自带文件操作：路径都由主进程校验，渲染层只传根目录和相对目标。
 * 统一放在这里，避免文件树为了重命名/删除去依赖 DSH 宿主接口。
 */
import type {
  FilePreviewResult,
  FileWriteResult,
  HexWindowResult,
  TextWindowResult,
} from './file-preview'

export interface FileTreeApi {
  createFile: (root: string, parent: string, name: string) => Promise<string>
  createFolder: (root: string, parent: string, name: string) => Promise<string>
  rename: (root: string, path: string, name: string) => Promise<string>
  trash: (root: string, path: string) => Promise<void>
  reveal: (root: string, path: string) => Promise<void>
  readFile: (root: string, path: string) => Promise<FilePreviewResult>
  readTextWindow: (
    root: string,
    path: string,
    start: number,
    count: number,
  ) => Promise<TextWindowResult>
  readHexWindow: (
    root: string,
    path: string,
    offset: number,
    length: number,
  ) => Promise<HexWindowResult>
  writeFile: (
    root: string,
    path: string,
    text: string,
    expectedVersion: string,
    force?: boolean,
  ) => Promise<FileWriteResult>
}