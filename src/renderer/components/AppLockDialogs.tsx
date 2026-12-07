import { useState, type FormEvent } from 'react';
import { Fingerprint, KeyRound, Lock, LockOpen, ScanFace, ShieldCheck } from 'lucide-react';
import { MIN_PASSWORD_LENGTH, validateNewPassword } from '../utils/appLock';

/** Sblocco biometrico offerto dal dispositivo (Touch ID sul Mac, Face ID o Touch ID su iPhone). */
export type BiometricOption = {
  /** "Touch ID", "Face ID", "Optic ID". */
  label: string;
  available: boolean;
  enrolled: boolean;
  reason?: string;
};

function BiometricIcon({ label }: { label: string }) {
  return label === 'Touch ID' ? <Fingerprint size={16} aria-hidden="true" /> : <ScanFace size={16} aria-hidden="true" />;
}

/**
 * Schermata di blocco dell'app. Mentre è visibile l'app non mostra nient'altro:
 * i dati sono caricati ma non vengono disegnati.
 *
 * `loading`: il file dati non è ancora stato letto (si mostra la schermata per
 * non far comparire i dati della copia locale prima di sapere se c'è il blocco).
 */
export function AppLockScreen({
  loading,
  error,
  busy,
  biometricLabel,
  dataFileLocation,
  onUnlock,
  onBiometric,
}: {
  loading: boolean;
  error: string | null;
  busy: boolean;
  biometricLabel?: string | null;
  dataFileLocation?: string | null;
  onUnlock: (password: string) => void;
  onBiometric?: () => void;
}) {
  const [password, setPassword] = useState('');
  const [showHelp, setShowHelp] = useState(false);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (password && !busy && !loading) onUnlock(password);
  };

  return (
    <div className="confirm-modal-overlay encryption-overlay app-lock-screen">
      <form
        className="confirm-modal-card encryption-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-lock-title"
        onSubmit={handleSubmit}
      >
        <div className="confirm-modal-header">
          <div className="confirm-modal-icon-badge" aria-hidden="true">
            <Lock size={20} />
          </div>
          <div>
            <span className="encryption-eyebrow">App bloccata</span>
            <h3 id="app-lock-title" className="encryption-title">Inserisci la password</h3>
          </div>
        </div>

        {loading ? (
          <p className="encryption-text" role="status">Caricamento dei dati…</p>
        ) : (
          <>
            <label className="form-field">
              <span>Password</span>
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoFocus
                disabled={busy}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'app-lock-error' : undefined}
              />
            </label>
            {error && (
              <p id="app-lock-error" className="encryption-error" role="alert">
                {error}
              </p>
            )}

            {showHelp ? (
              <p className="encryption-note">
                I dati non sono cifrati: sono tutti nel file {dataFileLocation ? <strong>{dataFileLocation}</strong> : 'user-data.json'}, che
                puoi aprire con qualsiasi editor di testo. Per togliere il blocco chiudi l'app, elimina dal file il campo{' '}
                <code>"appLock"</code> e riaprila.
              </p>
            ) : (
              <button type="button" className="link-button app-lock-help" onClick={() => setShowHelp(true)}>
                Password dimenticata?
              </button>
            )}

            <div className="confirm-modal-actions">
              {biometricLabel && onBiometric && (
                <button type="button" className="pill" onClick={onBiometric} disabled={busy}>
                  <BiometricIcon label={biometricLabel} /> Usa {biometricLabel}
                </button>
              )}
              <button type="submit" className="primary-button" disabled={busy || !password}>
                {busy ? 'Verifica…' : 'Sblocca'}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}

/**
 * Richiesta della password per un file cifrato da una versione precedente
 * dell'app. Una volta aperto, il file viene salvato di nuovo in chiaro.
 *
 * `cancellable`: il file arriva da un'azione dell'utente (ripristino di un
 * backup, import) e si può rinunciare ad aprirlo. Altrimenti è il file
 * principale: senza sbloccarlo l'app non mostra i dati e non salva nulla.
 */
export function LegacyDecryptDialog({
  source,
  cancellable,
  error,
  busy,
  biometricLabel,
  onUnlock,
  onBiometric,
  onCancel,
}: {
  source: string;
  cancellable: boolean;
  error: string | null;
  busy: boolean;
  biometricLabel?: string | null;
  onUnlock: (password: string) => void;
  onBiometric?: () => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (password && !busy) onUnlock(password);
  };

  return (
    <div className="confirm-modal-overlay encryption-overlay">
      <form
        className="confirm-modal-card encryption-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="unlock-title"
        onSubmit={handleSubmit}
      >
        <div className="confirm-modal-header">
          <div className="confirm-modal-icon-badge" aria-hidden="true">
            <Lock size={20} />
          </div>
          <div>
            <span className="encryption-eyebrow">File cifrato</span>
            <h3 id="unlock-title" className="encryption-title">Inserisci la password</h3>
          </div>
        </div>

        <p className="encryption-text">
          {source} è stato cifrato da una versione precedente dell'app. Inserisci la password per aprirlo: da ora
          {cancellable
            ? ' i dati vengono salvati in chiaro.'
            : ' il file viene salvato in chiaro e la stessa password resta come blocco dell\'app. Finché non lo apri l\'app non salva nulla, per non sovrascriverlo.'}
        </p>

        <label className="form-field">
          <span>Password</span>
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoFocus
            disabled={busy}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? 'unlock-error' : undefined}
          />
        </label>
        {error && (
          <p id="unlock-error" className="encryption-error" role="alert">
            {error}
          </p>
        )}

        {!cancellable && (
          <p className="encryption-note">
            Senza la password questo file non si può aprire. Puoi continuare senza sbloccarlo e ripristinare un backup
            da Impostazioni → Backup automatici.
          </p>
        )}

        <div className="confirm-modal-actions">
          <button type="button" className="ghost-button" onClick={onCancel} disabled={busy}>
            {cancellable ? 'Annulla' : 'Continua senza sbloccare'}
          </button>
          {biometricLabel && onBiometric && (
            <button type="button" className="pill" onClick={onBiometric} disabled={busy}>
              <BiometricIcon label={biometricLabel} /> Usa {biometricLabel}
            </button>
          )}
          <button type="submit" className="primary-button" disabled={busy || !password}>
            {busy ? 'Verifica…' : 'Apri'}
          </button>
        </div>
      </form>
    </div>
  );
}

type PanelMode = 'idle' | 'enable' | 'change' | 'disable' | 'biometric';

/** Pannello delle Impostazioni: attiva, cambia o disattiva la password dell'app. */
export function AppLockSettingsPanel({
  supported,
  enabled,
  busy,
  onEnable,
  onChangePassword,
  onDisable,
  onLockNow,
  biometric,
  onEnableBiometric,
  onDisableBiometric,
}: {
  supported: boolean;
  enabled: boolean;
  busy: boolean;
  onEnable: (password: string) => Promise<string | null>;
  onChangePassword: (current: string, next: string) => Promise<string | null>;
  onDisable: (current: string) => Promise<string | null>;
  onLockNow: () => void;
  /** null se la piattaforma non offre lo sblocco biometrico (per esempio nel browser). */
  biometric: BiometricOption | null;
  onEnableBiometric: (current: string) => Promise<string | null>;
  onDisableBiometric: () => Promise<string | null>;
}) {
  const [mode, setMode] = useState<PanelMode>('idle');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);

  const reset = (nextMode: PanelMode = 'idle') => {
    setMode(nextMode);
    setCurrent('');
    setNext('');
    setConfirmation('');
    setError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    let problem: string | null = null;
    if (mode === 'enable' || mode === 'change') problem = validateNewPassword(next, confirmation);
    if (!problem && (mode === 'change' || mode === 'disable' || mode === 'biometric') && !current) {
      problem = 'Inserisci la password attuale.';
    }
    if (problem) {
      setError(problem);
      return;
    }
    const result =
      mode === 'enable'
        ? await onEnable(next)
        : mode === 'change'
          ? await onChangePassword(current, next)
          : mode === 'biometric'
            ? await onEnableBiometric(current)
            : await onDisable(current);
    if (result) setError(result);
    else reset();
  };

  return (
    <article className="panel large-panel">
      <div className="panel-header">
        <div>
          <p className="panel-title">Blocco con password</p>
          <h4>Chiedi una password all'apertura dell'app</h4>
        </div>
        <span className={`encryption-status ${enabled ? 'encryption-status--on' : ''}`}>
          {enabled ? <ShieldCheck size={14} aria-hidden="true" /> : <LockOpen size={14} aria-hidden="true" />}
          {enabled ? 'Attivo' : 'Disattivato'}
        </span>
      </div>

      {!supported ? (
        <p className="import-hint">
          Questo ambiente non offre le funzioni crittografiche del browser (serve una pagina aperta in modo sicuro): il
          blocco con password non è disponibile qui.
        </p>
      ) : (
        <div className="encryption-body">
          <p className="import-hint">
            {enabled
              ? 'All\'avvio, e sugli altri dispositivi che usano lo stesso file dati, l\'app chiede la password prima di mostrare i dati.'
              : 'Con una password l\'app non mostra i dati finché non la inserisci, anche sugli altri dispositivi che usano lo stesso file dati.'}
          </p>
          <p className="encryption-note">
            Il file user-data.json e i backup restano in chiaro: chi apre il file con un editor di testo vede i dati. In
            cambio, se dimentichi la password non perdi nulla: basta togliere il campo "appLock" dal file. Per proteggere
            il file stesso affidati a FileVault sul Mac e al codice di sblocco dell'iPhone.
          </p>
          {enabled && biometric?.enrolled && (
            <p className="import-hint">
              <BiometricIcon label={biometric.label} /> Sblocco con {biometric.label} attivo su questo dispositivo.
            </p>
          )}
          {enabled && biometric && !biometric.available && biometric.reason && (
            <p className="import-hint">{biometric.label}: {biometric.reason}</p>
          )}

          {mode === 'idle' ? (
            <div className="encryption-actions">
              {enabled ? (
                <>
                  <button type="button" className="primary-button" onClick={onLockNow}>
                    <KeyRound size={16} aria-hidden="true" /> Blocca ora
                  </button>
                  {biometric?.available && !biometric.enrolled && (
                    <button type="button" className="pill" onClick={() => reset('biometric')}>
                      <BiometricIcon label={biometric.label} /> Sblocca con {biometric.label}
                    </button>
                  )}
                  {biometric?.enrolled && (
                    <button
                      type="button"
                      className="pill"
                      disabled={busy}
                      onClick={async () => {
                        const result = await onDisableBiometric();
                        setError(result);
                      }}
                    >
                      <BiometricIcon label={biometric.label} /> Disattiva {biometric.label}
                    </button>
                  )}
                  <button type="button" className="pill" onClick={() => reset('change')}>
                    Cambia password
                  </button>
                  <button type="button" className="pill" onClick={() => reset('disable')}>
                    Togli la password
                  </button>
                </>
              ) : (
                <button type="button" className="primary-button" onClick={() => reset('enable')}>
                  <Lock size={16} aria-hidden="true" /> Imposta una password
                </button>
              )}
              {error && (
                <p className="encryption-error encryption-error--row" role="alert">
                  {error}
                </p>
              )}
            </div>
          ) : (
            <form className="encryption-form" onSubmit={handleSubmit}>
              {(mode === 'change' || mode === 'disable' || mode === 'biometric') && (
                <label className="form-field">
                  <span>Password attuale</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={current}
                    onChange={(event) => setCurrent(event.target.value)}
                    autoFocus
                  />
                </label>
              )}
              {(mode === 'enable' || mode === 'change') && (
                <>
                  <label className="form-field">
                    <span>{mode === 'change' ? 'Nuova password' : 'Password'}</span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={next}
                      onChange={(event) => setNext(event.target.value)}
                      minLength={MIN_PASSWORD_LENGTH}
                      autoFocus={mode === 'enable'}
                    />
                  </label>
                  <label className="form-field">
                    <span>Ripeti la password</span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                    />
                  </label>
                </>
              )}
              {mode === 'biometric' && biometric && (
                <p className="encryption-note">
                  La password verrà conservata nel Portachiavi di questo dispositivo e restituita solo dopo{' '}
                  {biometric.label}. Resta sempre possibile sbloccare digitandola.
                </p>
              )}
              {error && (
                <p className="encryption-error" role="alert">
                  {error}
                </p>
              )}
              <div className="encryption-actions">
                <button type="button" className="ghost-button" onClick={() => reset()} disabled={busy}>
                  Annulla
                </button>
                <button type="submit" className="primary-button" disabled={busy}>
                  {busy
                    ? 'Attendi…'
                    : mode === 'enable'
                      ? 'Attiva il blocco'
                      : mode === 'change'
                        ? 'Cambia password'
                        : mode === 'biometric'
                          ? `Attiva ${biometric?.label ?? 'sblocco biometrico'}`
                          : 'Togli la password'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </article>
  );
}
