/**
 * Pure, browser-safe `@mention` masking and parsing for D100 Group Rooms.
 * Shared verbatim between the Host (`bot-group-store.ts` / `pool.ts`) and Client (`GroupRoomView.tsx`)
 * with zero `node:*` imports.
 *
 * Security & semantics (D100 Round-3, Orca `bot-group-mentions.ts` pattern):
 * - Equal-length space masking preserves 1:1 character offsets while suppressing `@` inside:
 *   fenced code blocks (``` / ~~~), Markdown blockquotes (`>`), inline code spans (`...`),
 *   quoted text (`"..."`, `'...'` at token boundary, `“...”`, `‘...’`, `「...」`, `『...』`),
 *   and `@path` / `@scope/pkg` tokens (`@/a/b`, `@./a`, `@../b`, `@~/a`, `@types/react`).
 * - Flags an unrecognized `@word` in the **leading** mention cluster at start-of-message via
 *   `unknownLeadingMention` so typos like `@Tpyo` never silently route to the Main Bot,
 *   while mid-body unknown `@` tokens stay inert plain text.
 * - Strictly declarative token lookup; never executes or strips commands.
 *
 * @module dsh-acp-resume/room-mentions
 */

/** Candidate descriptor passed to {@link parseRoomMentions}. */
export interface MentionCandidate {
  readonly chatId: string
  readonly name: string
  readonly botId?: string
}

/** Result of parsing explicit `@` mentions from a user room post. */
export interface ParsedMentions {
  readonly chatIds: readonly string[]
  readonly names: readonly string[]
  /** First unrecognized `@token` found in the leading mention cluster at start of message (D100 Round-3). */
  readonly unknownLeadingMention?: string
}

/** Check whether the character immediately before `@` is a valid mention boundary. */
function isMentionLeadingBoundary(ch: string | undefined): boolean {
  if (ch === undefined) return true
  return /[\s,，;；:：(（\[【{「『“‘"'\n\r\t]/.test(ch)
}

/** Check whether the character immediately after a matched candidate name is a valid boundary. */
function isMentionTrailingBoundary(ch: string | undefined): boolean {
  if (ch === undefined) return true
  return /[\s,，.。!！?？;；:：)）\]】}」』”’"'\n\r\t]/.test(ch)
}

/**
 * Replace non-mention regions with equal-length spaces while preserving `\n` so
 * character offsets stay 1:1 with the original string.
 */
export function maskNonMentionRegions(text: string): string {
  const buf = text.split('')
  const maskRange = (start: number, end: number): void => {
    for (let idx = start; idx < end; idx += 1) {
      if (buf[idx] !== '\n' && buf[idx] !== '\r') buf[idx] = ' '
    }
  }

  // Pass 1 & 2: line-based fenced code blocks (``` / ~~~) and `>` blockquotes.
  let lineStart = 0
  let activeFenceChar: '`' | '~' | undefined
  let activeFenceLen = 0
  while (lineStart <= text.length) {
    const nl = text.indexOf('\n', lineStart)
    const lineEnd = nl === -1 ? text.length : nl
    const line = text.slice(lineStart, lineEnd)
    const fenceMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line)
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!
      const ch = marker[0] as '`' | '~'
      const rest = line.slice(fenceMatch[0].length)
      // CommonMark: backtick fence info strings cannot contain backticks (so ```code``` on one line is inline code, not a fence opener).
      const isInlineSameLine = (ch === '`' && rest.includes('`')) || (ch === '~' && rest.includes(marker))
      if (activeFenceChar === undefined) {
        if (!isInlineSameLine) {
          activeFenceChar = ch
          activeFenceLen = marker.length
          maskRange(lineStart, lineEnd)
        }
      } else if (activeFenceChar === ch && marker.length >= activeFenceLen && rest.trim() === '') {
        activeFenceChar = undefined
        activeFenceLen = 0
        maskRange(lineStart, lineEnd)
      } else {
        maskRange(lineStart, lineEnd)
      }
    } else if (activeFenceChar !== undefined) {
      maskRange(lineStart, lineEnd)
    } else if (/^[ ]{0,3}>/.test(line)) {
      maskRange(lineStart, lineEnd)
    }
    if (nl === -1) break
    lineStart = nl + 1
  }

  // Pass 3: inline code spans (`...` / ``...``) on non-masked characters (O(n) per line via noCloseTicks cache).
  let i = 0
  const noCloseTicksOnLine = new Set<number>()
  while (i < buf.length) {
    if (buf[i] === '\n') {
      noCloseTicksOnLine.clear()
      i += 1
      continue
    }
    if (buf[i] === '`') {
      let ticks = 0
      while (i + ticks < buf.length && buf[i + ticks] === '`') ticks += 1
      if (!noCloseTicksOnLine.has(ticks)) {
        let j = i + ticks
        let foundClose = -1
        while (j < buf.length) {
          if (buf[j] === '\n') break
          if (buf[j] === '`') {
            let closeTicks = 0
            while (j + closeTicks < buf.length && buf[j + closeTicks] === '`') closeTicks += 1
            if (closeTicks === ticks) {
              foundClose = j + closeTicks
              break
            }
            j += closeTicks
            continue
          }
          j += 1
        }
        if (foundClose !== -1) {
          maskRange(i, foundClose)
          i = foundClose
          continue
        }
        noCloseTicksOnLine.add(ticks)
      }
      i += ticks
      continue
    }
    i += 1
  }

  // Pass 4: quoted text (`"..."`, `'...'`, `“...”`, `‘...’`, `「...」`, `『...』`), O(n) per line via noCloseOnLine cache.
  // Contraction apostrophes (`don't`, `it's`, `don’t`) with ASCII letters on both sides never open OR close single quotes.
  const quotePairs: Readonly<Record<string, string>> = {
    '"': '"',
    '\'': '\'',
    '“': '”',
    '‘': '’',
    '「': '」',
    '『': '』',
  }
  const isContractionApostrophe = (pos: number): boolean => (
    pos > 0
    && pos + 1 < buf.length
    && /[A-Za-z]/.test(buf[pos - 1]!)
    && /[A-Za-z]/.test(buf[pos + 1]!)
  )
  const noCloseQuoteOnLine = new Set<string>()
  i = 0
  while (i < buf.length) {
    const open = buf[i]!
    if (open === '\n') {
      noCloseQuoteOnLine.clear()
      i += 1
      continue
    }
    const close = quotePairs[open]
    if (close !== undefined && !noCloseQuoteOnLine.has(open)) {
      const prev = i > 0 ? buf[i - 1] : undefined
      // Avoid treating apostrophes inside English contractions (`don't`, `it’s`) as opening single quotes.
      const isSingleQuote = open === '\'' || open === '‘'
      const validOpen = !isSingleQuote || prev === undefined || /[\s,，;；:：(（\[【{\n\r\t]/.test(prev)
      if (validOpen) {
        let j = i + 1
        let closeIdx = -1
        while (j < buf.length) {
          if (buf[j] === '\n') break
          if (buf[j] === '\\' && open === close) { j += 2; continue }
          if (buf[j] === close) {
            if ((close === '\'' || close === '’') && isContractionApostrophe(j)) {
              j += 1
              continue
            }
            closeIdx = j + 1
            break
          }
          j += 1
        }
        if (closeIdx !== -1) {
          maskRange(i, closeIdx)
          i = closeIdx
          continue
        }
        noCloseQuoteOnLine.add(open)
      }
    }
    i += 1
  }

  // Pass 5: `@path` (`@/a/b`, `@./a`, `@../b`, `@~/a`) and `@scope/pkg` (`@types/react`) tokens.
  const maskedBeforePaths = buf.join('')
  const pathPattern = /@(?:\.\.?\/|~\/|\/|[A-Za-z0-9_.-]+\/)[^\s,，;；:：)）\]】}」』"'\n\r\t]*/g
  let match: RegExpExecArray | null
  while ((match = pathPattern.exec(maskedBeforePaths)) !== null) {
    const start = match.index
    const prev = start > 0 ? maskedBeforePaths[start - 1] : undefined
    if (isMentionLeadingBoundary(prev)) {
      maskRange(start, start + match[0].length)
    }
  }

  return buf.join('')
}

/** One handoff proposal detected from a Bot reply's `@<PeerName>` mention (D104). */
export interface ReplyHandoffProposal {
  readonly targetChatId: string
  readonly targetName: string
  /** Concise one-line handoff intent extracted from the sentence containing `@<PeerName>` (<= ~60 chars). */
  readonly intent: string
}

function cleanHandoffIntent(raw: string, targetName: string, maxChars: number): string {
  // Strip leading list markers / headings / quote markers and strip the `@<targetName>` token itself.
  let s = raw
    .replace(/^[ \t]*(?:[-*+]|\d+[.、)）]|#{1,6})\s+/, '')
    .trim()
  const escaped = targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  s = s.replace(new RegExp(`@${escaped}(?=[\\s,，.。!！?？;；:：)）\\]】}」』”’"']|$)`, 'i'), '').trim()
  // Trim redundant leading/trailing connectors after removing `@Name` (e.g. `请  接手：` -> `接手…`).
  s = s
    .replace(/^(?:请|让|麻烦|交由|交给|由)?\s*(?:[,，:：;；—–-]+\s*)*/, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(s)
  if (chars.length <= maxChars) return s
  return `${chars.slice(0, maxChars).join('')}…`
}

function extractSentenceAround(text: string, startIdx: number, endIdx: number): string {
  // Bound to the single line first, then narrow to sentence punctuation around the mention.
  const lineStart = text.lastIndexOf('\n', startIdx) + 1
  const nextNl = text.indexOf('\n', endIdx)
  const lineEnd = nextNl === -1 ? text.length : nextNl
  const line = text.slice(lineStart, lineEnd)
  const relStart = startIdx - lineStart
  const relEnd = endIdx - lineStart

  let sentStart = 0
  for (let i = relStart - 1; i >= 0; i -= 1) {
    const ch = line[i]!
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === ';' || ch === '!' || ch === '?') {
      sentStart = i + 1
      break
    }
    if (ch === '.' && (i + 1 >= line.length || /\s/.test(line[i + 1]!))) {
      sentStart = i + 1
      break
    }
  }
  let sentEnd = line.length
  for (let i = relEnd; i < line.length; i += 1) {
    const ch = line[i]!
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；' || ch === ';' || ch === '!' || ch === '?') {
      sentEnd = i + 1
      break
    }
    if (ch === '.' && (i + 1 >= line.length || /\s/.test(line[i + 1]!))) {
      sentEnd = i + 1
      break
    }
  }
  return line.slice(sentStart, sentEnd).trim()
}

/**
 * Detect peer handoff proposals inside a Bot reply using the exact same masking & matching
 * rules as {@link parseRoomMentions} (fenced code blocks, blockquotes, inline code, quoted
 * strings, and `@path`/`@scope/pkg` tokens NEVER trigger handoff proposals).
 * Never proposes a handoff to `authorChatId` itself.
 */
export function extractReplyHandoffProposals(
  text: string,
  authorChatId: string,
  candidates: readonly MentionCandidate[],
  maxIntentChars = 60,
): readonly ReplyHandoffProposal[] {
  if (text === '' || candidates.length === 0) return []
  const masked = maskNonMentionRegions(text)
  const sorted = [...candidates]
    .filter(c => c.chatId !== authorChatId && c.name.trim() !== '')
    .sort((a, b) => b.name.length - a.name.length)
  if (sorted.length === 0) return []
  const candidateLower = sorted.map(c => ({ candidate: c, lower: c.name.toLowerCase(), len: c.name.length }))

  const proposals: ReplyHandoffProposal[] = []
  const seen = new Set<string>()
  let i = 0
  while (i < masked.length) {
    if (masked[i] !== '@') {
      i += 1
      continue
    }
    const prev = i > 0 ? masked[i - 1] : undefined
    if (!isMentionLeadingBoundary(prev)) {
      i += 1
      continue
    }
    const afterAt = i + 1
    let matched: { readonly candidate: MentionCandidate; readonly len: number } | undefined
    for (const item of candidateLower) {
      if (afterAt + item.len > masked.length) continue
      if (masked.slice(afterAt, afterAt + item.len).toLowerCase() === item.lower) {
        if (isMentionTrailingBoundary(masked[afterAt + item.len])) {
          matched = { candidate: item.candidate, len: item.len }
          break
        }
      }
    }
    if (matched !== undefined) {
      const endIdx = afterAt + matched.len
      if (!seen.has(matched.candidate.chatId)) {
        seen.add(matched.candidate.chatId)
        const sentence = extractSentenceAround(text, i, endIdx)
        proposals.push({
          targetChatId: matched.candidate.chatId,
          targetName: matched.candidate.name,
          intent: cleanHandoffIntent(sentence, matched.candidate.name, maxIntentChars),
        })
      }
      i = endIdx
    } else {
      i = afterAt
    }
  }
  return proposals
}

/** Parse explicit `@name` mentions from a user room post. */
export function parseRoomMentions(text: string, candidates: readonly MentionCandidate[]): ParsedMentions {
  if (text === '') return { chatIds: [], names: [] }
  const masked = maskNonMentionRegions(text)
  const sorted = [...candidates]
    .filter(c => c.name.trim() !== '')
    .sort((a, b) => b.name.length - a.name.length)
  const candidateLower = sorted.map(c => ({ candidate: c, lower: c.name.toLowerCase(), len: c.name.length }))

  const matchCandidateAt = (afterAt: number): { readonly candidate: MentionCandidate; readonly len: number } | undefined => {
    for (const item of candidateLower) {
      if (afterAt + item.len > masked.length) continue
      if (masked.slice(afterAt, afterAt + item.len).toLowerCase() === item.lower) {
        const nextChar = masked[afterAt + item.len]
        if (isMentionTrailingBoundary(nextChar)) {
          return { candidate: item.candidate, len: item.len }
        }
      }
    }
    return undefined
  }

  // Check leading mention cluster at start of message for unknown `@word` typos.
  let unknownLeadingMention: string | undefined
  let leadPos = 0
  while (leadPos < text.length && /\s/.test(text[leadPos]!)) leadPos += 1
  while (leadPos < masked.length && masked[leadPos] === '@') {
    const afterAt = leadPos + 1
    const hit = matchCandidateAt(afterAt)
    if (hit !== undefined) {
      leadPos = afterAt + hit.len
      while (leadPos < masked.length && /[\s,，;；:：]/.test(masked[leadPos]!)) leadPos += 1
      continue
    }
    const tokenMatch = /^([^\s,，.。!！?？;；:：)）\]】}」』"'/`]+)/.exec(masked.slice(afterAt))
    if (tokenMatch !== null && tokenMatch[1] !== '') {
      unknownLeadingMention = tokenMatch[1]!
    }
    break
  }

  if (candidateLower.length === 0) {
    return unknownLeadingMention === undefined ? { chatIds: [], names: [] } : { chatIds: [], names: [], unknownLeadingMention }
  }

  const matchedIds: string[] = []
  const matchedNames: string[] = []
  const seen = new Set<string>()

  let i = 0
  while (i < masked.length) {
    if (masked[i] !== '@') {
      i += 1
      continue
    }
    const prev = i > 0 ? masked[i - 1] : undefined
    if (!isMentionLeadingBoundary(prev)) {
      i += 1
      continue
    }
    const afterAt = i + 1
    const hit = matchCandidateAt(afterAt)
    if (hit !== undefined) {
      if (!seen.has(hit.candidate.chatId)) {
        seen.add(hit.candidate.chatId)
        matchedIds.push(hit.candidate.chatId)
        matchedNames.push(hit.candidate.name)
      }
      i = afterAt + hit.len
    } else {
      i = afterAt
    }
  }
  return unknownLeadingMention === undefined
    ? { chatIds: matchedIds, names: matchedNames }
    : { chatIds: matchedIds, names: matchedNames, unknownLeadingMention }
}
