import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import type { SFTPWrapper, Stats, TransferOptions } from 'ssh2'

type Done = (error?: Error | null) => void
type UploadClient = Pick<SFTPWrapper, 'lstat' | 'chmod' | 'rename' | 'ext_openssh_rename' | 'unlink'> & {
  fastPut(local: string, remote: string, options: TransferOptions, done: Done): void
}

function request(run: (done: Done) => void): Promise<void> {
  return new Promise((resolve, reject) => run((error) => error ? reject(error) : resolve()))
}

export async function uploadRemoteFile(
  sftp: UploadClient,
  local: string,
  remote: string,
  overwrite: boolean,
  step: NonNullable<TransferOptions['step']>,
): Promise<void> {
  const existing = await new Promise<Stats | null>((resolve, reject) => {
    sftp.lstat(remote, (error, attrs) => {
      if (!error) resolve(attrs)
      else if ((error as Error & { code?: number }).code === 2) resolve(null) // SSH_FX_NO_SUCH_FILE
      else reject(error)
    })
  })
  if (existing && !overwrite) throw new Error('远端已存在同名文件')
  if (existing && !existing.isFile()) throw new Error('远端同名路径不是普通文件')

  const temp = posix.join(posix.dirname(remote), `.workbench-upload-${randomUUID()}.tmp`)
  try {
    await request((done) => sftp.fastPut(local, temp, { step, mode: existing ? 0o600 : undefined }, done))
    if (existing) {
      await request((done) => sftp.chmod(temp, existing.mode & 0o777, done))
      await request((done) => {
        try {
          sftp.ext_openssh_rename(temp, remote, done)
        } catch (error) {
          if (error instanceof Error && error.message === 'Server does not support this extended request') {
            throw new Error('远端不支持原子覆盖上传，原文件已保留', { cause: error })
          }
          throw error
        }
      })
    } else {
      // SFTP v3 的普通 rename 在目标已存在时失败，避免覆盖并发创建的文件。
      await request((done) => sftp.rename(temp, remote, done))
    }
  } catch (error) {
    // 断线时可能无法清理，最终文件路径从未被直接打开写入。
    await request((done) => sftp.unlink(temp, done)).catch(() => undefined)
    throw error
  }
}
