import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it } from 'vitest'
import { createLedgerRepository, type LedgerRepository, type Wallet } from './storage/ledgerRepository'
import { createBalanceAdjustment, createMovement, createReserveOperation, createSafeMovement, createTransfer, createWallet, ensureDefaultWallets, formatCents, parseBrlToCents, safeAccount, walletAccount, reserveAccount } from './ricLedger'
import { calculateCategorySpend, EMPTY_PLANNING_DATA, nextMonthlyOccurrence, settlePayableRecord, settleReceivableRecord, validateRicPlanningData } from './planning'
import { createOperation, materializeEntries, operationFingerprint, reconstructBalances, reverseOperation } from './domain'
import { validateFinanceSnapshot } from './backup/snapshot'

const names: string[] = []
const repositories: LedgerRepository[] = []
const createdAt = '2026-11-28T12:00:00.000Z'

function makeRepo(): LedgerRepository {
  const databaseName = `ric-ledger-${crypto.randomUUID()}`
  names.push(databaseName)
  const repository = createLedgerRepository({ databaseName })
  repositories.push(repository)
  return repository
}

function wallet(id: string, name: string): Wallet {
  return { id, name, identifier: '', active: true, createdAt, updatedAt: createdAt }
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
  for (const name of names.splice(0)) await deleteDatabase(name)
})

describe('núcleo financeiro RIC', () => {
  it('converte e exibe BRL usando centavos inteiros', () => {
    expect(parseBrlToCents('1.234,56')).toBe(123456)
    expect(parseBrlToCents('0,05')).toBe(5)
    expect(formatCents(123456)).toBe('R$ 1.234,56')
    expect(() => parseBrlToCents('12,345')).toThrow(/valor em reais/)
    expect(() => parseBrlToCents('0,00')).toThrow(/positivo/)
  })

  it('reconstrói carteira por partidas para abertura, receita, despesa, transferência e reserva/liberação', async () => {
    const repository = makeRepo()
    const cash = wallet('cash-wallet', 'Dinheiro')
    const bank = wallet('bank-wallet', 'Banco')
    await repository.saveWallet(cash)
    await repository.saveWallet(bank)
    const opening = createOperation({
      id: 'opening-1', idempotencyKey: 'opening-1-key', type: 'opening', description: 'Abertura · Dinheiro', createdAt,
      entries: [
        { accountId: walletAccount(cash.id), side: 'debit', amountCents: 10000, currency: 'BRL' },
        { accountId: 'opening-equity', side: 'credit', amountCents: 10000, currency: 'BRL' },
      ],
    })
    await repository.commit(opening)
    await repository.commit(createMovement({ type: 'revenue', amountCents: 5000, walletId: cash.id, description: 'Serviço', createdAt, category: 'Corrida' }))
    await repository.commit(createMovement({ type: 'expense', amountCents: 2000, walletId: cash.id, description: 'Combustível', createdAt, category: 'Combustível' }))
    await repository.commit(createTransfer({ fromWalletId: cash.id, toWalletId: bank.id, amountCents: 1000, description: 'Depósito', createdAt, wallets: [cash, bank], entries: await repository.getEntries() }))
    await repository.commit(createReserveOperation({ type: 'reserve', walletId: cash.id, amountCents: 3000, createdAt, wallets: [cash, bank], entries: await repository.getEntries() }))
    await repository.commit(createReserveOperation({ type: 'release', walletId: cash.id, amountCents: 500, createdAt, wallets: [cash, bank], entries: await repository.getEntries() }))

    const projection = reconstructBalances(await repository.getEntries())
    expect(projection.find((item) => item.accountId === walletAccount(cash.id))?.amountCents).toBe(9500)
    expect(projection.find((item) => item.accountId === reserveAccount(cash.id))?.amountCents).toBe(2500)
    expect(projection.find((item) => item.accountId === walletAccount(bank.id))?.amountCents).toBe(1000)
    expect((await repository.getOperations()).map((operation) => operation.type).sort()).toEqual(['expense', 'opening', 'release', 'reserve', 'revenue', 'transfer'].sort())
  })

  it('rejeita transferência sem saldo livre e transferência para a mesma carteira', async () => {
    const cash = wallet('cash-wallet', 'Dinheiro')
    const bank = wallet('bank-wallet', 'Banco')
    expect(() => createTransfer({ fromWalletId: cash.id, toWalletId: cash.id, amountCents: 100, description: '', createdAt, wallets: [cash, bank], entries: [] })).toThrow(/diferentes/)
    expect(() => createTransfer({ fromWalletId: cash.id, toWalletId: bank.id, amountCents: 100, description: '', createdAt, wallets: [cash, bank], entries: [] })).toThrow(/insuficiente/)
  })

  it('prepara carteiras iniciais vazias uma vez, sem criar fatos financeiros', async () => {
    const repository = makeRepo()
    const first = await ensureDefaultWallets(repository)
    const second = await ensureDefaultWallets(repository)
    expect(first.map((item) => item.name).sort()).toEqual(['Dinheiro', 'Banco do Brasil', 'Nubank', 'Outras'].sort())
    expect(second).toEqual(first)
    expect(await repository.getOperations()).toEqual([])
  })

  it('persiste carteiras aditivamente no snapshot junto ao estado da outbox', async () => {
    const repository = makeRepo()
    const cash = wallet('cash-wallet', 'Dinheiro')
    await repository.saveWallet(cash)
    expect(await repository.getWallets()).toEqual([cash])
    const snapshot = await repository.createConsistentSnapshot()
    expect(snapshot.schemaVersion).toBe(5)
    expect(snapshot.sync_state[0]?.wallets).toEqual([cash])
    expect(validateFinanceSnapshot(snapshot)).toMatchObject({ operations: 0, entries: 0, outbox: 1 })
  })

  it('emite eventos completos para criação e atualização de carteira e todas as entidades de planejamento', async () => {
    const repository = makeRepo()
    const cash = wallet('event-wallet', 'Dinheiro')
    await repository.saveWallet(cash)
    const renamedWallet = { ...cash, name: 'Carteira principal', updatedAt: '2026-11-29T12:00:00.000Z' }
    await repository.saveWallet(renamedWallet)

    const initial = {
      payables: [{ id: 'pay-event', description: 'Conta', amountCents: 1234, category: 'Serviços', dueDate: '2026-12-01', notes: '', recurrence: 'none' as const, status: 'pending' as const }],
      receivables: [{ id: 'recv-event', description: 'Recebimento', amountCents: 2345, category: 'Corrida', expectedDate: '2026-12-02', notes: '', recurrence: 'none' as const, status: 'pending' as const }],
      goals: [{ id: 'goal-event', name: 'Reserva', targetCents: 10000, createdAt }],
      safes: [{ id: 'safe-event', name: 'Cofre', objective: 'Emergência', walletId: cash.id, goalId: 'goal-event', createdAt }],
      budgets: [{ id: 'budget-event', category: 'Combustível', period: '2026-11', limitCents: 5000 }],
    }
    await repository.saveRicPlanningData(initial)
    const updated = {
      payables: [{ ...initial.payables[0]!, notes: 'Atualizada' }],
      receivables: [{ ...initial.receivables[0]!, notes: 'Atualizada' }],
      goals: [{ ...initial.goals[0]!, name: 'Reserva maior' }],
      safes: [{ ...initial.safes[0]!, objective: 'Reserva para imprevistos' }],
      budgets: [{ ...initial.budgets[0]!, limitCents: 7500 }],
    }
    await repository.saveRicPlanningData(updated, initial)
    await repository.saveRicPlanningData(updated, updated)
    await repository.saveWallet(renamedWallet)

    const events = await repository.getOutboxEvents()
    expect(events.map((event) => event.eventType)).toEqual([
      'wallet.changed', 'wallet.changed',
      'planning.payable.changed', 'planning.receivable.changed', 'planning.goal.changed', 'planning.safe.changed', 'planning.budget.changed',
      'planning.payable.changed', 'planning.receivable.changed', 'planning.goal.changed', 'planning.safe.changed', 'planning.budget.changed',
    ])
    expect(events.map((event) => event.sequence)).toEqual(Array.from({ length: 12 }, (_, index) => index + 1))
    expect(new Set(events.map((event) => event.deviceId)).size).toBe(1)
    expect(events.every((event) => event.payloadVersion === 1 && event.schemaVersion === 1)).toBe(true)
    expect(events[0]?.payload).toMatchObject({ entityType: 'wallet', entityId: cash.id, change: 'created', entity: cash })
    expect(events[1]?.payload).toMatchObject({ entityType: 'wallet', entityId: cash.id, change: 'updated', entity: renamedWallet })
    expect(events[2]?.payload).toMatchObject({ entityType: 'payable', entityId: 'pay-event', change: 'created', entity: initial.payables[0] })
    expect(events[6]?.payload).toMatchObject({ entityType: 'budget', entityId: 'budget-event', entity: initial.budgets[0] })
    expect(events[11]?.payload).toMatchObject({ entityType: 'budget', entityId: 'budget-event', change: 'updated', entity: updated.budgets[0] })

    const snapshot = await repository.createConsistentSnapshot()
    expect(snapshot.outbox).toHaveLength(12)
    expect(snapshot.sync_state[0]?.nextSequence).toBe(13)
    expect(snapshot.sync_state[0]?.wallets).toEqual([renamedWallet])
    expect(snapshot.sync_state[0]?.ricData).toEqual(updated)
    expect(validateFinanceSnapshot(snapshot)).toMatchObject({ operations: 0, entries: 0, outbox: 12 })
  })

  it('confirma carteira e abertura inicial na mesma transação do diário', async () => {
    const repository = makeRepo()
    const created = createWallet('Carteira de teste', 'final 1234', 7500, createdAt)
    expect(created.opening).toBeDefined()
    await repository.commit(created.opening!, created.wallet)
    expect(await repository.getWallets()).toEqual([created.wallet])
    expect(await repository.getOperations()).toHaveLength(1)
    expect((await repository.getOperations())[0]?.type).toBe('opening')
    expect((await repository.getEntries()).map((entry) => entry.amountCents)).toEqual([7500, 7500])
  })

  it('preserva detalhes da operação e seu fingerprint em evento e snapshot', async () => {
    const repository = makeRepo()
    const operation = createMovement({ type: 'expense', amountCents: 350, walletId: 'wallet-1', description: 'Lanche', createdAt, category: 'Alimentação', subcategory: 'Turno', notes: 'Pausa' })
    await repository.commit(operation)
    const snapshot = await repository.createConsistentSnapshot()
    expect(snapshot.operations[0]?.fingerprint).toBe(operationFingerprint(operation))
    const eventPayload = snapshot.outbox[0]?.payload
    expect(eventPayload && 'details' in eventPayload ? eventPayload.details : undefined)
      .toEqual({ category: 'Alimentação', subcategory: 'Turno', notes: 'Pausa' })
    expect(validateFinanceSnapshot(snapshot).operations).toBe(1)
    expect(materializeEntries(operation)).toHaveLength(2)
  })

  it('registra ajuste de saldo compensatório, exige diferença e protege o reservado', () => {
    const cash = wallet('adjustment-wallet', 'Dinheiro')
    const increase = createBalanceAdjustment({ wallet: cash, currentFreeCents: 7000, currentReservedCents: 3000, newTotalCents: 12500, reason: 'Conferência física', createdAt })
    expect(increase.differenceCents).toBe(2500)
    expect(increase.operation.type).toBe('adjustment')
    expect(increase.operation.details).toEqual({ category: 'AJUSTE_SALDO', notes: 'Conferência física' })
    expect(increase.operation.entries.reduce((sum, entry) => sum + (entry.side === 'debit' ? entry.amountCents : -entry.amountCents), 0)).toBe(0)
    expect(createBalanceAdjustment({ wallet: cash, currentFreeCents: 7000, currentReservedCents: 3000, newTotalCents: 9000, reason: 'Contagem', createdAt }).differenceCents).toBe(-1000)
    expect(() => createBalanceAdjustment({ wallet: cash, currentFreeCents: 7000, currentReservedCents: 3000, newTotalCents: 2000, reason: 'Contagem', createdAt })).toThrow(/capital reservado/)
    expect(() => createBalanceAdjustment({ wallet: cash, currentFreeCents: 7000, currentReservedCents: 3000, newTotalCents: 10000, reason: 'Sem diferença', createdAt })).toThrow(/igual ao saldo atual/)
  })

  it('confirma ajuste no ledger como tipo próprio, reconstrói o saldo e é idempotente', async () => {
    const repository = makeRepo()
    const created = createWallet('Carteira de ajuste', '', 10000, createdAt)
    await repository.commit(created.opening!, created.wallet)
    const adjustment = createBalanceAdjustment({ wallet: created.wallet, currentFreeCents: 10000, currentReservedCents: 0, newTotalCents: 12345, reason: 'Contagem conferida', createdAt })
    const expected = { [walletAccount(created.wallet.id)]: 10000, [reserveAccount(created.wallet.id)]: 0 }
    expect((await repository.commit(adjustment.operation, undefined, undefined, undefined, expected)).duplicate).toBe(false)
    expect((await repository.commit(adjustment.operation, undefined, undefined, undefined, expected)).duplicate).toBe(true)
    expect(reconstructBalances(await repository.getEntries()).find((item) => item.accountId === walletAccount(created.wallet.id))?.amountCents).toBe(12345)
    expect((await repository.getOperations()).filter((operation) => operation.type === 'adjustment')).toHaveLength(1)
  })

  it('confirma cofres como transferência entre saldo livre e reservado sem dupla contagem', async () => {
    const repository = makeRepo()
    const cash = wallet('safe-wallet', 'Dinheiro')
    const opening = createWallet(cash.name, '', 10000, createdAt)
    const walletRow = { ...opening.wallet, id: cash.id }
    await repository.commit(createOperation({ ...opening.opening!, id: 'safe-opening', idempotencyKey: 'safe-opening-key', entries: opening.opening!.entries.map((entry) => entry.accountId === walletAccount(opening.wallet.id) ? { ...entry, accountId: walletAccount(cash.id) } : entry) }), walletRow)
    const safe = { id: 'trip-safe', name: 'Viagem', objective: 'Reserva para viagem', walletId: cash.id, createdAt }
    const reserve = createSafeMovement({ type: 'reserve', safe, wallet: walletRow, amountCents: 4000, entries: await repository.getEntries(), createdAt })
    await repository.commit(reserve)
    let projection = reconstructBalances(await repository.getEntries())
    expect(projection.find((item) => item.accountId === walletAccount(cash.id))?.amountCents).toBe(6000)
    expect(projection.find((item) => item.accountId === safeAccount(safe.id))?.amountCents).toBe(4000)
    const reservedEntries = await repository.getEntries()
    expect(() => createSafeMovement({ type: 'release', safe, wallet: walletRow, amountCents: 5000, entries: reservedEntries, createdAt })).toThrow(/saldo deste cofre/)
    const release = createSafeMovement({ type: 'release', safe, wallet: walletRow, amountCents: 1000, entries: reservedEntries, createdAt })
    await repository.commit(release)
    projection = reconstructBalances(await repository.getEntries())
    expect(projection.find((item) => item.accountId === walletAccount(cash.id))?.amountCents).toBe(7000)
    expect(projection.find((item) => item.accountId === safeAccount(safe.id))?.amountCents).toBe(3000)
  })

  it('persiste contas e baixa financeira no mesmo commit e valida dados aditivos do snapshot', async () => {
    const repository = makeRepo()
    const created = createWallet('Dinheiro', '', 5000, createdAt)
    await repository.commit(created.opening!, created.wallet)
    const payable = { id: 'bill-one', description: 'Conta de teste', amountCents: 1200, category: 'Serviços', dueDate: '2026-11-30', notes: '', recurrence: 'none' as const, status: 'pending' as const }
    const initialData = { ...EMPTY_PLANNING_DATA, payables: [payable] }
    validateRicPlanningData(initialData)
    await repository.saveRicPlanningData(initialData)
    const expense = createMovement({ type: 'expense', amountCents: payable.amountCents, walletId: created.wallet.id, description: payable.description, createdAt, category: payable.category })
    const settled = { ...initialData, payables: [{ ...payable, status: 'paid' as const, paidAt: createdAt, operationId: expense.id, walletId: created.wallet.id }] }
    await repository.commit(expense, undefined, settled, initialData, { [walletAccount(created.wallet.id)]: 5000 })
    expect((await repository.getRicPlanningData()).payables[0]?.status).toBe('paid')
    const outbox = await repository.getOutboxEvents()
    expect(outbox.map((event) => event.eventType)).toEqual([
      'financial_operation.created', 'wallet.changed', 'planning.payable.changed',
      'financial_operation.created', 'planning.payable.changed',
    ])
    expect(outbox[4]?.payload).toMatchObject({
      entityType: 'payable',
      entityId: payable.id,
      change: 'updated',
      entity: { status: 'paid', operationId: expense.id, walletId: created.wallet.id },
    })
    expect(outbox.map((event) => event.sequence)).toEqual([1, 2, 3, 4, 5])
    const snapshot = await repository.createConsistentSnapshot()
    expect(validateFinanceSnapshot(snapshot)).toMatchObject({ operations: 2, entries: 4 })
    expect(snapshot.sync_state[0]?.ricData?.payables[0]?.operationId).toBe(expense.id)
  })

  it('aborta baixa e diário se saldo ou estado previsto mudou antes do commit', async () => {
    const repository = makeRepo()
    const created = createWallet('Dinheiro', '', 5000, createdAt)
    await repository.commit(created.opening!, created.wallet)
    const initialData = { ...EMPTY_PLANNING_DATA, payables: [{ id: 'bill-stale', description: 'Conta', amountCents: 1000, category: 'Serviços', dueDate: '2026-11-30', notes: '', recurrence: 'none' as const, status: 'pending' as const }] }
    await repository.saveRicPlanningData(initialData)
    const changedData = { ...initialData, payables: [{ ...initialData.payables[0]!, notes: 'editado em outra tela' }] }
    await repository.saveRicPlanningData(changedData, initialData)
    const expense = createMovement({ type: 'expense', amountCents: 1000, walletId: created.wallet.id, description: 'Conta', createdAt, category: 'Serviços' })
    await expect(repository.commit(expense, undefined, { ...initialData, payables: [{ ...initialData.payables[0]!, status: 'paid' as const, paidAt: createdAt, operationId: expense.id, walletId: created.wallet.id }] }, initialData, { [walletAccount(created.wallet.id)]: 5000 })).rejects.toThrow(/mudou em outra tela/)
    expect(await repository.getOperations()).toHaveLength(1)
    const other = createMovement({ type: 'expense', amountCents: 1000, walletId: created.wallet.id, description: 'Outra conta', createdAt, category: 'Serviços' })
    await expect(repository.commit(other, undefined, changedData, changedData, { [walletAccount(created.wallet.id)]: 4000 })).rejects.toThrow(/saldo mudou/)
    expect(await repository.getOperations()).toHaveLength(1)
  })

  it('gera a próxima recorrência mensal com ajuste do último dia e calcula orçamento líquido de estornos', () => {
    expect(nextMonthlyOccurrence('2027-01-31')).toBe('2027-02-28')
    expect(nextMonthlyOccurrence('2028-01-31')).toBe('2028-02-29')
    const first = createMovement({ type: 'expense', amountCents: 5000, walletId: 'budget-wallet', description: 'Combustível', createdAt: '2026-11-03T12:00:00.000Z', category: 'Combustível' })
    const second = createMovement({ type: 'expense', amountCents: 3000, walletId: 'budget-wallet', description: 'Combustível', createdAt: '2026-11-04T12:00:00.000Z', category: 'Combustível' })
    const reversal = reverseOperation(first, 'budget-reversal', 'budget-reversal-key', '2026-11-05T12:00:00.000Z')
    expect(calculateCategorySpend([first, second, reversal], 'Combustível', '2026-11')).toBe(3000)
    expect(calculateCategorySpend([first, second, reversal], 'Combustível', '2026-10')).toBe(0)
  })

  it('ao efetivar uma previsão mensal, conserva o registro pago e cria a próxima ocorrência', () => {
    const payable = { id: 'monthly-bill', description: 'Conta mensal', amountCents: 9900, category: 'Serviços', dueDate: '2027-01-31', notes: '', recurrence: 'monthly' as const, status: 'pending' as const }
    const payableData = settlePayableRecord({ ...EMPTY_PLANNING_DATA, payables: [payable] }, payable, 'wallet-a', 'expense-a', createdAt)
    expect(payableData.payables).toHaveLength(2)
    expect(payableData.payables[0]).toMatchObject({ status: 'paid', operationId: 'expense-a', walletId: 'wallet-a' })
    expect(payableData.payables[1]).toMatchObject({ dueDate: '2027-02-28', status: 'pending', recurrence: 'monthly' })

    const receivable = { id: 'monthly-receivable', description: 'Receita mensal', amountCents: 12000, category: 'Serviços', expectedDate: '2028-01-31', notes: '', recurrence: 'monthly' as const, status: 'pending' as const }
    const receivableData = settleReceivableRecord({ ...EMPTY_PLANNING_DATA, receivables: [receivable] }, receivable, 'wallet-a', 'revenue-a', createdAt)
    expect(receivableData.receivables).toHaveLength(2)
    expect(receivableData.receivables[0]).toMatchObject({ status: 'received', operationId: 'revenue-a', walletId: 'wallet-a' })
    expect(receivableData.receivables[1]).toMatchObject({ expectedDate: '2028-02-29', status: 'pending', recurrence: 'monthly' })
    expect(() => validateRicPlanningData(payableData)).not.toThrow()
    expect(() => validateRicPlanningData(receivableData)).not.toThrow()
  })
})
