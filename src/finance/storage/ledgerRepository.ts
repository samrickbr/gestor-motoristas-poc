import {
  materializeEntries,
  operationFingerprint,
  reconstructBalances,
  validateOperation,
  type BalanceProjection,
  type JournalEntry,
  type Operation,
} from '../domain'
import { createUuidV4 } from '../../utils/uuid'
import {
  EMPTY_PLANNING_DATA,
  validateRicPlanningData,
  type Budget,
  type FinancialGoal,
  type Payable,
  type Receivable,
  type RicPlanningData,
  type Safe,
} from '../planning'
import { validateFinanceSnapshot, type FinanceSnapshot, type FinanceSnapshotV5 } from '../backup/snapshot'

export interface StoredOperation extends Operation {
  fingerprint: string
}

export type OutboxStatus = 'pending' | 'acked'

export type MutableEntityType = 'wallet' | 'payable' | 'receivable' | 'goal' | 'safe' | 'budget'
export type MutableEntity = Wallet | Payable | Receivable | FinancialGoal | Safe | Budget

export interface EntityChangePayload {
  entityType: MutableEntityType
  entityId: string
  change: 'created' | 'updated'
  entity: MutableEntity
}

export interface Schema4OutboxEvent {
  eventId: string
  sequence: number
  operationId: string
  createdAt: string
  status: OutboxStatus
  snapshot: Operation
  acknowledgedAt?: string
}

export interface OutboxEvent {
  eventId: string
  /** Sequence scoped to deviceId for newly created events; legacy rows keep their original unscoped value. */
  sequence: number
  /** Local insertion order, retained for schema 4 backup projection and legacy rows. */
  localSequence?: number
  deviceId?: string
  operationId?: string
  entityId?: string
  eventType?: string
  /** Version of the complete financial-operation payload; absent only on legacy rows. */
  payloadVersion?: number
  schemaVersion?: number
  createdAt: string
  status: OutboxStatus
  payload?: Operation | EntityChangePayload
  /** Compatibility view; new records synthesize this from payload when read. */
  snapshot?: Operation
  acknowledgedAt?: string
}

type StoredOutboxEvent = Omit<OutboxEvent, 'snapshot'> & { snapshot?: Operation }

interface OutboxEventDraft {
  eventType: string
  createdAt: string
  operationId?: string
  entityId?: string
  payload: Operation | EntityChangePayload
}

export interface SyncState {
  key: 'state'
  /** Legacy local ordering preserved for schema 4 backup compatibility. */
  nextSequence: number
  /** Legacy local ACK cursor, kept separate from the per-device ACK prefix. */
  cursor: number
  /** Greatest contiguous acknowledged sequence for deviceId. */
  deviceAckSequence?: number
  deviceId?: string
  nextDeviceSequence?: number
  wallets?: Wallet[]
  ricData?: RicPlanningData
}

export interface OutboxSequenceInterval {
  deviceId: string
  fromSequence: number
  toSequence: number
  events: OutboxEvent[]
}

export interface Wallet {
  id: string
  name: string
  identifier: string
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface LedgerRepositoryOptions {
  databaseName?: string
  /** Test seam for pausing before the IndexedDB open request begins. */
  beforeDatabaseOpen?: () => Promise<void>
  /** Test seam for observing and controlling open requests. */
  createOpenRequest?: (databaseName: string, version: number) => IDBOpenDBRequest
  /** Test seam for simulating a failure between operation and entry writes. */
  beforeEntryWrite?: () => void
  /** Test seam for simulating a failure before the outbox write. */
  beforeOutboxWrite?: () => void
  /** Test seam for simulating a failure during an atomic snapshot restore. */
  beforeRestoreWrite?: () => void
  createEventId?: () => string
  /** Test seam for the persistent device UUID; production always uses cryptographic UUID v4. */
  createDeviceId?: () => string
}

export interface LedgerRepository {
  commit(operation: Operation, walletToSave?: Wallet, ricDataToSave?: RicPlanningData, expectedRicData?: RicPlanningData, expectedAccountBalances?: Readonly<Record<string, number>>): Promise<{ operation: Operation; duplicate: boolean }>
  getOperations(): Promise<Operation[]>
  getEntries(): Promise<JournalEntry[]>
  getBalanceProjection(): Promise<BalanceProjection[]>
  getOutboxEvents(): Promise<OutboxEvent[]>
  getPendingOutbox(limit?: number): Promise<OutboxEvent[]>
  getPendingOutboxCount(deviceId?: string): Promise<number>
  getPendingOutboxByDevice(deviceId: string, limit?: number): Promise<OutboxEvent[]>
  getNextOutboxInterval(deviceId: string): Promise<OutboxSequenceInterval | null>
  getConfirmedSequence(deviceId: string): Promise<number>
  acknowledgeEvents(eventIds: readonly string[], acknowledgedAt?: string): Promise<number>
  getOutboxCursor(): Promise<number>
  getWallets(): Promise<Wallet[]>
  saveWallet(wallet: Wallet): Promise<void>
  getRicPlanningData(): Promise<RicPlanningData>
  saveRicPlanningData(data: RicPlanningData, expectedData?: RicPlanningData): Promise<void>
  createConsistentSnapshot(): Promise<{
    schemaVersion: 5
    operations: StoredOperation[]
    entries: JournalEntry[]
    outbox: OutboxEvent[]
    sync_state: SyncState[]
  }>
  restoreSnapshot(snapshot: FinanceSnapshot, confirmReplacement: boolean): Promise<void>
  close(): void
}

const DEFAULT_DATABASE_NAME = 'gestor-motoristas-ledger'
const DATABASE_VERSION = 5
const OPERATIONS_STORE = 'operations'
const ENTRIES_STORE = 'entries'
const OUTBOX_STORE = 'outbox'
const SYNC_STATE_STORE = 'sync_state'

function createOutboxIndexes(store: IDBObjectStore): void {
  if (!store.indexNames.contains('eventId')) store.createIndex('eventId', 'eventId', { unique: true })
  if (!store.indexNames.contains('status')) store.createIndex('status', 'status')
  if (!store.indexNames.contains('localSequence')) store.createIndex('localSequence', 'localSequence', { unique: true })
  if (!store.indexNames.contains('deviceSequence')) {
    store.createIndex('deviceSequence', ['deviceId', 'sequence'], { unique: true })
  }
}

function migrateOutboxStore(db: IDBDatabase, transaction: IDBTransaction, legacyStore: IDBObjectStore): void {
  const temporaryStoreName = 'outbox_v5_migration'
  if (db.objectStoreNames.contains(temporaryStoreName)) {
    try { transaction.abort() } catch { /* already aborted */ }
    return
  }
  const temporaryStore = db.createObjectStore(temporaryStoreName, { keyPath: 'eventId' })
  createOutboxIndexes(temporaryStore)

  const legacyCursorRequest = legacyStore.openCursor()
  legacyCursorRequest.onsuccess = () => {
    const cursor = legacyCursorRequest.result
    if (cursor) {
      const legacyEvent = cursor.value as StoredOutboxEvent
      temporaryStore.add({ ...legacyEvent, localSequence: legacyEvent.sequence })
      cursor.continue()
      return
    }

    db.deleteObjectStore(OUTBOX_STORE)
    const migratedStore = db.createObjectStore(OUTBOX_STORE, { keyPath: 'eventId' })
    createOutboxIndexes(migratedStore)
    const migratedCursorRequest = temporaryStore.openCursor()
    migratedCursorRequest.onsuccess = () => {
      const migratedCursor = migratedCursorRequest.result
      if (migratedCursor) {
        migratedStore.add(migratedCursor.value)
        migratedCursor.continue()
      } else {
        db.deleteObjectStore(temporaryStoreName)
      }
    }
  }
  legacyCursorRequest.onerror = () => {
    try { transaction.abort() } catch { /* already aborted */ }
  }
}

function compareOutboxLocalOrder(left: StoredOutboxEvent, right: StoredOutboxEvent): number {
  return (left.localSequence ?? left.sequence) - (right.localSequence ?? right.sequence)
}

function contiguousAcknowledgedSequence(
  events: readonly StoredOutboxEvent[],
  deviceId: string,
  overrides: ReadonlyMap<string, OutboxStatus> = new Map(),
): number {
  const statusBySequence = new Map<number, OutboxStatus>()
  for (const event of events) {
    if (event.deviceId !== deviceId) continue
    statusBySequence.set(event.sequence, overrides.get(event.eventId) ?? event.status)
  }
  let sequence = 0
  while (statusBySequence.get(sequence + 1) === 'acked') sequence++
  return sequence
}

function isUuidV4(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function withCompatibilitySnapshot(event: StoredOutboxEvent): OutboxEvent {
  const snapshot = isOperation(event.payload) ? event.payload : event.snapshot
  if (!snapshot && event.eventType === 'financial_operation.created') {
    throw new Error(`Evento ${event.eventId} não possui payload financeiro.`)
  }
  return { ...event, ...(snapshot ? { snapshot: structuredClone(snapshot) } : {}) }
}

function toSchema5OutboxEvent(event: StoredOutboxEvent): OutboxEvent {
  if (event.payload !== undefined || !event.snapshot) return structuredClone(event)
  const { snapshot, ...legacyEnvelope } = event
  return { ...legacyEnvelope, payload: structuredClone(snapshot) }
}

function isOperation(value: unknown): value is Operation {
  return value !== null && typeof value === 'object' && 'entries' in value && Array.isArray(value.entries)
}

function entityEventType(entityType: MutableEntityType): string {
  return entityType === 'wallet' ? 'wallet.changed' : `planning.${entityType}.changed`
}

function entityChangeDraft<T extends MutableEntity>(entityType: MutableEntityType, change: 'created' | 'updated', entity: T): OutboxEventDraft {
  const payload: EntityChangePayload = {
    entityType,
    entityId: entity.id,
    change,
    entity: structuredClone(entity),
  }
  return { eventType: entityEventType(entityType), entityId: entity.id, createdAt: new Date().toISOString(), payload }
}

function diffEntityList<T extends MutableEntity>(entityType: MutableEntityType, previous: readonly T[], next: readonly T[]): OutboxEventDraft[] {
  const beforeById = new Map(previous.map((entity) => [entity.id, entity]))
  const afterById = new Map(next.map((entity) => [entity.id, entity]))
  if ([...beforeById.keys()].some((id) => !afterById.has(id))) {
    throw new Error(`Remoção de ${entityType} não está disponível nesta etapa.`)
  }
  const drafts: OutboxEventDraft[] = []
  for (const entity of next) {
    const previousEntity = beforeById.get(entity.id)
    const change = previousEntity ? 'updated' : 'created'
    if (previousEntity && JSON.stringify(previousEntity) === JSON.stringify(entity)) continue
    drafts.push(entityChangeDraft(entityType, change, entity))
  }
  return drafts
}

function planningEventDrafts(previous: RicPlanningData, next: RicPlanningData): OutboxEventDraft[] {
  return [
    ...diffEntityList('payable', previous.payables, next.payables),
    ...diffEntityList('receivable', previous.receivables, next.receivables),
    ...diffEntityList('goal', previous.goals, next.goals),
    ...diffEntityList('safe', previous.safes, next.safes),
    ...diffEntityList('budget', previous.budgets, next.budgets),
  ]
}

function appendOutboxEvents(
  outbox: IDBObjectStore,
  syncState: IDBObjectStore,
  state: SyncState,
  drafts: readonly OutboxEventDraft[],
  options: LedgerRepositoryOptions,
  statePatch: Partial<SyncState>,
  onError: (error: Error) => void,
): void {
  if (!drafts.length) return
  const fail = (cause: unknown) => {
    onError(cause instanceof Error ? cause : new Error('Falha ao registrar alteração no outbox.'))
  }
  const persist = (deviceId: string, deviceSequence: number) => {
    try {
      if (!isUuidV4(deviceId) || !Number.isSafeInteger(deviceSequence) || deviceSequence < 1 ||
          !Number.isSafeInteger(state.nextSequence) || state.nextSequence < 1) {
        throw new Error('Identidade ou sequência persistida do dispositivo inválida.')
      }
      let nextDeviceSequence = deviceSequence
      let nextLocalSequence = state.nextSequence
      for (const draft of drafts) {
        const event: StoredOutboxEvent = {
          eventId: (options.createEventId ?? createUuidV4)(),
          deviceId,
          sequence: nextDeviceSequence++,
          localSequence: nextLocalSequence++,
          ...(draft.operationId ? { operationId: draft.operationId } : {}),
          ...(draft.entityId ? { entityId: draft.entityId } : {}),
          eventType: draft.eventType,
          schemaVersion: 1,
          payloadVersion: 1,
          createdAt: draft.createdAt,
          status: 'pending',
          payload: structuredClone(draft.payload),
        }
        if (!event.eventId.trim()) throw new Error('UUID do evento da outbox inválido.')
        outbox.add(event)
      }
      syncState.put({
        ...state,
        ...statePatch,
        deviceId,
        nextDeviceSequence,
        nextSequence: nextLocalSequence,
      })
    } catch (error) {
      fail(error)
    }
  }

  if (state.deviceId !== undefined) {
    if (state.nextDeviceSequence === undefined) {
      fail(new Error('Identidade do dispositivo sem contador persistido.'))
      return
    }
    persist(state.deviceId, state.nextDeviceSequence)
    return
  }
  if (state.nextDeviceSequence !== undefined && state.nextDeviceSequence !== 1) {
    fail(new Error('Contador do dispositivo sem identidade persistida.'))
    return
  }
  const existingEvents = outbox.getAll()
  existingEvents.onsuccess = () => {
    try {
      if ((existingEvents.result as StoredOutboxEvent[]).some((event) => event.deviceId !== undefined)) {
        throw new Error('Eventos do dispositivo existem, mas sua identidade persistida está ausente.')
      }
      const deviceId = (options.createDeviceId ?? createUuidV4)()
      if (!isUuidV4(deviceId)) throw new Error('Não foi possível criar uma identidade UUID v4 válida para este dispositivo.')
      persist(deviceId, 1)
    } catch (error) {
      fail(error)
    }
  }
  existingEvents.onerror = () => fail(existingEvents.error)
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Falha no IndexedDB.'))
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('Transação cancelada.'))
    transaction.onerror = () => reject(transaction.error ?? new Error('Falha na transação.'))
  })
}

export function createLedgerRepository(options: LedgerRepositoryOptions = {}): LedgerRepository {
  const databaseName = options.databaseName ?? DEFAULT_DATABASE_NAME
  let databasePromise: Promise<IDBDatabase> | null = null

  function openDatabase(): Promise<IDBDatabase> {
    if (databasePromise) return databasePromise
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB não está disponível neste navegador.'))
    }

    let settled = false
    let fail!: (error: Error) => void
    let beginOpen!: () => void
    const attemptPromise = new Promise<IDBDatabase>((resolve, reject) => {
      fail = (error: Error) => {
        if (settled) return
        settled = true
        if (databasePromise === attemptPromise) databasePromise = null
        reject(error)
      }
      beginOpen = () => {
        if (settled) return
        let request: IDBOpenDBRequest
        try {
          request = options.createOpenRequest?.(databaseName, DATABASE_VERSION) ??
            indexedDB.open(databaseName, DATABASE_VERSION)
        } catch (error) {
          fail(error instanceof Error ? error : new Error('Falha ao abrir o diário financeiro.'))
          return
        }
        request.onupgradeneeded = (event) => {
          const db = request.result
          const operations = db.objectStoreNames.contains(OPERATIONS_STORE)
            ? request.transaction!.objectStore(OPERATIONS_STORE)
            : db.createObjectStore(OPERATIONS_STORE, { keyPath: 'id' })
          if (!operations.indexNames.contains('idempotencyKey')) {
            operations.createIndex('idempotencyKey', 'idempotencyKey', { unique: true })
          }
          if (operations.indexNames.contains('reversesOperationId') &&
              !operations.index('reversesOperationId').unique) {
            operations.deleteIndex('reversesOperationId')
          }
          if (!operations.indexNames.contains('reversesOperationId')) {
            operations.createIndex('reversesOperationId', 'reversesOperationId', { unique: true })
          }
          const entries = db.objectStoreNames.contains(ENTRIES_STORE)
            ? request.transaction!.objectStore(ENTRIES_STORE)
            : db.createObjectStore(ENTRIES_STORE, { keyPath: 'id' })
          if (!entries.indexNames.contains('operationId')) entries.createIndex('operationId', 'operationId')
          if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
            createOutboxIndexes(db.createObjectStore(OUTBOX_STORE, { keyPath: 'eventId' }))
          } else {
            const existingOutbox = request.transaction!.objectStore(OUTBOX_STORE)
            if (existingOutbox.keyPath === 'sequence') {
              migrateOutboxStore(db, request.transaction!, existingOutbox)
            } else {
              createOutboxIndexes(existingOutbox)
            }
          }
          const hasSyncState = db.objectStoreNames.contains(SYNC_STATE_STORE)
          const syncState = hasSyncState
            ? request.transaction!.objectStore(SYNC_STATE_STORE)
            : db.createObjectStore(SYNC_STATE_STORE, { keyPath: 'key' })
          if (!hasSyncState) {
            syncState.put({ key: 'state', nextSequence: 1, cursor: 0 } satisfies SyncState)
          } else if (event.oldVersion < 5) {
            const stateRequest = syncState.get('state')
            stateRequest.onsuccess = () => {
              const state = stateRequest.result as SyncState | undefined
              if (state && state.nextDeviceSequence === undefined && state.deviceId === undefined) {
                syncState.put({ ...state, nextDeviceSequence: 1 })
              }
            }
          }
        }
        request.onsuccess = () => {
          const db = request.result
          if (settled || databasePromise !== attemptPromise) {
            db.close()
            return
          }
          settled = true
          db.onversionchange = () => {
            db.close()
            if (databasePromise === attemptPromise) databasePromise = null
          }
          resolve(db)
        }
        request.onerror = () => {
          fail(request.error ?? new Error('Falha ao abrir o diário financeiro.'))
        }
        request.onblocked = () => {
          fail(new Error('A abertura do diário foi bloqueada por outra conexão.'))
        }
      }
    })
    databasePromise = attemptPromise
    try {
      if (options.beforeDatabaseOpen) {
        void options.beforeDatabaseOpen().then(beginOpen, (error: unknown) => {
          fail(error instanceof Error ? error : new Error('Falha ao preparar a abertura do diário.'))
        })
      } else {
        beginOpen()
      }
    } catch (error) {
      fail(error instanceof Error ? error : new Error('Falha ao preparar a abertura do diário.'))
    }
    return attemptPromise
  }

  async function readAll<T>(storeName: string): Promise<T[]> {
    const db = await openDatabase()
    const tx = db.transaction(storeName, 'readonly')
    const done = transactionDone(tx)
    const rows = await requestResult(tx.objectStore(storeName).getAll()) as T[]
    await done
    return rows
  }

  return {
    async commit(operation, walletToSave, ricDataToSave, expectedRicData, expectedAccountBalances) {
      const committedOperation = copyOperation(operation)
      validateOperation(committedOperation)
      if (walletToSave && (!walletToSave.id.trim() || !walletToSave.name.trim())) throw new Error('Nome e identificação da carteira são obrigatórios.')
      if (ricDataToSave) validateRicPlanningData(ricDataToSave)
      if (expectedRicData) validateRicPlanningData(expectedRicData)
      if (expectedAccountBalances && Object.entries(expectedAccountBalances).some(([accountId, balance]) => !accountId.trim() || !Number.isSafeInteger(balance))) {
        throw new Error('Saldos esperados inválidos para validar a operação.')
      }
      const fingerprint = operationFingerprint(committedOperation)
      const snapshot = cloneOperation(committedOperation)
      const db = await openDatabase()
      const tx = db.transaction([OPERATIONS_STORE, ENTRIES_STORE, OUTBOX_STORE, SYNC_STATE_STORE], 'readwrite')
      const done = transactionDone(tx)
      let outcome: { operation: Operation; duplicate: boolean } | undefined
      let explicitFailure: Error | undefined
      const operations = tx.objectStore(OPERATIONS_STORE)
      const entries = tx.objectStore(ENTRIES_STORE)
      const outbox = tx.objectStore(OUTBOX_STORE)
      const syncState = tx.objectStore(SYNC_STATE_STORE)
      const lookup = operations.index('idempotencyKey').get(committedOperation.idempotencyKey)

      const writeOperation = () => {
        try {
          operations.add({ ...committedOperation, fingerprint })
          options.beforeEntryWrite?.()
          for (const entry of materializeEntries(committedOperation)) entries.add(entry)
          options.beforeOutboxWrite?.()
          const stateRequest = syncState.get('state')
          stateRequest.onsuccess = () => {
            try {
              const state = stateRequest.result as SyncState | undefined
              if (!state || !Number.isSafeInteger(state.nextSequence) || state.nextSequence < 1) {
                throw new Error('Estado de sequência da outbox inválido.')
              }
              if (expectedRicData && JSON.stringify(state.ricData ?? EMPTY_PLANNING_DATA) !== JSON.stringify(expectedRicData)) {
                explicitFailure = new Error('O planejamento mudou em outra tela. Atualize os dados e tente novamente.')
                tx.abort()
                return
              }
              const nextWallets = walletToSave ? [...(state.wallets ?? [])] : state.wallets
              const normalizedWallet = walletToSave
                ? { ...walletToSave, name: walletToSave.name.trim(), identifier: walletToSave.identifier.trim() }
                : undefined
              if (nextWallets && normalizedWallet) {
                const walletIndex = nextWallets.findIndex((wallet) => wallet.id === normalizedWallet.id)
                if (walletIndex < 0) nextWallets.push(normalizedWallet)
                else nextWallets[walletIndex] = normalizedWallet
              }
              const nextRicData = ricDataToSave ? structuredClone(ricDataToSave) : state.ricData
              const drafts: OutboxEventDraft[] = [{
                eventType: 'financial_operation.created',
                operationId: committedOperation.id,
                createdAt: committedOperation.createdAt,
                payload: snapshot,
              }]
              if (normalizedWallet) {
                drafts.push(...diffEntityList('wallet', state.wallets ?? [], nextWallets ?? []))
              }
              if (ricDataToSave) {
                drafts.push(...planningEventDrafts(state.ricData ?? EMPTY_PLANNING_DATA, ricDataToSave))
              }
              appendOutboxEvents(outbox, syncState, state, drafts, options, {
                ...(nextWallets ? { wallets: nextWallets } : {}),
                ...(nextRicData ? { ricData: nextRicData } : {}),
              }, (error) => {
                explicitFailure = error
                try { tx.abort() } catch { /* already aborted */ }
              })
              outcome = { operation: committedOperation, duplicate: false }
            } catch (error) {
              explicitFailure = error instanceof Error ? error : new Error('Falha ao preparar evento da outbox.')
              try { tx.abort() } catch { /* already aborted */ }
            }
          }
        } catch (error) {
          explicitFailure = error instanceof Error ? error : new Error('Falha ao preparar operação financeira.')
          try { tx.abort() } catch { /* already aborted */ }
        }
      }

      const writeIfBalancesMatch = () => {
        if (!expectedAccountBalances) { writeOperation(); return }
        const balanceRead = entries.getAll()
        balanceRead.onsuccess = () => {
          try {
            const current = reconstructBalances(balanceRead.result as JournalEntry[])
            for (const [accountId, expected] of Object.entries(expectedAccountBalances)) {
              const actual = current.find((item) => item.accountId === accountId && item.currency === 'BRL')?.amountCents ?? 0
              if (actual !== expected) throw new Error('O saldo mudou antes da confirmação. Revise os valores e tente novamente.')
            }
            writeOperation()
          } catch (error) {
            explicitFailure = error instanceof Error ? error : new Error('Não foi possível validar o saldo atual.')
            try { tx.abort() } catch { /* already aborted */ }
          }
        }
      }

      lookup.onsuccess = () => {
        const existing = lookup.result as StoredOperation | undefined
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            explicitFailure = new Error('A chave de idempotência já foi usada por outra operação.')
            try { tx.abort() } catch { /* already aborted */ }
            return
          }
          outcome = { operation: stripFingerprint(existing), duplicate: true }
          return
        }
        if (!committedOperation.reversesOperationId) {
          writeIfBalancesMatch()
          return
        }
        const sourceId = committedOperation.reversesOperationId
        const source = operations.get(sourceId)
        source.onsuccess = () => {
          if (!source.result) {
            explicitFailure = new Error('A operação original do estorno não foi encontrada.')
            try { tx.abort() } catch { /* already aborted */ }
            return
          }
          const original = source.result as StoredOperation
          if (original.type === 'reversal') {
            explicitFailure = new Error('Não é permitido estornar uma operação de estorno.')
            try { tx.abort() } catch { /* already aborted */ }
            return
          }
          if (!isExactReversal(committedOperation, original)) {
            explicitFailure = new Error('As partidas do estorno devem inverter exatamente as partidas originais.')
            try { tx.abort() } catch { /* already aborted */ }
            return
          }
          const priorReversal = operations.index('reversesOperationId').getKey(sourceId)
          priorReversal.onsuccess = () => {
            if (priorReversal.result !== undefined) {
              explicitFailure = new Error('A operação original já possui estorno integral.')
              try { tx.abort() } catch { /* already aborted */ }
              return
            }
            writeIfBalancesMatch()
          }
        }
      }

      try {
        await done
      } catch (error) {
        if (explicitFailure) throw explicitFailure
        if (error instanceof DOMException && error.name === 'ConstraintError') {
          throw new Error('Uma chave ou identificador único já foi usado por outra operação.', { cause: error })
        }
        throw error
      }
      if (!outcome) {
        throw new Error('A chave de idempotência já foi usada por outra operação.')
      }
      return outcome
    },

    async getOperations() {
      const stored = await readAll<StoredOperation>(OPERATIONS_STORE)
      return stored.map(stripFingerprint).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    },

    getEntries() {
      return readAll<JournalEntry>(ENTRIES_STORE)
    },

    async getOutboxEvents() {
      return (await readAll<StoredOutboxEvent>(OUTBOX_STORE))
        .sort(compareOutboxLocalOrder)
        .map(withCompatibilitySnapshot)
    },

    async getPendingOutbox(limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('O limite do lote deve ser um inteiro positivo.')
      return (await readAll<StoredOutboxEvent>(OUTBOX_STORE))
        .filter((event) => event.status === 'pending')
        .sort(compareOutboxLocalOrder)
        .slice(0, limit)
        .map(withCompatibilitySnapshot)
    },

    async getPendingOutboxCount(deviceId) {
      return (await readAll<StoredOutboxEvent>(OUTBOX_STORE))
        .filter((event) => event.status === 'pending' && (deviceId === undefined || event.deviceId === deviceId))
        .length
    },

    async getPendingOutboxByDevice(deviceId, limit = 100) {
      if (!deviceId.trim()) throw new Error('A identidade do dispositivo é obrigatória.')
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('O limite do lote deve ser um inteiro positivo.')
      return (await readAll<StoredOutboxEvent>(OUTBOX_STORE))
        .filter((event) => event.status === 'pending' && event.deviceId === deviceId)
        .sort((left, right) => left.sequence - right.sequence)
        .slice(0, limit)
        .map(withCompatibilitySnapshot)
    },

    async getNextOutboxInterval(deviceId) {
      if (!deviceId.trim()) throw new Error('A identidade do dispositivo é obrigatória.')
      const events = await readAll<StoredOutboxEvent>(OUTBOX_STORE)
      const confirmedSequence = contiguousAcknowledgedSequence(events, deviceId)
      const bySequence = new Map(events
        .filter((event) => event.deviceId === deviceId)
        .map((event) => [event.sequence, event]))
      const first = bySequence.get(confirmedSequence + 1)
      if (!first || first.status !== 'pending') return null
      const interval: OutboxEvent[] = []
      let sequence = confirmedSequence + 1
      while (true) {
        const event = bySequence.get(sequence)
        if (!event || event.status !== 'pending') break
        interval.push(withCompatibilitySnapshot(event))
        sequence++
      }
      const firstSequence = interval[0]?.sequence
      const lastSequence = interval.at(-1)?.sequence
      if (firstSequence === undefined || lastSequence === undefined) return null
      return { deviceId, fromSequence: firstSequence, toSequence: lastSequence, events: interval }
    },

    async getConfirmedSequence(deviceId) {
      if (!deviceId.trim()) throw new Error('A identidade do dispositivo é obrigatória.')
      return contiguousAcknowledgedSequence(await readAll<StoredOutboxEvent>(OUTBOX_STORE), deviceId)
    },

    async acknowledgeEvents(eventIds, acknowledgedAt = new Date().toISOString()) {
      if (!Array.isArray(eventIds) || eventIds.some((id) => typeof id !== 'string' || !id.trim()) ||
          new Set(eventIds).size !== eventIds.length) {
        throw new Error('ACK inválido: IDs de evento ausentes ou repetidos.')
      }
      if (Number.isNaN(Date.parse(acknowledgedAt))) throw new Error('Data de ACK inválida.')
      const db = await openDatabase()
      const tx = db.transaction([OUTBOX_STORE, SYNC_STATE_STORE], 'readwrite')
      const done = transactionDone(tx)
      const outbox = tx.objectStore(OUTBOX_STORE)
      const syncState = tx.objectStore(SYNC_STATE_STORE)
      let explicitFailure: Error | undefined
      let cursor = 0
      const allRequest = outbox.getAll()
      allRequest.onsuccess = () => {
        try {
          const events = allRequest.result as StoredOutboxEvent[]
          const byId = new Map(events.map((event) => [event.eventId, event]))
          const selected = eventIds.map((id) => byId.get(id))
          if (selected.some((event) => !event)) throw new Error('ACK inválido: evento desconhecido.')
          const selectedEvents = selected as StoredOutboxEvent[]
          const selectedDeviceIds = new Set(selectedEvents.map((event) => event.deviceId).filter((id): id is string => Boolean(id)))
          if (selectedDeviceIds.size > 1) throw new Error('ACK inválido: eventos de dispositivos diferentes devem ser confirmados separadamente.')
          const stateRequest = syncState.get('state')
          stateRequest.onsuccess = () => {
            try {
              const state = stateRequest.result as SyncState
              const selectedDeviceId = [...selectedDeviceIds][0]
              const deviceId = selectedDeviceId ?? state.deviceId
              const provisionalOverrides = new Map(selectedEvents
                .filter((event) => event.deviceId === deviceId)
                .map((event) => [event.eventId, 'acked' as const]))
              const provisionalPrefix = deviceId
                ? contiguousAcknowledgedSequence(events, deviceId, provisionalOverrides)
                : 0
              const acknowledgedIds = new Set(selectedEvents
                .filter((event) => event.deviceId === undefined || (event.deviceId === deviceId && event.sequence <= provisionalPrefix))
                .map((event) => event.eventId))
              const acknowledgedOverrides = new Map([...acknowledgedIds].map((id) => [id, 'acked' as const]))
              for (const event of selectedEvents) {
                if (acknowledgedIds.has(event.eventId) && event.status !== 'acked') {
                  outbox.put({ ...event, status: 'acked', acknowledgedAt })
                }
              }

              const statusByLocalSequence = new Map(events.map((event) => [event.localSequence ?? event.sequence, event.status]))
              for (const event of selectedEvents) {
                if (acknowledgedIds.has(event.eventId)) statusByLocalSequence.set(event.localSequence ?? event.sequence, 'acked')
              }
              let localCursor = state.cursor
              while (statusByLocalSequence.get(localCursor + 1) === 'acked') localCursor++

              if (!deviceId) {
                cursor = localCursor
                syncState.put({ ...state, cursor: localCursor })
                return
              }
              const deviceAckSequence = contiguousAcknowledgedSequence(events, deviceId, acknowledgedOverrides)
              cursor = deviceAckSequence
              syncState.put({
                ...state,
                cursor: localCursor,
                ...(state.deviceId === deviceId ? { deviceAckSequence } : {}),
              })
            } catch (error) {
              explicitFailure = error instanceof Error ? error : new Error('Falha ao validar ACK.')
              try { tx.abort() } catch { /* already aborted */ }
            }
          }
        } catch (error) {
          explicitFailure = error instanceof Error ? error : new Error('Falha ao validar ACK.')
          try { tx.abort() } catch { /* already aborted */ }
        }
      }
      try {
        await done
      } catch (error) {
        if (explicitFailure) throw explicitFailure
        throw error
      }
      return cursor
    },

    async getOutboxCursor() {
      const db = await openDatabase()
      const tx = db.transaction([OUTBOX_STORE, SYNC_STATE_STORE], 'readonly')
      const done = transactionDone(tx)
      const [row, events] = await Promise.all([
        requestResult(tx.objectStore(SYNC_STATE_STORE).get('state')) as Promise<SyncState | undefined>,
        requestResult(tx.objectStore(OUTBOX_STORE).getAll()) as Promise<StoredOutboxEvent[]>,
      ])
      await done
      return row?.deviceId
        ? contiguousAcknowledgedSequence(events, row.deviceId)
        : row?.cursor ?? 0
    },

    async getWallets() {
      const db = await openDatabase()
      const tx = db.transaction(SYNC_STATE_STORE, 'readonly')
      const done = transactionDone(tx)
      const state = await requestResult(tx.objectStore(SYNC_STATE_STORE).get('state')) as SyncState | undefined
      await done
      return [...(state?.wallets ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    },

    async saveWallet(wallet) {
      if (!wallet.id.trim() || !wallet.name.trim() || !wallet.createdAt || !wallet.updatedAt) {
        throw new Error('Nome, identificação e datas da carteira são obrigatórios.')
      }
      const db = await openDatabase()
      const tx = db.transaction([SYNC_STATE_STORE, OUTBOX_STORE], 'readwrite')
      const done = transactionDone(tx)
      const store = tx.objectStore(SYNC_STATE_STORE)
      const outbox = tx.objectStore(OUTBOX_STORE)
      const get = store.get('state')
      get.onsuccess = () => {
        try {
          const state = get.result as SyncState | undefined
          if (!state) { tx.abort(); return }
          const previous = state.wallets ?? []
          const normalized = { ...wallet, name: wallet.name.trim(), identifier: wallet.identifier.trim() }
          const next = [...previous]
          const index = next.findIndex((item) => item.id === normalized.id)
          if (index < 0) next.push(normalized)
          else next[index] = normalized
          const drafts = diffEntityList('wallet', previous, next)
          appendOutboxEvents(outbox, store, state, drafts, options, { wallets: next }, (error) => {
            try { tx.abort() } catch { /* already aborted */ }
            throw error
          })
        } catch {
          try { tx.abort() } catch { /* already aborted */ }
        }
      }
      await done
    },

    async getRicPlanningData() {
      const db = await openDatabase()
      const tx = db.transaction(SYNC_STATE_STORE, 'readonly')
      const done = transactionDone(tx)
      const state = await requestResult(tx.objectStore(SYNC_STATE_STORE).get('state')) as SyncState | undefined
      await done
      const data = structuredClone(state?.ricData ?? EMPTY_PLANNING_DATA)
      validateRicPlanningData(data)
      return data
    },

    async saveRicPlanningData(data, expectedData) {
      validateRicPlanningData(data)
      if (expectedData) validateRicPlanningData(expectedData)
      const db = await openDatabase()
      const tx = db.transaction([SYNC_STATE_STORE, OUTBOX_STORE], 'readwrite')
      const done = transactionDone(tx)
      const store = tx.objectStore(SYNC_STATE_STORE)
      const outbox = tx.objectStore(OUTBOX_STORE)
      const get = store.get('state')
      let stale = false
      let explicitFailure: Error | undefined
      get.onsuccess = () => {
        try {
          const state = get.result as SyncState | undefined
          if (!state) { tx.abort(); return }
          const previous = state.ricData ?? EMPTY_PLANNING_DATA
          if (expectedData && JSON.stringify(previous) !== JSON.stringify(expectedData)) {
            stale = true
            tx.abort()
            return
          }
          const drafts = planningEventDrafts(previous, data)
          appendOutboxEvents(outbox, store, state, drafts, options, { ricData: structuredClone(data) }, (error) => {
            explicitFailure = error
            try { tx.abort() } catch { /* already aborted */ }
          })
        } catch (error) {
          explicitFailure = error instanceof Error ? error : new Error('Não foi possível registrar as alterações do planejamento.')
          try { tx.abort() } catch { /* already aborted */ }
        }
      }
      try { await done } catch (error) {
        if (stale) throw new Error('O planejamento mudou em outra tela. Atualize os dados e tente novamente.', { cause: error })
        if (explicitFailure) throw explicitFailure
        throw error
      }
    },

    async createConsistentSnapshot() {
      const db = await openDatabase()
      const tx = db.transaction(
        [OPERATIONS_STORE, ENTRIES_STORE, OUTBOX_STORE, SYNC_STATE_STORE],
        'readonly',
      )
      const done = transactionDone(tx)
      const reads = Promise.all([
        requestResult(tx.objectStore(OPERATIONS_STORE).getAll()) as Promise<StoredOperation[]>,
        requestResult(tx.objectStore(ENTRIES_STORE).getAll()) as Promise<JournalEntry[]>,
        requestResult(tx.objectStore(OUTBOX_STORE).getAll()) as Promise<StoredOutboxEvent[]>,
        requestResult(tx.objectStore(SYNC_STATE_STORE).getAll()) as Promise<SyncState[]>,
      ])
      const [operations, entries, storedOutbox, storedSyncState] = await Promise.all([reads, done]).then(([rows]) => rows)
      return {
        schemaVersion: 5,
        operations,
        entries,
        outbox: storedOutbox.sort(compareOutboxLocalOrder).map(toSchema5OutboxEvent),
        sync_state: storedSyncState.map((state) => ({
          ...structuredClone(state),
          ...(state.deviceId
            ? { deviceAckSequence: contiguousAcknowledgedSequence(storedOutbox, state.deviceId) }
            : {}),
        })),
      } satisfies FinanceSnapshotV5
    },

    async restoreSnapshot(snapshot, confirmReplacement) {
      validateFinanceSnapshot(snapshot)
      const db = await openDatabase()
      const tx = db.transaction([OPERATIONS_STORE, ENTRIES_STORE, OUTBOX_STORE, SYNC_STATE_STORE], 'readwrite')
      const done = transactionDone(tx)
      const operations = tx.objectStore(OPERATIONS_STORE)
      const entries = tx.objectStore(ENTRIES_STORE)
      const outbox = tx.objectStore(OUTBOX_STORE)
      const syncState = tx.objectStore(SYNC_STATE_STORE)
      let explicitFailure: Error | undefined
      const current = {
        operations: [] as StoredOperation[],
        entries: [] as JournalEntry[],
        outbox: [] as StoredOutboxEvent[],
        syncState: [] as SyncState[],
      }
      let remainingReads = 4
      const fail = (error: Error) => {
        explicitFailure = error
        try { tx.abort() } catch { /* already aborted */ }
      }
      const replaceWhenReady = () => {
        remainingReads--
        if (remainingReads > 0) return
        const state = current.syncState.find((item) => item.key === 'state')
        const hasExistingData = current.operations.length > 0 || current.entries.length > 0 || current.outbox.length > 0 ||
          Boolean(state?.wallets?.length) || Boolean(state?.ricData && planningDataHasRecords(state.ricData))
        if (hasExistingData && !confirmReplacement) {
          fail(new Error('Restauração bloqueada: confirme explicitamente a substituição dos dados locais existentes.'))
          return
        }
        try {
          operations.clear()
          entries.clear()
          outbox.clear()
          syncState.clear()
          options.beforeRestoreWrite?.()
          for (const operation of snapshot.operations) operations.put(operation)
          for (const entry of snapshot.entries) entries.put(entry)
          const restoredEvents: StoredOutboxEvent[] = snapshot.schemaVersion === 4
            ? snapshot.outbox.map((event) => ({ ...event, localSequence: event.sequence }))
            : snapshot.outbox.map((event) => structuredClone(event))
          for (const event of restoredEvents) outbox.put(event)
          for (const state of snapshot.sync_state) syncState.put(structuredClone(state))
        } catch (error) {
          fail(error instanceof Error ? error : new Error('Falha ao preparar a restauração do backup.'))
        }
      }
      const readOperations = operations.getAll()
      readOperations.onsuccess = () => { current.operations = readOperations.result as StoredOperation[]; replaceWhenReady() }
      readOperations.onerror = () => fail(readOperations.error instanceof Error ? readOperations.error : new Error('Falha ao ler operações locais.'))
      const readEntries = entries.getAll()
      readEntries.onsuccess = () => { current.entries = readEntries.result as JournalEntry[]; replaceWhenReady() }
      readEntries.onerror = () => fail(readEntries.error instanceof Error ? readEntries.error : new Error('Falha ao ler partidas locais.'))
      const readOutbox = outbox.getAll()
      readOutbox.onsuccess = () => { current.outbox = readOutbox.result as StoredOutboxEvent[]; replaceWhenReady() }
      readOutbox.onerror = () => fail(readOutbox.error instanceof Error ? readOutbox.error : new Error('Falha ao ler eventos locais.'))
      const readState = syncState.getAll()
      readState.onsuccess = () => { current.syncState = readState.result as SyncState[]; replaceWhenReady() }
      readState.onerror = () => fail(readState.error instanceof Error ? readState.error : new Error('Falha ao ler estado local.'))
      try {
        await done
      } catch (error) {
        if (explicitFailure) throw explicitFailure
        if (error instanceof DOMException && error.name === 'ConstraintError') {
          throw new Error('A restauração contém IDs ou sequências duplicados.', { cause: error })
        }
        throw error
      }
    },

    async getBalanceProjection() {
      return reconstructBalances(await readAll<JournalEntry>(ENTRIES_STORE))
    },

    close() {
      if (!databasePromise) return
      void databasePromise.then((db) => db.close()).catch(() => undefined)
      databasePromise = null
    },
  }
}

function stripFingerprint(row: StoredOperation): Operation {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    type: row.type,
    description: row.description,
    createdAt: row.createdAt,
    ...(row.effectiveAt ? { effectiveAt: row.effectiveAt } : {}),
    ...(row.reversesOperationId
      ? { reversesOperationId: row.reversesOperationId }
      : {}),
    ...(row.details ? { details: row.details } : {}),
    entries: row.entries,
  };
}

function cloneOperation(operation: Operation): Operation {
  return {
    ...operation,
    entries: operation.entries.map((entry) => ({ ...entry })),
  }
}

function copyOperation(operation: Operation): Operation {
  if (operation === null || typeof operation !== 'object') return operation
  const entries: unknown = (operation as Operation & { entries?: unknown }).entries
  return {
    ...operation,
    ...(operation.details ? { details: { ...operation.details } } : {}),
    entries: Array.isArray(entries)
      ? entries.map((entry: unknown) => entry !== null && typeof entry === 'object' ? { ...entry } : entry)
      : entries,
  } as Operation
}

function planningDataHasRecords(data: RicPlanningData): boolean {
  return data.payables.length > 0 || data.receivables.length > 0 || data.goals.length > 0 ||
    data.safes.length > 0 || data.budgets.length > 0
}

function isExactReversal(reversal: Operation, original: Operation): boolean {
  if (reversal.entries.length !== original.entries.length) return false
  return original.entries.every((entry, index) => {
    const reversed = reversal.entries[index]
    return reversed !== undefined &&
      reversed.accountId === entry.accountId &&
      reversed.currency === entry.currency &&
      reversed.amountCents === entry.amountCents &&
      reversed.side === (entry.side === 'debit' ? 'credit' : 'debit')
  })
}
