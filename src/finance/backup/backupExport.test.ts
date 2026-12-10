import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOperation } from '../domain'
import { createLedgerRepository, type LedgerRepository } from '../storage/ledgerRepository'
import { backupFormatConstants, importAndValidateBackup, inspectBackupEnvelope } from './encryptedBackup'
import {
  backupFileName,
  downloadBackupFile,
  prepareBackupExport,
  type BackupDownloadPort,
} from './backupExport'
import { releaseRecoveryCode } from './recoveryCode'

const repositories: LedgerRepository[] = []
const databaseNames: string[] = []

function makeRepository(): LedgerRepository {
  const name = `backup-export-${crypto.randomUUID()}`
  const repository = createLedgerRepository({ databaseName: name })
  repositories.push(repository)
  databaseNames.push(name)
  return repository
}

async function deleteDatabase(name: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => resolve()
    request.onblocked = () => resolve()
  })
}

afterEach(async () => {
  for (const repository of repositories.splice(0)) repository.close()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  for (const name of databaseNames.splice(0)) await deleteDatabase(name)
  vi.restoreAllMocks()
})

describe('exportação do backup', () => {
  it('propaga falha ao obter snapshot sem iniciar qualquer download', async () => {
    const repository = {
      createConsistentSnapshot: vi.fn().mockRejectedValue(new Error('falha interna de armazenamento')),
    } as unknown as LedgerRepository

    await expect(prepareBackupExport(repository)).rejects.toThrow('falha interna de armazenamento')
    expect(repository.createConsistentSnapshot).toHaveBeenCalledOnce()
  })

  it('gera backup criptografado a partir do snapshot real do diário e usa código novo por exportação', async () => {
    const repository = makeRepository()
    const operation = createOperation({
      id: 'export-operation',
      idempotencyKey: 'export-operation-key',
      type: 'revenue',
      description: 'Receita de demonstração para backup',
      createdAt: '2026-11-23T12:00:00.000Z',
      entries: [
        { accountId: 'cash', side: 'debit', amountCents: 4500, currency: 'BRL' },
        { accountId: 'income', side: 'credit', amountCents: 4500, currency: 'BRL' },
      ],
    })
    await repository.commit(operation)

    const first = await prepareBackupExport(repository)
    const second = await prepareBackupExport(repository)
    try {
      expect(first.file).toBeInstanceOf(Blob)
      expect(first.file.size).toBeLessThanOrEqual(backupFormatConstants.maxFileBytes)
      expect(first.recoveryCode.text).not.toBe(second.recoveryCode.text)
      const rawFile = new TextDecoder().decode(await first.file.arrayBuffer())
      expect(rawFile).not.toContain(first.recoveryCode.text)
      const inspected = await inspectBackupEnvelope(first.file)
      expect(inspected.sourceSchemaVersion).toBe(5)
      const restored = await importAndValidateBackup(first.file, inspected, first.recoveryCode.text)
      expect(restored.snapshot.schemaVersion).toBe(5)
      if (restored.snapshot.schemaVersion !== 5) throw new Error('Schema 5 esperado no backup exportado.')
      expect(restored.snapshot.operations).toHaveLength(1)
      expect(restored.snapshot.operations[0]?.id).toBe(operation.id)
      expect(restored.snapshot.entries).toHaveLength(2)
      expect(restored.snapshot.outbox).toMatchObject([{
        eventId: expect.any(String), deviceId: expect.any(String), sequence: 1,
        eventType: 'financial_operation.created', schemaVersion: 1, payloadVersion: 1,
        payload: operation, status: 'pending',
      }])

      const destination = makeRepository()
      await destination.restoreSnapshot(restored.snapshot, true)
      expect(await destination.getOperations()).toHaveLength(1)
      expect(await destination.getOutboxEvents()).toMatchObject([{
        eventId: restored.snapshot.outbox[0]?.eventId,
        deviceId: restored.snapshot.outbox[0]?.deviceId,
        sequence: 1,
        payloadVersion: 1,
        status: 'pending',
      }])
    } finally {
      releaseRecoveryCode(first.recoveryCode)
      releaseRecoveryCode(second.recoveryCode)
    }
  })

  it('produz nome identificável com data e extensão gmbak', () => {
    expect(backupFileName(new Date('2026-11-23T14:05:06.007Z')))
      .toBe('gestor-motoristas-backup-2026-11-23T14-05-06-007Z.gmbak')
  })

  it('dispara download pelo link temporário e revoga a URL após o clique', () => {
    const deferred: (() => void)[] = []
    const events: string[] = []
    const anchor = {
      href: '',
      download: '',
      click: vi.fn(() => events.push('click')),
      remove: vi.fn(() => events.push('remove')),
    }
    const port: BackupDownloadPort = {
      createObjectURL: vi.fn(() => 'blob:backup-temporario'),
      revokeObjectURL: vi.fn(() => events.push('revoke')),
      createAnchor: () => anchor,
      defer: (callback) => deferred.push(callback),
    }
    const fileName = downloadBackupFile(new Blob(['ciphertext']), new Date('2026-11-23T14:05:06.007Z'), port)

    expect(fileName).toBe('gestor-motoristas-backup-2026-11-23T14-05-06-007Z.gmbak')
    expect(anchor.href).toBe('blob:backup-temporario')
    expect(anchor.download).toBe(fileName)
    expect(anchor.click).toHaveBeenCalledOnce()
    expect(anchor.remove).toHaveBeenCalledOnce()
    expect(port.revokeObjectURL).not.toHaveBeenCalled()
    deferred[0]?.()
    expect(events).toEqual(['click', 'remove', 'revoke'])
    expect(port.revokeObjectURL).toHaveBeenCalledWith('blob:backup-temporario')
  })

  it('revoga URL e remove o link se o acionamento do download falhar', () => {
    const anchor = {
      href: '',
      download: '',
      click: vi.fn(() => { throw new Error('falha simulada') }),
      remove: vi.fn(),
    }
    const port: BackupDownloadPort = {
      createObjectURL: vi.fn(() => 'blob:backup-falha'),
      revokeObjectURL: vi.fn(),
      createAnchor: () => anchor,
      defer: vi.fn(),
    }

    expect(() => downloadBackupFile(new Blob(['ciphertext']), new Date(), port))
      .toThrow('Não foi possível iniciar o download do backup.')
    expect(port.revokeObjectURL).toHaveBeenCalledWith('blob:backup-falha')
    expect(anchor.remove).toHaveBeenCalledOnce()
    expect(port.defer).not.toHaveBeenCalled()
  })

  it('agenda a revogação da URL mesmo se a remoção do link lançar', () => {
    const deferred: (() => void)[] = []
    const anchor = {
      href: '',
      download: '',
      click: vi.fn(),
      remove: vi.fn(() => { throw new Error('falha ao remover link') }),
    }
    const port: BackupDownloadPort = {
      createObjectURL: vi.fn(() => 'blob:backup-cleanup'),
      revokeObjectURL: vi.fn(),
      createAnchor: () => anchor,
      defer: (callback) => deferred.push(callback),
    }

    expect(() => downloadBackupFile(new Blob(['ciphertext']), new Date(), port))
      .toThrow('falha ao remover link')
    expect(anchor.remove).toHaveBeenCalledOnce()
    expect(port.revokeObjectURL).not.toHaveBeenCalled()
    deferred[0]?.()
    expect(port.revokeObjectURL).toHaveBeenCalledWith('blob:backup-cleanup')
  })

  it('rejeita arquivo acima do limite antes de criar URL temporária', () => {
    const port: BackupDownloadPort = {
      createObjectURL: vi.fn(),
      revokeObjectURL: vi.fn(),
      createAnchor: vi.fn(),
      defer: vi.fn(),
    }
    const oversized = { size: backupFormatConstants.maxFileBytes + 1 } as Blob
    expect(() => downloadBackupFile(oversized, new Date(), port)).toThrow(/limite de tamanho/)
    expect(port.createObjectURL).not.toHaveBeenCalled()
  })
})
