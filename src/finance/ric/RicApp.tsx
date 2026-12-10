import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode, RefObject } from 'react'
import { createLedgerRepository, type Wallet } from '../storage/ledgerRepository'
import type { Operation } from '../domain'
import { reconstructBalances } from '../domain'
import { createUuidV4 } from '../../utils/uuid'
import { calculateCategorySpend, EMPTY_PLANNING_DATA, settlePayableRecord, settleReceivableRecord, type RicPlanningData, type FinancialGoal, type Payable, type Receivable, type Safe } from '../planning'
import BackupExportPanel from '../backup/BackupExportPanel'
import {
  createBalanceAdjustment, createMovement, createSafeMovement, createTransfer, createWallet, ensureDefaultWallets, formatCents,
  createReserveOperation, isoFromLocalDateTime, isLegacyDemo, localDateTimeValue, parseBrlToCents,
  parseBrlBalanceCents, reserveAccount, safeAccount, walletAccount,
} from '../ricLedger'
import './ric.css'
import type { PwaState } from '../../main'

type Area = 'home' | 'finance' | 'journey' | 'planning' | 'more'
type EntryKind = 'revenue' | 'expense' | 'transfer' | 'reserve' | 'release'
type StoredRow = Operation

const navItems: { id: Area; label: string; icon: string }[] = [
  { id: 'home', label: 'Início', icon: '⌂' },
  { id: 'finance', label: 'Financeiro', icon: '▤' },
  { id: 'journey', label: 'Jornada', icon: '◷' },
  { id: 'planning', label: 'Planejamento', icon: '▦' },
  { id: 'more', label: 'Mais', icon: '···' },
]

const categories = {
  revenue: ['Corrida', 'Frete', 'Outras receitas'],
  expense: ['Combustível', 'Alimentação', 'Manutenção', 'Pedágio', 'Outras despesas'],
}

export default function RicApp({ renderLegacyStorage, renderLegacyFinance }: { renderLegacyStorage?: () => ReactNode; renderLegacyFinance?: () => ReactNode }) {
  const repository = useMemo(() => createLedgerRepository(), [])
  const [area, setArea] = useState<Area>('home')
  const [wallets, setWallets] = useState<Wallet[]>([])
  const [operations, setOperations] = useState<StoredRow[]>([])
  const [entries, setEntries] = useState<Awaited<ReturnType<typeof repository.getEntries>>>([])
  const [planningData, setPlanningData] = useState<RicPlanningData>(EMPTY_PLANNING_DATA)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pwa, setPwa] = useState<PwaState>({ offline: import.meta.env.PROD ? 'preparing' : 'ready', update: false, registered: false, controlled: false, cacheName: 'desconhecido', expected: 0, cached: 0, lastPreparation: 'Ainda não verificada' })
  const [showEntry, setShowEntry] = useState(false)
  const [entryKind, setEntryKind] = useState<EntryKind>('revenue')
  const [showWalletForm, setShowWalletForm] = useState(false)
  const [editingWallet, setEditingWallet] = useState<Wallet | null>(null)
  const [filterType, setFilterType] = useState('all')
  const [filterWallet, setFilterWallet] = useState('all')
  const [filterPeriod, setFilterPeriod] = useState('30')
  const [legacyStorage, setLegacyStorage] = useState(false)
  const [adjustmentWallet, setAdjustmentWallet] = useState<Wallet | null>(null)
  const submitLock = useRef(false)

  const refresh = useCallback(async () => {
    const nextWallets = await ensureDefaultWallets(repository)
    const [nextOperations, nextEntries, nextPlanningData] = await Promise.all([repository.getOperations(), repository.getEntries(), repository.getRicPlanningData()])
    setWallets(nextWallets)
    setOperations(nextOperations)
    setEntries(nextEntries)
    setPlanningData(nextPlanningData)
  }, [repository])

  useEffect(() => {
    let alive = true
    async function initialize() {
      try { await refresh() }
      catch (cause) { if (alive) setError(cause instanceof Error ? cause.message : 'Não foi possível abrir o diário local.') }
      finally { if (alive) setLoading(false) }
    }
    void initialize()
    return () => { alive = false; repository.close() }
  }, [refresh, repository])

  useEffect(() => {
    const update = (event: Event) => setPwa((event as CustomEvent<PwaState>).detail)
    window.addEventListener('ric-pwa-state', update)
    return () => window.removeEventListener('ric-pwa-state', update)
  }, [])

  const businessOperations = useMemo(() => operations.filter((operation) => !isLegacyDemo(operation)), [operations])
  const businessIds = useMemo(() => new Set(businessOperations.map((operation) => operation.id)), [businessOperations])
  const businessEntries = useMemo(() => entries.filter((entry) => businessIds.has(entry.operationId)), [entries, businessIds])
  const projection = useMemo(() => reconstructBalances(businessEntries), [businessEntries])
  const walletRows = useMemo(() => wallets.map((wallet) => ({
    wallet,
    free: projection.find((item) => item.accountId === walletAccount(wallet.id) && item.currency === 'BRL')?.amountCents ?? 0,
    reserved: (projection.find((item) => item.accountId === reserveAccount(wallet.id) && item.currency === 'BRL')?.amountCents ?? 0) +
      planningData.safes.filter((safe) => safe.walletId === wallet.id).reduce((sum, safe) => sum + (projection.find((item) => item.accountId === safeAccount(safe.id) && item.currency === 'BRL')?.amountCents ?? 0), 0),
  })), [wallets, projection, planningData.safes])
  const totalFree = walletRows.reduce((sum, row) => sum + row.free, 0)
  const totalReserved = walletRows.reduce((sum, row) => sum + row.reserved, 0)
  const todayKey = localDateKey(new Date())
  const todaysOperations = businessOperations.filter((operation) => localDateKey(new Date(operation.createdAt)) === todayKey)
  const daily = dailyResult(todaysOperations, businessOperations)

  const filteredOperations = useMemo(() => {
    const cutoff = filterPeriod === 'all' ? null : new Date()
    cutoff?.setDate(cutoff.getDate() - Number(filterPeriod))
    return [...businessOperations].reverse().filter((operation) => {
      if (cutoff && operation.createdAt < cutoff.toISOString()) return false
      if (filterType !== 'all' && operation.type !== filterType) return false
      if (filterWallet !== 'all' && !operation.entries.some((entry) => entry.accountId === walletAccount(filterWallet) || entry.accountId === reserveAccount(filterWallet))) return false
      return true
    })
  }, [businessOperations, filterPeriod, filterType, filterWallet])

  async function runAction(action: () => Promise<void>, success: string): Promise<boolean> {
    if (submitLock.current) return false
    submitLock.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(success)
      try { await refresh() }
      catch (cause) { setError(cause instanceof Error ? `Salvo, mas não foi possível atualizar a tela: ${cause.message}` : 'Salvo, mas não foi possível atualizar a tela.') }
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar. Tente novamente.')
      return false
    } finally {
      setBusy(false)
      submitLock.current = false
    }
  }

  async function saveWalletForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    try {
      const data = new FormData(form)
      const now = new Date().toISOString()
      if (editingWallet) {
        const wallet = { ...editingWallet, name: String(data.get('name') ?? ''), identifier: String(data.get('identifier') ?? ''), updatedAt: now }
        if (!await runAction(async () => repository.saveWallet(wallet), 'Carteira atualizada.')) return
      } else {
        const openingInput = String(data.get('opening') ?? '').trim()
        const openingCents = openingInput ? parseBrlToCents(openingInput) : 0
        const created = createWallet(String(data.get('name') ?? ''), String(data.get('identifier') ?? ''), openingCents, now)
        if (created.opening && !window.confirm(`Confirmar abertura de saldo de ${formatCents(openingCents)} na carteira ${created.wallet.name}?`)) return
        const saved = created.opening
          ? await runAction(async () => { await repository.commit(created.opening!, created.wallet) }, 'Carteira criada e saldo de abertura registrado como posição inicial.')
          : await runAction(async () => repository.saveWallet(created.wallet), 'Carteira criada.')
        if (!saved) return
      }
      setShowWalletForm(false)
      setEditingWallet(null)
      form.reset()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível salvar a carteira.')
    }
  }

  async function toggleWallet(wallet: Wallet) {
    await runAction(() => repository.saveWallet({ ...wallet, active: !wallet.active, updatedAt: new Date().toISOString() }),
      wallet.active ? 'Carteira desativada. O histórico foi preservado.' : 'Carteira ativada.')
  }

  async function submitEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    try {
      const data = new FormData(form)
      const amountCents = parseBrlToCents(String(data.get('amount') ?? ''))
      const createdAt = isoFromLocalDateTime(String(data.get('createdAt') ?? ''))
      const description = String(data.get('description') ?? '').trim()
      const walletId = String(data.get('walletId') ?? '')
      const operation = entryKind === 'transfer'
        ? createTransfer({ fromWalletId: walletId, toWalletId: String(data.get('toWalletId') ?? ''), amountCents, description, createdAt, wallets, entries: businessEntries })
        : entryKind === 'reserve' || entryKind === 'release'
          ? createReserveOperation({ type: entryKind, walletId, amountCents, description, createdAt, wallets, entries: businessEntries })
          : createMovement({ type: entryKind, amountCents, walletId, description, createdAt, category: String(data.get('category') ?? ''), subcategory: String(data.get('subcategory') ?? ''), notes: String(data.get('notes') ?? '') })
      if (entryKind === 'expense' && amountCents > (walletRows.find((row) => row.wallet.id === walletId)?.free ?? 0)) throw new Error('Saldo livre insuficiente nesta carteira.')
      const summary = operationSummary(operation, wallets)
      if (!window.confirm(`Confirmar ${summary}?`)) return
      if (await runAction(() => repository.commit(operation).then(() => undefined), 'Lançamento confirmado no diário.')) {
        setShowEntry(false)
        form.reset()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível preparar o lançamento.')
    }
  }

  async function savePlanningData(next: RicPlanningData, success: string): Promise<boolean> {
    return runAction(() => repository.saveRicPlanningData(next, planningData), success)
  }

  async function submitBalanceAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    if (!adjustmentWallet) return
    try {
      const data = new FormData(form)
      const row = walletRows.find((item) => item.wallet.id === adjustmentWallet.id)
      if (!row) throw new Error('Carteira não encontrada.')
      const newTotalCents = parseBrlBalanceCents(String(data.get('newBalance') ?? ''))
      const reason = String(data.get('reason') ?? '').trim()
      if (!reason) throw new Error('Informe o motivo do ajuste.')
      const adjustment = createBalanceAdjustment({ wallet: adjustmentWallet, currentFreeCents: row.free,
        currentReservedCents: row.reserved, newTotalCents, reason, createdAt: new Date().toISOString() })
      if (!window.confirm(`Confirmar ajuste de saldo?\nSaldo anterior: ${formatCents(adjustment.previousTotalCents)}\nNovo saldo: ${formatCents(newTotalCents)}\nDiferença: ${formatCents(adjustment.differenceCents)}\nMotivo: ${reason}`)) return
      const expectedBalances = walletAccountBalanceSnapshot(adjustmentWallet.id, planningData, businessEntries)
      if (await runAction(() => repository.commit(adjustment.operation, undefined, undefined, undefined, expectedBalances).then(() => undefined), 'Ajuste de saldo registrado no diário.')) {
        setAdjustmentWallet(null)
        form.reset()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível preparar o ajuste de saldo.')
    }
  }

  async function settlePayable(id: string, walletId: string): Promise<void> {
    const payable = planningData.payables.find((item) => item.id === id && item.status === 'pending')
    const wallet = wallets.find((item) => item.id === walletId && item.active)
    if (!payable || !wallet) { setError('A conta ou carteira não está mais disponível. Atualize os dados.'); return }
    const row = walletRows.find((item) => item.wallet.id === walletId)
    if (!row || row.free < payable.amountCents) { setError('Saldo livre insuficiente para pagar esta conta.'); return }
    const createdAt = new Date().toISOString()
    const operation = createMovement({ type: 'expense', amountCents: payable.amountCents, walletId,
      description: payable.description, createdAt, category: payable.category, notes: payable.notes })
    const next = settlePayableRecord(planningData, payable, walletId, operation.id, createdAt)
    if (!window.confirm(`Confirmar pagamento de ${payable.description} no valor de ${formatCents(payable.amountCents)} pela carteira ${wallet.name}?`)) return
    await runAction(() => repository.commit(operation, undefined, next, planningData, { [walletAccount(walletId)]: row.free }).then(() => undefined), 'Conta paga e despesa registrada no diário.')
  }

  async function settleReceivable(id: string, walletId: string): Promise<void> {
    const receivable = planningData.receivables.find((item) => item.id === id && item.status === 'pending')
    const wallet = wallets.find((item) => item.id === walletId && item.active)
    if (!receivable || !wallet) { setError('A conta ou carteira não está mais disponível. Atualize os dados.'); return }
    const createdAt = new Date().toISOString()
    const operation = createMovement({ type: 'revenue', amountCents: receivable.amountCents, walletId,
      description: receivable.description, createdAt, category: receivable.category, notes: receivable.notes })
    const next = settleReceivableRecord(planningData, receivable, walletId, operation.id, createdAt)
    if (!window.confirm(`Confirmar recebimento de ${receivable.description} no valor de ${formatCents(receivable.amountCents)} para a carteira ${wallet.name}?`)) return
    const currentFree = walletRows.find((item) => item.wallet.id === walletId)?.free ?? 0
    await runAction(() => repository.commit(operation, undefined, next, planningData, { [walletAccount(walletId)]: currentFree }).then(() => undefined), 'Conta recebida e receita registrada no diário.')
  }

  async function moveSafe(safeId: string, type: 'reserve' | 'release', amountText: string): Promise<void> {
    try {
      const safe = planningData.safes.find((item) => item.id === safeId)
      const wallet = wallets.find((item) => item.id === safe?.walletId && item.active)
      if (!safe || !wallet) throw new Error('Cofre ou carteira indisponível.')
      const amountCents = parseBrlToCents(amountText)
      const operation = createSafeMovement({ type, safe, wallet, amountCents, entries: businessEntries, createdAt: new Date().toISOString() })
      if (!window.confirm(`Confirmar ${type === 'reserve' ? 'reserva no' : 'liberação do'} cofre ${safe.name} no valor de ${formatCents(amountCents)}?`)) return
      const current = reconstructBalances(businessEntries)
      const expectedBalances = {
        [walletAccount(wallet.id)]: current.find((item) => item.accountId === walletAccount(wallet.id))?.amountCents ?? 0,
        [safeAccount(safe.id)]: current.find((item) => item.accountId === safeAccount(safe.id))?.amountCents ?? 0,
      }
      await runAction(() => repository.commit(operation, undefined, undefined, undefined, expectedBalances).then(() => undefined), type === 'reserve' ? 'Valor reservado no cofre.' : 'Valor liberado do cofre.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível movimentar o cofre.')
    }
  }

  function addAction(kind: EntryKind = 'revenue') {
    setArea('finance')
    setEntryKind(kind)
    setShowEntry(true)
    setError('')
  }

  return (
    <div className="ric-shell" data-theme={readTheme()}>
      <header className="ric-topbar">
        <a className="ric-brand" href="#home" onClick={(event) => { event.preventDefault(); setArea('home') }} aria-label="RIC início">
          <span className="ric-brand-mark">R</span><span><strong>RIC</strong><small>Rotina e controle</small></span>
        </a>
        <div className="ric-top-actions">
          <label className="theme-select-label" htmlFor="theme-select">Tema</label>
          <select id="theme-select" defaultValue={readTheme()} onChange={(event) => { localStorage.setItem('ric-theme', event.target.value); document.querySelector('.ric-shell')?.setAttribute('data-theme', event.target.value) }}>
            <option value="light">Claro</option><option value="middle">Intermediário</option><option value="dark">Escuro</option>
          </select>
          <button className="ric-add-top" type="button" onClick={() => addAction()}><span>＋</span> Adicionar</button>
        </div>
      </header>

      <nav className="ric-nav" aria-label="Navegação principal">
        {navItems.map((item) => <button key={item.id} type="button" className={area === item.id ? 'active' : ''} aria-current={area === item.id ? 'page' : undefined} onClick={() => { setArea(item.id); setShowEntry(false); setShowWalletForm(false); setLegacyStorage(false) }}>
          <span className="ric-nav-icon">{item.icon}</span><span>{item.label}</span>
        </button>)}
      </nav>

      {import.meta.env.PROD && <div className="ric-offline-status" role="status" aria-live="polite">
        <span>{pwa.offline === 'ready' ? 'Pronto para funcionar offline' : pwa.offline === 'failed' ? 'Falha ao registrar o Service Worker' : 'Preparando funcionamento offline'}</span>
        <small>{navigator.onLine ? 'Com conexão' : 'Sem conexão'}</small>
        {pwa.update && <button type="button" disabled={busy || showEntry || showWalletForm || Boolean(adjustmentWallet)} onClick={() => {
          void navigator.serviceWorker.getRegistration().then((registration) => registration?.waiting?.postMessage({ type: 'RIC_SKIP_WAITING' }))
          navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true })
        }}>Atualizar aplicativo</button>}
      </div>}

      <main className="ric-main">
        {error && <div className="ric-alert error" role="alert">{error}</div>}
        {notice && <div className="ric-alert success" role="status">{notice}</div>}
        {loading ? <div className="ric-loading"><span className="spinner" />Carregando seus dados...</div> : <>
          {area === 'home' && <HomeScreen totalFree={totalFree} totalReserved={totalReserved} daily={daily} walletRows={walletRows} operations={businessOperations} entries={businessEntries} planningData={planningData} onAdd={() => addAction()} onAddTransfer={() => addAction('transfer')} />}
          {area === 'finance' && <FinanceScreen
            wallets={wallets} walletRows={walletRows} operations={filteredOperations} filterType={filterType} filterWallet={filterWallet} filterPeriod={filterPeriod}
            onFilterType={setFilterType} onFilterWallet={setFilterWallet} onFilterPeriod={setFilterPeriod} onAdd={() => addAction()} onManage={() => setShowWalletForm((value) => !value)}
            showEntry={showEntry} entryKind={entryKind} onEntryKind={setEntryKind} onCloseEntry={() => setShowEntry(false)} onSubmitEntry={submitEntry} busy={busy}
            showWalletForm={showWalletForm} editingWallet={editingWallet} onCloseWallet={() => { setShowWalletForm(false); setEditingWallet(null) }} onSubmitWallet={saveWalletForm}
            onEditWallet={(wallet) => { setEditingWallet(wallet); setShowWalletForm(true) }} onToggleWallet={(wallet) => void toggleWallet(wallet)}
            adjustmentWallet={adjustmentWallet} onAdjust={setAdjustmentWallet} onCloseAdjustment={() => setAdjustmentWallet(null)} onSubmitAdjustment={submitBalanceAdjustment} />}
          {area === 'planning' && <PlanningScreen data={planningData} wallets={wallets} entries={businessEntries} operations={businessOperations}
            onSave={savePlanningData} onSettlePayable={settlePayable} onSettleReceivable={settleReceivable} onMoveSafe={moveSafe} />}
          {area === 'journey' && <UnavailableScreen area={area} />}
          {area === 'more' && <MoreArea pwa={pwa} showDiagnostics={import.meta.env.PROD} legacyStorage={legacyStorage} setLegacyStorage={setLegacyStorage} renderLegacyStorage={renderLegacyStorage} renderLegacyFinance={renderLegacyFinance} />}
        </>}
      </main>
      <button className="ric-fab" type="button" aria-label="Adicionar lançamento" onClick={() => addAction()}>＋</button>
      <footer className="ric-footer">RIC · dados persistidos localmente neste dispositivo</footer>
    </div>
  )
}

function HomeScreen({ totalFree, totalReserved, daily, walletRows, operations, entries, planningData, onAdd, onAddTransfer }: {
  totalFree: number; totalReserved: number; daily: { revenue: number; expense: number; result: number }
  walletRows: { wallet: Wallet; free: number; reserved: number }[]; operations: Operation[]; entries: Awaited<ReturnType<ReturnType<typeof createLedgerRepository>['getEntries']>>; planningData: RicPlanningData; onAdd: () => void; onAddTransfer: () => void
}) {
  const recent = [...operations].reverse().slice(0, 5)
  const projection = reconstructBalances(entries)
  const today = localDateKey(new Date())
  const monthResult = dailyResult(operations.filter((operation) => operation.createdAt.slice(0, 7) === today.slice(0, 7)), operations)
  const pendingPayables = planningData.payables.filter((item) => item.status === 'pending')
  const pendingReceivables = planningData.receivables.filter((item) => item.status === 'pending')
  const goalProgress = planningData.goals.map((goal) => ({ goal, saved: planningData.safes.filter((safe) => safe.goalId === goal.id).reduce((sum, safe) => sum + (projection.find((entry) => entry.accountId === safeAccount(safe.id))?.amountCents ?? 0), 0) }))
  return <section className="ric-page">
    <PageTitle eyebrow={new Intl.DateTimeFormat('pt-BR', { dateStyle: 'full' }).format(new Date())} title="Seu dia, em ordem." subtitle="Visão geral das suas finanças e da rotina." />
    <div className="ric-hero-balance"><div><span>Saldo total</span><strong>{formatCents(totalFree + totalReserved)}</strong><small>Saldo livre {formatCents(totalFree)} <i>·</i> Reservado {formatCents(totalReserved)}</small></div><span className="balance-decoration">R$</span></div>
    <div className="ric-actions-row"><button type="button" className="ric-action income" onClick={onAdd}><b>＋</b><span>Adicionar lançamento</span></button><button type="button" className="ric-action transfer" onClick={onAddTransfer}><b>↔</b><span>Nova transferência</span></button></div>
    <div className="ric-section-title"><div><span className="ric-kicker">ACOMPANHAMENTO</span><h2>Hoje</h2></div><span className="today-chip">Dia atual</span></div>
    <div className="ric-metrics"><Metric label="Receitas" value={daily.revenue} tone="positive" /><Metric label="Despesas" value={daily.expense} tone="negative" /><Metric label="Resultado" value={daily.result} tone={daily.result >= 0 ? 'positive' : 'negative'} /></div>
    <section className="month-result-card"><div><span className="ric-kicker">RESULTADO EFETIVADO NO MÊS</span><strong>{formatCents(monthResult.result)}</strong></div><span>Receitas {formatCents(monthResult.revenue)} · Despesas {formatCents(monthResult.expense)}</span></section>
    <div className="ric-metrics planning-metrics"><Metric label="Previsto a pagar" value={pendingPayables.reduce((sum, item) => sum + item.amountCents, 0)} tone="negative" /><Metric label="Previsto a receber" value={pendingReceivables.reduce((sum, item) => sum + item.amountCents, 0)} tone="positive" /><div className="metric-card"><span>Contas vencidas</span><strong>{pendingPayables.filter((item) => item.dueDate < today).length + pendingReceivables.filter((item) => item.expectedDate < today).length}</strong></div></div>
    {goalProgress.length > 0 && <section className="ric-card goal-summary"><div className="ric-section-title"><div><span className="ric-kicker">METAS</span><h2>Progresso guardado em cofres</h2></div></div>{goalProgress.slice(0, 3).map(({ goal, saved }) => <div className="goal-progress" key={goal.id}><div><strong>{goal.name}</strong><span>{formatCents(Math.min(saved, goal.targetCents))} de {formatCents(goal.targetCents)} · faltam {formatCents(Math.max(0, goal.targetCents - saved))}</span></div><progress max={goal.targetCents} value={Math.min(saved, goal.targetCents)} /></div>)}</section>}
    <div className="ric-two-col">
      <section className="ric-card"><div className="ric-section-title"><div><span className="ric-kicker">VISÃO GERAL</span><h2>Carteiras</h2></div><span className="subtle-count">{walletRows.length}</span></div>
        {walletRows.length ? <ul className="wallet-summary-list">{walletRows.map(({ wallet, free, reserved }) => <li key={wallet.id}><span className="wallet-avatar">{wallet.name.slice(0, 1).toUpperCase()}</span><span className="wallet-summary-name"><strong>{wallet.name}</strong><small>{wallet.active ? 'Ativa' : 'Inativa'}{reserved ? ` · ${formatCents(reserved)} reservados` : ''}</small></span><b>{formatCents(free + reserved)}</b></li>)}</ul> : <EmptyState text="Cadastre sua primeira carteira para começar." />}
      </section>
      <section className="ric-card"><div className="ric-section-title"><div><span className="ric-kicker">DIÁRIO</span><h2>Movimentações recentes</h2></div><span className="subtle-count">{recent.length}</span></div>
        {recent.length ? <OperationList operations={recent} wallets={walletRows.map((row) => row.wallet)} /> : <EmptyState text="Suas receitas, despesas e transferências aparecerão aqui." />}
      </section>
    </div>
  </section>
}

function FinanceScreen(props: {
  wallets: Wallet[]; walletRows: { wallet: Wallet; free: number; reserved: number }[]; operations: Operation[]
  filterType: string; filterWallet: string; filterPeriod: string; onFilterType: (value: string) => void; onFilterWallet: (value: string) => void; onFilterPeriod: (value: string) => void
  onAdd: () => void; onManage: () => void; showEntry: boolean; entryKind: EntryKind; onEntryKind: (kind: EntryKind) => void; onCloseEntry: () => void; onSubmitEntry: (event: FormEvent<HTMLFormElement>) => void; busy: boolean
  showWalletForm: boolean; editingWallet: Wallet | null; onCloseWallet: () => void; onSubmitWallet: (event: FormEvent<HTMLFormElement>) => void; onEditWallet: (wallet: Wallet) => void; onToggleWallet: (wallet: Wallet) => void
  adjustmentWallet: Wallet | null; onAdjust: (wallet: Wallet) => void; onCloseAdjustment: () => void; onSubmitAdjustment: (event: FormEvent<HTMLFormElement>) => void
}) {
  const adjustmentRow = props.adjustmentWallet ? props.walletRows.find((item) => item.wallet.id === props.adjustmentWallet?.id) : undefined
  return <section className="ric-page"><PageTitle eyebrow="SEU DINHEIRO, COM CLAREZA" title="Financeiro" subtitle="Carteiras, lançamentos e histórico em um só lugar." />
    <div className="finance-heading-actions"><button className="ric-button secondary" type="button" onClick={props.onManage}>＋ Carteira</button><button className="ric-button primary" type="button" onClick={props.onAdd}>＋ Lançamento</button></div>
    <div className="wallet-grid">{props.walletRows.map(({ wallet, free, reserved }) => <article className={`wallet-card ${wallet.active ? '' : 'inactive'}`} key={wallet.id}>
      <div className="wallet-card-top"><span className="wallet-avatar">{wallet.name.slice(0, 1).toUpperCase()}</span><span className={`wallet-status ${wallet.active ? 'on' : 'off'}`}>{wallet.active ? 'Ativa' : 'Inativa'}</span></div><h3>{wallet.name}</h3><small>{wallet.identifier || (wallet.active ? 'Sem identificação' : 'Movimentações preservadas')}</small>
      <strong className="wallet-amount">{formatCents(free + reserved)}</strong><span className="wallet-free-label">Disponível {formatCents(free)}{reserved ? ` · reservado ${formatCents(reserved)}` : ''}</span>
      <div className="wallet-card-buttons"><button type="button" onClick={() => props.onEditWallet(wallet)}>Editar</button><button type="button" onClick={() => props.onToggleWallet(wallet)}>{wallet.active ? 'Desativar' : 'Ativar'}</button><button type="button" disabled={!wallet.active} onClick={() => props.onAdjust(wallet)}>Ajustar saldo</button></div>
    </article>)}</div>
    {props.adjustmentWallet && adjustmentRow && <BalanceAdjustmentForm key={props.adjustmentWallet.id} wallet={props.adjustmentWallet} row={adjustmentRow} onCancel={props.onCloseAdjustment} onSubmit={props.onSubmitAdjustment} />}
    {props.showWalletForm && <WalletForm key={props.editingWallet?.id ?? 'new'} wallet={props.editingWallet} onCancel={props.onCloseWallet} onSubmit={props.onSubmitWallet} />}
    {props.showEntry && <EntryForm key={props.entryKind} wallets={props.wallets} walletRows={props.walletRows} kind={props.entryKind} onKind={props.onEntryKind} onCancel={props.onCloseEntry} onSubmit={props.onSubmitEntry} busy={props.busy} />}
    <div className="ric-card history-card"><div className="ric-section-title"><div><span className="ric-kicker">REGISTROS CONFIRMADOS</span><h2>Histórico</h2></div><span className="subtle-count">{props.operations.length}</span></div>
      <div className="history-filters"><label>Período<select value={props.filterPeriod} onChange={(event) => props.onFilterPeriod(event.target.value)}><option value="7">7 dias</option><option value="30">30 dias</option><option value="90">90 dias</option><option value="all">Todo o período</option></select></label><label>Tipo<select value={props.filterType} onChange={(event) => props.onFilterType(event.target.value)}><option value="all">Todos</option><option value="revenue">Receitas</option><option value="expense">Despesas</option><option value="transfer">Transferências</option><option value="opening">Abertura de saldo</option><option value="adjustment">Ajuste de saldo</option><option value="reserve">Reservas</option><option value="release">Liberações</option><option value="reversal">Estornos</option></select></label><label>Carteira<select value={props.filterWallet} onChange={(event) => props.onFilterWallet(event.target.value)}><option value="all">Todas</option>{props.wallets.map((wallet) => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}</select></label></div>
      {props.operations.length ? <OperationList operations={props.operations} wallets={props.wallets} /> : <EmptyState text="Nenhuma movimentação neste período. Adicione um lançamento para começar." />}
    </div>
  </section>
}

function BalanceAdjustmentForm({ wallet, row, onCancel, onSubmit }: {
  wallet: Wallet; row: { wallet: Wallet; free: number; reserved: number }; onCancel: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
  const [newBalance, setNewBalance] = useState('')
  const current = row.free + row.reserved
  let parsedBalance: number | null = null
  if (newBalance.trim()) { try { parsedBalance = parseBrlBalanceCents(newBalance) } catch { parsedBalance = null } }
  const difference = parsedBalance === null ? null : parsedBalance - current
  const reducesReserved = difference !== null && difference < 0 && -difference > row.free
  return <section className="ric-card form-card-ric adjustment-form"><span className="ric-kicker">CORREÇÃO COMPENSATÓRIA</span><h2>Ajustar saldo · {wallet.name}</h2>
    <p>Saldo atual {formatCents(current)} · disponível {formatCents(row.free)} · reservado {formatCents(row.reserved)}.</p>
    <form className="ric-form-grid" onSubmit={onSubmit}>
      <label className="field wide">Saldo real encontrado <span className="input-with-prefix"><i>R$</i><input name="newBalance" inputMode="decimal" placeholder="0,00" value={newBalance} onChange={(event) => setNewBalance(event.target.value)} required /></span></label>
      <div className="adjustment-preview field wide"><span>Saldo anterior <strong>{formatCents(current)}</strong></span><span>Novo saldo <strong>{parsedBalance === null ? '—' : formatCents(parsedBalance)}</strong></span><span>Diferença <strong className={difference === null || difference === 0 ? '' : difference > 0 ? 'positive' : 'negative'}>{difference === null ? '—' : `${difference > 0 ? '+' : ''}${formatCents(difference)}`}</strong></span></div>
      {difference === 0 && <p className="form-hint field wide">O saldo informado é igual ao atual. Não há ajuste para registrar.</p>}
      {reducesReserved && <p className="ric-alert error field wide">A diferença ultrapassa o saldo disponível e reduziria valores reservados. Libere uma reserva antes do ajuste.</p>}
      <label className="field wide">Motivo ou observação<textarea name="reason" rows={2} maxLength={1000} required placeholder="Explique a diferença encontrada" /></label>
      <p className="form-hint field wide">A diferença será registrada como AJUSTE_SALDO, sem alterar operações anteriores e sem afetar receitas ou despesas. Uma redução não pode consumir o capital reservado; libere a reserva antes, se necessário.</p>
      <div className="form-actions field wide"><button type="button" className="ric-button secondary" onClick={onCancel}>Cancelar</button><button type="submit" className="ric-button primary" disabled={difference === null || difference === 0 || reducesReserved}>Confirmar ajuste</button></div>
    </form>
  </section>
}

function PlanningScreen({ data, wallets, entries, operations, onSave, onSettlePayable, onSettleReceivable, onMoveSafe }: {
  data: RicPlanningData; wallets: Wallet[]; entries: Awaited<ReturnType<ReturnType<typeof createLedgerRepository>['getEntries']>>; operations: Operation[]
  onSave: (next: RicPlanningData, success: string) => Promise<boolean>
  onSettlePayable: (id: string, walletId: string) => Promise<void>; onSettleReceivable: (id: string, walletId: string) => Promise<void>
  onMoveSafe: (safeId: string, type: 'reserve' | 'release', amount: string) => Promise<void>
}) {
  const activeWallets = wallets.filter((wallet) => wallet.active)
  const projection = reconstructBalances(entries)
  const today = localDateKey(new Date())
  const payableDue = data.payables.filter((item) => item.status === 'pending')
  const receivableDue = data.receivables.filter((item) => item.status === 'pending')
  const safes = data.safes.map((safe) => ({ safe, balance: projection.find((entry) => entry.accountId === safeAccount(safe.id) && entry.currency === 'BRL')?.amountCents ?? 0 }))
  const goalRows = data.goals.map((goal) => ({ goal, saved: safes.filter(({ safe }) => safe.goalId === goal.id).reduce((sum, item) => sum + item.balance, 0) }))
  const month = localDateKey(new Date()).slice(0, 7)
  const budgets = data.budgets.map((budget) => ({ budget, consumed: calculateCategorySpend(operations, budget.category, budget.period) }))
  const saveFormData = (event: FormEvent<HTMLFormElement>, kind: 'payable' | 'receivable') => {
    event.preventDefault()
    const form = event.currentTarget
    try {
      const formData = new FormData(form)
      const common = {
        id: createUuidV4(), description: String(formData.get('description') ?? '').trim(),
        amountCents: parseBrlToCents(String(formData.get('amount') ?? '')),
        category: String(formData.get('category') ?? '').trim(), notes: String(formData.get('notes') ?? '').trim(),
        recurrence: String(formData.get('recurrence') ?? 'none') as Payable['recurrence'], status: 'pending' as const,
      }
      if (!common.description || !common.category) throw new Error('Informe descrição e categoria.')
      const next: RicPlanningData = kind === 'payable'
        ? { ...data, payables: [...data.payables, { ...common, dueDate: String(formData.get('date') ?? '') }] }
        : { ...data, receivables: [...data.receivables, { ...common, expectedDate: String(formData.get('date') ?? '') }] }
      void onSave(next, kind === 'payable' ? 'Conta a pagar cadastrada; o saldo não foi movimentado.' : 'Conta a receber cadastrada; nenhuma receita foi registrada ainda.')
        .then((saved) => { if (saved) form.reset() })
    } catch (cause) { window.alert(cause instanceof Error ? cause.message : 'Dados inválidos.') }
  }
  const addGoal = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    try {
      const formData = new FormData(form)
      const goal: FinancialGoal = { id: createUuidV4(), name: String(formData.get('name') ?? '').trim(), targetCents: parseBrlToCents(String(formData.get('target') ?? '')), createdAt: new Date().toISOString(), ...(formData.get('deadline') ? { deadline: String(formData.get('deadline')) } : {}) }
      void onSave({ ...data, goals: [...data.goals, goal] }, 'Meta criada. Acompanhe o progresso pelos valores guardados nos cofres vinculados.').then((saved) => { if (saved) form.reset() })
    } catch (cause) { window.alert(cause instanceof Error ? cause.message : 'Dados inválidos.') }
  }
  const addSafe = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const formData = new FormData(form)
    const safe: Safe = { id: createUuidV4(), name: String(formData.get('name') ?? '').trim(), objective: String(formData.get('objective') ?? '').trim(), walletId: String(formData.get('walletId') ?? ''), createdAt: new Date().toISOString(), ...(formData.get('goalId') ? { goalId: String(formData.get('goalId')) } : {}) }
    void onSave({ ...data, safes: [...data.safes, safe] }, 'Cofre criado sem movimentar saldo.').then((saved) => { if (saved) form.reset() })
  }
  const addBudget = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    try {
      const formData = new FormData(form)
      const category = String(formData.get('category') ?? '').trim()
      const period = String(formData.get('period') ?? '')
      if (data.budgets.some((item) => item.category.toLocaleLowerCase('pt-BR') === category.toLocaleLowerCase('pt-BR') && item.period === period)) throw new Error('Já existe um limite para esta categoria e período.')
      const budget = { id: createUuidV4(), category, period, limitCents: parseBrlToCents(String(formData.get('limit') ?? '')) }
      void onSave({ ...data, budgets: [...data.budgets, budget] }, 'Orçamento definido. Ele não altera o diário financeiro.').then((saved) => { if (saved) form.reset() })
    } catch (cause) { window.alert(cause instanceof Error ? cause.message : 'Dados inválidos.') }
  }
  return <section className="ric-page planning-page"><PageTitle eyebrow="ORGANIZAÇÃO FINANCEIRA" title="Planejamento" subtitle="Compromissos previstos, metas, cofres e limites. Previsões não alteram saldos nem resultado até serem efetivadas." />
    <div className="planning-summary-grid"><div className="ric-card"><span className="ric-kicker">A PAGAR</span><strong>{formatCents(payableDue.reduce((sum, item) => sum + item.amountCents, 0))}</strong><small>{payableDue.filter((item) => item.dueDate < today).length} vencidas · não debitado</small></div><div className="ric-card"><span className="ric-kicker">A RECEBER</span><strong>{formatCents(receivableDue.reduce((sum, item) => sum + item.amountCents, 0))}</strong><small>{receivableDue.filter((item) => item.expectedDate < today).length} vencidas · não creditado</small></div><div className="ric-card"><span className="ric-kicker">PERÍODO ATUAL</span><strong>{month}</strong><small>Orçamentos acompanham despesas registradas</small></div></div>
    <div className="ric-two-col planning-columns">
      <section className="ric-card"><div className="ric-section-title"><div><span className="ric-kicker">OBRIGAÇÕES</span><h2>Contas a pagar</h2></div></div>
        <details className="planning-add"><summary>＋ Cadastrar conta a pagar</summary><form className="ric-form-grid" onSubmit={(event) => saveFormData(event, 'payable')}><label className="wide">Descrição<input name="description" maxLength={120} required /></label><label>Valor<span className="input-with-prefix"><i>R$</i><input name="amount" inputMode="decimal" required /></span></label><label>Categoria<input name="category" maxLength={80} required /></label><label>Vencimento<input name="date" type="date" required defaultValue={today} /></label><label>Recorrência<select name="recurrence"><option value="none">Não recorrente</option><option value="monthly">Mensal</option></select></label><label className="wide">Observação<textarea name="notes" rows={2} maxLength={1000} /></label><div className="form-actions wide"><button className="ric-button primary" type="submit">Salvar previsão</button></div></form></details>
        <PlannedAccountList items={data.payables} kind="payable" wallets={activeWallets} onSettle={onSettlePayable} />
      </section>
      <section className="ric-card"><div className="ric-section-title"><div><span className="ric-kicker">ENTRADAS PREVISTAS</span><h2>Contas a receber</h2></div></div>
        <details className="planning-add"><summary>＋ Cadastrar conta a receber</summary><form className="ric-form-grid" onSubmit={(event) => saveFormData(event, 'receivable')}><label className="wide">Descrição<input name="description" maxLength={120} required /></label><label>Valor<span className="input-with-prefix"><i>R$</i><input name="amount" inputMode="decimal" required /></span></label><label>Categoria<input name="category" maxLength={80} required /></label><label>Previsão de recebimento<input name="date" type="date" required defaultValue={today} /></label><label>Recorrência<select name="recurrence"><option value="none">Não recorrente</option><option value="monthly">Mensal</option></select></label><label className="wide">Observação<textarea name="notes" rows={2} maxLength={1000} /></label><div className="form-actions wide"><button className="ric-button primary" type="submit">Salvar previsão</button></div></form></details>
        <PlannedAccountList items={data.receivables} kind="receivable" wallets={activeWallets} onSettle={onSettleReceivable} />
      </section>
    </div>
    <div className="ric-two-col planning-columns">
      <section className="ric-card"><div className="ric-section-title"><div><span className="ric-kicker">OBJETIVOS</span><h2>Metas financeiras</h2></div></div>
        <details className="planning-add"><summary>＋ Criar meta</summary><form className="ric-form-grid" onSubmit={addGoal}><label className="wide">Nome<input name="name" maxLength={100} required /></label><label>Valor desejado<span className="input-with-prefix"><i>R$</i><input name="target" inputMode="decimal" required /></span></label><label>Prazo opcional<input name="deadline" type="date" /></label><div className="form-actions wide"><button className="ric-button primary" type="submit">Criar meta</button></div></form></details>
        {goalRows.length ? goalRows.map(({ goal, saved }) => <div className="goal-progress" key={goal.id}><div><strong>{goal.name}</strong><span>{saved >= goal.targetCents ? 'Concluída' : `Ativa${goal.deadline ? ` · prazo ${formatDateOnly(goal.deadline)}` : ''}`}</span><small>{formatCents(Math.min(saved, goal.targetCents))} de {formatCents(goal.targetCents)} · restante {formatCents(Math.max(0, goal.targetCents - saved))}</small></div><progress max={goal.targetCents} value={Math.min(saved, goal.targetCents)} /></div>) : <EmptyState text="Suas metas aparecerão aqui. Vincule um cofre à meta para acompanhar valores guardados." />}
      </section>
      <section className="ric-card"><div className="ric-section-title"><div><span className="ric-kicker">RESERVAS POR OBJETIVO</span><h2>Cofres</h2></div></div>
        <details className="planning-add"><summary>＋ Criar cofre</summary><form className="ric-form-grid" onSubmit={addSafe}><label>Nome<input name="name" maxLength={80} required /></label><label>Carteira<select name="walletId" required defaultValue=""><option value="" disabled>Escolha</option>{activeWallets.map((wallet) => <option value={wallet.id} key={wallet.id}>{wallet.name}</option>)}</select></label><label className="wide">Objetivo<input name="objective" maxLength={160} required /></label><label className="wide">Vincular à meta<select name="goalId" defaultValue=""><option value="">Sem meta</option>{data.goals.map((goal) => <option key={goal.id} value={goal.id}>{goal.name}</option>)}</select></label><div className="form-actions wide"><button className="ric-button primary" type="submit" disabled={!activeWallets.length}>Criar cofre</button></div></form></details>
        {safes.length ? safes.map(({ safe, balance }) => <SafeCard key={safe.id} safe={safe} balance={balance} wallet={wallets.find((item) => item.id === safe.walletId)} onMove={onMoveSafe} />) : <EmptyState text="Crie um cofre para reservar dinheiro sem registrar uma despesa." />}
      </section>
    </div>
    <section className="ric-card budget-section"><div className="ric-section-title"><div><span className="ric-kicker">LIMITES DE GASTO</span><h2>Orçamentos por categoria e mês</h2></div></div>
      <details className="planning-add"><summary>＋ Definir orçamento</summary><form className="ric-form-grid" onSubmit={addBudget}><label>Categoria<input name="category" maxLength={80} required /></label><label>Período<input name="period" type="month" defaultValue={month} required /></label><label>Limite<span className="input-with-prefix"><i>R$</i><input name="limit" inputMode="decimal" required /></span></label><div className="form-actions wide"><button className="ric-button primary" type="submit">Salvar orçamento</button></div></form></details>
      {budgets.length ? <div className="budget-list">{budgets.map(({ budget, consumed }) => { const ratio = consumed / budget.limitCents; return <article className="budget-item" key={budget.id}><div><strong>{budget.category}</strong><span>{budget.period} · {formatCents(consumed)} de {formatCents(budget.limitCents)} · {formatCents(Math.max(0, budget.limitCents - consumed))} restante</span></div><progress className={ratio >= 1 ? 'over' : ratio >= .8 ? 'near' : ''} max={budget.limitCents} value={Math.min(consumed, budget.limitCents)} /><small className={ratio >= 1 ? 'budget-alert' : ratio >= .8 ? 'budget-warning' : ''}>{ratio >= 1 ? 'Acima do limite' : ratio >= .8 ? 'Próximo do limite' : 'Dentro do limite'}</small></article> })}</div> : <EmptyState text="Defina um limite para acompanhar despesas registradas por categoria." />}
    </section>
  </section>
}

function PlannedAccountList({ items, kind, wallets, onSettle }: {
  items: Payable[] | Receivable[]; kind: 'payable' | 'receivable'; wallets: Wallet[]; onSettle: (id: string, walletId: string) => Promise<void>
}) {
  const [selectedWallets, setSelectedWallets] = useState<Record<string, string>>({})
  const today = new Date().toISOString().slice(0, 10)
  const pending = items.filter((item) => item.status === 'pending')
  const settled = items.filter((item) => item.status !== 'pending')
  const dateOf = (item: Payable | Receivable) => 'dueDate' in item ? item.dueDate : item.expectedDate
  return <div className="planned-account-list">
    {pending.length ? pending.map((item) => <article className="planned-row" key={item.id}><strong>{item.description}</strong><span>{formatCents(item.amountCents)} · {item.category}</span><small>{kind === 'payable' ? 'Vencimento' : 'Previsão'} {formatDateOnly(dateOf(item))} · {dateOf(item) < today ? 'Vencida' : 'Pendente'}{item.recurrence === 'monthly' ? ' · mensal' : ''}</small>{item.notes && <small>{item.notes}</small>}<div className="settle-controls"><select aria-label="Carteira para efetivar" value={selectedWallets[item.id] ?? ''} onChange={(event) => setSelectedWallets((current) => ({ ...current, [item.id]: event.target.value }))}><option value="">Escolha a carteira</option>{wallets.map((wallet) => <option value={wallet.id} key={wallet.id}>{wallet.name}</option>)}</select><button className="ric-button primary" type="button" disabled={!selectedWallets[item.id]} onClick={() => void onSettle(item.id, selectedWallets[item.id] ?? '')}>{kind === 'payable' ? 'Pagar' : 'Receber'}</button></div></article>) : <EmptyState text={`Nenhuma conta ${kind === 'payable' ? 'a pagar' : 'a receber'} pendente.`} />}
    <details className="settled-list"><summary>{kind === 'payable' ? 'Pagas' : 'Recebidas'} ({settled.length})</summary>{settled.length ? settled.map((item) => <article className="planned-row settled" key={item.id}><strong>{item.description}</strong><span>{formatCents(item.amountCents)} · {formatDateOnly(dateOf(item))}</span><small>Efetivada em {formatDateTime('dueDate' in item ? item.paidAt : item.receivedAt)}</small></article>) : <EmptyState text="Ainda não há registros efetivados." />}</details>
  </div>
}

function SafeCard({ safe, balance, wallet, onMove }: { safe: Safe; balance: number; wallet: Wallet | undefined; onMove: (id: string, type: 'reserve' | 'release', amount: string) => Promise<void> }) {
  const [amount, setAmount] = useState('')
  return <article className="safe-item"><div><strong>{safe.name}</strong><span>{safe.objective} · {wallet?.name ?? 'Carteira indisponível'}</span></div><b>{formatCents(balance)}</b><div className="safe-actions"><input aria-label={`Valor para ${safe.name}`} inputMode="decimal" placeholder="0,00" value={amount} onChange={(event) => setAmount(event.target.value)} /><button type="button" className="ric-button secondary" disabled={!amount || !wallet?.active} onClick={() => void onMove(safe.id, 'reserve', amount)}>Reservar</button><button type="button" className="ric-button primary" disabled={!amount || !wallet?.active} onClick={() => void onMove(safe.id, 'release', amount)}>Liberar</button></div></article>
}

function EntryForm({ wallets, walletRows, kind, onKind, onCancel, onSubmit, busy }: {
  wallets: Wallet[]; walletRows: { wallet: Wallet; free: number; reserved: number }[]; kind: EntryKind; onKind: (kind: EntryKind) => void; onCancel: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void; busy: boolean
}) {
  const [full, setFull] = useState(false)
  const formCardRef = useRef<HTMLElement | null>(null)
  useKeepFocusedFieldVisible(formCardRef)
  const active = wallets.filter((wallet) => wallet.active)
  return <section ref={formCardRef} className="ric-card form-card-ric"><div className="ric-form-heading"><div><span className="ric-kicker">NOVO MOVIMENTO</span><h2>{kindTitle(kind)}</h2></div><button type="button" className="icon-close" onClick={onCancel} aria-label="Fechar">×</button></div>
    <div className="kind-tabs">{(['revenue', 'expense', 'transfer', 'reserve', 'release'] as const).map((item) => <button key={item} type="button" className={kind === item ? 'selected' : ''} onClick={() => onKind(item)}>{kindTitle(item)}</button>)}</div>
    {(kind === 'reserve' || kind === 'release') && <div className="form-kind-note">{kind === 'reserve' ? 'O valor será separado do saldo livre, sem ser registrado como despesa.' : 'O valor será liberado para o saldo livre, sem ser registrado como receita.'}</div>}
    <form onSubmit={onSubmit} className="ric-form-grid">
      <label className="field wide">Valor <span className="input-with-prefix"><i>R$</i><input name="amount" inputMode="decimal" placeholder="0,00" required autoFocus /></span></label>
      <label>Data e hora<input name="createdAt" type="datetime-local" defaultValue={localDateTimeValue()} required /></label>
      <label>{kind === 'transfer' ? 'Carteira de origem' : 'Carteira'}<select name="walletId" required defaultValue=""><option value="" disabled>Escolha uma carteira</option>{active.map((wallet) => <option key={wallet.id} value={wallet.id}>{wallet.name} · livre {formatCents(walletRows.find((row) => row.wallet.id === wallet.id)?.free ?? 0)}</option>)}</select></label>
      {kind === 'transfer' && <label>Carteira de destino<select name="toWalletId" required defaultValue=""><option value="" disabled>Escolha uma carteira</option>{active.map((wallet) => <option key={wallet.id} value={wallet.id}>{wallet.name}</option>)}</select></label>}
      {(kind === 'expense' || (kind === 'revenue' && full)) && <label>Categoria<input name="category" list={`category-${kind}`} defaultValue={(kind === 'revenue' ? categories.revenue : categories.expense)[0]} maxLength={80} required={kind === 'expense' || full} /><datalist id={`category-${kind}`}>{(kind === 'revenue' ? categories.revenue : categories.expense).map((category) => <option key={category} value={category} />)}</datalist></label>}
      <label className="field wide">Descrição <small>Opcional</small><input name="description" maxLength={120} placeholder={kind === 'transfer' ? 'Ex.: Separar dinheiro para despesas' : 'Ex.: Corrida da manhã'} /></label>
      {(kind === 'revenue' || kind === 'expense') && <label className="check-field field wide"><input type="checkbox" checked={full} onChange={(event) => setFull(event.target.checked)} /> Adicionar detalhes e observações</label>}
      {full && <><label>Subcategoria<input name="subcategory" maxLength={80} placeholder="Opcional" /></label><label className="field wide">Detalhes e observações<textarea name="notes" rows={3} maxLength={2000} placeholder="Informações adicionais" /></label></>}
      <div className="form-actions field wide"><button type="button" className="ric-button secondary" onClick={onCancel}>Cancelar</button><button type="submit" className="ric-button primary" disabled={busy || active.length === 0}>{busy ? 'Salvando…' : 'Revisar e confirmar'}</button></div>
    </form>
    {kind === 'transfer' && <p className="form-hint">A transferência será registrada com débito e crédito em uma única operação. Não altera o resultado financeiro.</p>}
  </section>
}

function WalletForm({ wallet, onCancel, onSubmit }: { wallet: Wallet | null; onCancel: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  const formCardRef = useRef<HTMLElement | null>(null)
  useKeepFocusedFieldVisible(formCardRef)
  return <section ref={formCardRef} className="ric-card form-card-ric"><div className="ric-form-heading"><div><span className="ric-kicker">CARTEIRAS</span><h2>{wallet ? 'Editar carteira' : 'Nova carteira'}</h2></div><button type="button" className="icon-close" onClick={onCancel} aria-label="Fechar">×</button></div>
    <form onSubmit={onSubmit} className="ric-form-grid"><label>Nome<input name="name" defaultValue={wallet?.name ?? ''} maxLength={80} placeholder="Ex.: Carteira do trabalho" required autoFocus /></label><label>Identificação <small>Opcional</small><input name="identifier" defaultValue={wallet?.identifier ?? ''} maxLength={80} placeholder="Ex.: final do cartão ou conta" /></label>
      {!wallet && <label>Saldo inicial <small>Opcional · registrado como abertura, não receita</small><span className="input-with-prefix"><i>R$</i><input name="opening" inputMode="decimal" placeholder="0,00" /></span></label>}
      <div className="form-actions field wide"><button type="button" className="ric-button secondary" onClick={onCancel}>Cancelar</button><button type="submit" className="ric-button primary">{wallet ? 'Salvar alterações' : 'Criar carteira'}</button></div>
    </form>
  </section>
}

function useKeepFocusedFieldVisible(formCardRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const card = formCardRef.current
    if (!card) return

    let scrollFrame = 0
    const scrollFocusedField = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement) || !target.matches('input, select, textarea')) return
      window.cancelAnimationFrame(scrollFrame)
      scrollFrame = window.requestAnimationFrame(() => target.scrollIntoView({ block: 'nearest', behavior: 'smooth' }))
    }
    const onFocusIn = (event: FocusEvent) => scrollFocusedField(event.target)
    const onViewportResize = () => scrollFocusedField(document.activeElement)

    card.addEventListener('focusin', onFocusIn)
    window.addEventListener('resize', onViewportResize)
    window.visualViewport?.addEventListener('resize', onViewportResize)
    return () => {
      window.cancelAnimationFrame(scrollFrame)
      card.removeEventListener('focusin', onFocusIn)
      window.removeEventListener('resize', onViewportResize)
      window.visualViewport?.removeEventListener('resize', onViewportResize)
    }
  }, [formCardRef])
}

function OperationList({ operations, wallets }: { operations: Operation[]; wallets: Wallet[] }) {
  if (!operations.length) return <EmptyState text="Nenhuma movimentação encontrada." />
  const byId = new Map(wallets.map((wallet) => [wallet.id, wallet.name]))
  return <ul className="operation-list">{operations.map((operation) => {
    const walletIds = [...new Set(operation.entries.map((entry) => {
      const match = /^(?:wallet|reserve):(.+)$/.exec(entry.accountId)
      return match?.[1]
    }).filter((id): id is string => Boolean(id)))]
    const walletNames = walletIds.map((id) => byId.get(id) ?? 'Carteira arquivada')
    const amount = operation.entries[0]?.amountCents ?? 0
    const adjustmentEntry = operation.type === 'adjustment' ? operation.entries.find((entry) => entry.accountId.startsWith('wallet:')) : undefined
    const signedAdjustment = operation.type === 'adjustment' ? `${adjustmentEntry?.side === 'debit' ? '+' : '−'}${formatCents(amount)}` : null
    return <li key={operation.id}>
      <span className={`operation-icon ${operation.type}`}>{operation.type === 'revenue' ? '↙' : operation.type === 'expense' ? '↗' : operation.type === 'transfer' ? '↔' : operation.type === 'reserve' ? '▣' : operation.type === 'release' ? '▢' : operation.type === 'adjustment' ? '±' : '·'}</span>
      <span className="operation-main"><strong>{operation.description}</strong><small>{new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(operation.createdAt))} · {operationTitle(operation.type)}{walletNames.length ? ` · ${walletNames.join(' → ')}` : ''}</small>{operation.details?.category && <small>{operation.details.category}{operation.details.subcategory ? ` / ${operation.details.subcategory}` : ''}</small>}{operation.details?.notes && <small className="operation-notes">{operation.details.notes}</small>}</span>
      <strong className={`operation-value ${operation.type === 'revenue' || (operation.type === 'adjustment' && adjustmentEntry?.side === 'debit') ? 'positive' : operation.type === 'expense' || operation.type === 'adjustment' ? 'negative' : ''}`}>{signedAdjustment ?? `${operation.type === 'revenue' ? '+' : operation.type === 'expense' ? '−' : ''}${formatCents(amount)}`}</strong>
    </li>
  })}</ul>
}

function ThemeCard() { return <div className="ric-card"><span className="ric-kicker">APARÊNCIA</span><h2>Escolha seu tema</h2><div className="theme-options">{[['light', 'Claro'], ['middle', 'Intermediário'], ['dark', 'Escuro']].map(([id, label]) => <button type="button" key={id} className={readTheme() === id ? 'selected' : ''} onClick={() => { localStorage.setItem('ric-theme', id); document.querySelector('.ric-shell')?.setAttribute('data-theme', id) }}>{label}</button>)}</div></div> }

export function MoreArea({ pwa, showDiagnostics, legacyStorage, setLegacyStorage, renderLegacyStorage, renderLegacyFinance }: {
  pwa: PwaState
  showDiagnostics: boolean
  legacyStorage: boolean
  setLegacyStorage: (value: (current: boolean) => boolean) => void
  renderLegacyStorage?: () => ReactNode
  renderLegacyFinance?: () => ReactNode
}) {
  return <section className="ric-page"><PageTitle eyebrow="PREFERÊNCIAS E AJUDA" title="Mais" subtitle="Configurações e informações do aplicativo." />
    <ThemeCard />
    {showDiagnostics && <OfflineDiagnostics pwa={pwa} />}
    <div className="ric-card"><span className="ric-kicker">BACKUP LOCAL</span><h2>Exportar cópia criptografada</h2><p>Guarde o arquivo e o código de recuperação em locais separados.</p><BackupExportPanel /></div>
    <div className="ric-card"><span className="ric-kicker">DADOS DO DISPOSITIVO</span><h2>Seus dados ficam neste navegador</h2><p>O diário funciona localmente e não envia operações a um serviço remoto. O armazenamento depende do navegador e do dispositivo.</p></div>
    {renderLegacyStorage && <div className="ric-card"><button className="ric-button secondary" type="button" onClick={() => setLegacyStorage((value) => !value)}>{legacyStorage ? 'Ocultar' : 'Consultar'} referência de persistência POC-02</button>{legacyStorage && renderLegacyStorage()}</div>}
    {renderLegacyFinance && <details className="ric-card legacy-reference"><summary>Referências históricas do diário POC-03 a POC-05</summary><p>Os controles abaixo pertencem à demonstração antiga e podem gravar dados de demonstração neste navegador.</p>{renderLegacyFinance()}</details>}
  </section>
}

export function OfflineDiagnostics({ pwa }: { pwa: PwaState }) {
  const [diagnostic, setDiagnostic] = useState<{ scope: string; state: string; startUrl: string; cacheName: string; results: { url: string; cached: boolean }[] } | null>(null)
  const [error, setError] = useState('')
  const serviceWorkerSupported = typeof navigator !== 'undefined' && 'serviceWorker' in navigator

  const refresh = useCallback(async () => {
    setError('')
    try {
      if (!serviceWorkerSupported) {
        setDiagnostic({ scope: 'indisponível neste contexto', state: 'Service Worker não suportado', startUrl: 'não consultado', cacheName: 'indisponível', results: [] })
        return
      }
      const registration = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL)
      const worker = navigator.serviceWorker.controller ?? registration?.active
      const manifestResponse = await fetch(new URL(`${import.meta.env.BASE_URL}manifest.webmanifest`, location.href))
      if (!manifestResponse.ok) throw new Error('Manifest indisponível.')
      const manifest = await manifestResponse.json() as { start_url?: string }
      if (!worker) {
        setDiagnostic({ scope: registration?.scope ?? 'sem registro', state: registration?.installing?.state ?? registration?.waiting?.state ?? 'sem worker ativo', startUrl: manifest.start_url ?? 'não informado', cacheName: 'indisponível', results: [] })
        return
      }
      const response = await new Promise<{ cacheName: string; results: { url: string; cached: boolean }[] }>((resolve, reject) => {
        const channel = new MessageChannel()
        const timeout = window.setTimeout(() => reject(new Error('Tempo esgotado consultando o cache.')), 5000)
        channel.port1.onmessage = (event: MessageEvent<{ cacheName: string; results: { url: string; cached: boolean }[] }>) => {
          window.clearTimeout(timeout)
          resolve(event.data)
          channel.port1.close()
        }
        worker.postMessage({ type: 'RIC_GET_DIAGNOSTICS' }, [channel.port2])
      })
      setDiagnostic({ scope: registration?.scope ?? 'sem registro', state: worker.state, startUrl: manifest.start_url ?? 'não informado', cacheName: response.cacheName ?? 'não informado', results: Array.isArray(response.results) ? response.results : [] })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Falha ao consultar o estado offline.')
    }
  }, [serviceWorkerSupported])

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh() }, 0)
    return () => window.clearTimeout(timer)
  }, [refresh])
  return <section className="ric-card ric-offline-diagnostics">
    <span className="ric-kicker">SUPORTE</span><h2>Diagnóstico offline</h2>
    <dl>
      <dt>Registro</dt><dd>{pwa.registered ? 'Registrado' : 'Ausente'}</dd>
      <dt>Estado do worker</dt><dd>{diagnostic?.state ?? 'Consultando'}</dd>
      <dt>Controla esta página</dt><dd>{serviceWorkerSupported ? navigator.serviceWorker.controller ? 'Sim' : 'Não' : 'Service Worker não suportado neste contexto'}</dd>
      <dt>Escopo</dt><dd>{diagnostic?.scope ?? 'Consultando'}</dd>
      <dt>start_url</dt><dd>{diagnostic?.startUrl ?? 'Consultando'}</dd>
      <dt>Cache ativo</dt><dd>{diagnostic?.cacheName ?? pwa.cacheName}</dd>
      <dt>Recursos no cache</dt><dd>{diagnostic ? `${diagnostic.results.filter((item) => item.cached).length}/${diagnostic.results.length}` : `${pwa.cached}/${pwa.expected}`}</dd>
      <dt>Última preparação</dt><dd>{pwa.lastPreparation}</dd>
    </dl>
    {diagnostic && <details><summary>Lista de recursos</summary><ul>{diagnostic.results.map((item) => <li key={item.url}>{item.cached ? 'Disponível' : 'Ausente'} · {item.url}</li>)}</ul></details>}
    {error && <p role="alert">{error}</p>}
    <button type="button" className="ric-button secondary" onClick={() => void refresh()}>Atualizar diagnóstico</button>
  </section>
}
function PageTitle({ eyebrow, title, subtitle }: { eyebrow: string; title: string; subtitle: string }) { return <div className="ric-page-title"><span className="ric-kicker">{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div> }
function Metric({ label, value, tone }: { label: string; value: number; tone: 'positive' | 'negative' }) { return <div className="metric-card"><span>{label}</span><strong className={tone}>{formatCents(value)}</strong></div> }
function EmptyState({ text }: { text: string }) { return <div className="ric-empty"><span>○</span><p>{text}</p></div> }
function UnavailableScreen({ area }: { area: 'journey' | 'planning' }) { const journey = area === 'journey'; return <section className="ric-page"><PageTitle eyebrow="EM PREPARAÇÃO" title={journey ? 'Jornada' : 'Planejamento'} subtitle={journey ? 'Acompanhe seu dia de trabalho quando este espaço estiver disponível.' : 'Organize metas e compromissos financeiros em uma próxima etapa.'} /><div className="unavailable-card"><span>{journey ? '◷' : '▦'}</span><h2>{journey ? 'Jornada ainda não disponível' : 'Planejamento ainda não disponível'}</h2><p>Esta área está na navegação do RIC, mas ainda não oferece funções nesta etapa.</p><small>Nenhuma atividade de demonstração ou dado simulado é exibido aqui.</small></div></section> }

function operationSummary(operation: Operation, wallets: Wallet[]): string {
  const amount = operation.entries[0]?.amountCents ?? 0
  const ids = [...new Set(operation.entries.map((entry) => /^(?:wallet|reserve):(.+)$/.exec(entry.accountId)?.[1]).filter((id): id is string => Boolean(id)))]
  const names = ids.map((id) => wallets.find((wallet) => wallet.id === id)?.name ?? 'carteira')
  return `${operationTitle(operation.type).toLocaleLowerCase('pt-BR')} de ${formatCents(amount)}${names.length ? ` (${names.join(' → ')})` : ''}`
}

function operationTitle(type: Operation['type']): string { return ({ revenue: 'Receita', expense: 'Despesa', transfer: 'Transferência', opening: 'Abertura de saldo', reserve: 'Reserva', release: 'Liberação', adjustment: 'AJUSTE_SALDO', reversal: 'Estorno' })[type] }
function kindTitle(type: EntryKind): string { return ({ revenue: 'Receita', expense: 'Despesa', transfer: 'Transferência', reserve: 'Reservar', release: 'Liberar' })[type] }
function readTheme(): string { if (typeof localStorage === 'undefined') return 'light'; return ['light', 'middle', 'dark'].includes(localStorage.getItem('ric-theme') ?? '') ? localStorage.getItem('ric-theme') ?? 'light' : 'light' }
function localDateKey(date: Date): string { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` }
function formatDateOnly(value: string): string { const [year, month, day] = value.split('-'); return `${day}/${month}/${year}` }
function formatDateTime(value: string | undefined): string { return value ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—' }
function walletAccountBalanceSnapshot(walletId: string, data: RicPlanningData, entries: Awaited<ReturnType<ReturnType<typeof createLedgerRepository>['getEntries']>>): Record<string, number> {
  const projection = reconstructBalances(entries)
  const accounts = [walletAccount(walletId), reserveAccount(walletId), ...data.safes.filter((safe) => safe.walletId === walletId).map((safe) => safeAccount(safe.id))]
  return Object.fromEntries(accounts.map((accountId) => [accountId, projection.find((item) => item.accountId === accountId && item.currency === 'BRL')?.amountCents ?? 0]))
}
function dailyResult(todays: Operation[], all: Operation[]): { revenue: number; expense: number; result: number } {
  const originals = new Map(all.map((operation) => [operation.id, operation]))
  let revenue = 0
  let expense = 0
  for (const operation of todays) {
    let type = operation.type
    let sign = 1
    let basis = operation
    if (type === 'reversal') { const original = originals.get(operation.reversesOperationId ?? ''); if (original) { basis = original; type = original.type; sign = -1 } }
    const incomeValue = basis.entries.find((entry) => entry.accountId === 'income' && entry.side === 'credit')?.amountCents ?? 0
    const expenseValue = basis.entries.find((entry) => entry.accountId === 'expenses' && entry.side === 'debit')?.amountCents ?? 0
    if (type === 'revenue') revenue += incomeValue * sign
    if (type === 'expense') expense += expenseValue * sign
  }
  return { revenue, expense, result: revenue - expense }
}
