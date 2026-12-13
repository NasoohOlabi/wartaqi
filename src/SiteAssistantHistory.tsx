import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  Ellipsis,
  LockKeyhole,
  PanelLeftClose,
  PanelRightClose,
  Pencil,
  Pin,
  PinOff,
  Search,
  SquarePen,
  Trash2,
} from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createTextFilter } from '../shared/studentSearch'
import {
  ASSISTANT_CHAT_TITLE_LIMIT,
  type AssistantChat,
  type AssistantChatAction,
} from './siteAssistantApi'
import {
  assistantHistoryCopy,
  newestChatFirst,
  type AssistantHistoryError,
} from './siteAssistantHistoryModel'
import type { Language } from './useLanguage'

type Labels = (typeof assistantHistoryCopy)[Language]
type DateGroup = 'today' | 'yesterday' | 'week' | 'older'
type Edit = { chat: AssistantChat; action: 'rename' | 'delete' }

function groupByDate(chats: AssistantChat[]) {
  const startOfDay = (daysAgo: number) => {
    const date = new Date()
    date.setHours(0, 0, 0, 0)
    date.setDate(date.getDate() - daysAgo)
    return date.getTime()
  }
  const today = startOfDay(0)
  const yesterday = startOfDay(1)
  const week = startOfDay(7)
  const groups: Record<DateGroup, AssistantChat[]> = {
    today: [],
    yesterday: [],
    week: [],
    older: [],
  }
  for (const chat of chats) {
    const at = Date.parse(chat.updatedAt)
    const group =
      at >= today ? 'today' : at >= yesterday ? 'yesterday' : at >= week ? 'week' : 'older'
    groups[group].push(chat)
  }
  return groups
}

export function SiteAssistantHistory({
  id,
  language,
  chats,
  selectedId,
  loading,
  updating,
  error,
  locked,
  changesLocked,
  refreshLocked,
  onHide,
  onBack,
  onNew,
  onOpen,
  onChange,
  onRefresh,
}: {
  id: string
  language: Language
  chats: AssistantChat[]
  selectedId: string | null
  loading: boolean
  updating: boolean
  error: AssistantHistoryError | null
  locked: boolean
  changesLocked: boolean
  refreshLocked: boolean
  onHide: () => void
  onBack: () => void
  onNew: () => void
  onOpen: (chat: AssistantChat) => void
  onChange: (chat: AssistantChat, action: AssistantChatAction) => void
  onRefresh: () => void
}) {
  const labels = assistantHistoryCopy[language]
  const rtl = language === 'ar'
  const heading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const [query, setQuery] = useState('')
  const [showArchive, setShowArchive] = useState(false)
  const [menuId, setMenuId] = useState<string | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const filter = useMemo(
    () => createTextFilter(chats, (chat) => `${chat.title}\n${chat.preview}`),
    [chats],
  )
  const visible = filter(query)
    .filter((chat) => chat.archived === showArchive)
    .sort(newestChatFirst)
  const pinned = showArchive ? [] : visible.filter((chat) => chat.pinned)
  const grouped = groupByDate(visible.filter((chat) => showArchive || !chat.pinned))
  const formatDate = useMemo(
    () => new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }),
    [language],
  )

  function drawRows(rows: AssistantChat[]) {
    return rows.map((chat) => (
      <ChatRow
        key={chat.id}
        chat={chat}
        date={formatDate.format(new Date(chat.updatedAt))}
        labels={labels}
        selected={selectedId === chat.id}
        locked={locked}
        changesLocked={changesLocked}
        menuOpen={menuId === chat.id && !changesLocked}
        onMenu={(open) => {
          setMenuId((previous) => (open ? chat.id : previous === chat.id ? null : previous))
        }}
        onOpen={() => onOpen(chat)}
        onAction={(action) => {
          if (action.action === 'rename' || action.action === 'delete')
            setEdit({ chat, action: action.action })
          else {
            heading.current?.focus({ preventScroll: true })
            onChange(chat, action)
          }
        }}
      />
    ))
  }

  return (
    <aside
      id={id}
      className="site-assistant-history"
      aria-labelledby={titleId}
      data-testid="assistant-chat-history"
    >
      <header className="site-assistant-history-header">
        <button
          type="button"
          className="site-assistant-icon site-assistant-history-back"
          aria-label={labels.back}
          title={labels.back}
          onClick={onBack}
        >
          {rtl ? (
            <ArrowRight size={20} aria-hidden="true" />
          ) : (
            <ArrowLeft size={20} aria-hidden="true" />
          )}
        </button>
        <h3 id={titleId} ref={heading} tabIndex={-1}>
          {labels.history}
        </h3>
        <button
          type="button"
          className="site-assistant-icon site-assistant-history-collapse"
          aria-label={labels.hide}
          title={labels.hide}
          onClick={onHide}
        >
          {rtl ? (
            <PanelRightClose size={19} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={19} aria-hidden="true" />
          )}
        </button>
      </header>
      <div className="site-assistant-history-tools">
        <button
          type="button"
          className="site-assistant-history-new"
          disabled={locked}
          onClick={onNew}
        >
          <SquarePen size={17} aria-hidden="true" />
          {labels.newChat}
        </button>
        <label className="site-assistant-history-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            aria-label={labels.search}
            placeholder={labels.search}
            dir={query.trim() ? 'auto' : undefined}
            autoComplete="off"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="site-assistant-history-nav">
          <button type="button" aria-pressed={!showArchive} onClick={() => setShowArchive(false)}>
            {labels.chats}
          </button>
          <button type="button" aria-pressed={showArchive} onClick={() => setShowArchive(true)}>
            <Archive size={16} aria-hidden="true" />
            {labels.archive}
          </button>
        </div>
      </div>
      <div
        className="site-assistant-history-list"
        aria-busy={loading}
        data-testid="assistant-chat-list"
      >
        {error && (
          <div className="site-assistant-history-notice">
            <p className="site-assistant-error" role="alert">
              {labels[error]}
            </p>
            <button
              type="button"
              className="secondary"
              disabled={refreshLocked}
              onClick={onRefresh}
            >
              {labels.reload}
            </button>
          </div>
        )}
        {loading && <p className="site-assistant-history-note">{labels.loading}</p>}
        {updating && (
          <p className="site-assistant-history-note" role="status">
            {labels.updating}
          </p>
        )}
        {!loading && !error && !visible.length && (
          <p className="site-assistant-history-note">
            {query.trim() ? labels.noResults : showArchive ? labels.emptyArchive : labels.empty}
          </p>
        )}
        {pinned.length > 0 && (
          <section aria-label={labels.pinned}>
            <h4>
              <Pin size={14} aria-hidden="true" />
              {labels.pinned}
            </h4>
            {drawRows(pinned)}
          </section>
        )}
        {visible.length > pinned.length && (
          <section aria-label={showArchive ? labels.archive : labels.recent}>
            {!showArchive && <h4>{labels.recent}</h4>}
            {(Object.keys(grouped) as DateGroup[]).map((group) =>
              grouped[group].length ? (
                <div className="site-assistant-history-date-group" key={group}>
                  <h5>{labels[group]}</h5>
                  {drawRows(grouped[group])}
                </div>
              ) : null,
            )}
          </section>
        )}
      </div>
      <footer className="site-assistant-history-privacy">
        <LockKeyhole size={15} aria-hidden="true" />
        <p>{labels.privacy}</p>
      </footer>
      {edit && (
        <ChatEditDialog
          edit={edit}
          labels={labels}
          disabled={changesLocked}
          onClose={() => {
            setEdit(null)
            heading.current?.focus({ preventScroll: true })
          }}
          onChange={(action) => onChange(edit.chat, action)}
        />
      )}
    </aside>
  )
}

function ChatRow({
  chat,
  date,
  labels,
  selected,
  locked,
  changesLocked,
  menuOpen,
  onMenu,
  onOpen,
  onAction,
}: {
  chat: AssistantChat
  date: string
  labels: Labels
  selected: boolean
  locked: boolean
  changesLocked: boolean
  menuOpen: boolean
  onMenu: (open: boolean) => void
  onOpen: () => void
  onAction: (action: AssistantChatAction) => void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const title = chat.title || labels.untitled
  const items = [
    { label: labels.rename, icon: Pencil, action: { action: 'rename', title } },
    {
      label: chat.pinned ? labels.unpin : labels.pin,
      icon: chat.pinned ? PinOff : Pin,
      action: { action: 'pin', pinned: !chat.pinned },
    },
    {
      label: chat.archived ? labels.restore : labels.archiveChat,
      icon: chat.archived ? ArchiveRestore : Archive,
      action: { action: 'archive', archived: !chat.archived },
    },
    { label: labels.delete, icon: Trash2, action: { action: 'delete' } },
  ] satisfies { label: string; icon: typeof Pencil; action: AssistantChatAction }[]

  useLayoutEffect(() => {
    if (menuOpen) menu.current?.querySelector('button')?.focus()
  }, [menuOpen])

  return (
    <div
      className="site-assistant-chat-row"
      data-selected={selected}
      onBlur={(event) => {
        if (menuOpen && !event.currentTarget.contains(event.relatedTarget)) onMenu(false)
      }}
    >
      <button
        className="site-assistant-chat-select"
        type="button"
        aria-label={title}
        aria-current={selected ? 'true' : undefined}
        title={title}
        disabled={locked}
        onClick={() => {
          onMenu(false)
          onOpen()
        }}
      >
        <bdi>{title}</bdi>
        <time dateTime={chat.updatedAt}>{date}</time>
        {chat.preview && <bdi className="site-assistant-chat-preview">{chat.preview}</bdi>}
      </button>
      <button
        ref={trigger}
        className="site-assistant-icon site-assistant-chat-menu-trigger"
        type="button"
        aria-label={labels.actions + title}
        title={labels.actions + title}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        disabled={changesLocked}
        onClick={() => onMenu(!menuOpen)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown') return
          event.preventDefault()
          onMenu(true)
        }}
      >
        <Ellipsis size={19} aria-hidden="true" />
      </button>
      {menuOpen && (
        <div
          id={menuId}
          ref={menu}
          role="menu"
          aria-label={labels.actions + title}
          className="site-assistant-chat-menu"
          onKeyDown={(event) => {
            const buttons = [...event.currentTarget.querySelectorAll('button')]
            const current = buttons.findIndex((button) => button === event.target)
            const last = buttons.length - 1
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onMenu(false)
              trigger.current?.focus()
            } else if (event.key === 'Tab') {
              trigger.current?.focus()
              onMenu(false)
            } else {
              const next = {
                ArrowDown: current === last ? 0 : current + 1,
                ArrowUp: current <= 0 ? last : current - 1,
                Home: 0,
                End: last,
              }[event.key]
              if (next === undefined) return
              event.preventDefault()
              buttons[next]?.focus()
            }
          }}
        >
          {items.map(({ label, icon: Icon, action }) => (
            <button
              key={action.action}
              type="button"
              role="menuitem"
              tabIndex={-1}
              data-danger={action.action === 'delete' || undefined}
              onClick={() => {
                onMenu(false)
                trigger.current?.focus()
                onAction(action)
              }}
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function ChatEditDialog({
  edit,
  labels,
  disabled,
  onClose,
  onChange,
}: {
  edit: Edit
  labels: Labels
  disabled: boolean
  onClose: () => void
  onChange: (action: AssistantChatAction) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const titleId = useId()
  const [draft, setDraft] = useState(edit.chat.title)
  const renaming = edit.action === 'rename'

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    if (input.current) {
      input.current.focus()
      input.current.select()
    } else cancel.current?.focus()
    return () => element.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      className="site-assistant-chat-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => event.stopPropagation()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (disabled || (renaming && !draft.trim())) return
          dialog.current?.close()
          onChange(renaming ? { action: 'rename', title: draft.trim() } : { action: 'delete' })
        }}
      >
        <h3 id={titleId}>{renaming ? labels.rename : labels.deleteConfirm}</h3>
        {renaming ? (
          <label>
            {labels.chatTitle}
            <input
              ref={input}
              dir="auto"
              value={draft}
              maxLength={ASSISTANT_CHAT_TITLE_LIMIT}
              autoComplete="off"
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
        ) : (
          <>
            <p className="site-assistant-chat-delete-title" dir="auto">
              {edit.chat.title}
            </p>
            <p>{labels.deleteDetail}</p>
          </>
        )}
        <div className="site-assistant-chat-dialog-buttons">
          <button
            ref={cancel}
            type="button"
            className="secondary"
            onClick={() => dialog.current?.close()}
          >
            {labels.cancel}
          </button>
          <button
            type="submit"
            className={renaming ? 'primary' : 'site-assistant-chat-delete'}
            disabled={disabled || (renaming && !draft.trim())}
          >
            {renaming ? labels.save : labels.deletePermanently}
          </button>
        </div>
      </form>
    </dialog>
  )
}
