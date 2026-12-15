/**
 * Deterministic Bot Avatar (5x5 symmetric geometric SVG identicon + optional emoji override)
 * and Orca-style bottom-right cutout status badge (D109 S3).
 *
 * Hard invariants:
 * - Zero external dependencies; pure deterministic SVG from `botId` (fallback `chatId`/`name`).
 * - Palette avoids semantic red / green / pure amber so avatar hues never collide with status colors.
 * - Idle state draws ZERO badge DOM nodes; actionable states (`running` / `needs-you` / `error`)
 *   draw a cutout corner badge so row hover/selected fills show cleanly through the gap.
 * - Honors D56: `still={true}` (left rail / static headers) renders zero CSS animations.
 *
 * @module dsh-acp-resume/client/bot-avatar
 */

import { memo, useMemo, type CSSProperties, type ReactNode } from 'react'
import { FONT_SIZE_MICRO, FONT_SIZE_SECONDARY } from './panel-chrome.tsx'

/** Low-saturation hues harmonized with DSH light & dark surfaces (avoiding semantic red/green/amber). */
const IDENTICON_PALETTE: readonly string[] = [
  '#4F6BED', // indigo
  '#6E56CF', // violet
  '#3B82C4', // slate blue
  '#2F8F9D', // teal
  '#7C5CBF', // amethyst
  '#4C7BD9', // cobalt
  '#5A67A8', // periwinkle
  '#8B5E83', // plum
]

/** Curated single-emoji options offered in Bot create/settings modals (clearing falls back to identicon). */
export const BOT_AVATAR_EMOJI_PRESETS: readonly string[] = [
  '🏗️', '🔍', '🛠️', '🧪', '📐', '🧭',
  '📦', '🚀', '🛡️', '⚡', '📚', '🎯',
]

export type BotAvatarBadgeKind = 'idle' | 'running' | 'needs-you' | 'error'

export interface BotIdenticonSpec {
  readonly color: string
  readonly bgTint: string
  /** 25 booleans representing a 5x5 horizontally symmetric matrix (row-major). */
  readonly cells: readonly boolean[]
  /** Deterministic hex signature for testing & uniqueness assertions. */
  readonly signature: string
}

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/**
 * Pure deterministic 5x5 symmetric identicon generator keyed by `botId` (S3):
 * - Same `botId` always produces the exact same color & 5x5 cell pattern.
 * - Forked Bots receive a new `botId`, automatically producing a visually distinct identicon.
 * - Guarantees at least 6 filled cells so no avatar ever renders blank.
 */
export function botIdenticonSpec(seed: string): BotIdenticonSpec {
  const key = seed.trim() || 'bot'
  const h1 = fnv1a32(key, 0x811c9dc5)
  const h2 = fnv1a32(`${key}#v1`, 0x9e3779b9)
  const color = IDENTICON_PALETTE[h1 % IDENTICON_PALETTE.length]!
  const bgTint = `${color}1F` // ~12% alpha

  // Fill cols 0..2 per row (15 bits), mirror col 3 = col 1, col 4 = col 0.
  const bits = ((h1 >>> 3) ^ (h2 << 1)) >>> 0
  const half: boolean[][] = []
  let filled = 0
  for (let r = 0; r < 5; r += 1) {
    const row: boolean[] = []
    for (let c = 0; c < 3; c += 1) {
      const bitIdx = r * 3 + c
      const on = ((bits >>> bitIdx) & 1) === 1
      row.push(on)
      if (on) filled += c === 2 ? 1 : 2
    }
    half.push(row)
  }
  // Guarantee visual balance (>= 6 filled cells, never empty or single-dot).
  if (filled < 6) {
    half[1]![1] = true
    half[2]![2] = true
    half[3]![1] = true
    half[2]![1] = true
  }
  const cells: boolean[] = []
  let sigBits = 0
  for (let r = 0; r < 5; r += 1) {
    const row = half[r]!
    const full = [row[0]!, row[1]!, row[2]!, row[1]!, row[0]!]
    for (let c = 0; c < 5; c += 1) {
      const on = full[c]!
      cells.push(on)
      if (c < 3 && on) sigBits |= 1 << (r * 3 + c)
    }
  }
  const signature = `${h1 % IDENTICON_PALETTE.length}:${sigBits.toString(16).padStart(4, '0')}`
  return { color, bgTint, cells, signature }
}

/** Normalize an optional emoji avatar override (empty string -> undefined). */
export function normalizeAvatarEmoji(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  // Reject HTML/control chars; cap to 16 code units (covers compound ZWJ/skin-tone emoji).
  if (/[<>&"'\u0000-\u001f\u007f]/.test(trimmed)) return undefined
  return trimmed.length > 16 ? undefined : trimmed
}

export interface BotAvatarProps {
  readonly botId?: string
  readonly chatId?: string
  readonly name: string
  readonly avatar?: string
  readonly size?: number
  readonly badge?: BotAvatarBadgeKind
  /** Disable spinner animation in static rails/headers (D56). */
  readonly still?: boolean
  /** D124 Plan C: Enable 2s in-phase pure-opacity breathing on the running corner dot (capped ≤4 visible running cards). */
  readonly breathe?: boolean
  readonly style?: CSSProperties
  readonly title?: string
}

const BADGE_BG: Record<Exclude<BotAvatarBadgeKind, 'idle'>, string> = {
  running: 'var(--dsw-alias-state-business-primary, #3B82F6)',
  'needs-you': 'var(--dsw-alias-state-warn-primary)',
  error: 'var(--dsw-alias-state-error-primary, #DC2626)',
}

export const BotAvatar = memo(function BotAvatar({
  botId,
  chatId,
  name,
  avatar,
  size = 20,
  badge = 'idle',
  still = false,
  breathe = false,
  style,
  title,
}: BotAvatarProps): ReactNode {
  const seed = (botId !== undefined && botId.trim() !== '' ? botId : chatId) ?? name
  const emoji = normalizeAvatarEmoji(avatar)
  const spec = emoji === undefined ? botIdenticonSpec(seed) : undefined
  const showBadge = badge !== 'idle'
  const shouldBreathe = badge === 'running' && breathe && !still
  const badgeSize = size <= 18 ? 8 : 11
  const cutoutRadius = Math.round(badgeSize / 2) + 2
  // D124 Plan C: Lock every breathing dot to the same global 2000ms phase via a one-shot negative delay
  // so multiple cards mounting at staggered times pulse strictly in-phase with zero JS per frame.
  const breathDelay = useMemo(
    () => (shouldBreathe ? `-${Math.floor(Date.now() % 2000)}ms` : undefined),
    [shouldBreathe],
  )

  const wrapperStyle: CSSProperties = {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: size,
    height: size,
    flex: 'none',
    verticalAlign: 'middle',
    ...style,
  }

  const faceStyle: CSSProperties = {
    width: size,
    height: size,
    borderRadius: '50%',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    background: spec !== undefined ? spec.bgTint : 'var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1))',
    border: '0.5px solid var(--dsw-alias-border-l2)',
    boxSizing: 'border-box',
    // Orca `botAvatarBadgeCutout`: punch a transparent corner notch so row hover/selected fills show cleanly.
    ...(showBadge
      ? {
          WebkitMaskImage: `radial-gradient(circle at calc(100% - 2px) calc(100% - 2px), transparent ${cutoutRadius}px, #000 ${cutoutRadius + 0.5}px)`,
          maskImage: `radial-gradient(circle at calc(100% - 2px) calc(100% - 2px), transparent ${cutoutRadius}px, #000 ${cutoutRadius + 0.5}px)`,
        }
      : {}),
  }

  const badgeStyle: CSSProperties = {
    position: 'absolute',
    right: -1,
    bottom: -1,
    width: badgeSize,
    height: badgeSize,
    borderRadius: '50%',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: showBadge ? BADGE_BG[badge] : 'transparent',
    color: '#FFFFFF',
    fontWeight: 700,
    lineHeight: 1,
    pointerEvents: 'none',
    boxSizing: 'border-box',
  }

  return (
    <span
      style={wrapperStyle}
      title={title}
      data-bot-avatar-root=""
      data-bot-avatar-seed={seed}
      data-bot-avatar-sig={spec?.signature ?? `emoji:${emoji}`}
      aria-hidden={title === undefined ? 'true' : undefined}
    >
      <span style={faceStyle}>
        {emoji !== undefined ? (
          <span
            style={{
              fontSize: size <= 20 ? FONT_SIZE_MICRO : FONT_SIZE_SECONDARY,
              lineHeight: 1,
              userSelect: 'none',
            }}
            data-bot-avatar-emoji=""
          >
            {emoji}
          </span>
        ) : (
          <svg
            width={size}
            height={size}
            viewBox="0 0 7 7"
            shapeRendering="crispEdges"
            data-bot-avatar-svg=""
            aria-hidden="true"
          >
            {spec!.cells.map((on, idx) => {
              if (!on) return null
              const row = Math.floor(idx / 5)
              const col = idx % 5
              return (
                <rect
                  key={idx}
                  x={col + 1}
                  y={row + 1}
                  width={1}
                  height={1}
                  rx={0.18}
                  fill={spec!.color}
                />
              )
            })}
          </svg>
        )}
      </span>
      {showBadge ? (
        <span
          className={shouldBreathe ? 'acp-live-breath' : undefined}
          style={breathDelay === undefined ? badgeStyle : { ...badgeStyle, animationDelay: breathDelay }}
          data-bot-avatar-badge={badge}
          data-bot-avatar-badge-still={still ? '' : undefined}
          data-live-breath={shouldBreathe ? '' : undefined}
        >
          {badge === 'needs-you' ? (
            <svg width={badgeSize - 2} height={badgeSize - 2} viewBox="0 0 10 10" aria-hidden="true">
              <text x="5" y="8" textAnchor="middle" fill="#FFFFFF" fontSize="8" fontWeight="700">?</text>
            </svg>
          ) : badge === 'running' && !still && badgeSize >= 10 ? (
            <svg width={badgeSize - 2} height={badgeSize - 2} viewBox="0 0 12 12" aria-hidden="true">
              <circle cx="6" cy="6" r="4" fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1.8" />
              <path d="M6 2 A4 4 0 0 1 10 6" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          ) : null}
        </span>
      ) : null}
    </span>
  )
})
