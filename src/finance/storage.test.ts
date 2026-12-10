import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { createOperation, materializeEntries, operationFingerprint, reverseOperation, type Operation, type OperationInput } from './domain'
import { createLedgerRepository, type LedgerRepository, type LedgerRepositoryOptions } from './storage/ledgerRepository'
import { createUuidV4 } from '../utils/uuid'
import { validateFinanceSnapshot, type FinanceSnapshotV4 } from './backup/snapshot'

const databaseNames: string[] = []
const repositories: LedgerRepository[] = []

function repository(options: LedgerRepositoryOptions) {
  const instance = createLedgerRepository(options)
  repositories.push(instance)
  return instance
}

function makeOperation(overrides: Partial<OperationInput> = {}) {
  return createOperation({
    id: createUuidV4(), idempotencyKey: 'receipt-100', type: 'revenue',
    description: 'Receita de teste', createdAt: '2026-01-01T12:00:00.000Z',
    entries: [
      { accountId: 'cash', side: 'debit', amountCents: 10000, currency: 'BRL' },
      { accountId: 'revenue', side: 'credit', amountCents: 10000, currency: 'BRL' },
    ],
    ...overrides,
  })
}

function newDatabaseName() {
  const name = `ledger-test-${createUuidV4()}`
  databaseNames.push(name)
  return name
}

async function createLegacyV3Database(databaseName: string, operation: ReturnType<typeof makeOperation>) {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 3)
    request.onupgradeneeded = () => {
      const db = request.result
      const operations = db.createObjectStore('operations', { keyPath: 'id' })
      operations.createIndex('idempotencyKey', 'idempotencyKey', { unique: true })
      operations.createIndex('reversesOperationId', 'reversesOperationId', { unique: true })
      const entries = db.createObjectStore('entries', { keyPath: 'id' })
      entries.createIndex('operationId', 'operationId')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction(['operations', 'entries'], 'readwrite')
      tx.objectStore('operations').add({ ...operation, fingerprint: operationFingerprint(operation) })
      for (const [index, entry] of operation.entries.entries()) {
        tx.objectStore('entries').add({ ...entry, id: `${operation.id}:${index}`, operationId: operation.id })
      }
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onerror = () => { db.close(); reject(tx.error) }
    }
  })
}

async function createLegacyV3Connection(databaseName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 3)
    request.onupgradeneeded = () => {
      const db = request.result
      const operations = db.createObjectStore('operations', { keyPath: 'id' })
      operations.createIndex('idempotencyKey', 'idempotencyKey', { unique: true })
      operations.createIndex('reversesOperationId', 'reversesOperationId', { unique: true })
      const entries = db.createObjectStore('entries', { keyPath: 'id' })
      entries.createIndex('operationId', 'operationId')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
}

async function createLegacyV4Database(databaseName: string, operation: ReturnType<typeof makeOperation>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 4)
    request.onupgradeneeded = () => {
      const db = request.result
      const operations = db.createObjectStore('operations', { keyPath: 'id' })
      operations.createIndex('idempotencyKey', 'idempotencyKey', { unique: true })
      operations.createIndex('reversesOperationId', 'reversesOperationId', { unique: true })
      const entries = db.createObjectStore('entries', { keyPath: 'id' })
      entries.createIndex('operationId', 'operationId')
      const outbox = db.createObjectStore('outbox', { keyPath: 'sequence' })
      outbox.createIndex('eventId', 'eventId', { unique: true })
      outbox.createIndex('status', 'status')
      db.createObjectStore('sync_state', { keyPath: 'key' })
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction(['operations', 'entries', 'outbox', 'sync_state'], 'readwrite')
      tx.objectStore('operations').add({ ...operation, fingerprint: operationFingerprint(operation) })
      for (const [index, entry] of operation.entries.entries()) {
        tx.objectStore('entries').add({ ...entry, id: `${operation.id}:${index}`, operationId: operation.id })
      }
      tx.objectStore('outbox').add({
        eventId: 'legacy-event-v4', sequence: 1, operationId: operation.id,
        createdAt: operation.createdAt, status: 'pending', snapshot: operation,
      })
      tx.objectStore('sync_state').add({ key: 'state', nextSequence: 2, cursor: 0 })
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onerror = () => { db.close(); reject(tx.error) }
    }
  })
}

function readSyncState(database: IDBDatabase): Promise<{ key: string; nextSequence: number; cursor: number } | undefined> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction('sync_state', 'readonly')
    const request = tx.objectStore('sync_state').get('state')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

afterEach(async () => {
  for (const repo of repositories.splice(0)) repo.close()
  for (const name of databaseNames.splice(0)) {
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    })
  }
})

describe('adaptador IndexedDB do diário', () => {
  it('grava operação e partidas; saldos são projeção das partidas', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    const result = await repo.commit(makeOperation())
    expect(result.duplicate).toBe(false)
    expect(await repo.getOperations()).toHaveLength(1)
    expect(await repo.getEntries()).toHaveLength(2)
    const outbox = await repo.getOutboxEvents()
    expect(outbox).toHaveLength(1)
    expect(outbox[0].status).toBe('pending')
    expect(outbox[0].eventId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(outbox[0].sequence).toBe(1)
    expect(outbox[0]).toMatchObject({
      eventType: 'financial_operation.created', schemaVersion: 1, payloadVersion: 1,
      payload: result.operation, sequence: 1, localSequence: 1,
    })
    expect(outbox[0].deviceId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    const initialPayload = outbox[0].payload
    if (!initialPayload || !('entries' in initialPayload)) throw new Error('Payload de operação ausente no evento financeiro.')
    initialPayload.entries[0]!.amountCents = 1
    const rereadPayload = (await repo.getOutboxEvents())[0]?.payload
    expect(rereadPayload && 'entries' in rereadPayload ? rereadPayload.entries[0]?.amountCents : undefined).toBe(10000)
    expect((await repo.getBalanceProjection()).find((balance) => balance.accountId === 'cash')?.amountCents).toBe(10000)
    repo.close()
  })

  it('preserva a operação integral e referências contábeis no payload versionado', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    const operation = makeOperation({
      idempotencyKey: 'full-event-payload',
      description: 'Receita com conta histórica',
      details: { category: 'Serviços', subcategory: 'Corrida', notes: 'Registro integral' },
      entries: [
        { accountId: 'historical:unknown-account-42', side: 'debit', amountCents: 12345, currency: 'BRL' },
        { accountId: 'legacy-revenue-account', side: 'credit', amountCents: 12345, currency: 'BRL' },
      ],
    })

    await repo.commit(operation)
    const [event] = await repo.getOutboxEvents()

    expect(event).toMatchObject({
      eventType: 'financial_operation.created',
      schemaVersion: 1,
      payloadVersion: 1,
      operationId: operation.id,
      payload: operation,
    })
    if (!event.payload || !('entries' in event.payload)) throw new Error('Payload de operação ausente no evento financeiro.')
    expect(event.payload.entries).toEqual(operation.entries)
    expect(event.payload.entries.map((entry) => entry.amountCents)).toEqual([12345, 12345])
    repo.close()
  })

  it('registra receita, despesa e transferência com UUIDs v4 na outbox', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    await repo.commit(makeOperation({ idempotencyKey: 'uuid-revenue', type: 'revenue' }))
    await repo.commit(makeOperation({
      idempotencyKey: 'uuid-expense', type: 'expense',
      entries: [
        { accountId: 'expenses', side: 'debit', amountCents: 3000, currency: 'BRL' },
        { accountId: 'cash', side: 'credit', amountCents: 3000, currency: 'BRL' },
      ],
    }))
    await repo.commit(makeOperation({
      idempotencyKey: 'uuid-transfer', type: 'transfer',
      entries: [
        { accountId: 'reserve', side: 'debit', amountCents: 2000, currency: 'BRL' },
        { accountId: 'cash', side: 'credit', amountCents: 2000, currency: 'BRL' },
      ],
    }))

    expect(await repo.getOperations()).toHaveLength(3)
    const events = await repo.getOutboxEvents()
    expect(events).toHaveLength(3)
    expect(events.every((event) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.eventId))).toBe(true)
    expect(new Set(events.map((event) => event.eventId)).size).toBe(3)
    repo.close()
  })

  it('mantém idempotência depois de fechar e reabrir o banco', async () => {
    const databaseName = newDatabaseName()
    const repo = repository({ databaseName })
    const operation = makeOperation()
    await repo.commit(operation)
    repo.close()

    const reopened = repository({ databaseName })
    const result = await reopened.commit(makeOperation({
      idempotencyKey: operation.idempotencyKey,
    }))
    expect(result.duplicate).toBe(true)
    expect(await reopened.getOperations()).toHaveLength(1)
    expect(await reopened.getEntries()).toHaveLength(2)
    expect(await reopened.getOutboxEvents()).toHaveLength(1)
    reopened.close()
  })

  it('persiste uma identidade UUID v4 estável e sequência por dispositivo após reabertura', async () => {
    const databaseName = newDatabaseName()
    const deviceId = '0c2a4758-e01b-4ad4-9a0c-982ec59f2c00'
    let identityCalls = 0
    const repo = repository({ databaseName, createDeviceId: () => { identityCalls++; return deviceId } })
    await repo.commit(makeOperation({ idempotencyKey: 'device-sequence-1' }))
    const first = (await repo.getOutboxEvents())[0]
    repo.close()

    const reopened = repository({ databaseName, createDeviceId: () => { identityCalls++; return createUuidV4() } })
    await reopened.commit(makeOperation({ idempotencyKey: 'device-sequence-2' }))
    const events = await reopened.getOutboxEvents()
    expect(events.map((event) => event.deviceId)).toEqual([deviceId, deviceId])
    expect(events.map((event) => event.sequence)).toEqual([1, 2])
    expect(events.map((event) => event.localSequence)).toEqual([1, 2])
    expect(first?.deviceId).toBe(deviceId)
    expect(identityCalls).toBe(1)
    reopened.close()
  })

  it('aborta operação e sequência se a identidade criptográfica não puder ser criada', async () => {
    const databaseName = newDatabaseName()
    const failing = repository({ databaseName, createDeviceId: () => { throw new Error('Web Crypto indisponível.') } })
    await expect(failing.commit(makeOperation())).rejects.toThrow(/Web Crypto indisponível/)
    expect(await failing.getOperations()).toEqual([])
    expect(await failing.getEntries()).toEqual([])
    expect(await failing.getOutboxEvents()).toEqual([])
    expect(await failing.getOutboxCursor()).toBe(0)
    failing.close()

    const recovered = repository({ databaseName, createDeviceId: () => '0c2a4758-e01b-4ad4-9a0c-982ec59f2c00' })
    await recovered.commit(makeOperation({ idempotencyKey: 'device-after-failure' }))
    expect((await recovered.getOutboxEvents())[0]).toMatchObject({ deviceId: '0c2a4758-e01b-4ad4-9a0c-982ec59f2c00', sequence: 1, localSequence: 1 })
    recovered.close()
  })

  it('rejeita reutilização da chave com conteúdo diferente', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    await repo.commit(makeOperation())
    await expect(repo.commit(makeOperation({
      idempotencyKey: 'receipt-100',
      entries: [
        { accountId: 'cash', side: 'debit', amountCents: 5000, currency: 'BRL' },
        { accountId: 'revenue', side: 'credit', amountCents: 5000, currency: 'BRL' },
      ],
    }))).rejects.toThrow(/chave de idempotência/)
    expect(await repo.getOperations()).toHaveLength(1)
    repo.close()
  })

  it('permite no máximo um estorno integral por operação', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    const original = makeOperation()
    await repo.commit(original)
    await repo.commit(reverseOperation(original, 'reversal-1', 'reversal-key-1', '2026-01-02T12:00:00.000Z'))
    const reversalEvent = (await repo.getOutboxEvents()).find((event) => event.operationId === 'reversal-1')
    expect(reversalEvent?.payload).toMatchObject({
      id: 'reversal-1',
      idempotencyKey: 'reversal-key-1',
      type: 'reversal',
      reversesOperationId: original.id,
    })
    expect(reversalEvent?.payloadVersion).toBe(1)
    await expect(repo.commit(reverseOperation(original, 'reversal-2', 'reversal-key-2', '2026-01-03T12:00:00.000Z')))
      .rejects.toThrow(/já possui estorno/)
    expect(await repo.getOperations()).toHaveLength(2)
    expect(await repo.getEntries()).toHaveLength(4)
  })

  it('rejeita estorno com valores ou contas diferentes das partidas originais', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    const original = makeOperation()
    await repo.commit(original)

    const changedValues = reverseOperation(original, 'reversal-values', 'reversal-values-key', '2026-01-02T12:00:00.000Z')
    changedValues.entries[0].amountCents = 5000
    changedValues.entries[1].amountCents = 5000
    await expect(repo.commit(changedValues)).rejects.toThrow(/inverter exatamente/)

    const changedAccounts = reverseOperation(original, 'reversal-accounts', 'reversal-accounts-key', '2026-01-03T12:00:00.000Z')
    changedAccounts.entries[0].accountId = 'different-cash'
    changedAccounts.entries[1].accountId = 'different-revenue'
    await expect(repo.commit(changedAccounts)).rejects.toThrow(/inverter exatamente/)
    expect(await repo.getOperations()).toHaveLength(1)
    expect(await repo.getEntries()).toHaveLength(2)
  })

  it('serializa dois estornos concorrentes e confirma apenas um', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    const original = makeOperation()
    await repo.commit(original)
    const first = reverseOperation(original, 'concurrent-reversal-1', 'concurrent-key-1', '2026-01-02T12:00:00.000Z')
    const second = reverseOperation(original, 'concurrent-reversal-2', 'concurrent-key-2', '2026-01-02T12:00:01.000Z')

    const results = await Promise.allSettled([repo.commit(first), repo.commit(second)])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(await repo.getOperations()).toHaveLength(2)
    expect(await repo.getEntries()).toHaveLength(4)
  })

  it('não grava estorno quando a operação original não existe', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    const original = makeOperation()
    const reversal = reverseOperation(original, 'reversal-1', 'reversal-key-1', '2026-01-02T12:00:00.000Z')
    await expect(repo.commit(reversal)).rejects.toThrow(/original do estorno não foi encontrada/)
    expect(await repo.getOperations()).toEqual([])
    expect(await repo.getEntries()).toEqual([])
  })

  it('aborta operação e partidas se houver falha durante a gravação das partidas', async () => {
    const databaseName = newDatabaseName()
    const failing = repository({
      databaseName,
      beforeEntryWrite: () => { throw new Error('Falha simulada ao gravar partidas.') },
    })
    await expect(failing.commit(makeOperation())).rejects.toBeDefined()
    failing.close()

    const reopened = repository({ databaseName })
    expect(await reopened.getOperations()).toEqual([])
    expect(await reopened.getEntries()).toEqual([])
    expect(await reopened.getOutboxEvents()).toEqual([])
    reopened.close()
  })

  it('aborta operação, partidas e evento se falhar a gravação da outbox', async () => {
    const databaseName = newDatabaseName()
    const failing = repository({ databaseName, beforeOutboxWrite: () => { throw new Error('falha outbox') } })
    await expect(failing.commit(makeOperation())).rejects.toBeDefined()
    failing.close()
    const reopened = repository({ databaseName })
    expect(await reopened.getOperations()).toEqual([])
    expect(await reopened.getEntries()).toEqual([])
    expect(await reopened.getOutboxEvents()).toEqual([])
    expect(await reopened.getOutboxCursor()).toBe(0)
    reopened.close()
  })

  it('grava alteração de entidade, evento e sequência atomicamente', async () => {
    const databaseName = newDatabaseName()
    const wallet = { id: 'atomic-wallet', name: 'Original', identifier: '', active: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }
    const failing = repository({ databaseName, createEventId: () => 'entity-event-fixed' })
    await failing.saveWallet(wallet)
    await expect(failing.saveWallet({ ...wallet, name: 'Alterada', updatedAt: '2026-01-02T00:00:00.000Z' })).rejects.toBeDefined()
    failing.close()

    const recovered = repository({ databaseName, createEventId: () => 'entity-event-retry' })
    expect(await recovered.getWallets()).toEqual([wallet])
    expect((await recovered.getOutboxEvents()).map((event) => event.sequence)).toEqual([1])
    await recovered.saveWallet({ ...wallet, name: 'Alterada', updatedAt: '2026-01-02T00:00:00.000Z' })
    expect((await recovered.getOutboxEvents()).map((event) => event.sequence)).toEqual([1, 2])
    expect(await recovered.getWallets()).toMatchObject([{ id: wallet.id, name: 'Alterada' }])
    recovered.close()
  })

  it('copia a operação antes de esperar pela abertura e persiste somente o conteúdo copiado', async () => {
    const databaseName = newDatabaseName()
    let releaseOpen!: () => void
    const openGate = new Promise<void>((resolve) => { releaseOpen = resolve })
    const repo = repository({ databaseName, beforeDatabaseOpen: () => openGate })
    const original = makeOperation()
    const expected = structuredClone(original)
    const committing = repo.commit(original)

    original.id = 'mutated-id'
    original.idempotencyKey = 'mutated-key'
    original.description = 'Conteúdo mutado depois da chamada'
    original.entries[0].amountCents = 1
    releaseOpen()

    await committing
    expect(await repo.getOperations()).toEqual([expected])
    expect(await repo.getEntries()).toEqual(expected.entries.map((entry, index) => ({
      ...entry,
      id: `${expected.id}:${index}`,
      operationId: expected.id,
    })))
    const outbox = await repo.getOutboxEvents()
    expect(outbox).toHaveLength(1)
    expect(outbox[0].operationId).toBe(expected.id)
    expect(outbox[0].payload).toEqual(expected)
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 5)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const stored = await new Promise<{ fingerprint: string }>((resolve, reject) => {
      const request = db.transaction('operations', 'readonly').objectStore('operations').get(expected.id)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    expect(stored.fingerprint).toBe(operationFingerprint(expected))
    db.close()
    repo.close()
  })

  it('migra dados v3 para v4 sem alterar operações e partidas existentes', async () => {
    const databaseName = newDatabaseName()
    const operation = makeOperation()
    await createLegacyV3Database(databaseName, operation)
    const upgraded = repository({ databaseName })
    expect(await upgraded.getOperations()).toEqual([operation])
    expect(await upgraded.getEntries()).toHaveLength(2)
    expect(await upgraded.getOutboxEvents()).toEqual([])
    expect(await upgraded.getOutboxCursor()).toBe(0)
    await upgraded.commit(makeOperation({ idempotencyKey: 'after-upgrade' }))
    expect((await upgraded.getOutboxEvents()).map((event) => event.sequence)).toEqual([1])
    upgraded.close()
  })

  it('migra um banco v3 vazio e inicializa todos os stores e nextSequence', async () => {
    const databaseName = newDatabaseName()
    const legacy = await createLegacyV3Connection(databaseName)
    legacy.close()
    const upgraded = repository({ databaseName })
    expect(await upgraded.getOperations()).toEqual([])
    expect(await upgraded.getEntries()).toEqual([])
    expect(await upgraded.getOutboxEvents()).toEqual([])
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 5)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    expect(['operations', 'entries', 'outbox', 'sync_state'].every((store) => db.objectStoreNames.contains(store))).toBe(true)
    expect(await readSyncState(db)).toEqual({ key: 'state', nextSequence: 1, cursor: 0 })
    db.close()
    upgraded.close()
  })

  it('migra evento v4 sem atribuir identidade histórica e preserva o envelope completo no schema 5', async () => {
    const databaseName = newDatabaseName()
    const legacyOperation = makeOperation({ idempotencyKey: 'legacy-v4-operation' })
    await createLegacyV4Database(databaseName, legacyOperation)
    const repo = repository({ databaseName })

    const oldEvent = (await repo.getOutboxEvents())[0]
    expect(oldEvent).toMatchObject({ eventId: 'legacy-event-v4', sequence: 1, localSequence: 1 })
    expect(oldEvent.deviceId).toBeUndefined()
    await repo.commit(makeOperation({ idempotencyKey: 'after-v4-migration' }))
    const events = await repo.getOutboxEvents()
    expect(events.map((event) => event.sequence)).toEqual([1, 1])
    expect(events.map((event) => event.localSequence)).toEqual([1, 2])
    expect(events[0]?.deviceId).toBeUndefined()
    expect(events[1]?.deviceId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)

    const snapshot = await repo.createConsistentSnapshot()
    expect(snapshot.schemaVersion).toBe(5)
    expect(snapshot.outbox.map((event) => event.sequence)).toEqual([1, 1])
    expect(snapshot.outbox[0]).toMatchObject({ eventId: 'legacy-event-v4', localSequence: 1 })
    expect(snapshot.outbox[0]).not.toHaveProperty('deviceId')
    expect(snapshot.outbox[0]).not.toHaveProperty('payloadVersion')
    expect(snapshot.outbox[0]?.payload).toEqual(legacyOperation)
    expect(snapshot.outbox[1]).toMatchObject({ localSequence: 2, sequence: 1, payloadVersion: 1 })
    expect(snapshot.sync_state[0]).toMatchObject({ key: 'state', nextSequence: 3, cursor: 0, nextDeviceSequence: 2 })
    expect(snapshot.sync_state[0]?.deviceId).toBe(events[1]?.deviceId)
    expect(validateFinanceSnapshot(snapshot)).toMatchObject({ operations: 2, entries: 4, outbox: 2 })

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 5)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const state = await readSyncState(db) as { deviceId?: string; nextDeviceSequence?: number } | undefined
    expect(state?.deviceId).toBe(events[1]?.deviceId)
    expect(state?.nextDeviceSequence).toBe(2)
    db.close()
    repo.close()
  })

  it('rejeita ACKs com IDs repetidos, vazios ou data inválida sem atualização parcial', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    await repo.commit(makeOperation({ idempotencyKey: 'ack-first' }))
    await repo.commit(makeOperation({ idempotencyKey: 'ack-second' }))
    const events = await repo.getOutboxEvents()

    await expect(repo.acknowledgeEvents([events[0].eventId, events[0].eventId]))
      .rejects.toThrow(/IDs de evento ausentes ou repetidos/)
    await expect(repo.acknowledgeEvents([events[0].eventId, '']))
      .rejects.toThrow(/IDs de evento ausentes ou repetidos/)
    await expect(repo.acknowledgeEvents([events[0].eventId], 'not-a-date'))
      .rejects.toThrow(/Data de ACK inválida/)

    expect((await repo.getOutboxEvents()).map((event) => event.status)).toEqual(['pending', 'pending'])
    expect(await repo.getOutboxCursor()).toBe(0)
  })

  it('faz rollback quando a gravação real da outbox viola o índice único', async () => {
    const databaseName = newDatabaseName()
    let eventIdCall = 0
    const repo = repository({
      databaseName,
      createEventId: () => ++eventIdCall === 2 ? 'event-1' : `event-${eventIdCall}`,
    })
    await repo.commit(makeOperation({ idempotencyKey: 'constraint-first' }))
    await expect(repo.commit(makeOperation({ idempotencyKey: 'constraint-duplicate-event' }))).rejects.toBeDefined()

    expect(await repo.getOperations()).toHaveLength(1)
    expect(await repo.getEntries()).toHaveLength(2)
    expect((await repo.getOutboxEvents()).map((event) => event.sequence)).toEqual([1])
    expect(await repo.getOutboxCursor()).toBe(0)

    await repo.commit(makeOperation({ idempotencyKey: 'constraint-recovery' }))
    expect((await repo.getOutboxEvents()).map((event) => event.sequence)).toEqual([1, 2])
    expect((await repo.getOutboxEvents()).map((event) => event.localSequence)).toEqual([1, 2])
    expect(await repo.getOperations()).toHaveLength(2)
    expect(await repo.getEntries()).toHaveLength(4)
  })

  it('não reinicia a sequência se a identidade persistida ficar inconsistente', async () => {
    const databaseName = newDatabaseName()
    const repo = repository({ databaseName })
    await repo.commit(makeOperation({ idempotencyKey: 'identity-consistent-first' }))
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 5)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sync_state', 'readwrite')
      const store = tx.objectStore('sync_state')
      const get = store.get('state')
      get.onsuccess = () => store.put({ ...get.result, deviceId: 'invalid-id' })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    db.close()

    await expect(repo.commit(makeOperation({ idempotencyKey: 'identity-inconsistent-second' })))
      .rejects.toThrow(/identidade ou sequência persistida do dispositivo inválida/i)
    expect(await repo.getOperations()).toHaveLength(1)
    expect((await repo.getOutboxEvents()).map((event) => event.sequence)).toEqual([1])
    repo.close()
  })

  it('restaura schema 5 com eventos financeiros, de planejamento e ACK sem sobrescrever silenciosamente', async () => {
    const source = repository({ databaseName: newDatabaseName() })
    const sourceOperation = makeOperation({ idempotencyKey: 'restore-source' })
    await source.commit(sourceOperation)
    const wallet = {
      id: 'restore-wallet', name: 'Carteira backup', identifier: 'final 42', active: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    await source.saveWallet(wallet)
    const sourceEvents = await source.getOutboxEvents()
    await source.acknowledgeEvents([sourceEvents[0]!.eventId], '2026-01-02T00:00:00.000Z')
    const snapshot = await source.createConsistentSnapshot()
    expect(validateFinanceSnapshot(snapshot)).toMatchObject({ operations: 1, entries: 2, outbox: 2 })
    expect(snapshot.outbox.map((event) => event.status)).toEqual(['acked', 'pending'])
    const invalidAck = structuredClone(snapshot)
    invalidAck.sync_state[0]!.deviceAckSequence = 2
    expect(() => validateFinanceSnapshot(invalidAck)).toThrow(/deviceAckSequence.*prefixo contínuo/)

    const targetName = newDatabaseName()
    const target = repository({ databaseName: targetName })
    await target.commit(makeOperation({ idempotencyKey: 'restore-target-existing' }))
    await expect(target.restoreSnapshot(snapshot, false)).rejects.toThrow(/confirme explicitamente/)
    expect((await target.getOperations()).map((item) => item.idempotencyKey)).toEqual(['restore-target-existing'])

    const failing = repository({ databaseName: targetName, beforeRestoreWrite: () => { throw new Error('falha de restauração simulada') } })
    await expect(failing.restoreSnapshot(snapshot, true)).rejects.toThrow(/falha de restauração simulada/)
    expect((await target.getOperations()).map((item) => item.idempotencyKey)).toEqual(['restore-target-existing'])

    await target.restoreSnapshot(snapshot, true)
    expect((await target.getOperations()).map((item) => item.idempotencyKey)).toEqual(['restore-source'])
    expect((await target.getEntries()).map((entry) => entry.id).sort()).toEqual(snapshot.entries.map((entry) => entry.id).sort())
    const restoredEvents = await target.getOutboxEvents()
    expect(restoredEvents.map((event) => ({ eventId: event.eventId, deviceId: event.deviceId, sequence: event.sequence, localSequence: event.localSequence, status: event.status, payloadVersion: event.payloadVersion })))
      .toEqual(snapshot.outbox.map((event) => ({ eventId: event.eventId, deviceId: event.deviceId, sequence: event.sequence, localSequence: event.localSequence, status: event.status, payloadVersion: event.payloadVersion })))
    expect(await target.getWallets()).toEqual([wallet])
    expect(await target.getConfirmedSequence(snapshot.sync_state[0]!.deviceId!)).toBe(1)
    await target.restoreSnapshot(snapshot, true)
    expect(await target.getOutboxEvents()).toHaveLength(2)
  })

  it('restaura schema 4 mantendo eventos sem identidade nem versão de payload', async () => {
    const sourceOperation = makeOperation({ idempotencyKey: 'restore-v4-source' })
    const snapshot: FinanceSnapshotV4 = {
      schemaVersion: 4,
      operations: [{ ...sourceOperation, fingerprint: operationFingerprint(sourceOperation) }],
      entries: materializeEntries(sourceOperation),
      outbox: [{
        eventId: 'restore-v4-event', sequence: 1, operationId: sourceOperation.id,
        createdAt: sourceOperation.createdAt, status: 'pending', snapshot: sourceOperation,
      }],
      sync_state: [{ key: 'state', nextSequence: 2, cursor: 0 }],
    }
    const repo = repository({ databaseName: newDatabaseName() })
    await repo.restoreSnapshot(snapshot, true)
    const [restored] = await repo.getOutboxEvents()
    expect(restored).toMatchObject({ eventId: 'restore-v4-event', sequence: 1, localSequence: 1 })
    expect(restored?.deviceId).toBeUndefined()
    expect(restored?.payloadVersion).toBeUndefined()
    expect((await repo.getOperations())[0]?.id).toBe(sourceOperation.id)
  })

  it('fecha o resultado tardio após blocked sem invalidar uma abertura posterior', async () => {
    const databaseName = newDatabaseName()
    const blocker = await createLegacyV3Connection(databaseName)
    const requests: IDBOpenDBRequest[] = []
    const openedDatabases: IDBDatabase[] = []
    let retryPromise: Promise<Operation[]> | undefined
    const repo = repository({
      databaseName,
      createOpenRequest: (name, version) => {
        const request = indexedDB.open(name, version)
        const requestNumber = requests.push(request)
        request.addEventListener('success', () => {
          openedDatabases[requestNumber - 1] = request.result
          if (requestNumber === 1) retryPromise = repo.getOperations()
        })
        return request
      },
    })
    await expect(repo.getOperations()).rejects.toThrow(/bloqueada por outra conexão/)
    const lateSuccess = new Promise<void>((resolve) => {
      requests[0].addEventListener('success', () => resolve(), { once: true })
    })
    blocker.close()
    await lateSuccess
    expect(retryPromise).toBeDefined()
    await expect(retryPromise).resolves.toEqual([])
    expect(requests).toHaveLength(2)
    expect(() => openedDatabases[0].transaction('operations', 'readonly')).toThrow()
    expect(() => openedDatabases[1].transaction('operations', 'readonly')).not.toThrow()

    repo.close()
    await expect(repo.getOperations()).resolves.toEqual([])
    expect(requests).toHaveLength(3)
    repo.close()
  })

  it('mantém um único evento para commits concorrentes com a mesma chave', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    const first = makeOperation()
    const second = makeOperation({ idempotencyKey: first.idempotencyKey })
    const results = await Promise.all([repo.commit(first), repo.commit(second)])
    expect(results.filter((result) => !result.duplicate)).toHaveLength(1)
    expect(results.filter((result) => result.duplicate)).toHaveLength(1)
    expect(await repo.getOperations()).toHaveLength(1)
    expect(await repo.getEntries()).toHaveLength(2)
    expect(await repo.getOutboxEvents()).toHaveLength(1)
  })

  it('ACK parcial avança somente sobre uma sequência contínua e persiste no reinício', async () => {
    const databaseName = newDatabaseName()
    const repo = repository({ databaseName })
    await repo.commit(makeOperation())
    await repo.commit(makeOperation({ idempotencyKey: 'receipt-101' }))
    const events = await repo.getOutboxEvents()
    expect(await repo.acknowledgeEvents([events[1].eventId], '2026-01-03T00:00:00.000Z')).toBe(0)
    expect((await repo.getOutboxEvents()).map((event) => event.status)).toEqual(['pending', 'pending'])
    expect(await repo.acknowledgeEvents([events[0].eventId], '2026-01-03T00:00:01.000Z')).toBe(1)
    expect((await repo.getOutboxEvents()).map((event) => event.status)).toEqual(['acked', 'pending'])
    expect(await repo.acknowledgeEvents([events[1].eventId], '2026-01-03T00:00:02.000Z')).toBe(2)
    repo.close()
    const reopened = repository({ databaseName })
    expect(await reopened.getOutboxCursor()).toBe(2)
    expect((await reopened.getOutboxEvents()).map((event) => event.status)).toEqual(['acked', 'acked'])
    reopened.close()
  })

  it('consulta pendências e o próximo intervalo contínuo por dispositivo', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    await repo.commit(makeOperation({ idempotencyKey: 'interval-first' }))
    await repo.commit(makeOperation({ idempotencyKey: 'interval-second' }))
    const events = await repo.getOutboxEvents()
    const deviceId = events[0]!.deviceId!

    expect(await repo.getPendingOutboxCount()).toBe(2)
    expect(await repo.getPendingOutboxCount(deviceId)).toBe(2)
    expect((await repo.getPendingOutboxByDevice(deviceId)).map((event) => event.sequence)).toEqual([1, 2])
    expect(await repo.getConfirmedSequence(deviceId)).toBe(0)
    expect(await repo.getNextOutboxInterval(deviceId)).toMatchObject({ fromSequence: 1, toSequence: 2 })

    await repo.acknowledgeEvents([events[0]!.eventId])
    expect(await repo.getConfirmedSequence(deviceId)).toBe(1)
    expect(await repo.getNextOutboxInterval(deviceId)).toMatchObject({ fromSequence: 2, toSequence: 2 })
    expect(await repo.acknowledgeEvents([events[0]!.eventId])).toBe(1)
    await repo.acknowledgeEvents([events[1]!.eventId])
    expect(await repo.getPendingOutboxCount(deviceId)).toBe(0)
    expect(await repo.getNextOutboxInterval(deviceId)).toBeNull()
    repo.close()
  })

  it('não avança confirmação através de lacuna na sequência do dispositivo', async () => {
    const databaseName = newDatabaseName()
    const repo = repository({ databaseName })
    await repo.commit(makeOperation({ idempotencyKey: 'gap-first' }))
    await repo.commit(makeOperation({ idempotencyKey: 'gap-second' }))
    const [first, second] = await repo.getOutboxEvents()
    const deviceId = first!.deviceId!
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 5)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('outbox', 'readwrite')
      tx.objectStore('outbox').delete(first!.eventId)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    db.close()

    expect(await repo.acknowledgeEvents([second!.eventId])).toBe(0)
    expect(await repo.getConfirmedSequence(deviceId)).toBe(0)
    expect(await repo.getNextOutboxInterval(deviceId)).toBeNull()
    expect((await repo.getPendingOutboxByDevice(deviceId)).map((event) => event.sequence)).toEqual([2])
    repo.close()
  })

  it('mantém ACKs independentes entre dispositivos e não altera o prefixo local ao confirmar outro dispositivo', async () => {
    const databaseName = newDatabaseName()
    const repo = repository({ databaseName })
    await repo.commit(makeOperation({ idempotencyKey: 'device-a' }))
    await repo.commit(makeOperation({ idempotencyKey: 'device-b' }))
    const [first, second] = await repo.getOutboxEvents()
    const deviceA = first!.deviceId!
    const deviceB = '7c2a4758-e01b-4ad4-9a0c-982ec59f2c00'
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 5)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('outbox', 'readwrite')
      tx.objectStore('outbox').put({ ...second, deviceId: deviceB, sequence: 1 })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
    db.close()

    expect(await repo.acknowledgeEvents([second!.eventId])).toBe(1)
    expect(await repo.getConfirmedSequence(deviceB)).toBe(1)
    expect(await repo.getConfirmedSequence(deviceA)).toBe(0)
    expect(await repo.getOutboxCursor()).toBe(0)
    expect(await repo.acknowledgeEvents([first!.eventId])).toBe(1)
    expect(await repo.getConfirmedSequence(deviceA)).toBe(1)
    repo.close()
  })

  it('rejeita ACK desconhecido sem confirmar eventos nem avançar cursor', async () => {
    const repo = repository({ databaseName: newDatabaseName() })
    await repo.commit(makeOperation())
    await expect(repo.acknowledgeEvents(['unknown-event'])).rejects.toThrow(/evento desconhecido/)
    expect((await repo.getOutboxEvents())[0].status).toBe('pending')
    expect(await repo.getOutboxCursor()).toBe(0)
  })
})
