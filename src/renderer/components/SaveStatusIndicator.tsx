import { AlertTriangle, CheckCircle2, Loader2, PauseCircle } from 'lucide-react';

export type SaveIndicatorStatus = 'idle' | 'saving' | 'saved' | 'error' | 'blocked';

function formatTime(at?: number): string {
  if (!at) return '';
  return new Date(at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

/** Stato del salvataggio automatico, sempre visibile nella barra dei messaggi. */
export function SaveStatusIndicator({
  status,
  at,
  version,
}: {
  status: SaveIndicatorStatus;
  at?: number;
  version: string;
}) {
  const time = formatTime(at);
  let icon = <CheckCircle2 size={14} aria-hidden="true" />;
  let label = 'Autosalvataggio attivo';
  let tone = 'ok';

  if (status === 'saving') {
    icon = <Loader2 size={14} aria-hidden="true" className="save-indicator-spin" />;
    label = 'Salvataggio…';
    tone = 'pending';
  } else if (status === 'saved') {
    label = time ? `Salvato alle ${time}` : 'Salvato';
  } else if (status === 'error') {
    icon = <AlertTriangle size={14} aria-hidden="true" />;
    label = 'Non salvato';
    tone = 'error';
  } else if (status === 'blocked') {
    icon = <PauseCircle size={14} aria-hidden="true" />;
    label = 'Salvataggio sospeso';
    tone = 'warning';
  }

  return (
    <div className={`save-indicator save-indicator--${tone}`} title={`Versione ${version}`}>
      {icon}
      <span>{label}</span>
    </div>
  );
}

/** Avviso con le azioni possibili quando il salvataggio non va a buon fine. */
export function SaveProblemBanner({
  status,
  message,
  blockKind,
  onRetrySave,
  onRetryLoad,
  onForceResume,
  onOpenBackups,
  onUnlock,
}: {
  status: SaveIndicatorStatus;
  message?: string;
  blockKind?: 'newer-schema' | 'load-error' | 'locked';
  onRetrySave: () => void;
  onRetryLoad?: () => void;
  onForceResume: () => void;
  onOpenBackups: () => void;
  onUnlock?: () => void;
}) {
  if (status !== 'error' && status !== 'blocked') return null;
  const isError = status === 'error';

  return (
    <section className={`save-problem ${isError ? 'save-problem--error' : 'save-problem--warning'}`} role="alert">
      <AlertTriangle size={18} aria-hidden="true" />
      <div className="save-problem-body">
        <strong>{isError ? 'Le ultime modifiche non sono state salvate' : 'Salvataggio automatico sospeso'}</strong>
        <p>
          {isError
            ? `${message ? `Motivo: ${message}. ` : ''}Le modifiche restano nell'app e il salvataggio viene ritentato ogni 15 secondi. Non chiudere l'app finché non vedi "Salvato".`
            : message}
        </p>
      </div>
      <div className="save-problem-actions">
        {isError && (
          <button type="button" className="pill" onClick={onRetrySave}>
            Riprova ora
          </button>
        )}
        {!isError && blockKind === 'load-error' && onRetryLoad && (
          <button type="button" className="pill" onClick={onRetryLoad}>
            Rileggi il file
          </button>
        )}
        {!isError && blockKind === 'locked' && onUnlock && (
          <button type="button" className="pill" onClick={onUnlock}>
            Sblocca
          </button>
        )}
        {!isError && (
          <>
            <button type="button" className="pill" onClick={onOpenBackups}>
              Backup
            </button>
            {/* Un file cifrato (versione precedente) non ancora aperto non va mai sovrascritto. */}
            {blockKind !== 'locked' && (
              <button type="button" className="pill" onClick={onForceResume}>
                Salva comunque
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}
