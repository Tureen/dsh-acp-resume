/**
 * Shared Group Member Menu (`GroupMemberMenu`) reused by BOTH the left-rail group avatar row
 * (`MainMonitor.tsx`), the Group Room header member strip (`GroupRoomView.tsx`), and the
 * Focus Direct View header switcher (`GroupRoomView.tsx`) — 1.9.6 / D112.
 *
 * Design principles (DESIGN-SYSTEM §十四 / D112-TASTE):
 * - "Abbreviation is not discard — every abbreviated strip carries a full-view entry (`N 人 ▾` / `成员 N ▾`)
 *   that never relies solely on hover."
 * - Always lists ALL group members (never only overflow), sorted running first -> error -> idle.
 * - One control, one behavior: picking any member (running / error / idle) enters Focus Direct View directly.
 * - Hovering any menu row shows full `cwd` in `title` to disambiguate same-name bots.
 *
 * @module dsh-acp-resume/client/group-member-menu
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { BotAvatar } from './bot-avatar.tsx'
import type { PanelTranslate } from './locales.ts'
import {
  FONT_SIZE_MICRO,
  FONT_SIZE_SMALL,
  IconChevronDownOutlineRegular,
  MenuSurface,
} from './panel-chrome.tsx'
import { shortenDisplayPath } from './path-display.ts'

export interface GroupMemberMenuItem {
  readonly chatId: string
  readonly botId?: string
  readonly name: string
  readonly avatar?: string
  readonly cwd: string
  readonly running: boolean
  readonly hasError: boolean
  /** D156: True when this member has a settled reply not yet seen in the room viewport. */
  readonly hasUnread?: boolean
  readonly isHost?: boolean
}

/** Sort all group members for the unified member menu: running -> unread -> error -> idle (stable within buckets, D156). */
export function sortGroupMenuMembers(members: readonly GroupMemberMenuItem[]): readonly GroupMemberMenuItem[] {
  return [...members].sort((a, b) => {
    const rank = (m: GroupMemberMenuItem): number => (m.running ? 0 : m.hasUnread === true ? 1 : m.hasError ? 2 : 3)
    return rank(a) - rank(b)
  })
}

export interface GroupMemberMenuProps {
  readonly menuId: string
  readonly source: 'rail' | 'room-header' | 'focus-header'
  readonly members: readonly GroupMemberMenuItem[]
  readonly selectedChatId?: string
  readonly duplicateBotNames?: ReadonlySet<string>
  /** Compact pill label (e.g. `5 人` or `成员 5`) paired with a trailing chevron icon. */
  readonly triggerLabel?: ReactNode
  /** Optional custom trigger interior (used by Focus Direct View header `[Avatar] Name ▾`). */
  readonly triggerContent?: ReactNode
  readonly triggerAriaLabel: string
  readonly triggerTitle?: string
  readonly triggerStyle?: CSSProperties
  readonly triggerClassName?: string
  readonly triggerDataAttrs?: Readonly<Record<string, string | undefined>>
  readonly menuDataAttrs?: Readonly<Record<string, string | undefined>>
  /** Open on hover in addition to click (true for left rail & room top bar; false for focus header). */
  readonly openOnHover?: boolean
  /** Render the compact `组成员` heading row at the top of the menu surface. */
  readonly showHeading?: boolean
  readonly onSelectMember: (member: GroupMemberMenuItem) => void
  /** Optional `@` quick-mention action for overflowed members in the Group Room header menu (2.1.2 B). */
  readonly onMentionMember?: (member: GroupMemberMenuItem) => void
  readonly t: PanelTranslate
}

export const GroupMemberMenu = memo(function GroupMemberMenu({
  menuId,
  source,
  members,
  selectedChatId,
  duplicateBotNames,
  triggerLabel,
  triggerContent,
  triggerAriaLabel,
  triggerTitle,
  triggerStyle,
  triggerClassName,
  triggerDataAttrs,
  menuDataAttrs,
  openOnHover = false,
  showHeading = true,
  onSelectMember,
  onMentionMember,
  t,
}: GroupMemberMenuProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ readonly top: number; readonly left: number }>({ top: 0, left: 0 })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /** D113 A2: Track whether the menu was opened by hover so a subsequent click pins it open instead of closing it. */
  const openedByHoverRef = useRef(false)

  const sortedMembers = useMemo(() => sortGroupMenuMembers(members), [members])

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== undefined) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = undefined
    }
  }, [])

  const scheduleClose = useCallback(() => {
    if (!openOnHover || !openedByHoverRef.current) return
    cancelClose()
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = undefined
      openedByHoverRef.current = false
      setOpen(false)
    }, 150)
  }, [cancelClose, openOnHover])

  useEffect(() => () => { cancelClose() }, [cancelClose])

  const computeCoords = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect === undefined) return { top: 0, left: 0 }
    const menuW = 240
    const estimatedH = Math.min(316, sortedMembers.length * 32 + (showHeading ? 36 : 12))
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800
    const left = Math.max(8, Math.min(rect.left, vw - menuW - 8))
    const belowTop = rect.bottom + 4
    const top = belowTop + estimatedH > vh - 8
      ? Math.max(8, rect.top - estimatedH - 4)
      : belowTop
    return { top, left }
  }, [showHeading, sortedMembers.length])

  const openMenu = useCallback((viaHover = false) => {
    cancelClose()
    setCoords(computeCoords())
    if (!open) openedByHoverRef.current = viaHover
    setOpen(true)
  }, [cancelClose, computeCoords, open])

  const closeMenu = useCallback((returnFocus = false) => {
    cancelClose()
    openedByHoverRef.current = false
    setOpen(false)
    if (returnFocus) {
      requestAnimationFrame(() => { triggerRef.current?.focus() })
    }
  }, [cancelClose])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target
      if (target instanceof Node) {
        if (triggerRef.current?.contains(target) === true) return
        if (menuRef.current?.contains(target) === true) return
      }
      setOpen(false)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeMenu(true)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [closeMenu, open])

  const headingText = t('railGroupMembersHeading')

  const menuEl = open ? (
    <div
      ref={menuRef}
      style={{ position: 'fixed', zIndex: 1200, top: coords.top, left: coords.left }}
      onMouseEnter={openOnHover ? cancelClose : undefined}
      onMouseLeave={openOnHover ? scheduleClose : undefined}
      onClick={(e) => { e.stopPropagation() }}
    >
      <MenuSurface
        compact
        role="menu"
        aria-label={triggerAriaLabel}
        style={styles.menuSurface}
        data-group-member-menu={menuId}
        data-group-member-menu-source={source}
        data-group-member-menu-component="shared"
        {...menuDataAttrs}
      >
        {showHeading ? (
          <div style={styles.menuHeading} data-group-member-menu-heading="">
            {headingText}
          </div>
        ) : null}
        {sortedMembers.map((member) => {
          const avatarState = member.running ? 'running' : member.hasError ? 'error' : 'idle'
          const isSelected = selectedChatId === member.chatId
          const isDupName = duplicateBotNames?.has(member.name.trim().toLowerCase()) === true
          const displayLabel = isDupName && member.cwd !== ''
            ? `${member.name} (${shortenDisplayPath(member.cwd)})`
            : member.name
          const hoverTitle = member.cwd !== ''
            ? `${member.name} · ${member.cwd}` // lint-allow: plain-text-dot
            : member.name
          const isUnread = !member.running && !member.hasError && member.hasUnread === true
          const statusText = member.running
            ? t('railAvatarOverflowStatusRunning')
            : member.hasError
              ? t('railAvatarOverflowStatusError')
              : isUnread
                ? t('roomMemberUnreadStatus')
                : t('railAvatarOverflowStatusIdle')
          const statusColor = member.running
            ? 'var(--dsw-alias-state-business-primary)'
            : member.hasError
              ? 'var(--dsw-alias-state-error-primary)'
              : isUnread
                ? 'var(--dsw-alias-state-success-primary)'
                : 'var(--dsw-alias-label-tertiary)'
          return (
            <div key={member.chatId} style={styles.menuItemRow}>
              <button
                type="button"
                role="menuitem"
                className="acp-overflow-member-btn"
                style={{
                  ...styles.menuItem,
                  ...(isSelected ? { background: 'var(--dsw-alias-interactive-bg-selected)' } : {}),
                }}
                data-group-member-menu-item={member.chatId}
                data-group-member-state={avatarState}
                data-group-member-unread={isUnread ? member.chatId : undefined}
                aria-current={isSelected ? 'true' : undefined}
                title={hoverTitle}
                onClick={(e) => {
                  e.stopPropagation()
                  setOpen(false)
                  onSelectMember(member)
                }}
              >
                <span style={styles.menuItemLead}>
                  <BotAvatar
                    botId={member.botId}
                    chatId={member.chatId}
                    name={member.name}
                    avatar={member.avatar}
                    size={18}
                    badge={avatarState}
                    still
                  />
                  <span style={{ ...styles.menuItemName, ...(isSelected ? { fontWeight: 600 } : {}) }}>
                    {displayLabel}
                  </span>
                </span>
                <span style={{ ...styles.menuItemStatus, color: statusColor }}>{statusText}</span>
              </button>
              {onMentionMember !== undefined ? (
                <button
                  type="button"
                  className="acp-overflow-member-btn"
                  style={styles.mentionBtn}
                  data-group-member-menu-mention={member.chatId}
                  aria-label={`@${member.name}`}
                  title={`@${member.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    setOpen(false)
                    onMentionMember(member)
                  }}
                >
                  @
                </button>
              ) : null}
            </div>
          )
        })}
      </MenuSurface>
    </div>
  ) : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName ?? 'acp-context-trigger'}
        style={triggerStyle ?? styles.defaultTrigger}
        data-group-member-menu-trigger={menuId}
        data-group-member-menu-source={source}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={triggerAriaLabel}
        title={triggerTitle}
        onMouseEnter={openOnHover ? () => { openMenu(true) } : undefined}
        onMouseLeave={openOnHover ? scheduleClose : undefined}
        onClick={(e) => {
          e.stopPropagation()
          if (open && openedByHoverRef.current) {
            // D113 A2: Clicking a hover-opened menu pins it open instead of closing it immediately.
            openedByHoverRef.current = false
            cancelClose()
            return
          }
          if (open) {
            closeMenu(false)
          } else {
            openMenu(false)
          }
        }}
        {...triggerDataAttrs}
      >
        {triggerContent !== undefined ? (
          triggerContent
        ) : (
          <>
            <span>{triggerLabel}</span>
            <IconChevronDownOutlineRegular size={11} />
          </>
        )}
      </button>
      {menuEl !== null && typeof document !== 'undefined' ? createPortal(menuEl, document.body) : menuEl}
    </>
  )
})

const styles: Record<string, CSSProperties> = {
  defaultTrigger: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    height: 18,
    padding: '0 6px',
    borderRadius: 999,
    border: '0.5px solid var(--dsw-alias-border-l2)',
    background: 'var(--dsw-alias-bg-layer-2)',
    color: 'var(--dsw-alias-label-secondary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '16px',
    fontVariantNumeric: 'tabular-nums',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  },
  menuSurface: {
    minWidth: 216,
    maxWidth: 276,
    maxHeight: 308,
    overflowY: 'auto',
    padding: 4,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  menuHeading: {
    padding: '4px 8px 6px',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    lineHeight: '14px',
    color: 'var(--dsw-alias-label-tertiary)',
    borderBottom: '0.5px solid var(--dsw-alias-border-l1)',
    marginBottom: 2,
  },
  menuItemRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    width: '100%',
    minWidth: 0,
  },
  menuItem: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flex: '1 1 auto',
    minWidth: 0,
    padding: '5px 8px',
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--dsw-alias-label-primary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_SMALL,
    lineHeight: '18px',
    textAlign: 'left',
    cursor: 'pointer',
  },
  mentionBtn: {
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 24,
    height: 24,
    padding: 0,
    border: 'none',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--dsw-alias-label-tertiary)',
    fontFamily: 'inherit',
    fontSize: FONT_SIZE_MICRO,
    fontWeight: 500,
    cursor: 'pointer',
  },
  menuItemLead: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
    overflow: 'hidden',
    flex: '1 1 auto',
  },
  menuItemName: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  menuItemStatus: {
    flex: 'none',
    fontSize: FONT_SIZE_MICRO,
    lineHeight: '16px',
    whiteSpace: 'nowrap',
  },
}
