// 网关与桥之间的本地握手文件。网关和桥都跑在同一台机器上，但不能让同机
// 的其他进程随手调用桥的调试接口，所以启动时生成一次性 token，只通过
// 权限 0600 的控制文件交给网关；token 不写日志，也不出现在 HTTP 响应里。
import { randomBytes } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { VERSION } from './version.js'

export class BridgeControlFile {
  constructor(remoteDir) {
    this.remoteDir = remoteDir
    this.filePath = join(remoteDir, 'control.json')
    this.token = randomBytes(32).toString('hex')
    this.written = false
  }

  write(port) {
    if (!Number.isSafeInteger(port) || port <= 0) throw new Error('control.json 需要有效端口')
    mkdirSync(this.remoteDir, { recursive: true, mode: 0o700 })
    const payload = {
      port,
      token: this.token,
      pid: process.pid,
      version: VERSION,
    }
    // 先写临时文件再 rename，网关轮询时不会读到半截 JSON。
    const temp = `${this.filePath}.${process.pid}.tmp`
    writeFileSync(temp, `${JSON.stringify(payload)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temp, this.filePath)
    this.written = true
  }

  dispose() {
    if (!this.written) return
    this.written = false
    try {
      rmSync(this.filePath, { force: true })
    } catch {
      // 卸载阶段删除失败不应阻止 DSH 退出。
    }
  }
}
