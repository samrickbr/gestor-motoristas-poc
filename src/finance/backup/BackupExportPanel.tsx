import { useEffect, useRef, useState } from 'react'
import { releaseRecoveryCode, type RecoveryCode } from './recoveryCode'
import { downloadBackupFile, prepareBackupExport } from './backupExport'
import { createLedgerRepository } from '../storage/ledgerRepository'
import BackupRestorePanel from './BackupRestorePanel'

const backupRepository = createLedgerRepository()

export default function BackupExportPanel() {
  const [preparing, setPreparing] = useState(false)
  const [ready, setReady] = useState(false)
  const [recoveryCodeText, setRecoveryCodeText] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const generationId = useRef(0)
  const recoveryCode = useRef<RecoveryCode | null>(null)
  const backupFile = useRef<Blob | null>(null)

  function discardPreparedBackup() {
    generationId.current++
    if (recoveryCode.current) releaseRecoveryCode(recoveryCode.current)
    recoveryCode.current = null
    backupFile.current = null
    setRecoveryCodeText('')
    setConfirmed(false)
    setReady(false)
    setPreparing(false)
    setMessage('')
    setError('')
  }

  useEffect(() => () => {
    generationId.current++
    if (recoveryCode.current) releaseRecoveryCode(recoveryCode.current)
    recoveryCode.current = null
    backupFile.current = null
  }, [])

  async function handlePrepareBackup() {
    discardPreparedBackup()
    const requestId = generationId.current
    setPreparing(true)
    try {
      const prepared = await prepareBackupExport(backupRepository)
      if (generationId.current !== requestId) {
        releaseRecoveryCode(prepared.recoveryCode)
        return
      }
      recoveryCode.current = prepared.recoveryCode
      backupFile.current = prepared.file
      setRecoveryCodeText(prepared.recoveryCode.text)
      setReady(true)
      setMessage('Código novo gerado para este backup. Guarde-o antes de continuar.')
    } catch {
      if (generationId.current === requestId) {
        setError('Não foi possível preparar o backup. Nenhum download foi iniciado. Tente novamente.')
      }
    } finally {
      if (generationId.current === requestId) setPreparing(false)
    }
  }

  async function handleCopyCode() {
    try {
      await navigator.clipboard.writeText(recoveryCodeText)
      setMessage('Código copiado. Ele pode permanecer no clipboard ou no histórico do dispositivo; a aplicação não controla nem apaga essas cópias.')
    } catch {
      setError('Não foi possível copiar o código. Anote-o manualmente em local seguro.')
    }
  }

  function handleDownload() {
    const code = recoveryCode.current
    const file = backupFile.current
    if (!confirmed || !code || !file) return
    setError('')
    try {
      const fileName = downloadBackupFile(file)
      releaseRecoveryCode(code)
      recoveryCode.current = null
      backupFile.current = null
      setRecoveryCodeText('')
      setConfirmed(false)
      setReady(false)
      setMessage(`Download iniciado: ${fileName}. Guarde o código separadamente do arquivo.`)
    } catch {
      setError('Não foi possível iniciar o download. O código permanece visível para você tentar novamente ou cancelar.')
    }
  }

  return (
    <section className="form-card backup-export" aria-labelledby="backup-export-title">
      <span className="section-label">POC-06 · BACKUP LOCAL</span>
      <h2 id="backup-export-title">Exportar backup criptografado</h2>
      <p className="helper">
        O arquivo contém uma cópia criptografada do diário, incluindo operações, partidas, planejamento e histórico local do outbox.
      </p>

      {!ready && (
        <button className="button button-primary" type="button" onClick={() => void handlePrepareBackup()} disabled={preparing}>
          {preparing ? 'Preparando backup...' : 'Gerar código e preparar backup'}
        </button>
      )}
      {preparing && <button className="button button-secondary" type="button" onClick={discardPreparedBackup}>Cancelar preparação</button>}

      {ready && recoveryCodeText && (
        <div className="backup-recovery-flow">
          <div className="backup-warning" role="alert">
            Este código será exibido somente nesta etapa. Se você perdê-lo, a aplicação não poderá recuperá-lo e o arquivo não poderá ser descriptografado.
          </div>
          <label className="backup-code-label" htmlFor="backup-recovery-code">Código de recuperação — guarde-o separado do arquivo</label>
          <output id="backup-recovery-code" className="backup-recovery-code" aria-live="polite">{recoveryCodeText}</output>
          <button className="button button-secondary" type="button" onClick={() => void handleCopyCode()}>Copiar código</button>
          <p className="helper">Ao copiar, o código pode permanecer no clipboard ou no histórico do dispositivo. A aplicação não consegue apagar essas cópias.</p>
          <label className="backup-confirmation">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>Guardei meu código de recuperação em local seguro</span>
          </label>
          <p className="helper">Esta confirmação registra sua declaração; a aplicação não verifica onde o código foi guardado.</p>
          <button className="button button-primary" type="button" onClick={handleDownload} disabled={!confirmed}>
            Baixar backup criptografado
          </button>
          <button className="button button-secondary" type="button" onClick={discardPreparedBackup}>
            Cancelar e descartar
          </button>
        </div>
      )}

      {message && <div className="feedback feedback-success" role="status">{message}</div>}
      {error && <div className="feedback feedback-error" role="alert">{error}</div>}
      <BackupRestorePanel />
    </section>
  )
}
