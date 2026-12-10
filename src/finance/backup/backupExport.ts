import type { LedgerRepository } from '../storage/ledgerRepository'
import { createEncryptedBackup, backupFormatConstants } from './encryptedBackup'
import { generateRecoveryCode, releaseRecoveryCode, type RecoveryCode } from './recoveryCode'

export interface PreparedBackupExport {
  readonly recoveryCode: RecoveryCode
  readonly file: Blob
}

export interface BackupDownloadAnchor {
  href: string
  download: string
  click(): void
  remove(): void
}

export interface BackupDownloadPort {
  createObjectURL(file: Blob): string
  revokeObjectURL(url: string): void
  createAnchor(): BackupDownloadAnchor
  defer(callback: () => void): void
}

export async function prepareBackupExport(repository: LedgerRepository): Promise<PreparedBackupExport> {
  const recoveryCode = await generateRecoveryCode()
  try {
    const snapshot = await repository.createConsistentSnapshot()
    const file = await createEncryptedBackup(snapshot, recoveryCode)
    if (file.size > backupFormatConstants.maxFileBytes) {
      throw new Error('Backup excede o limite de tamanho permitido.')
    }
    return { recoveryCode, file }
  } catch (error) {
    releaseRecoveryCode(recoveryCode)
    throw error
  }
}

export function backupFileName(createdAt: Date): string {
  if (Number.isNaN(createdAt.getTime())) throw new Error('Data inválida para o nome do backup.')
  const timestamp = createdAt.toISOString().replaceAll(':', '-').replace('.', '-')
  return `gestor-motoristas-backup-${timestamp}.gmbak`
}

export function downloadBackupFile(
  file: Blob,
  createdAt = new Date(),
  port: BackupDownloadPort = browserDownloadPort(),
): string {
  if (file.size > backupFormatConstants.maxFileBytes) {
    throw new Error('Backup excede o limite de tamanho permitido.')
  }
  const fileName = backupFileName(createdAt)
  const url = port.createObjectURL(file)
  let anchor: BackupDownloadAnchor | undefined
  let clickCompleted = false
  try {
    anchor = port.createAnchor()
    anchor.href = url
    anchor.download = fileName
    anchor.click()
    clickCompleted = true
  } catch {
    port.revokeObjectURL(url)
    throw new Error('Não foi possível iniciar o download do backup.')
  } finally {
    try {
      anchor?.remove()
    } finally {
      if (clickCompleted) port.defer(() => port.revokeObjectURL(url))
    }
  }
  return fileName
}

function browserDownloadPort(): BackupDownloadPort {
  return {
    createObjectURL: (file) => URL.createObjectURL(file),
    revokeObjectURL: (url) => URL.revokeObjectURL(url),
    createAnchor: () => document.createElement('a'),
    defer: (callback) => { globalThis.setTimeout(callback, 0) },
  }
}
