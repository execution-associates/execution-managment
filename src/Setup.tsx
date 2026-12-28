import { useI18n } from './i18n'
import { LanguagePicker } from './LanguagePicker'
import { Recovery } from './Recovery'
import SourceGuide from './SourceGuide'
import { hostedDemo } from './AIConnections'
import { interview, staging } from './cutover'
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Bot, Check, ListChecks, RefreshCw, SquareDashed, Upload } from 'lucide-react'
import { newId, type PageProps, type Snapshot } from './model'
import { api, CopyButton, Field } from './ui'
import { makeStages } from './CRM'

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="entrance">
      <div className="poster">
        <img className="lockup" src="/lockup.png" alt="Execution Associates" />
        <h1>
          Execution
          <br />
          <em>Managment</em>
        </h1>
      </div>
      <div className="entry-side">
        <div className="entry-form">
          <LanguagePicker />
          {children}
        </div>
      </div>
    </div>
  )
}
export function PasswordSettings({ email }: { email: string }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  if (!open)
    return (
      <>
        {done && (
          <p role="status">
            {t([
              'Password updated. Other devices have been signed out.',
              'Se actualizó la contraseña. Se cerraron las sesiones en otros dispositivos.',
              'Mot de passe mis à jour. Les autres appareils ont été déconnectés.',
            ])}
          </p>
        )}
        <button
          className="btn"
          onClick={() => {
            setDone(false)
            setError('')
            setOpen(true)
          }}
        >
          {t(['Change password', 'Cambiar contraseña', 'Modifier le mot de passe'])}
        </button>
      </>
    )
  return (
    <form
      className="stack"
      onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        const values = new FormData(event.currentTarget)
        if (values.get('newPassword') !== values.get('confirm'))
          return setError(
            t([
              'The new passwords do not match.',
              'Las contraseñas nuevas no coinciden.',
              'Les nouveaux mots de passe ne correspondent pas.',
            ]),
          )
        setBusy(true)
        setError('')
        try {
          await api('password', {
            currentPassword: values.get('currentPassword'),
            newPassword: values.get('newPassword'),
          })
          setDone(true)
          setOpen(false)
        } catch (e) {
          setError((e as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      <input type="text" hidden readOnly value={email} autoComplete="username" />
      <Field label={t(['Current password', 'Contraseña actual', 'Mot de passe actuel'])}>
        <input type="password" name="currentPassword" required autoComplete="current-password" />
      </Field>
      <Field label={t(['New password', 'Nueva contraseña', 'Nouveau mot de passe'])}>
        <input
          type="password"
          name="newPassword"
          minLength={16}
          maxLength={512}
          required
          autoComplete="new-password"
        />
      </Field>
      <small>
        {t([
          'Use at least 16 characters. Saving signs you out on other devices.',
          'Usa al menos 16 caracteres. Al guardar, se cierran las sesiones en otros dispositivos.',
          'Utilisez au moins 16 caractères. L’enregistrement déconnecte les autres appareils.',
        ])}
      </small>
      <Field label={t(['Confirm password', 'Confirmar contraseña', 'Confirmer le mot de passe'])}>
        <input type="password" name="confirm" required autoComplete="new-password" />
      </Field>
      {error && <div role="alert">{error}</div>}
      <div className="actions">
        <button className="btn primary" disabled={busy}>
          {t(['Save password', 'Guardar contraseña', 'Enregistrer le mot de passe'])}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => setOpen(false)}>
          {t(['Cancel', 'Cancelar', 'Annuler'])}
        </button>
      </div>
    </form>
  )
}

export function Login({ onLogin, tryDemo }: { onLogin: (s: Snapshot) => void; tryDemo: () => void }) {
  const { t } = useI18n()
  const [token, setToken] = useState(() =>
    location.hash.startsWith('#invite=') ? location.hash.slice(8) : '',
  )
  const [mode, setMode] = useState(
    location.hash.startsWith('#access=')
      ? 'recovery'
      : token
        ? 'invite'
        : location.hash === '#first'
          ? 'first'
          : 'email',
  )
  const first = mode === 'first'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [passphrase, setPass] = useState('')
  const [cloudflare, setCloudflare] = useState(false)
  useEffect(() => {
    // Older servers and the demo have no such endpoint. The button stays hidden there.
    void api<{ cloudflare?: boolean }>('login-options')
      .then((options) => setCloudflare(options.cloudflare === true))
      .catch(() => {})
  }, [])
  if (mode === 'recovery')
    return (
      <Frame>
        <Recovery
          link={location.hash}
          onLogin={onLogin}
          back={() => {
            history.replaceState(null, '', location.pathname)
            setMode('email')
          }}
        />
      </Frame>
    )
  return (
    <Frame>
      <span className="kicker">
        {t(['Workspace access', 'Acceso al espacio de trabajo', 'Accès à l’espace de travail'])}
      </span>
      <h2>
        {first
          ? t([
              'Sign in to your workspace',
              'Inicia sesión en tu espacio de trabajo',
              'Connectez-vous à votre espace de travail',
            ])
          : mode === 'invite'
            ? t(['Join your team', 'Únete a tu equipo', 'Rejoignez votre équipe'])
            : mode === 'token'
              ? t(['Administrator access', 'Acceso de administrador', 'Accès administrateur'])
              : t(['Welcome back', 'Te damos la bienvenida', 'Content de vous revoir'])}
      </h2>
      <p>
        {first
          ? t([
              'Use the email and password from the file your desktop agent saved. You can change your password anytime from your profile.',
              'Usa el correo y la contraseña del archivo que guardó tu agente de escritorio. Puedes cambiar tu contraseña desde tu perfil en cualquier momento.',
              'Utilisez l’adresse e-mail et le mot de passe du fichier enregistré par votre agent de bureau. Vous pouvez modifier votre mot de passe à tout moment depuis votre profil.',
            ])
          : mode === 'invite'
            ? t([
                'Choose a passphrase of at least 16 characters.',
                'Elige una frase de contraseña de al menos 16 caracteres.',
                'Choisissez une phrase secrète d’au moins 16 caractères.',
              ])
            : mode === 'token'
              ? t([
                  'For recovery, use the administrator token from your vault. New installation? Choose First sign-in below.',
                  'Para recuperar el acceso, usa el token de administrador de tu caja fuerte. Si es una instalación nueva, elige Primer inicio de sesión abajo.',
                  'Pour récupérer l’accès, utilisez le jeton administrateur de votre coffre-fort. Pour une nouvelle installation, choisissez Première connexion ci-dessous.',
                ])
              : t([
                  'Sign in with your work email and password.',
                  'Inicia sesión con tu correo de trabajo y contraseña.',
                  'Connectez-vous avec votre adresse e-mail professionnelle et votre mot de passe.',
                ])}
      </p>
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setError('')
          try {
            const result = await api<Snapshot>(
              'login',
              first || mode === 'email'
                ? { email, passphrase }
                : mode === 'token'
                  ? { token }
                  : { token, passphrase },
            )
            history.replaceState(null, '', location.pathname)
            onLogin(result)
          } catch (e) {
            setError((e as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        {(mode === 'email' || first) && (
          <Field label={t(['Email address', 'Dirección de correo electrónico', 'Adresse e-mail'])}>
            <input
              required
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
        )}
        {mode !== 'email' && !first && (
          <Field
            label={
              mode === 'token'
                ? t(['Admin token', 'Token de administrador', 'Jeton administrateur'])
                : t(['Invitation code', 'Código de invitación', 'Code d’invitation'])
            }
          >
            <input
              required
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value.trim())}
            />
          </Field>
        )}
        {mode !== 'token' && (
          <Field
            label={
              mode === 'invite'
                ? t(['Passphrase', 'Frase de contraseña', 'Phrase secrète'])
                : t(['Password', 'Contraseña', 'Mot de passe'])
            }
          >
            <input
              required
              type="password"
              minLength={mode === 'invite' ? 16 : undefined}
              autoComplete={mode === 'invite' ? 'new-password' : 'current-password'}
              value={passphrase}
              onChange={(e) => setPass(e.target.value)}
            />
          </Field>
        )}
        {error && <div role="alert">{error}</div>}
        <button className="btn primary big" disabled={busy}>
          {busy
            ? t(['Signing in…', 'Iniciando sesión…', 'Connexion…'])
            : mode === 'invite'
              ? t(['Accept invitation', 'Aceptar invitación', 'Accepter l’invitation'])
              : t(['Sign in', 'Iniciar sesión', 'Se connecter'])}
          <ArrowRight />
        </button>
      </form>
      {mode === 'email' && cloudflare && (
        <button
          className="btn"
          onClick={() => {
            const app = location.hash.startsWith('#mcp-authorize?')
            location.assign('/sso' + (app ? '?return=' + encodeURIComponent(location.hash) : ''))
          }}
        >
          {t(['Sign in with Cloudflare', 'Iniciar sesión con Cloudflare', 'Se connecter avec Cloudflare'])}
        </button>
      )}
      {mode === 'email' && (
        <button className="btn" onClick={() => setMode('recovery')}>
          {t([
            'Email sign-in · Forgot password · Starter password',
            'Acceso por correo · Olvidé mi contraseña · Contraseña inicial',
            'Connexion par e-mail · Mot de passe oublié · Mot de passe initial',
          ])}
        </button>
      )}
      <div className="entry-links">
        {[
          ['email', t(['Member sign in', 'Acceso de miembros', 'Connexion des membres'])],
          ['first', t(['First sign-in', 'Primer inicio de sesión', 'Première connexion'])],
          ['invite', t(['Use an invitation', 'Usar una invitación', 'Utiliser une invitation'])],
          ['token', t(['Admin sign in', 'Acceso de administrador', 'Connexion administrateur'])],
        ]
          .filter(([key]) => key !== mode)
          .map(([key, title]) => (
            <button
              key={key}
              onClick={() => {
                if (location.hash === '#first' || location.hash.startsWith('#invite=') || key === 'first')
                  history.replaceState(null, '', location.pathname + (key === 'first' ? '#first' : ''))
                setMode(key)
                setError('')
                setToken('')
                setPass('')
              }}
            >
              {title}
            </button>
          ))}
      </div>
      <button className="demo-link" onClick={tryDemo}>
        {t([
          'Explore with sample data',
          'Explorar con datos de ejemplo',
          'Explorer avec des données d’exemple',
        ])}{' '}
        <ArrowRight size={15} />
      </button>
    </Frame>
  )
}

export function AgentInstructions() {
  const { t } = useI18n()
  const endpoint = location.origin + '/mcp'
  const prompt =
    'Use the Execution Managment MCP server at ' +
    endpoint +
    '. This admin setup requires a dedicated shared service credential. Keep the supplied endpoint, confirm a conflicting domain once and never reuse credentials across workspaces. Request the credential through a secure field, detect the client yourself, and check tools/list first. Never give me shell tasks. If blocked, direct me to guided setup. Read workspace_context and workspace_schema. ' +
    interview +
    ' If we are migrating, call integration_setup with provider import. Ask whether we will keep using the old CRM. ' +
    staging +
    ' Use what you know about our company to propose a pipeline. Ask me only about consequential gaps, then use propose_onboarding to submit the company, pipeline, stages and any remaining questions for my review. Use integration_setup if I ask about a provider. Leave credential entry and consent to me.'
  return (
    <div className="stack">
      <p>
        {t([
          'Connect your assistant to this remote MCP endpoint using the deployment’s MCP token as a bearer credential.',
          'Conecta tu asistente a este endpoint MCP remoto con el token MCP del despliegue como credencial de acceso.',
          'Connectez votre assistant à ce point de terminaison MCP distant à l’aide du jeton MCP du déploiement comme jeton d’accès.',
        ])}
      </p>
      <div className="copy-line">
        <code>{endpoint}</code>
        <CopyButton value={endpoint} />
      </div>
      <div className="agent-prompt">{prompt}</div>
      <div>
        <CopyButton
          label={t(['Copy instructions', 'Copiar instrucciones', 'Copier les instructions'])}
          value={prompt}
        />
      </div>
    </div>
  )
}

export function Setup({
  data,
  me,
  save,
  refresh,
  demo,
  notify,
  onDone,
  openImport,
}: { onDone?: () => void; openImport?: () => void } & PageProps) {
  const { t } = useI18n()
  const [mode, setMode] = useState<'guided' | 'agent' | 'choose' | 'review'>(
    data.proposal ? 'review' : 'choose',
  )
  const [company, setCompany] = useState(data.proposal?.company || data.company)
  const [name, setName] = useState(me.name === 'Administrator' ? '' : me.name)
  const [email, setEmail] = useState(me.email)
  const defaultPipeline = 'New business'
  const defaultStages = 'Inquiry, Qualified, Proposal, Won, Lost'
  const [pipeline, setPipeline] = useState(data.proposal?.pipeline || defaultPipeline)
  const [stages, setStages] = useState(data.proposal?.stages.join(', ') || defaultStages)
  const [busy, setBusy] = useState(false)
  const options = [
    {
      icon: ListChecks,
      title: t(['Guide me through setup', 'Configuración guiada', 'Configuration guidée']),
      note: t([
        'Answer a few questions about your team and sales process.',
        'Responde unas preguntas sobre tu equipo y tu proceso de ventas.',
        'Répondez à quelques questions sur votre équipe et votre processus de vente.',
      ]),
      id: 'guided',
    },
    {
      icon: Bot,
      title: t(['Use my AI agent', 'Usar mi agente de IA', 'Utiliser mon agent IA']),
      note: t([
        'Bring your business context and review a proposal.',
        'Comparte el contexto de tu negocio y revisa una propuesta.',
        'Ajoutez le contexte de votre entreprise et examinez une proposition.',
      ]),
      id: 'agent',
    },
    {
      icon: SquareDashed,
      title: t(['Start blank', 'Empezar de cero', 'Partir de zéro']),
      note: t([
        'Open an empty workspace and configure it in Settings.',
        'Abre un espacio vacío y configúralo en Ajustes.',
        'Ouvrez un espace vide et configurez-le dans les paramètres.',
      ]),
      id: 'blank',
    },
  ] as const
  const review = () => {
    if (!data.proposal) return
    setCompany(data.proposal.company)
    setPipeline(data.proposal.pipeline)
    setStages(data.proposal.stages.join(', '))
    setMode('review')
  }
  async function discardProposal() {
    if (busy || !data.proposal) return
    setBusy(true)
    const ok = await save(
      { proposal: undefined },
      t([
        'Proposal discarded. Your agent can submit another.',
        'Se descartó la propuesta. Tu agente puede enviar otra.',
        'Proposition abandonnée. Votre agent peut en soumettre une autre.',
      ]),
    )
    setBusy(false)
    if (!ok) return
    setCompany(data.company)
    setPipeline(defaultPipeline)
    setStages(defaultStages)
    setMode('agent')
  }
  async function complete(blank = false) {
    const names = stages
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    if (!blank && (!names.length || new Set(names).size !== names.length)) {
      notify(
        t([
          'Enter distinct stage names.',
          'Usa un nombre distinto para cada etapa.',
          'Saisissez un nom différent pour chaque étape.',
        ]),
      )
      return
    }
    const id = newId()
    setBusy(true)
    const ok = await save(
      {
        setupComplete: true,
        company: blank ? data.company || 'My workspace' : company.trim(),
        proposal: undefined,
        ...(blank
          ? {}
          : {
              members: data.members.map((m) =>
                m.id === me.id ? { ...m, name: name.trim() || m.name, email: email.trim() } : m,
              ),
              pipelines: [...data.pipelines, { id, name: pipeline.trim() }],
              stages: [...data.stages, ...makeStages(names, id)],
            }),
      },
      t(['Workspace ready', 'El espacio de trabajo está listo', 'L’espace de travail est prêt']),
    )
    setBusy(false)
    if (ok) onDone?.()
    return ok
  }
  return (
    <Frame>
      <span className="kicker">
        {t([
          'Workspace setup',
          'Configuración del espacio de trabajo',
          'Configuration de l’espace de travail',
        ])}
      </span>
      {mode === 'choose' ? (
        <>
          <h2>{t(['Make it yours.', 'Personaliza tu espacio.', 'Personnalisez votre espace.'])}</h2>
          <p>
            {t([
              'Choose how you’d like to get started. After setup, select Connect AI on Overview to enter an API key or sign in with Codex CLI or Claude Code.',
              'Elige cómo quieres empezar. Después de la configuración, selecciona Conectar IA en Vista general para ingresar una clave de API o iniciar sesión con Codex CLI o Claude Code.',
              'Choisissez comment commencer. Après la configuration, sélectionnez Connecter l’IA dans la vue d’ensemble pour saisir une clé API ou vous connecter avec Codex CLI ou Claude Code.',
            ])}
          </p>
          <div className="stack">
            {openImport && !data.proposal && (
              <button
                className="setup-option"
                disabled={busy}
                onClick={async () => {
                  if (data.setupComplete || (await complete(true))) {
                    onDone?.()
                    openImport()
                  }
                }}
              >
                <Upload />
                <div>
                  <b>{t(['Move from another CRM', 'Migrar desde otro CRM', 'Migrer depuis un autre CRM'])}</b>
                  <small>
                    {data.setupComplete
                      ? t([
                          'Plan your cutover and import records.',
                          'Planifica la migración e importa los registros.',
                          'Planifiez la migration et importez les enregistrements.',
                        ])
                      : t([
                          'Open a blank workspace, choose what to keep and plan your final import.',
                          'Abre un espacio vacío, elige qué conservar y planifica la importación definitiva.',
                          'Ouvrez un espace vide, choisissez les éléments à conserver et planifiez l’importation finale.',
                        ])}
                  </small>
                </div>
                <ArrowRight size={17} />
              </button>
            )}
            {options.map((o) => (
              <button
                key={o.id}
                className="setup-option"
                disabled={busy}
                onClick={() => (o.id === 'blank' ? complete(true) : setMode(o.id))}
              >
                <o.icon />
                <div>
                  <b>{o.title}</b>
                  <small>{o.note}</small>
                </div>
                <ArrowRight size={17} />
              </button>
            ))}
          </div>
          {me.role === 'admin' && !demo && !hostedDemo && <SourceGuide />}
          {data.proposal && (
            <button className="btn" onClick={review}>
              {t([
                'Review agent proposal',
                'Revisar la propuesta del agente',
                'Examiner la proposition de l’agent',
              ])}
            </button>
          )}
        </>
      ) : mode === 'agent' ? (
        <>
          <h2>{t(['Bring your agent.', 'Conecta tu agente.', 'Connectez votre agent.'])}</h2>
          <AgentInstructions />
          <div className="entry-links">
            {data.proposal ? (
              <button onClick={review}>
                {t(['Review proposal', 'Revisar la propuesta', 'Examiner la proposition'])}{' '}
                <ArrowRight size={15} />
              </button>
            ) : (
              <button
                onClick={async () => {
                  await refresh()
                  notify(
                    demo
                      ? t([
                          'Connect an installed workspace to receive agent proposals.',
                          'Conecta un espacio de trabajo instalado para recibir propuestas de tu agente.',
                          'Connectez un espace de travail installé pour recevoir les propositions de votre agent.',
                        ])
                      : t([
                          'Checked for new proposals.',
                          'Se buscaron propuestas nuevas.',
                          'Recherche de nouvelles propositions terminée.',
                        ]),
                  )
                }}
              >
                <RefreshCw size={15} />{' '}
                {t(['Check for proposal', 'Buscar una propuesta', 'Rechercher une proposition'])}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <h2>
            {mode === 'review'
              ? t(['Review your setup', 'Revisa tu configuración', 'Vérifiez votre configuration'])
              : t([
                  'Tell us about your work.',
                  'Cuéntanos sobre tu trabajo.',
                  'Parlez-nous de votre activité.',
                ])}
          </h2>
          {mode === 'review' && data.proposal?.questions.map((q) => <p key={q}>{q}</p>)}
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              void complete()
            }}
          >
            <Field label={t(['Company', 'Empresa', 'Entreprise'])}>
              <input required value={company} onChange={(e) => setCompany(e.target.value)} />
            </Field>
            <Field label={t(['Your name', 'Tu nombre', 'Votre nom'])}>
              <input required value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field
              label={t(['Your work email', 'Tu correo de trabajo', 'Votre adresse e-mail professionnelle'])}
            >
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field
              label={t([
                'What do you call your sales pipeline?',
                '¿Cómo se llama tu embudo de ventas?',
                'Comment s’appelle votre pipeline de vente ?',
              ])}
            >
              <input required value={pipeline} onChange={(e) => setPipeline(e.target.value)} />
            </Field>
            <Field
              label={t([
                'Stages, separated by commas',
                'Etapas separadas por comas',
                'Étapes séparées par des virgules',
              ])}
            >
              <textarea required rows={2} value={stages} onChange={(e) => setStages(e.target.value)} />
            </Field>
            <button className="btn primary big" disabled={busy || !company.trim() || !pipeline.trim()}>
              <Check />{' '}
              {onDone
                ? t([
                    'Add pipeline and save',
                    'Añadir embudo y guardar',
                    'Ajouter le pipeline et enregistrer',
                  ])
                : t(['Create workspace', 'Crear espacio de trabajo', 'Créer l’espace de travail'])}
            </button>
          </form>
        </>
      )}
      <div className="entry-links">
        {mode === 'review' && data.proposal && (
          <button disabled={busy} onClick={() => void discardProposal()}>
            {t(['Discard proposal', 'Descartar la propuesta', 'Abandonner la proposition'])}
          </button>
        )}
        {mode !== 'choose' && (
          <button onClick={() => setMode('choose')}>
            <ArrowLeft size={15} />{' '}
            {t([
              'All setup options',
              'Todas las opciones de configuración',
              'Toutes les options de configuration',
            ])}
          </button>
        )}
        {onDone && (
          <button onClick={onDone}>
            {t(['Back to workspace', 'Volver al espacio de trabajo', 'Retour à l’espace de travail'])}
          </button>
        )}
      </div>
    </Frame>
  )
}
