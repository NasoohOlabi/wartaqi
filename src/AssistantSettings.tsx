import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { assistantSettingsLabels } from './assistantSettingsLabels'
import { AssistantTokenUsage } from './AssistantTokenUsage'
import {
  AssistantRequestError,
  requestAssistantSettings,
  type AssistantModelOption,
  type AssistantSelection,
  type AssistantSettings as Settings,
} from './siteAssistantApi'
import type { Language } from './useLanguage'
import './assistantSettings.css'

const copy = {
  en: {
    ...assistantSettingsLabels.en,
    model: 'Model',
    reasoning: 'Reasoning level',
    mode: 'Mode',
    applies: 'Saved changes apply on the next turn in the Wartaq site and Telegram assistants.',
    environment: 'Using each assistant’s server default',
    siteDefault: 'The fields show the site’s default.',
    override: 'Using a saved override',
    disabled: 'Model settings are unavailable for the current server configuration.',
    pro: 'Pro can take longer and use more tokens.',
    save: 'Save settings',
    saving: 'Saving settings…',
    reset: 'Reset to environment default',
    resetDone: 'Restored the server environment default.',
    saved: 'Assistant settings saved.',
    offline: 'Connect to Wartaq to load or save assistant settings.',
    loading: 'Loading assistant settings…',
    readError: 'Could not load assistant settings.',
    saveError: 'Could not confirm the save. Try again.',
    stale: 'Assistant settings changed since you opened them. Reload to review the saved settings.',
    retry: 'Try again',
    reload: 'Reload settings',
    values: {
      standard: 'Standard',
      pro: 'Pro',
      none: 'None',
      minimal: 'Minimal',
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      xhigh: 'Extra high',
      max: 'Maximum',
    },
  },
  ar: {
    ...assistantSettingsLabels.ar,
    model: 'النموذج',
    reasoning: 'مستوى الاستدلال',
    mode: 'الوضع',
    applies: 'تسري التغييرات المحفوظة بدءًا من الرد التالي في مساعدَي موقع وارتق وتيليغرام.',
    environment: 'يستخدم كل مساعد إعدادات خادمه الافتراضية',
    siteDefault: 'تعرض الحقول الإعداد الافتراضي لمساعد الموقع.',
    override: 'يُستخدم الإعداد المخصّص المحفوظ',
    disabled: 'إعدادات النموذج غير متاحة مع تهيئة الخادم الحالية.',
    pro: 'قد يستغرق الوضع الاحترافي وقتًا أطول ويستهلك رموزًا أكثر.',
    save: 'حفظ الإعدادات',
    saving: 'جارٍ حفظ الإعدادات…',
    reset: 'استعادة الإعداد الافتراضي للخادم',
    resetDone: 'تمت استعادة الإعداد الافتراضي للخادم.',
    saved: 'تم حفظ إعدادات المساعد.',
    offline: 'اتصل بوارتق لتحميل إعدادات المساعد أو حفظها.',
    loading: 'جارٍ تحميل إعدادات المساعد…',
    readError: 'تعذّر تحميل إعدادات المساعد.',
    saveError: 'تعذّر تأكيد الحفظ. حاول مجددًا.',
    stale: 'تغيّرت إعدادات المساعد منذ فتحها. أعد التحميل لمراجعة الإعدادات المحفوظة.',
    retry: 'حاول مجددًا',
    reload: 'إعادة تحميل الإعدادات',
    values: {
      standard: 'قياسي',
      pro: 'احترافي',
      none: 'بلا استدلال',
      minimal: 'أدنى مستوى',
      low: 'منخفض',
      medium: 'متوسط',
      high: 'مرتفع',
      xhigh: 'مرتفع جدًا',
      max: 'أقصى مستوى',
    },
  },
}

function subscribeOnline(onChange: () => void) {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}

function modelLabel(model: string) {
  return model.replace(
    /^gpt-([\d.]+)-([a-z])([a-z]+)$/u,
    (_, version, first, rest) => `GPT-${version} ${first.toUpperCase()}${rest}`,
  )
}

function compatibleEfforts(option: AssistantModelOption, mode: string) {
  return option.efforts.filter((effort) => mode !== 'pro' || effort !== 'none')
}

function sameSelection(a: AssistantSelection, b: AssistantSelection | null) {
  return a.model === b?.model && a.mode === b.mode && a.effort === b.effort
}

export function AssistantSettings({
  userId,
  language,
  offline = false,
}: {
  userId: string
  language: Language
  offline?: boolean
}) {
  const { title, description } = assistantSettingsLabels[language]
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const descriptionId = useId()

  return (
    <div className="assistant-settings">
      <button
        className="assistant-settings-toggle"
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={title}
        aria-describedby={descriptionId}
        onClick={() => setOpen(!open)}
      >
        <span className="assistant-settings-icon">
          <SlidersHorizontal size={20} aria-hidden="true" />
        </span>
        <span className="assistant-settings-copy">
          <strong>{title}</strong>
          <span id={descriptionId}>{description}</span>
        </span>
        <ChevronDown className="assistant-settings-chevron" size={18} aria-hidden="true" />
      </button>
      <div id={panelId} hidden={!open}>
        {open && <SettingsContent key={userId} {...{ userId, language, offline }} />}
      </div>
    </div>
  )
}

function SettingsContent({
  userId,
  language,
  offline,
}: {
  userId: string
  language: Language
  offline: boolean
}) {
  const labels = copy[language]
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine)
  const connected = online && !offline
  const [settings, setSettings] = useState<Settings | 'error' | null>(null)
  const [draft, setDraft] = useState<AssistantSelection | null>(null)
  const [saveState, setSaveState] = useState<'saving' | 'stale' | 'failed' | 'saved' | 'reset'>()
  const write = useRef<AbortController | null>(null)
  const proNote = useId()

  useEffect(() => {
    if (!connected || settings !== null) return
    const request = new AbortController()
    void requestAssistantSettings(userId, { action: 'read' }, request.signal).then(
      (data) => {
        if (request.signal.aborted) return
        setSettings(data)
        setDraft(data.selection ?? data.defaultSelection)
      },
      () => {
        if (!request.signal.aborted) setSettings('error')
      },
    )
    return () => request.abort()
  }, [connected, settings, userId])

  useEffect(() => () => write.current?.abort(), [])

  function reload() {
    setSaveState(undefined)
    setSettings(null)
  }

  if (settings === null || settings === 'error')
    return (
      <div className="assistant-settings-content">
        {connected && settings === 'error' ? (
          <div className="assistant-settings-actions">
            <p role="alert">{labels.readError}</p>
            <button type="button" className="secondary" onClick={reload}>
              {labels.retry}
            </button>
          </div>
        ) : (
          <p role="status">{connected ? labels.loading : labels.offline}</p>
        )}
      </div>
    )

  const { defaultSelection, selection, options, revision } = settings
  const stale = saveState === 'stale'
  const saving = saveState === 'saving'
  const locked = !connected || saving || stale
  const enabled = defaultSelection !== null
  const option = draft && options.find(({ model }) => model === draft.model)
  const modes = option ? option.modes.filter((mode) => compatibleEfforts(option, mode).length) : []
  const efforts = option && draft ? compatibleEfforts(option, draft.mode) : []
  const valid = draft && modes.includes(draft.mode) && efforts.includes(draft.effort)
  const dirty = draft && !sameSelection(draft, selection ?? defaultSelection)

  async function save(next: AssistantSelection | null) {
    if (!enabled || locked || !navigator.onLine || write.current) return
    const request = new AbortController()
    write.current = request
    setSaveState('saving')
    try {
      const data = await requestAssistantSettings(
        userId,
        { action: 'save', revision, selection: next },
        request.signal,
      )
      if (request.signal.aborted) return
      setSettings(data)
      setDraft(data.selection ?? data.defaultSelection)
      setSaveState(next ? 'saved' : 'reset')
    } catch (error) {
      if (!request.signal.aborted)
        setSaveState(
          error instanceof AssistantRequestError && error.status === 409 ? 'stale' : 'failed',
        )
    } finally {
      if (write.current === request) write.current = null
    }
  }

  function selectModelOrMode(model: string, preferredMode: string) {
    const next = options.find((item) => item.model === model)
    if (!next || !draft) return
    const modes = next.modes.filter((mode) => compatibleEfforts(next, mode).length)
    const mode =
      modes.find((mode) => mode === preferredMode) ??
      modes.find((mode) => mode === 'standard') ??
      modes[0]
    if (!mode) return
    const efforts = compatibleEfforts(next, mode)
    const effort = efforts.find((effort) => effort === draft.effort) ?? efforts[0]
    setDraft({ model, mode, effort })
    setSaveState(undefined)
  }

  const valueLabels: Readonly<Record<string, string>> = labels.values
  function valueLabel(value: string) {
    return Object.hasOwn(valueLabels, value) ? valueLabels[value] : value
  }

  return (
    <div className="assistant-settings-content">
      {!connected && <p role="status">{labels.offline}</p>}
      {!enabled ? (
        <p role="status">{labels.disabled}</p>
      ) : (
        draft && (
          <form
            className="assistant-settings-form"
            aria-label={labels.title}
            onSubmit={(event) => {
              event.preventDefault()
              if (valid && dirty) void save(draft)
            }}
          >
            <div className="assistant-settings-intro">
              <strong>{selection ? labels.override : labels.environment}</strong>
              <p>{selection ? labels.applies : `${labels.siteDefault} ${labels.applies}`}</p>
            </div>
            <fieldset className="assistant-settings-fields" disabled={locked}>
              <label>
                <span>{labels.model}</span>
                <select
                  dir="ltr"
                  value={draft.model}
                  onChange={(event) => selectModelOrMode(event.target.value, draft.mode)}
                >
                  {!option && (
                    <option value={draft.model} disabled>
                      {modelLabel(draft.model)}
                    </option>
                  )}
                  {options.map((item) => (
                    <option
                      key={item.model}
                      value={item.model}
                      disabled={!item.modes.some((mode) => compatibleEfforts(item, mode).length)}
                    >
                      {modelLabel(item.model)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{labels.reasoning}</span>
                <select
                  value={draft.effort}
                  onChange={(event) => {
                    setDraft({ ...draft, effort: event.target.value })
                    setSaveState(undefined)
                  }}
                >
                  {!efforts.includes(draft.effort) && (
                    <option value={draft.effort} disabled>
                      {valueLabel(draft.effort)}
                    </option>
                  )}
                  {efforts.map((effort) => (
                    <option key={effort} value={effort}>
                      {valueLabel(effort)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{labels.mode}</span>
                <select
                  value={draft.mode}
                  aria-describedby={draft.mode === 'pro' ? proNote : undefined}
                  onChange={(event) => selectModelOrMode(draft.model, event.target.value)}
                >
                  {!modes.includes(draft.mode) && (
                    <option value={draft.mode} disabled>
                      {valueLabel(draft.mode)}
                    </option>
                  )}
                  {modes.map((mode) => (
                    <option key={mode} value={mode}>
                      {valueLabel(mode)}
                    </option>
                  ))}
                </select>
              </label>
            </fieldset>
            {draft.mode === 'pro' && (
              <p className="assistant-settings-warning" id={proNote}>
                {labels.pro}
              </p>
            )}
            <div className="assistant-settings-actions">
              <button className="primary" type="submit" disabled={locked || !valid || !dirty}>
                {saving ? labels.saving : labels.save}
              </button>
              {selection && (
                <button
                  className="secondary"
                  type="button"
                  disabled={locked}
                  onClick={() => void save(null)}
                >
                  {labels.reset}
                </button>
              )}
            </div>
            {stale && (
              <div className="assistant-settings-actions">
                <p role="alert">{labels.stale}</p>
                <button className="secondary" type="button" disabled={!connected} onClick={reload}>
                  {labels.reload}
                </button>
              </div>
            )}
            {saveState === 'failed' && <p role="alert">{labels.saveError}</p>}
            {saveState === 'saved' && <p role="status">{labels.saved}</p>}
            {saveState === 'reset' && <p role="status">{labels.resetDone}</p>}
          </form>
        )
      )}
      <AssistantTokenUsage today={settings.today} usage={settings.usage} language={language} />
    </div>
  )
}
