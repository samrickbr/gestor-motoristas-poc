import { useState } from 'react'
import { createLedgerRepository } from '../storage/ledgerRepository'
import { importAndValidateBackup, inspectBackupEnvelope, type ValidatedBackup } from './encryptedBackup'

const restoreRepository = createLedgerRepository()

export default function BackupRestorePanel() {
  const [file, setFile] = useState<Blob | null>(null)
  const [fileName, setFileName] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [validated, setValidated] = useState<ValidatedBackup | null>(null)
  const [confirmReplacement, setConfirmReplacement] = useState(false)
  const [working, setWorking] = useState(false)
  const [restored, setRestored] = useState(false)
  const [error, setError] = useState('')

  function resetSelection() {
    setValidated(null)
    setConfirmReplacement(false)
    setRestored(false)
    setError('')
  }

  async function handleValidate() {
    if (!file || !recoveryCode.trim()) return
    setWorking(true)
    setError('')
    setValidated(null)
    setConfirmReplacement(false)
    try {
      const inspected = await inspectBackupEnvelope(file)
      const result = await importAndValidateBackup(file, inspected, recoveryCode)
      setValidated(result)
    } catch {
      setError('Não foi possível autenticar ou validar o backup. Confira o arquivo e o código de recuperação.')
    } finally {
      setWorking(false)
    }
  }

  async function handleRestore() {
    if (!validated || !confirmReplacement) return
    setWorking(true)
    setError('')
    try {
      await restoreRepository.restoreSnapshot(validated.snapshot, true)
      setValidated(null)
      setRecoveryCode('')
      setConfirmReplacement(false)
      setRestored(true)
    } catch {
      setError('A restauração não foi concluída. Os dados locais foram mantidos.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <section className="form-card backup-restore" aria-labelledby="backup-restore-title">
      <span className="section-label">BACKUP LOCAL</span>
      <h2 id="backup-restore-title">Restaurar backup criptografado</h2>
      {restored ? (
        <div className="feedback feedback-success" role="status">
          Backup restaurado. Reabra o aplicativo para carregar os dados restaurados.
          <button className="button button-secondary" type="button" onClick={() => globalThis.location.reload()}>
            Reabrir aplicativo
          </button>
        </div>
      ) : (
        <>
          <p className="helper">Arquivos schema 4 e 5 são aceitos. A validação ocorre antes de qualquer substituição local.</p>
          <label className="backup-code-label" htmlFor="backup-restore-file">Arquivo de backup</label>
          <input
            id="backup-restore-file"
            type="file"
            accept=".gmbak,application/octet-stream"
            disabled={working}
            onChange={(event) => {
              const selected = event.target.files?.[0] ?? null
              setFile(selected)
              setFileName(selected?.name ?? '')
              resetSelection()
            }}
          />
          {fileName && <p className="helper">Arquivo selecionado: {fileName}</p>}
          <label className="backup-code-label" htmlFor="backup-restore-code">Código de recuperação</label>
          <input
            id="backup-restore-code"
            type="text"
            autoComplete="off"
            spellCheck={false}
            value={recoveryCode}
            disabled={working || Boolean(validated)}
            onChange={(event) => setRecoveryCode(event.target.value)}
          />
          {!validated && (
            <button className="button button-secondary" type="button" onClick={() => void handleValidate()} disabled={!file || !recoveryCode.trim() || working}>
              {working ? 'Validando backup...' : 'Validar backup'}
            </button>
          )}
          {validated && (
            <div className="backup-recovery-flow">
              <p role="status">
                Schema {validated.preview.sourceSchemaVersion} validado: {validated.preview.counts.operations} operações,{' '}
                {validated.preview.counts.entries} partidas e {validated.preview.counts.outbox} eventos de histórico.
              </p>
              <label className="backup-confirmation">
                <input
                  type="checkbox"
                  checked={confirmReplacement}
                  disabled={working}
                  onChange={(event) => setConfirmReplacement(event.target.checked)}
                />
                <span>Confirmo substituir todos os dados financeiros e de planejamento locais pelo conteúdo deste backup.</span>
              </label>
              <button className="button button-primary" type="button" onClick={() => void handleRestore()} disabled={!confirmReplacement || working}>
                {working ? 'Restaurando...' : 'Confirmar restauração'}
              </button>
              <button className="button button-secondary" type="button" onClick={resetSelection} disabled={working}>
                Cancelar restauração
              </button>
            </div>
          )}
          {error && <div className="feedback feedback-error" role="alert">{error}</div>}
        </>
      )}
    </section>
  )
}
