/** ACP resource detail tab: fixed header, isolated scrollport, live-to-log handoff and grouped Markdown history (D18/D30/D46/D47/D49).
 * A turn that carries structured blocks (D58) renders them as an editor-style timeline — live from the frame's `blocks`, settled
 * from the full log entry, fetched when its row opens — and falls back to plain text for older hosts and records.
 * @module dsh-acp-resume/client/ChatDetail
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { IconChevronDownOutlineRegular, IconChevronUpOutlineRegular, Button, Menu, Modal, Tag, type MenuEntry, type TagTone } from '@deepseek-ai/dsh-client-ui-primitives'
import { detailPreview, DetailMarkdown } from './detail-markdown.tsx'
import { DisclosureRow, IconStopFillRegular, PanelCard, StatusRail, TextShimmer, Pill, MarkdownCompactStyle, UserMessageBubble, cleanPreview, shortOwner, useClipboardCopy } from './panel-chrome.tsx'
import { formatDayHeader, formatTimeRange, formatTurnTime, formatTurnTimeTitle } from './panel-time.ts'
import type { FollowTurn } from './live-source.ts'
import type { FailureKind } from '../failure-class.ts'
import type { LiveFrame } from '../live-buffer.ts'
import { panelActionError } from './chats-source.ts'
import { PanelFeatureGate } from './PanelFeatureGate.tsx'
import { parseChatAddress } from './chat-address.ts'
import { ChatStateDot, chatDotState, LiveElapsed, shortChatId } from './ChatsPanel.tsx'
import { TurnBlocks, keptPart } from './turn-blocks.tsx'
import { PlanPanel, UsageBar, planVisible, usageVisible } from './turn-status.tsx'
import type { ChatDetailInjected, DetailSource, EventItem, FullEntry, PanelChat, RunningItem, TabInfoHook, TurnItem } from './face.ts'
import type { PanelCopyKey, PanelTranslate } from './locales.ts'

/** The detail body's props: the injected face plus the framework's tab-info hook and the locale seat. */
export type ChatDetailProps = ChatDetailInjected & {
  readonly useTabInfo: TabInfoHook
  readonly t: PanelTranslate
}

const styles = {
  root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden', boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1)' },

  // Fixed header above the scrollport: avoids sticky + padding top bleed and scroll-layer compositing conflicts (D49).
  headerBar: { flex: 'none', padding: '16px 16px 8px', background: 'var(--dsw-alias-bg-layer-1)' },
  header: { display: 'flex', alignItems: 'center', gap: 8 },
  headerActions: { display: 'flex', alignItems: 'center', gap: 4, flex: 'none' },
  stopArmed: { color: 'var(--dsw-alias-state-error-primary)', borderColor: 'var(--dsw-alias-state-error-primary)' },
  identity: { flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8 },
  heading: { minWidth: 0, margin: 0, fontSize: 16, fontWeight: 600, color: 'var(--dsw-alias-label-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  meta: { display: 'flex', alignItems: 'center', gap: 6, margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' },

  // Dedicated isolated scrollport below the header: single vertical scrollport for the whole tab (D49 / D58 1.0.1).
  bodyWrap: { flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' },
  scrollBody: { flex: 1, minHeight: 0, overflowY: 'auto', isolation: 'isolate', display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 16px 16px', boxSizing: 'border-box' },
  bottomPill: { position: 'absolute', right: 16, bottom: 12, zIndex: 1 },
  liveSection: { contain: 'layout paint' },
  liveSectionFocused: { contain: 'layout paint', flex: '1 0 auto', display: 'flex', flexDirection: 'column' },
  livePlan: { marginBottom: 6 },

  error: { margin: 0, fontSize: 12, color: 'var(--dsw-alias-state-error-primary)' },
  notice: { margin: 0, fontSize: 13, color: 'var(--dsw-alias-label-secondary)' },
  empty: { margin: 0, fontSize: 13, color: 'var(--dsw-alias-label-tertiary)' },
  subheading: { margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
  sectionCount: { fontSize: 12, fontWeight: 400, color: 'var(--dsw-alias-label-tertiary)' },

  list: { display: 'flex', flexDirection: 'column', gap: 10, margin: 0, padding: 0, listStyle: 'none' },
  row: { display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px' },
  bubble: { padding: '8px 10px', minWidth: 0 },
  rowHead: { display: 'flex', flexDirection: 'column', gap: 2, cursor: 'pointer', borderRadius: 6, padding: '2px 4px', margin: '-2px -4px' },
  // Previews keep their line breaks and clamp to 2 (question) / 3 (answer) lines.
  question: { flex: 1, minWidth: 0, margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--dsw-alias-label-primary)', whiteSpace: 'pre-line', overflowWrap: 'anywhere', overflow: 'hidden', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2 },
  answer: { flex: 1, minWidth: 0, margin: 0, fontSize: 13, lineHeight: 1.5, color: 'var(--dsw-alias-label-secondary)', whiteSpace: 'pre-line', overflowWrap: 'anywhere', overflow: 'hidden', display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3 },
  line: { display: 'flex', alignItems: 'flex-start', gap: 6, minWidth: 0 },
  aside: { flex: 'none', fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' },

  diag: { margin: 0, padding: 8, borderRadius: 6, fontSize: 11, lineHeight: 1.5, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent)', color: 'var(--dsw-alias-state-error-primary)' },

  eventText: { flex: 1, minWidth: 0, margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-secondary)', overflowWrap: 'anywhere' },

  loadMoreWrap: { display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-start' },
  centered: { display: 'flex', flexDirection: 'column', gap: 8, padding: '32px 8px', textAlign: 'center', alignItems: 'center' },
} satisfies Record<string, CSSProperties>

function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Non-empty line count of a body (0 when blank). */
function countLines(text: string): number {
  return text.split('\n').filter(line => line.trim() !== '').length
}

/** Lines shown in a collapsed preview. */
const QUESTION_LINES = 2
const ANSWER_LINES = 3

/** The rail of a turn: red for a generic error, orange for quota exhaustion, upstream unavailability, a stop short of completion, or a fresh-session answer, none otherwise. */
function turnRail(item: TurnItem): 'error' | 'warn' | undefined {
  if (item.stopReason === 'error') {
    return item.failureKind === 'quota' || item.failureKind === 'upstream-unavailable' ? 'warn' : 'error'
  }
  if (item.stopReason !== 'completed' || item.freshSession) return 'warn'
  return undefined
}

/** Last path segment of a cwd (`/a/b/repo` → `repo`); the root stays `/`. */
export function cwdName(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(part => part !== '')
  return parts.at(-1) ?? cwd
}

/** The stop reason's localized label and tag tone, for a turn that did not end `completed`. */
function stopTag(stopReason: string, failureKind?: FailureKind): { key: PanelCopyKey; tone: TagTone } | undefined {
  if (stopReason === 'error' && failureKind === 'quota') return { key: 'stopQuota', tone: 'warning' }
  if (stopReason === 'error' && failureKind === 'upstream-unavailable') return { key: 'stopUpstream', tone: 'warning' }
  switch (stopReason) {
    case 'aborted': return { key: 'stopAborted', tone: 'neutral' }
    case 'error': return { key: 'stopError', tone: 'danger' }
    case 'max-tokens': return { key: 'stopMaxTokens', tone: 'warning' }
    case 'refusal': return { key: 'stopRefusal', tone: 'warning' }
    default: return undefined
  }
}

/** The chat's display name: label, else first-turn title, else short id (as the list row). */
function chatName(chat: PanelChat | undefined, chatId: string): string {
  return chat?.label ?? chat?.title ?? shortChatId(chatId)
}

/**
 * The name's hover text: full chat id, the opening session's short id (when
 * recorded; tells apart two sessions' same-named chats, D20), cwd, full remote
 * session id, and state.
 */
function identityHint(t: PanelTranslate, chat: PanelChat | undefined, chatId: string): string {
  if (chat === undefined) return chatId
  const owner = shortOwner(chat.ownerSessionId)
  return [
    chatId,
    ...(owner === undefined ? [] : [t('owner', { id: owner })]),
    t('cwd', { cwd: chat.cwd }),
    t('remote', { id: chat.remoteSessionId }),
    chat.active ? t('active') : t('released'),
  ].join('\n')
}

/** Toggle on click, Enter, or Space: the row-as-button contract. */
function pressable(onPress: () => void) {
  return {
    role: 'button',
    tabIndex: 0,
    onClick: onPress,
    onKeyDown: (event: { key: string; preventDefault(): void }) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onPress() }
    },
  } as const
}

type FullState = { readonly status: 'loading' } | { readonly status: 'ready'; readonly entry: FullEntry } | { readonly status: 'error'; readonly message: string }

interface TurnRowProps {
  readonly item: TurnItem
  readonly now: number
  readonly open: boolean
  readonly full: FullState | undefined
  readonly onToggle: (item: TurnItem) => void
  readonly t: PanelTranslate
}

function TurnRow({ item, now, open, full, onToggle, t }: TurnRowProps): ReactNode {
  const [diagOpen, setDiagOpen] = useState(false)
  const fullEntry = full?.status === 'ready' && full.entry.kind === 'turn' ? full.entry : undefined
  const message = fullEntry?.message ?? item.message
  const output = fullEntry?.output ?? item.output
  const tag = item.stopReason === 'completed' ? undefined : stopTag(item.stopReason, item.failureKind)
  const question = detailPreview(item.message, QUESTION_LINES)
  const answer = item.output === '' ? { text: t('noAnswer'), clipped: false } : detailPreview(item.output, ANSWER_LINES)
  const rail = turnRail(item)
  const promptCopy = useClipboardCopy(message)
  const replyCopy = useClipboardCopy(output)
  // Structured history (D58): present once the full entry arrived; older records keep the plain answer.
  const blocks = fullEntry?.blocks !== undefined && fullEntry.blocks.length > 0 ? fullEntry.blocks : undefined
  // The timeline stands in for the answer when it ends on a whole text block, or on a head-kept text block
  // that follows earlier text blocks (appending full `output` would repeat those earlier blocks). When no
  // prior text exists, drop the truncated tail block and let the full `output` render once below (D58 fix #1).
  const lastBlock = blocks?.at(-1)
  const lastTextPart = lastBlock?.kind === 'text' ? keptPart(lastBlock.truncated) : undefined
  const hasPriorText = blocks !== undefined && blocks.slice(0, -1).some(block => block.kind === 'text')
  const replaceTailAnswer = lastBlock?.kind === 'text' && lastTextPart === 'head' && !hasPriorText && output !== ''
  const answerInBlocks = lastBlock?.kind === 'text' && (lastTextPart === undefined || (lastTextPart === 'head' && hasPriorText))
  const truncated = question.clipped || answer.clipped || item.messageMore || item.outputMore
  const lines = (item as TurnItem & { outputLines?: number }).outputLines ?? (fullEntry || (!item.outputMore && !item.messageMore) ? countLines(output) : undefined)
  const toggle = (): void => { onToggle(item) }
  return (
    <li data-seq={item.seq} data-open={open ? '' : undefined} data-rail={rail}>
      <PanelCard rail={rail} style={styles.row}>
        <div style={styles.rowHead} {...pressable(toggle)} aria-expanded={open} aria-label={t('turnToggle', { seq: item.seq })} data-turn-head="">
          <div style={{ ...styles.line, alignItems: 'center' }}>
            <strong>#{item.seq}</strong>
            {tag ? <Tag tone={tag.tone}>{t(tag.key)}</Tag> : item.stopReason !== 'completed' && <Tag tone="neutral">{item.stopReason}</Tag>}
            {item.freshSession && <Tag tone="info">{t('freshBadge')}</Tag>}
            <span style={{ ...styles.aside, marginLeft: 'auto' }} title={formatTurnTimeTitle(t, item, now)}>{formatTurnTime(t, item, now)}</span>
            <span aria-hidden="true">{open ? <IconChevronUpOutlineRegular size={12} /> : <IconChevronDownOutlineRegular size={12} />}</span>
          </div>
          {!open && <>
            <UserMessageBubble style={styles.bubble}><p style={styles.question} data-question>{question.text}</p></UserMessageBubble>
            <p style={styles.answer} data-answer>{answer.text}</p>
            {truncated && <span style={styles.aside} data-full-hint>{lines ? t('fullLines', { lines }) : t('detailExpandFull')}</span>}
          </>}
        </div>
        {open && <>
          <UserMessageBubble style={styles.bubble}>
            <div style={styles.line}>{t('detailPrompt')} <Button variant="ghost" size="sm" disabled={item.messageMore && !fullEntry} onClick={promptCopy.onCopy}>{t(promptCopy.copied ? 'copiedText' : 'copyText')}</Button></div>
            <div data-full="message"><DetailMarkdown text={message} t={t} /></div>
          </UserMessageBubble>
          <div style={styles.line}>{t('detailReply')} <Button variant="ghost" size="sm" disabled={item.outputMore && !fullEntry} onClick={replyCopy.onCopy}>{t(replyCopy.copied ? 'copiedText' : 'copyText')}</Button></div>
          {/* Plan, usage and the cut flag belong to the record, with or without stored blocks (D58 review #6). */}
          <PlanPanel plan={fullEntry?.plan} t={t} />
          {blocks === undefined
            ? <div data-full="output"><DetailMarkdown text={output || t('noAnswer')} t={t} /></div>
            : (
              <div data-full="blocks">
                <TurnBlocks blocks={replaceTailAnswer ? blocks.slice(0, -1) : blocks} t={t} />
                {answerInBlocks ? null : <div data-full="output"><DetailMarkdown text={output || t('noAnswer')} t={t} /></div>}
              </div>
            )}
          <UsageBar usage={fullEntry?.usage} t={t} />
          {fullEntry?.blocksTruncated === true && <p style={styles.aside} data-blocks-truncated="">{t('turnBlocksTruncated')}</p>}
          {full?.status === 'loading' && <p style={styles.notice}>{t('loadingFull')}</p>}
          {full?.status === 'error' && <p role="alert" style={styles.error}>{t('fullFailed', { message: full.message })}</p>}
          {item.diagnostic !== undefined && <DisclosureRow icon={<IconChevronDownOutlineRegular size={12} />} expandable expandOnRowClick open={diagOpen}
            title={t(diagOpen ? 'hideDiagnostic' : 'showDiagnostic')} onToggle={() => setDiagOpen(v => !v)}>
            <p style={styles.diag} data-diagnostic>{item.diagnostic}</p>
          </DisclosureRow>}
          <Button variant="ghost" size="sm" aria-label={t('turnCollapse', { seq: item.seq })} onClick={toggle}>{t('collapseFull')}</Button>
        </>}
      </PanelCard>
    </li>
  )
}

type TextFrame = Extract<LiveFrame, { kind: 'snapshot' }>

function LiveViewport({ frame, settling, active, scrollRootRef, paused, t }: {
  frame?: TextFrame
  settling: boolean
  active: boolean
  scrollRootRef: RefObject<HTMLDivElement>
  paused: boolean
  t: PanelTranslate
}) {
  useLayoutEffect(() => {
    const el = scrollRootRef.current
    if (active && !paused && el) el.scrollTop = el.scrollHeight
  }, [active, paused, frame, settling, scrollRootRef])
  // Hosts older than D58 send only `text`: keep the plain-text view for them.
  const blocks = frame?.blocks
  const waiting = !settling && <TextShimmer active={active}>{t('liveWaiting')}</TextShimmer>
  // Plan above and usage below the live output in normal document flow (D58 1.0.1: single vertical scrollport).
  const plan = blocks === undefined ? undefined : frame?.plan
  const usage = blocks === undefined ? undefined : frame?.usage
  return <div>
    {planVisible(plan) && <div style={styles.livePlan} data-live-plan=""><PlanPanel plan={plan} t={t} /></div>}
    {blocks === undefined
      ? frame?.truncated && <p style={styles.aside}>{t('liveOutput')} · {t('liveTail')}</p>
      : frame?.blocksTruncated && <p style={styles.aside} data-blocks-truncated="">{t('turnBlocksTruncated')}</p>}
    <div data-live-output style={{ minHeight: 72, overflowWrap: 'anywhere' }}>
      {blocks !== undefined
        ? blocks.length > 0 ? <TurnBlocks blocks={blocks} live={!settling} active={active} t={t} /> : waiting
        : frame?.text ? <DetailMarkdown text={frame.text} streaming={!settling} t={t} /> : waiting}
    </div>
    {usageVisible(usage) && <div data-live-usage=""><UsageBar usage={usage} t={t} /></div>}
  </div>
}

function RunningWorkspace({ item, now, t, chatId, follow, signal, scrollRootRef, scrollPaused, tabVisible, open, focused = false, onToggle, noLongerRunning }: {
  item: RunningItem; now: number; t: PanelTranslate; chatId: string; follow?: FollowTurn; signal?: AbortSignal
  scrollRootRef: RefObject<HTMLDivElement>; scrollPaused: boolean; tabVisible: boolean
  open: boolean; focused?: boolean; onToggle(): void; noLongerRunning: boolean
}) {
  const sectionRef = useRef<HTMLElement>(null)
  const [inView, setInView] = useState(true)
  const [promptOpen, setPromptOpen] = useState(false)
  const [frame, setFrame] = useState<TextFrame>()
  const [stage, setStage] = useState<'watching' | 'settled' | 'error'>('watching')
  const [missing, setMissing] = useState(false)
  const settling = noLongerRunning || stage === 'settled'
  const liveVisible = tabVisible && inView
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const target = sectionRef.current
    if (!target) return
    const observer = new IntersectionObserver(
      entries => {
        const latest = entries.at(-1)
        if (latest) setInView(latest.isIntersecting)
      },
      { root: scrollRootRef.current },
    )
    observer.observe(target)
    return () => { observer.disconnect() }
  }, [scrollRootRef])
  useEffect(() => {
    if (!open || !follow || settling || signal?.aborted) return
    let active = true
    const unsubscribe = follow(chatId, item.startedAt, next => {
      if (!active) return
      if (next.kind === 'snapshot') { setFrame(next); setStage('watching') }
      else setStage(next.kind)
    })
    const stop = () => {
      if (!active) return
      active = false
      unsubscribe()
    }
    signal?.addEventListener('abort', stop, { once: true })
    return () => { signal?.removeEventListener('abort', stop); stop() }
  }, [open, follow, chatId, item.startedAt, signal, settling])
  useEffect(() => {
    if (!settling) return
    const timer = setTimeout(() => setMissing(true), 3000)
    return () => clearTimeout(timer)
  }, [settling])
  return <section ref={sectionRef} style={focused ? styles.liveSectionFocused : styles.liveSection} data-live-section="" data-running="" data-detail-offscreen={!liveVisible ? '' : undefined} aria-label={t('liveOutput')}>
    <StatusRail state="running" style={{ ...styles.row, ...(focused ? { flex: '1 0 auto' } : {}), borderRadius: 10, borderTop: '1px solid var(--dsw-alias-border-l2)', background: 'var(--dsw-alias-card-fill)' }}>
      <div style={styles.line}>
        <ChatStateDot state="ongoing" />
        {missing ? <span role="status">{t('liveMissing')}</span> : <TextShimmer active={liveVisible}>{t(settling ? 'liveSettling' : 'liveRunning')}</TextShimmer>}
        {!settling && <span title={formatTurnTimeTitle(t, item, now)}><LiveElapsed startedAt={item.startedAt} now={now} t={t} /></span>}
      </div>
      <UserMessageBubble style={styles.bubble}>
        <Button variant="ghost" size="sm" aria-expanded={promptOpen} onClick={() => setPromptOpen(v => !v)}>{t(promptOpen ? 'liveHidePrompt' : 'liveShowPrompt')}</Button>
        {promptOpen ? <div data-running-full><DetailMarkdown text={item.message} t={t} /></div>
          : <p style={styles.question} data-running-preview>{cleanPreview(item.message, { maxLines: QUESTION_LINES })}</p>}
      </UserMessageBubble>
      {(follow || open) && <Button variant="ghost" size="sm" aria-expanded={open} aria-label={t(open ? 'runningCollapse' : 'runningExpand')}
        onClick={() => { if (open) { setFrame(undefined); setStage('watching') }; onToggle() }}>{t('liveOutput')}</Button>}
      {open && stage === 'error' && <p role="status">{t('liveError')}</p>}
      {open && (follow || settling) && (stage !== 'error' || frame) && <LiveViewport frame={frame} settling={settling} active={liveVisible} scrollRootRef={scrollRootRef} paused={scrollPaused} t={t} />}
    </StatusRail>
  </section>
}

function EventRow({ item, now, t }: { readonly item: EventItem; readonly now: number; readonly t: PanelTranslate }): ReactNode {
  const text = item.event === 'session-lost'
    ? t('eventSessionLost')
    : item.event === 'session-reset-after-errors'
      ? t('eventSessionResetAfterErrors')
      : `${t('eventReconnectFailed', { error: item.error ?? '' })}${item.message === undefined ? '' : ` · ${t('failedMessage', { message: cleanPreview(item.message, { maxLines: 2 }) })}`}`
  return (
    <li data-seq={item.seq} data-event={item.event}><PanelCard rail={item.event === 'reconnect-failed' ? 'error' : 'warn'} style={{ ...styles.line, padding: '6px 8px', alignItems: 'center' }}>
      <p style={styles.eventText}>{text}</p>
      <span style={styles.aside} title={formatTurnTimeTitle(t, item, now)}>{formatTurnTime(t, item, now)}</span>
    </PanelCard></li>
  )
}

/** How long the header's two-step stop button stays armed before resetting (matches official JobListAction). */
const STOP_ARM_MS = 3_000

/**
 * Two-step inline stop button in the detail header (D63-B, matching official JobListAction):
 * first press arms with a 3s timeout and inline confirm copy; second press stops directly without a modal.
 */
function StopTurnButton({ disabled, onStop, t }: {
  readonly disabled: boolean
  readonly onStop: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const [armed, setArmed] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => {
    if (timerRef.current !== undefined) clearTimeout(timerRef.current)
  }, [])
  const label = t(armed ? 'stopTurnConfirm' : 'stopTurn')
  const handleClick = (): void => {
    if (disabled) return
    if (!armed) {
      setArmed(true)
      if (timerRef.current !== undefined) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = undefined
        setArmed(false)
      }, STOP_ARM_MS)
      return
    }
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current)
      timerRef.current = undefined
    }
    setArmed(false)
    onStop()
  }
  return (
    <Button
      size="sm"
      variant={armed ? 'outline' : 'ghost'}
      style={armed ? styles.stopArmed : undefined}
      disabled={disabled}
      icon={<IconStopFillRegular size={10} />}
      data-stop-turn={armed ? 'armed' : 'idle'}
      aria-label={label}
      title={label}
      onClick={handleClick}
    >
      {label}
    </Button>
  )
}

/** The header's "⋯" menu: stop turn / release process, then (after a separator) delete the record. */
function ActionsMenu({ canRelease, inFlight, canDeleteRemote, disabled, onRelease, onDelete, onDeleteRemote, t }: {
  readonly canRelease: boolean
  /** A turn is currently running; switches the menu label from "Release process" to "Stop turn" (D63-B). */
  readonly inFlight: boolean
  /** The backend declared `session/delete` (D54); the item is hidden otherwise. */
  readonly canDeleteRemote: boolean
  readonly disabled: boolean
  readonly onRelease: () => void
  readonly onDelete: () => void
  readonly onDeleteRemote: () => void
  readonly t: PanelTranslate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const items: MenuEntry[] = [
    { id: 'release', label: t(inFlight ? 'stopTurn' : 'releaseProcess'), disabled: !canRelease },
    { type: 'separator', id: 'sep' },
    { id: 'delete', label: t('deleteRecord'), danger: true },
    ...(canDeleteRemote ? [{ id: 'delete-remote', label: t('remoteDeleteMenu'), danger: true }] : []),
  ]
  return (
    <Menu open={open} onClose={() => { setOpen(false) }} align="end" items={items}
      onSelect={(id) => {
        setOpen(false)
        if (id === 'release') onRelease()
        else if (id === 'delete') onDelete()
        else if (id === 'delete-remote') onDeleteRemote()
      }}
      anchor={(
        <Button size="sm" variant="ghost" disabled={disabled} aria-label={t('moreActions')} aria-haspopup="menu" aria-expanded={open}
          onClick={() => { setOpen(value => !value) }}>⋯</Button>
      )} />
  )
}

const RECENT_VISIBLE = 3
const RECENT_FOLD_ABOVE = 4
type HistoryItem = TurnItem | EventItem

function EarlierHistory({ items, unloaded, footer, renderItem, open, toggle, now, t }: {
  open: boolean; toggle(): void
  items: HistoryItem[]; unloaded: number; footer: ReactNode; renderItem: (item: HistoryItem) => ReactNode; now: number; t: PanelTranslate
}) {
  const groups = new Map<string, HistoryItem[]>()
  let errors = 0, events = 0, warnings = 0
  for (const item of items) {
    if (item.kind === 'event') events++
    else {
      const rail = turnRail(item)
      if (rail === 'error') errors++
      else if (rail === 'warn') warnings++
    }
    if (open) {
      const day = formatDayHeader(t, item.at, now)
      const group = groups.get(day)
      if (group) group.push(item)
      else groups.set(day, [item])
    }
  }
  const times = items.map(item => item.at)
  return <section data-earlier>
    <DisclosureRow icon={<IconChevronDownOutlineRegular size={12} />} expandable expandOnRowClick title={t('detailEarlier', { count: items.length })} open={open} onToggle={toggle}
      collapsedContent={<span style={styles.aside}>{formatTimeRange(t, Math.min(...times), Math.max(...times), now)}</span>}
      headerAccessory={<div style={styles.line}>
        {errors > 0 && <Tag tone="danger">{t('detailErrors', { count: errors })}</Tag>}
        {warnings > 0 && <Tag tone="warning">{t('detailWarnings', { count: warnings })}</Tag>}
        {events > 0 && <Tag tone="warning">{t('detailEvents', { count: events })}</Tag>}
        {unloaded > 0 && <span style={styles.aside}>{t('detailUnloaded', { count: unloaded })}</span>}
      </div>}>
      {open && (
        <>
          {[...groups].map(([day, rows]) => <section key={day}><h4 style={styles.subheading}>{day}</h4><ul style={styles.list}>{rows.map(renderItem)}</ul></section>)}
          {footer}
        </>
      )}
    </DisclosureRow>
  </section>
}

export interface ChatDetailBodyProps {
  readonly tabSignal?: AbortSignal
  readonly tabVisible: boolean
  readonly follow?: FollowTurn
  readonly chatId: string
  readonly source: DetailSource
  /** Omit all write controls (`StopTurnButton`, `ActionsMenu`, confirmation modal) for read-only hosts like `main` (D44/D65). */
  readonly readOnly?: boolean
  /** Optional header action rendered beside the title (e.g. "Back to session" in `MainMonitor`). */
  readonly headerAction?: ReactNode
  readonly close?: (chatId: string) => Promise<void>
  readonly purge?: (chatId: string, remote?: boolean) => Promise<{ readonly remote?: 'deleted' | 'already-gone' }>
  readonly closeTab?: () => void
  readonly t: PanelTranslate
}

/**
 * Shared chat detail body (D18/D58/D65): used by the right-sidebar detail tab
 * (with write actions) and the `main` full-width monitor (`readOnly: true`,
 * zero write controls).
 */
export function ChatDetailBody({ chatId, source, readOnly = false, headerAction, close, purge, closeTab, follow, tabSignal, tabVisible, t }: ChatDetailBodyProps): ReactNode {
  const snapshot = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const scrollRef = useRef<HTMLDivElement>(null)
  // One open turn at a time.
  const [openSeq, setOpenSeq] = useState<number | undefined>(undefined)
  const [fulls, setFulls] = useState<Readonly<Record<number, FullState>>>({})
  const [pending, setPending] = useState(false)
  const [confirming, setConfirming] = useState<'delete' | 'delete-remote' | 'release' | undefined>(undefined)
  const [actionError, setActionError] = useState<string | undefined>(undefined)
  const short = shortChatId(chatId)

  // Running turns open by default on entry to the detail tab (D46 2026-12-04 revision);
  // manually collapsing records `dismissedAt` so subsequent polls keep it closed until a new turn starts.
  const running = snapshot.entries.find((item): item is RunningItem => item.kind === 'running')
  const [viewed, setViewed] = useState<RunningItem | undefined>(() => running)
  const [dismissedAt, setDismissedAt] = useState<number | undefined>(undefined)
  const [scrollPaused, setScrollPaused] = useState(false)
  const requested = useRef(new Set<number>())
  const loadFull = useCallback((item: TurnItem) => {
    if (requested.current.has(item.seq) || (!item.messageMore && !item.outputMore && (item.blockCount ?? 0) === 0 && item.hasMeta !== true)) return
    requested.current.add(item.seq)
    setFulls(current => ({ ...current, [item.seq]: { status: 'loading' } }))
    source.loadEntry(item.seq).then(
      entry => setFulls(current => ({ ...current, [item.seq]: { status: 'ready', entry } })),
      (error: unknown) => setFulls(current => ({ ...current, [item.seq]: { status: 'error', message: failure(error) } })),
    )
  }, [source])
  const [earlierOpen, setEarlierOpen] = useState(false)
  const toggleEarlier = useCallback(() => setEarlierOpen(v => !v), [])
  const [liveHistoryOpen, setLiveHistoryOpen] = useState(false)
  const toggleLiveHistory = useCallback(() => setLiveHistoryOpen(v => !v), [])
  const newestFirst = snapshot.entries.filter((item): item is HistoryItem => item.kind !== 'running').reverse()
  const folded = newestFirst.length > RECENT_FOLD_ABOVE
  const matched = viewed && newestFirst.find((item): item is TurnItem => item.kind === 'turn' && item.startedAt === viewed.startedAt)
  const matchInEarlier = !!matched && folded && newestFirst.indexOf(matched) >= RECENT_VISIBLE
  // Open newly observed running turns (after initial loading fetch or when a new turn begins).
  useLayoutEffect(() => {
    if (running === undefined || snapshot.status === 'gone') return
    if (viewed?.startedAt === running.startedAt || dismissedAt === running.startedAt) return
    if (viewed !== undefined && !matched) return
    setViewed(running)
  }, [running, viewed, dismissedAt, matched, snapshot.status])
  // Render the matched card open on the very snapshot which retires the live workspace.
  useLayoutEffect(() => {
    if (!matched || snapshot.status === 'gone') return
    setViewed(undefined)
    setScrollPaused(false)
    if (matchInEarlier) setEarlierOpen(true)
    setOpenSeq(matched.seq)
    loadFull(matched)
  }, [matched, matchInEarlier, snapshot.status, loadFull])
  useEffect(() => {
    if (viewed === undefined) setScrollPaused(false)
    setLiveHistoryOpen(false)
  }, [viewed?.startedAt, viewed === undefined])

  if (snapshot.status === 'gone') {
    return (
      <section style={styles.root} aria-label={short}>
        <div style={styles.scrollBody} data-detail-scroll="">
          <div style={styles.centered}>
            <p style={styles.subheading}>{t('goneTitle')}</p>
            <p style={styles.notice}>{t('goneBody')}</p>
            {closeTab !== undefined && <Button size="sm" variant="outline" onClick={closeTab}>{t('closeTab')}</Button>}
          </div>
        </div>
      </section>
    )
  }

  const toggle = (item: TurnItem) => {
    const opening = item.seq !== openSeq
    setOpenSeq(opening ? item.seq : undefined)
    if (opening) loadFull(item)
  }

  const run = (action: (id: string) => Promise<void>, afterwards?: () => void): void => {
    setPending(true)
    setActionError(undefined)
    action(chatId).then(
      () => { void source.refresh(); afterwards?.() },
      (error: unknown) => { setActionError(panelActionError(error, t)) },
    ).finally(() => { setPending(false) })
  }

  const chat = snapshot.chat
  const now = snapshot.fetchedAt ?? 0
  const recent = folded ? newestFirst.slice(0, RECENT_VISIBLE) : newestFirst
  const renderItem = (item: HistoryItem) => item.kind === 'event'
    ? <EventRow key={item.seq} item={item} now={now} t={t} />
    : <TurnRow key={item.seq} item={item} now={now} open={(matched?.seq ?? openSeq) === item.seq} full={fulls[item.seq]} onToggle={toggle} t={t} />
  const unloaded = snapshot.total - newestFirst.length
  const footer = unloaded > 0 && <div style={styles.loadMoreWrap}>
    <span style={styles.sectionCount}>{t('shownOf', { shown: newestFirst.length, total: snapshot.total })}</span>
    <Button size="sm" variant="ghost" onClick={() => { void source.loadMore() }}>{t('loadMore')}</Button>
  </div>
  const workspaces: RunningItem[] = []
  if (viewed && !matched && viewed.startedAt !== running?.startedAt) workspaces.push(viewed)
  if (running && running.startedAt !== matched?.startedAt) workspaces.push(running)
  const liveFocused = workspaces.some(item => item.startedAt === viewed?.startedAt)
  const inFlightSince = running?.startedAt ?? chat?.inFlight?.startedAt
  const backend = chat !== undefined && (chat.backendCount ?? 1) > 1 && chat.backend !== undefined ? (chat.backendDisplay ?? chat.backend) : undefined
  const turns = chat?.turnCount === undefined ? t('noValue') : String(chat.turnCount)
  return (
    <section style={styles.root} aria-label={t('viewDetail', { chatId: short })} data-chat-id={chatId}>
      <MarkdownCompactStyle />
      <header style={styles.headerBar} data-detail-offscreen={!tabVisible ? '' : undefined}>
        <div style={styles.header}>
          <div style={styles.identity}>
            {chat === undefined ? null : <ChatStateDot state={chatDotState(chat, running !== undefined)} />}
            <h2 style={styles.heading} title={identityHint(t, chat, chatId)}>{chatName(chat, chatId)}</h2>
          </div>
          <div style={styles.headerActions}>
            {headerAction}
            {!readOnly && close !== undefined && inFlightSince !== undefined && chat?.active === true ? (
              <StopTurnButton key={inFlightSince} disabled={pending} onStop={() => { run(close) }} t={t} />
            ) : null}
            {!readOnly && close !== undefined && purge !== undefined ? (
              <ActionsMenu t={t} disabled={pending || chat === undefined} canRelease={chat?.active === true} inFlight={inFlightSince !== undefined}
                onRelease={() => {
                  // Releasing cancels an in-flight turn: ask first. An idle chat releases at once.
                  if (inFlightSince === undefined) run(close)
                  else setConfirming('release')
                }}
                onDelete={() => { setConfirming('delete') }}
                canDeleteRemote={chat?.remoteDelete === 'supported'} onDeleteRemote={() => { setConfirming('delete-remote') }} />
            ) : null}
          </div>
        </div>
        {chat === undefined
          ? (snapshot.status === 'loading' ? <p style={styles.notice}>{t('loading')}</p> : null)
          : (
            <p style={styles.meta} title={formatTurnTimeTitle(t, inFlightSince === undefined ? { at: chat.lastActive } : { startedAt: inFlightSince }, now)} data-meta>
              {inFlightSince === undefined
                ? [...(backend === undefined ? [] : [backend]), t('turns', { count: turns }), formatTurnTime(t, { at: chat.lastActive }, now), cwdName(chat.cwd)].join(' · ')
                : <>{backend === undefined ? null : `${backend} · `}<LiveElapsed startedAt={inFlightSince} now={now} t={t} label="inFlightFor" />{` · ${cwdName(chat.cwd)}`}</>}
            </p>
          )}
      </header>
      <div style={styles.bodyWrap}>
        <div
          ref={scrollRef}
          style={styles.scrollBody}
          data-detail-scroll=""
          onScroll={event => {
            const el = event.currentTarget
            setScrollPaused(el.scrollHeight - el.scrollTop - el.clientHeight > 24)
          }}
        >
          {snapshot.status === 'error' && snapshot.error !== undefined
            ? <p role="alert" style={styles.error}>{t('loadFailed', { message: snapshot.error })}</p>
            : null}
          {actionError === undefined ? null : <p role="alert" style={styles.error}>{actionError}</p>}
          {liveFocused && newestFirst.length > 0 && (
            <EarlierHistory open={liveHistoryOpen} toggle={toggleLiveHistory} items={newestFirst} unloaded={unloaded} footer={footer} renderItem={renderItem} now={now} t={t} />
          )}
          {workspaces.map(item =>
            <RunningWorkspace key={item.startedAt} item={item} t={t} now={now} chatId={chatId} follow={follow} signal={tabSignal}
              scrollRootRef={scrollRef} scrollPaused={scrollPaused} tabVisible={tabVisible}
              noLongerRunning={item.startedAt !== running?.startedAt} open={item.startedAt === viewed?.startedAt}
              focused={liveFocused && item.startedAt === viewed?.startedAt}
              onToggle={() => {
                if (viewed?.startedAt === item.startedAt) {
                  setDismissedAt(item.startedAt)
                  setViewed(undefined)
                } else {
                  setDismissedAt(undefined)
                  setViewed(item)
                }
              }} />)}
          {!liveFocused && (
            <>
              <h3 style={styles.subheading}>{t('turnsHeading')}</h3>
              {snapshot.status !== 'loading' && !viewed && !running && newestFirst.length === 0 ? <p style={styles.empty}>{t('noTurns')}</p> : null}
              {newestFirst.length === 0 ? null : (
                <ul style={styles.list}>
                  {recent.map(renderItem)}
                </ul>
              )}
              {folded ? <EarlierHistory open={earlierOpen || matchInEarlier} toggle={toggleEarlier} items={newestFirst.slice(RECENT_VISIBLE)} unloaded={unloaded} footer={footer} renderItem={renderItem} now={now} t={t} /> : footer}
            </>
          )}
        </div>
        {viewed !== undefined && scrollPaused && (
          <Pill
            style={styles.bottomPill}
            onClick={() => {
              setScrollPaused(false)
              const el = scrollRef.current
              if (el) el.scrollTop = el.scrollHeight
            }}
          >
            {t('liveBottom')}
          </Pill>
        )}
      </div>
      {!readOnly && close !== undefined && purge !== undefined && (
        <Modal open={confirming !== undefined} onClose={() => { setConfirming(undefined) }} closeLabel={t('dismiss')}
          title={t(confirming === 'release' ? 'stopTurnConfirmTitle' : confirming === 'delete-remote' ? 'remoteDeleteTitle' : 'confirmTitle', { chatId: short, backend: chat?.backendDisplay ?? chat?.backend ?? '' })}
          description={t(confirming === 'release' ? 'releaseConfirmBody' : confirming === 'delete-remote' ? 'remoteDeleteBody' : 'confirmBody', { backend: chat?.backendDisplay ?? chat?.backend ?? '' })}
          footer={(
            <>
              <Button variant="outline" data-modal-autofocus onClick={() => { setConfirming(undefined) }}>{t('cancel')}</Button>
              <Button variant="primary" onClick={() => {
                const kind = confirming
                setConfirming(undefined)
                if (kind === 'release') run(close)
                else if (kind === 'delete-remote') run(async id => { await purge(id, true) }, closeTab)
                else run(async id => { await purge(id) }, closeTab)
              }}>{t(confirming === 'release' ? 'stopTurn' : confirming === 'delete-remote' ? 'remoteDeleteMenu' : 'delete')}</Button>
            </>
          )} />
      )}
    </section>
  )
}

/**
 * Render the detail tab of the chat its address names.
 * @param props - the data-source factory, commands, the tab-info hook, and copy.
 * @returns the detail body.
 */
export function ChatDetail({ useTabInfo, features, sourceFor, close, purge, followTurn, t }: ChatDetailProps): ReactNode {
  const { tab } = useTabInfo()
  const chatId = parseChatAddress(tab.contentId)
  if (chatId === undefined) {
    return <section style={styles.root}><div style={styles.scrollBody} data-detail-scroll=""><p role="alert" style={styles.error}>{t('goneTitle')}</p></div></section>
  }
  const tabVisible = tab.visible !== false
  return <PanelFeatureGate source={features} t={t}>{() =>
    <ChatDetailBody key={chatId} chatId={chatId} source={sourceFor(chatId)} tabSignal={tab.signal} tabVisible={tabVisible} follow={tabVisible ? followTurn : undefined} close={close} purge={purge}
      closeTab={() => { tab.actions.close() }} t={t} />
  }</PanelFeatureGate>
}

/**
 * Chip title of a detail tab: the chat's label, else its short id.
 * @param props - the data-source factory and the tab-info hook.
 * @returns the title text.
 */
export function ChatDetailTitle({ useTabInfo, sourceFor, features }: Pick<ChatDetailProps, 'useTabInfo' | 'sourceFor' | 'features'>): ReactNode {
  const { tab } = useTabInfo()
  const chatId = parseChatAddress(tab.contentId)
  if (chatId === undefined) return tab.contentId
  return <PanelFeatureGate source={features} fallback={shortChatId(chatId)}>{() =>
    <ChatDetailTitleText chatId={chatId} source={sourceFor(chatId)} />
  }</PanelFeatureGate>
}

function ChatDetailTitleText({ chatId, source }: { readonly chatId: string; readonly source: DetailSource }): ReactNode {
  const label = useSyncExternalStore(source.subscribe, () => source.getSnapshot().chat?.label)
  return label ?? shortChatId(chatId)
}
