#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 重启 Person Workbench 桌面端。
 *
 * 只在任务最后阶段、用户明确要求时使用：重启会结束当前 Electron/DSH 进程，
 * 正在进行的会话会被打断，所以工具本身**延迟执行**（默认 8 秒），
 * 给调用方足够时间把最后一句话说完；轮次结束后才真正杀进程重开。
 *
 * 用法：
 *   node scripts/restart-app.mjs --yes [--delay 8]
 *   node scripts/restart-app.mjs --dry-run      # 只看会结束哪些进程，不动手
 *
 * 不带 --yes 直接拒绝执行，避免在任务中途误触发。
 */
// URL 解析出来的目录带结尾反斜杠；后面要拼进 VBS/PowerShell 命令行，先去掉，
// 避免出现 `D:\...\\scripts` 这类重复分隔符。
const root = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '')
const helper = join(root, 'scripts', 'restart-helper.ps1')

const args = process.argv.slice(2)
const confirmed = args.includes('--yes')
const dryRun = args.includes('--dry-run')
const delayIndex = args.indexOf('--delay')
const delay = delayIndex >= 0 ? Number.parseInt(args[delayIndex + 1] ?? '', 10) : 8

if (!existsSync(helper)) {
  console.error('缺少 scripts/restart-helper.ps1，无法重启。')
  process.exit(1)
}

if (!Number.isFinite(delay) || delay < 0 || delay > 300) {
  console.error('--delay 需要在 0–300 秒之间。')
  process.exit(1)
}

if (!confirmed && !dryRun) {
  console.error(
    [
      '重启会结束当前 Person Workbench 与 DSH 引擎，正在进行的会话会被打断。',
      '只能在任务最后阶段、用户明确要求时执行，请显式确认：',
      '',
      '  node scripts/restart-app.mjs --yes',
      '  node scripts/restart-app.mjs --yes --delay 15',
      '  node scripts/restart-app.mjs --dry-run   # 只查看会结束哪些进程',
    ].join('\n'),
  )
  process.exit(2)
}

const helperArgs = [
  '-NoProfile',
  '-ExecutionPolicy',
  'Bypass',
  '-WindowStyle',
  'Hidden',
  '-File',
  helper,
  '-Root',
  root,
  '-DelaySeconds',
  String(delay),
]
if (dryRun) helperArgs.push('-DryRun')

if (dryRun) {
  execFileSync('powershell.exe', helperArgs, { stdio: 'inherit' })
  console.log(`dry-run 完成，日志：${join(root, '.restart.log')}`)
  process.exit(0)
}

// 用一次性计划任务 + wscript 拉起助手，而不是直接从当前进程 spawn。
//
// 原因：助手要结束 Electron 主进程，而 DSH 引擎和当前终端都是它的子进程，
// 从这条链路 spawn 出来的助手可能在清理进程树时被一起带走，出现「关了没人开」。
// 计划任务由任务计划程序托管，wscript 隐藏运行，整条链都不依赖调用方存活。
// 任务名固定，helper 启动后会先把它删掉，避免 23:59 再触发一次。
const taskName = 'PersonWorkbenchRestart'
const vbsPath = join(tmpdir(), 'person-workbench-restart.vbs')
const vbsContent = [
  'Set shell = CreateObject("WScript.Shell")',
  `shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""${helper}"" -Root ""${root}"" -DelaySeconds ${delay} -TaskName ""${taskName}"" -VbsPath ""${vbsPath}""", 0, False`,
  '',
].join('\r\n')
// WSH 按 ANSI 读无 BOM 的 .vbs，路径里有中文会乱码；写成 UTF-16 LE + BOM 最稳。
writeFileSync(vbsPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(vbsContent, 'utf16le')]))

const runTask = (args, quiet = false) => {
  try {
    execFileSync('schtasks.exe', args, { stdio: quiet ? 'ignore' : 'inherit' })
    return true
  } catch {
    return false
  }
}

runTask(['/Delete', '/TN', taskName, '/F'], true)
const created = runTask([
  '/Create',
  '/TN',
  taskName,
  '/TR',
  `wscript.exe ${vbsPath}`,
  '/SC',
  'ONCE',
  '/ST',
  '23:59',
  '/F',
  '/IT',
])
if (!created || !runTask(['/Run', '/TN', taskName])) {
  runTask(['/Delete', '/TN', taskName, '/F'], true)
  console.error('创建重启计划任务失败，桌面端保持原状。')
  process.exit(1)
}

// 任务计划程序返回成功只说明任务已启动，脚本仍可能因参数/权限立刻退出；
// 用重启日志是否立刻变长确认助手真的跑起来了。
const logPath = join(root, '.restart.log')
const sizeBefore = (() => {
  try {
    return statSync(logPath).size
  } catch {
    return 0
  }
})()
let helperStarted = false
for (let i = 0; i < 25; i += 1) {
  await new Promise((resolve) => setTimeout(resolve, 120))
  try {
    if (statSync(logPath).size > sizeBefore) {
      helperStarted = true
      break
    }
  } catch {
    // 日志文件还没创建，继续等。
  }
}

if (!helperStarted) {
  runTask(['/Delete', '/TN', taskName, '/F'], true)
  console.error('未能确认重启助手已启动，请检查 .restart.log；桌面端目前保持原状。')
  process.exit(1)
}

// 任务只是启动入口；助手已经跑起来，这里立刻删掉，避免它按 23:59 再触发。
runTask(['/Delete', '/TN', taskName, '/F'], true)

console.log(`${delay} 秒后重启 Person Workbench（会中断当前会话）。`)
console.log(`过程日志：${join(root, '.restart.log')}`)
