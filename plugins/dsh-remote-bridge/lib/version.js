// 插件版本只有一个来源：package.json。control.json 和 health 都从这里取，
// 避免升级时改了一半、另一处还留着旧版本号。
import { readFileSync } from 'node:fs'

function readVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0'
  } catch {
    // 只影响报告用的版本号，读不到时不能拖垮插件加载。
    return '0.0.0'
  }
}

export const VERSION = readVersion()
