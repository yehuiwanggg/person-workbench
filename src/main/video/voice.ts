import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { wavInfo } from '../../shared/audio'

/**
 * 本地配音（TTS）。
 *
 * 用 Windows 自带的 System.Speech（SAPI）合成 PCM WAV：不联网、不需要 API Key，
 * 中文机器一般自带 Huihui/Kangkang/Yaoyao。真正的语音合成跑在 PowerShell 里，
 * 中文文本通过 UTF-8 文件传递，避免命令行编码把中文变成乱码。
 */

/** 脚本保持纯 ASCII，中文只走 TextPath 指向的 UTF-8 文件。 */
const SCRIPT = `param([string]$TextPath, [string]$OutPath, [string]$VoiceName)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$text = [System.IO.File]::ReadAllText($TextPath, [System.Text.Encoding]::UTF8)
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if ($VoiceName) {
    try { $synth.SelectVoice($VoiceName) } catch { }
  } else {
    $zh = $synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'zh*' } | Select-Object -First 1
    if ($zh) { try { $synth.SelectVoice($zh.VoiceInfo.Name) } catch { } }
  }
  $synth.Rate = 0
  $synth.Volume = 100
  $synth.SetOutputToWaveFile($OutPath)
  $synth.Speak($text)
} finally {
  $synth.Dispose()
}
`

export interface VoiceSynthesisResult {
  durationSec: number
  /** 实际使用的语音名称（SAPI 自动挑选时也能告诉用户用了哪个）。 */
  voiceName: string
}

/** 找到可用的 Windows PowerShell；非 Windows 或找不到时返回 null。 */
export function resolvePowerShell(): string | null {
  if (process.platform !== 'win32') return null
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const bundled = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(bundled) ? bundled : null
}

/**
 * 合成一条旁白到 WAV。
 * @returns 时长和语音名；环境不支持时抛出可读的错误。
 */
export async function synthesizeToWav(
  text: string,
  outputPath: string,
  options: { voiceName?: string } = {},
): Promise<VoiceSynthesisResult> {
  const shell = resolvePowerShell()
  if (!shell) throw new Error('本地配音依赖 Windows 自带的语音合成（System.Speech），当前系统不支持')
  const spoken = text.trim()
  if (!spoken) throw new Error('旁白为空，无法配音')
  const workDir = await mkdtemp(join(tmpdir(), 'person-workbench-tts-'))
  try {
    const scriptPath = join(workDir, 'tts.ps1')
    const textPath = join(workDir, 'text.txt')
    await writeFile(scriptPath, SCRIPT, 'utf8')
    await writeFile(textPath, spoken, 'utf8')
    await new Promise<void>((resolveRun, rejectRun) => {
      const child = spawn(shell, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath,
        '-TextPath', textPath,
        '-OutPath', outputPath,
        '-VoiceName', options.voiceName ?? '',
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
      child.on('error', (error) => rejectRun(new Error(`启动语音合成失败：${error.message}`)))
      child.on('close', (code) => {
        if (code === 0) resolveRun()
        else rejectRun(new Error(`语音合成失败（退出码 ${String(code)}）：${stderr.trim().slice(0, 200)}`))
      })
      // 单条旁白不该超过两分钟；卡住时按失败处理，别让整个生成流程挂死。
      const timer = setTimeout(() => { try { child.kill() } catch { /* ignore */ } }, 120_000)
      child.on('close', () => clearTimeout(timer))
    })
    const info = await stat(outputPath).catch(() => null)
    if (!info?.isFile() || info.size < 44) throw new Error('语音合成没有产出音频文件')
    const parsed = wavInfo(new Uint8Array(await readFile(outputPath)))
    if (!parsed) throw new Error('语音合成产出的不是可识别的 WAV')
    return {
      durationSec: parsed.durationSec,
      voiceName: options.voiceName ?? 'System.Speech 默认中文语音',
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
