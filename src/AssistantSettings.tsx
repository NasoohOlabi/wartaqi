import { Box, Check, ChevronDown, Search, SlidersHorizontal } from 'lucide-react'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { matchesText } from '../shared/studentSearch'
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

const labels = {
  title: assistantSettingsLabels.en.title,
  applies: 'Changes apply to the next reply on the site and Telegram.',
  siteDefault: 'Site default shown. Save to use this setup on the site and Telegram.',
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
}

const valueLabels: Readonly<Record<string, string>> = {
  standard: 'Standard',
  pro: 'Pro',
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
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

function compatibleModes(option: AssistantModelOption) {
  return option.modes.filter((mode) => compatibleEfforts(option, mode).length)
}

function valueLabel(value: string) {
  return Object.hasOwn(valueLabels, value) ? valueLabels[value] : value
}

function sameSelection(a: AssistantSelection, b: AssistantSelection | null) {
  return (
    a.model === b?.model && a.mode === b.mode && a.effort === b.effort && a.fastMode === b.fastMode
  )
}

function includeSelected(values: string[], selected: string) {
  return values.includes(selected) ? values : [selected, ...values]
}

function ModelPicker({
  draft,
  options,
  efforts,
  modes,
  disabled,
  proNote,
  onModelOrModeChange,
  onEffortChange,
}: {
  draft: AssistantSelection
  options: AssistantModelOption[]
  efforts: string[]
  modes: string[]
  disabled: boolean
  proNote?: string
  onModelOrModeChange: (model: string, preferredMode: string) => void
  onEffortChange: (effort: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const panelId = useId()
  const expanded = open && !disabled

  function closePicker() {
    setOpen(false)
    setQuery('')
  }

  useEffect(() => {
    if (!expanded) return
    search.current?.focus()
    let pointerOutside = false
    function isOutside(event: Event) {
      return event.target instanceof Node && !root.current?.contains(event.target)
    }
    function trackPointer(event: PointerEvent) {
      pointerOutside = isOutside(event)
    }
    function clearPointer() {
      pointerOutside = false
    }
    function dismissOutside(event: Event) {
      // Wait for the click so the in-flow panel cannot move an outside target before activation.
      if (isOutside(event) && (event.type === 'click' || !pointerOutside)) closePicker()
      if (event.type === 'click') clearPointer()
    }
    document.addEventListener('pointerdown', trackPointer, true)
    document.addEventListener('keydown', clearPointer, true)
    document.addEventListener('pointercancel', clearPointer, true)
    document.addEventListener('click', dismissOutside)
    document.addEventListener('focusin', dismissOutside)
    return () => {
      document.removeEventListener('pointerdown', trackPointer, true)
      document.removeEventListener('keydown', clearPointer, true)
      document.removeEventListener('pointercancel', clearPointer, true)
      document.removeEventListener('click', dismissOutside)
      document.removeEventListener('focusin', dismissOutside)
    }
  }, [expanded])

  if (disabled && open) closePicker()

  const model = modelLabel(draft.model)
  const summary = `${model} · ${valueLabel(draft.effort)} · ${valueLabel(draft.mode)}`
  const models = includeSelected(
    options.map((option) => option.model),
    draft.model,
  ).filter((value) => matchesText(modelLabel(value), query) || matchesText(value, query))

  return (
    <div
      className="assistant-model-picker"
      ref={root}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return
        event.preventDefault()
        event.stopPropagation()
        closePicker()
        trigger.current?.focus()
      }}
    >
      <button
        className="assistant-model-trigger"
        type="button"
        ref={trigger}
        disabled={disabled}
        aria-expanded={expanded}
        aria-controls={panelId}
        aria-describedby={proNote}
        onClick={() => (expanded ? closePicker() : setOpen(true))}
      >
        <span>{summary}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      <section id={panelId} aria-label="Model picker" hidden={!expanded}>
        {expanded && (
          <div className="assistant-model-panel">
            <div className="assistant-model-list">
              <label className="assistant-model-search">
                <Search size={16} aria-hidden="true" />
                <input
                  ref={search}
                  type="search"
                  aria-label="Search models"
                  placeholder="Search models…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.preventDefault()
                  }}
                />
              </label>
              <div role="group" aria-label="Models">
                {models.map((value) => {
                  const option = options.find(({ model }) => model === value)
                  return (
                    <button
                      key={value}
                      className="assistant-model-choice"
                      type="button"
                      disabled={!option || !compatibleModes(option).length}
                      aria-pressed={draft.model === value}
                      onClick={() => onModelOrModeChange(value, draft.mode)}
                    >
                      <Box size={15} aria-hidden="true" />
                      <span>{modelLabel(value)}</span>
                      {draft.model === value && <Check size={16} aria-hidden="true" />}
                    </button>
                  )
                })}
                {models.length === 0 && <p role="status">No models found.</p>}
              </div>
            </div>
            <div className="assistant-model-details">
              <div className="assistant-model-heading">
                <strong>Reasoning</strong>
                <span>{model}</span>
              </div>
              <div className="assistant-model-efforts" role="group" aria-label="Reasoning">
                {includeSelected(efforts, draft.effort).map((effort) => (
                  <button
                    key={effort}
                    className="assistant-model-choice"
                    type="button"
                    disabled={!efforts.includes(effort)}
                    aria-pressed={draft.effort === effort}
                    onClick={() => onEffortChange(effort)}
                  >
                    <span>{valueLabel(effort)}</span>
                    {draft.effort === effort && <Check size={16} aria-hidden="true" />}
                  </button>
                ))}
              </div>
              <div className="assistant-model-modes" role="group" aria-label="Mode">
                {includeSelected(modes, draft.mode).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={!modes.includes(mode)}
                    aria-pressed={draft.mode === mode}
                    aria-describedby={mode === 'pro' ? proNote : undefined}
                    onClick={() => onModelOrModeChange(draft.model, mode)}
                  >
                    {valueLabel(mode)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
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
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine)
  const connected = online && !offline
  const [settings, setSettings] = useState<Settings | 'error' | null>(null)
  const [draft, setDraft] = useState<AssistantSelection | null>(null)
  const [saveState, setSaveState] = useState<'saving' | 'stale' | 'failed' | 'saved' | 'reset'>()
  const write = useRef<AbortController | null>(null)
  const proNote = useId()
  const fastModeLabel = useId()
  const fastModeHint = useId()
  const localized = assistantSettingsLabels[language]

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
      <div className="assistant-settings-content" lang="en" dir="ltr">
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
  const modes = option ? compatibleModes(option) : []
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
    const modes = compatibleModes(next)
    const mode =
      modes.find((mode) => mode === preferredMode) ??
      modes.find((mode) => mode === 'standard') ??
      modes[0]
    if (!mode) return
    const efforts = compatibleEfforts(next, mode)
    const effort = efforts.find((effort) => effort === draft.effort) ?? efforts[0]
    setDraft({ ...draft, model, mode, effort })
    setSaveState(undefined)
  }

  return (
    <div className="assistant-settings-content">
      {!connected && (
        <p role="status" lang="en" dir="ltr">
          {labels.offline}
        </p>
      )}
      {!enabled ? (
        <p role="status" lang="en" dir="ltr">
          {labels.disabled}
        </p>
      ) : (
        draft && (
          <form
            className="assistant-settings-form"
            aria-label={labels.title}
            lang="en"
            dir="ltr"
            onSubmit={(event) => {
              event.preventDefault()
              if (valid && dirty) void save(draft)
            }}
          >
            <div className="assistant-settings-intro">
              <strong>Assistant model</strong>
              <p>{selection ? labels.applies : labels.siteDefault}</p>
            </div>
            <ModelPicker
              draft={draft}
              options={options}
              efforts={efforts}
              modes={modes}
              disabled={locked}
              proNote={draft.mode === 'pro' ? proNote : undefined}
              onModelOrModeChange={selectModelOrMode}
              onEffortChange={(effort) => {
                setDraft({ ...draft, effort })
                setSaveState(undefined)
              }}
            />
            {draft.mode === 'pro' && (
              <p className="assistant-settings-warning" id={proNote}>
                {labels.pro}
              </p>
            )}
            <label
              className="assistant-fast-mode"
              lang={language}
              dir={language === 'ar' ? 'rtl' : 'ltr'}
            >
              <span className="assistant-fast-mode-copy">
                <strong id={fastModeLabel}>{localized.fastMode}</strong>
                <span id={fastModeHint}>{localized.fastModeHint}</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                checked={draft.fastMode}
                disabled={locked}
                aria-labelledby={fastModeLabel}
                aria-describedby={fastModeHint}
                onChange={(event) => {
                  setDraft({ ...draft, fastMode: event.currentTarget.checked })
                  setSaveState(undefined)
                }}
              />
            </label>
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
