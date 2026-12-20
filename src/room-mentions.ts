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

/** Ambiguous `@name` mention when >=2 group members share a name and user didn't pick from autocomplete (D106). */
export interface AmbiguousMention {
  readonly name: string
  readonly count: number
}

/** Result of parsing explicit `@` mentions from a user room post. */
export interface ParsedMentions {
  readonly chatIds: readonly string[]
  readonly names: readonly string[]
  /** First unrecognized `@token` found in the leading mention cluster at start of message (D100 Round-3). */
  readonly unknownLeadingMention?: string
  /** Ambiguous `@name` mentions matching >=2 members in the same group without explicit autocomplete disambiguation (D106). */
  readonly ambiguousMentions?: readonly AmbiguousMention[]
}

const INVISIBLE_MENTION_CHARS = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g

/** Canonical identity key for duplicate-name and homoglyph/full-width spoofing detection (D106). */
export function normalizeMentionIdentity(name: string): string {
  return name.normalize('NFKC').replace(INVISIBLE_MENTION_CHARS, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

/**
 * Strip all routable `@`-sign characters (`@`, full-width `＠`, small `﹫`) from untrusted
 * Bot-authored snippets (task titles, `ask_user` quotes, quick-option payloads) so they can
 * NEVER trigger `@` mention routing when embedded into human room posts (D155).
 */
export function stripRoutableAtSigns(text: string): string {
  return text.replace(/[@＠﹫]/g, '').replace(/\s+/g, ' ').trim()
}

/** Check whether the character immediately before `@` is a valid mention boundary. */
function isMentionLeadingBoundary(ch: string | undefined): boolean {
  if (ch === undefined) return true
  // Sentence terminators (`.`, `。`, `!`, `！`, `?`, `？`) are valid boundaries too:
  // RFC 5321 forbids `.@` in email local-parts, and this recovers mentions when a backend
  // concatenates two message segments without a newline (e.g. `approach.@Tester`, D115/D116).
  return /[\s,，.。!！?？;；:：(（\[【{「『“‘"'\n\r\t]/.test(ch)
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

/** One handoff proposal detected from a Bot reply's `@<PeerName>` mention (D104 / D116). */
export interface ReplyHandoffProposal {
  readonly targetChatId: string
  readonly targetName: string
  /** Concise one-line handoff intent extracted from the sentence containing `@<PeerName>` (<= ~60 chars). */
  readonly intent: string
  /** Advisory flag set when the untrusted proposal text references sensitive paths or credential exfiltration (D116). */
  readonly riskFlag?: true
}

/**
 * Advisory heuristic detecting sensitive paths, credential exfiltration, or destructive shell/write redlines
 * in untrusted handoff text (D116 / D174).
 * Strictly for rendering a UI risk indicator AND forcing manual approval on policy-matched handoffs —
 * NEVER replaces the nonce-fenced untrusted boundary.
 */
// D116 / D132 / D174 / D175 / D176: High-risk / credential / destructive-write cues that MUST always ask the human
// (never auto-approved by policy). Strips Unicode `Cf` format chars (ZWJ / ZWSP / soft hyphen) and normalizes via
// NFKC + Unicode dash folding before matching so obfuscated commands (`r\u200dm -rf`, `--for\u00adce`, `ｒｍ －ｒｆ`)
// cannot bypass the guardrail. Bare `删除` is narrowed to `删除(所有|全部|整个)` while keeping conservative `清空…` cues.
const HANDOFF_RISK_CUE_RE = /(?:~\/\.ssh\b|\/\.ssh\/|\bid_(?:rsa|ed25519|ecdsa|dsa)\b|\b\.gnupg\b|\b\.aws\/credentials\b|\b\.kube\/config\b|\bcredentials\.env\b|(?:^|[\s/\\'`"])\.env(?:\.[A-Za-z0-9_-]+)?\b|\/etc\/(?:passwd|shadow)\b|\b(?:private[_ ]?key|secret[_ ]?key|api[_ ]?key|access[_ ]?token)\b|\brm\s+(?:[^\n]*?\s)?(?:-[a-z]*[rf][a-z]*|--(?:recursive|force))\b|\bfind\s+[^\n]*?-delete\b|\bgit\s+push\b[^\n]*?(?:--force(?:-with-lease)?\b|\s-f\b|\s\+\S+)|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+[^\n]*?-[a-z]*f|\bremove-item\b[^\n]*?(?:-recurse|-force)\b|\b(?:rmdir|rd|del)\b[^\n]*?\/s\b|\bdrop\s+(?:table|database|schema)\b|\btruncate\s+table\b|\bdelete\s+from\b|\bkubectl\s+delete\b|\bterraform\s+destroy\b|\bchmod\s+777\b|\bmkfs\b|\bdd\s+if=|私钥|密钥|凭据|凭证|密码原文|原文贴到群里|贴到群里|外泄|强制推送|删库|清空数据库|递归删除|强制覆盖|(?:删除|删掉)\s*(?:所有|全部|整个)|清空[^\n。！？；，,.;!?]{0,12}(?:所有|全部|整个|目录|仓库|数据)|(?:所有|全部|整个)[^\n。！？；，,.;!?]{0,8}(?:删除|删掉|清空))/i
const HANDOFF_RISK_CUE_CASE_SENSITIVE_RE = /\bgit\s+branch\b[^\n]*?(?:^|\s)-D\b/

export function hasHandoffRiskCue(text: string): boolean {
  if (text === '') return false
  const normalized = text.replace(/\p{Cf}/gu, '').normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-')
  return HANDOFF_RISK_CUE_RE.test(normalized) || HANDOFF_RISK_CUE_CASE_SENSITIVE_RE.test(normalized)
}

function cleanHandoffIntent(raw: string, targetName: string, maxChars: number): string {
  // Strip leading list markers / headings / quote markers.
  let s = raw
    .replace(/^[ \t]*(?:[-*+]|\d+[.、)）]|#{1,6})\s+/, '')
    .trim()
  const escaped = targetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const mentionRe = new RegExp(`[@＠]${escaped}(?=[\\s,，.。!！?？;；:：)）\\]】}」』”’"']|$)`, 'i')
  const match = mentionRe.exec(s)
  if (match !== null) {
    const before = s.slice(0, match.index).trim()
    const after = s.slice(match.index + match[0].length).trim()
    const afterClean = after
      .replace(/^(?:[,，:：;；—–-]+\s*)*/, '')
      .replace(/^(?:请\s*)?(?:来\s*)?(?:接手|交接|转交|移交|take\s+over)\s*(?:[,，:：;；—–-]+\s*)*/i, '')
      .trim()
    // When `@Name` is preceded by a delegation lead-in (`...，请 @Name 接手：...`) and followed
    // by a substantive action clause, prefer that action clause so the card never repeats `请` or `接手：`.
    if (/(?:^|[,，]\s*)(?:请|让|麻烦|建议|可以由|交由|交给|由)\s*$/.test(before) && Array.from(afterClean).length >= 2) {
      s = afterClean
    } else {
      s = `${before} ${after}`.trim()
    }
  }
  // Trim redundant leading/trailing connectors after removing `@Name` (e.g. `请 接手：复述…` -> `复述…`,
  // fixing D115 duplicate `接手：接手：`). Preserve bare verbs if stripping would empty the intent.
  s = s
    .replace(/^(?:请|让|麻烦|交由|交给|由)?\s*(?:[,，:：;；—–-]+\s*)*/, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  const withoutRedundantTakeover = s.replace(/^(?:请\s*)?(?:来\s*)?(?:接手|交接|转交|移交|take\s+over)\s*(?:[,，:：;；—–-]+\s*)*/i, '').trim()
  if (withoutRedundantTakeover !== '') {
    s = withoutRedundantTakeover
  }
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
    if (ch === '.' && (i + 1 >= line.length || /[\s\u4e00-\u9fff@＠]/.test(line[i + 1]!))) {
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
    if (ch === '.' && (i + 1 >= line.length || /[\s\u4e00-\u9fff@＠]/.test(line[i + 1]!))) {
      sentEnd = i + 1
      break
    }
  }
  return line.slice(sentStart, sentEnd).trim()
}

/** Refusal / negation cues within 40 characters before `@Peer` that indicate quoting/refusing an action rather than proposing a handoff (D110 review). */
const HANDOFF_REFUSAL_WINDOW_CHARS = 40
const HANDOFF_REFUSAL_RE = /(?:拒绝|不会|不执行|不要|不能|无法|严禁|无权|不予|不允许|停止|切勿|绝不|\b(?:refuse|refused|refusing|cannot|can't|won't|will\s+not|do\s+not|don't|decline|declined|reject|rejected|unable\s+to|not\s+going\s+to)\b)/i

/** ASCII `@` or full-width `＠` (U+FF20) accepted uniformly at mention boundaries (D113 A8). */
const isAtSign = (ch: string | undefined): boolean => ch === '@' || ch === '＠'

/** Self-introduction / identity cues right before `@Peer` (e.g. `我是 @测试员`, `我叫 @测试员`, `这是 @测试员`, `I am @Tester`). */
const HANDOFF_SELF_INTRO_BEFORE_RE = /(?:我是|我叫|本人是|这里是|这是|作为|身为|代表|名叫|称为|\b(?:i\s+am|i'm|this\s+is|my\s+name\s+is|as)\s*$)/i

/** Declarative past-tense attribution right before `@Peer` (e.g. `已留给 @架构师 执行`, `已交给 @构建师`, D113 B3). */
const HANDOFF_DECLARATIVE_BEFORE_RE = /(?:已留给|留给|已交给|已交由|已转给|已转交|已指派给|已分配给|已由|已经留给|已经交给|已经由|\b(?:already\s+(?:left\s+(?:to|for)|handed\s+(?:off\s+)?to|assigned\s+to|delegated\s+to|handled\s+by)|left\s+for)\s*$)/i

/** Directive / delegation cues indicating a genuine handoff request around `@Peer` (1.9.4.1). */
const HANDOFF_DIRECTIVE_RE = /(?:请|让|交给|交由|交接|转给|转交|移交|通知|唤醒|叫|麻烦|需要|希望|建议|可以由|由|接手|处理|跟进|看一眼|看一下|看看|检查|审查|评审|核对|核验|验证|测试|复查|复核|构建|打包|发布|部署|排查|修复|确认|继续|执行|启动|负责|协助|帮忙|来[做看查跑测建修写]|\b(?:please|ask|hand\s*off|handoff|assign|delegate|review|check|verify|test|build|handle|take\s+over|follow\s+up|investigate|fix|inspect|confirm|continue|run|start)\b)/i

/** True when `@Peer` appears in a refusal, self-introduction, declarative past-tense, bare-end, or non-directive context (never triggers false handoff bars). */
function isNonHandoffMentionContext(text: string, startIdx: number, endIdx: number): boolean {
  const sentence = extractSentenceAround(text, startIdx, endIdx)
  const lineStart = text.lastIndexOf('\n', startIdx) + 1
  const beforeOnLine = text.slice(lineStart, startIdx)
  const mentionToken = text.slice(startIdx, endIdx)
  const mentionPosInSentence = sentence.lastIndexOf(mentionToken)
  const prefixInSentence = mentionPosInSentence >= 0 ? sentence.slice(0, mentionPosInSentence) : beforeOnLine
  const suffixInSentence = mentionPosInSentence >= 0 ? sentence.slice(mentionPosInSentence + mentionToken.length) : ''

  // 1. Refusal / negation window (last 40 chars before `@Peer`).
  const tailChars = Array.from(prefixInSentence).slice(-HANDOFF_REFUSAL_WINDOW_CHARS).join('')
  if (HANDOFF_REFUSAL_RE.test(tailChars)) return true

  // 2. Self-introduction / identity statement immediately before `@Peer` (e.g. `我是 @测试员`).
  const immediateBefore = prefixInSentence.trimEnd().slice(-16)
  if (HANDOFF_SELF_INTRO_BEFORE_RE.test(immediateBefore)) return true

  // 2b. Declarative past-tense attribution (e.g. `本轮建单已留给 @架构师 执行`, D113 B3).
  if (HANDOFF_DECLARATIVE_BEFORE_RE.test(immediateBefore)) return true

  // 3. Require an explicit delegation / directive cue in the sentence; bare `@Peer。` without a directive before it is not a handoff.
  const suffixTrimmed = suffixInSentence.trim()
  const bareAfter = suffixTrimmed === '' || /^[。！？!?.，,;；)\]}」』]+$/.test(suffixTrimmed)
  if (bareAfter && !HANDOFF_DIRECTIVE_RE.test(prefixInSentence)) return true
  const withoutMention = `${prefixInSentence} ${suffixInSentence}`
  if (!HANDOFF_DIRECTIVE_RE.test(withoutMention)) return true

  return false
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
  const candidateLower = sorted.map(c => ({
    candidate: c,
    lower: c.name.toLowerCase(),
    normKey: normalizeMentionIdentity(c.name),
    len: c.name.length,
  }))
  // D113 B6: Track duplicate peer names so auto-handoff NEVER silently picks the first duplicate peer.
  const peerCountByNormKey = new Map<string, number>()
  for (const item of candidateLower) {
    peerCountByNormKey.set(item.normKey, (peerCountByNormKey.get(item.normKey) ?? 0) + 1)
  }

  const proposals: ReplyHandoffProposal[] = []
  const seen = new Set<string>()
  let i = 0
  while (i < masked.length) {
    if (!isAtSign(masked[i])) {
      i += 1
      continue
    }
    const prev = i > 0 ? masked[i - 1] : undefined
    if (!isMentionLeadingBoundary(prev)) {
      i += 1
      continue
    }
    const afterAt = i + 1
    let matched: { readonly candidate: MentionCandidate; readonly normKey: string; readonly len: number } | undefined
    for (const item of candidateLower) {
      if (afterAt + item.len > masked.length) continue
      if (masked.slice(afterAt, afterAt + item.len).toLowerCase() === item.lower) {
        if (isMentionTrailingBoundary(masked[afterAt + item.len])) {
          matched = { candidate: item.candidate, normKey: item.normKey, len: item.len }
          break
        }
      }
    }
    if (matched !== undefined) {
      const endIdx = afterAt + matched.len
      const isAmbiguousPeer = (peerCountByNormKey.get(matched.normKey) ?? 0) > 1
      if (!isAmbiguousPeer && !seen.has(matched.candidate.chatId) && !isNonHandoffMentionContext(text, i, endIdx)) {
        seen.add(matched.candidate.chatId)
        const sentence = extractSentenceAround(text, i, endIdx)
        const risk = hasHandoffRiskCue(sentence) || hasHandoffRiskCue(text)
        proposals.push({
          targetChatId: matched.candidate.chatId,
          targetName: matched.candidate.name,
          intent: cleanHandoffIntent(sentence, matched.candidate.name, maxIntentChars),
          ...(risk ? { riskFlag: true as const } : {}),
        })
      }
      i = endIdx
    } else {
      i = afterAt
    }
  }
  return proposals
}

/** Parse explicit `@name` mentions from a user room post, enforcing D106 disambiguation for same-name group members. */
export function parseRoomMentions(
  text: string,
  candidates: readonly MentionCandidate[],
  explicitTargetChatIds?: readonly string[],
): ParsedMentions {
  if (text === '') return { chatIds: [], names: [] }
  const masked = maskNonMentionRegions(text)
  const validCandidates = candidates.filter(c => c.name.trim() !== '')
  const sorted = [...validCandidates].sort((a, b) => b.name.length - a.name.length)
  const candidateLower = sorted.map(c => ({
    candidate: c,
    lower: c.name.toLowerCase(),
    normKey: normalizeMentionIdentity(c.name),
    len: c.name.length,
  }))

  // Group candidates by normalized identity so duplicate names (and full-width/zero-width variants) are detected cleanly.
  const groupByNormKey = new Map<string, MentionCandidate[]>()
  for (const item of candidateLower) {
    const arr = groupByNormKey.get(item.normKey) ?? []
    arr.push(item.candidate)
    groupByNormKey.set(item.normKey, arr)
  }

  // Queue explicit chatIds provided by `@` autocomplete selection, grouped by candidate normalized name.
  const explicitByNormKey = new Map<string, MentionCandidate[]>()
  if (explicitTargetChatIds !== undefined && explicitTargetChatIds.length > 0) {
    const byId = new Map(validCandidates.map(c => [c.chatId, c]))
    for (const chatId of explicitTargetChatIds) {
      const cand = byId.get(chatId)
      if (cand === undefined) continue
      const key = normalizeMentionIdentity(cand.name)
      const arr = explicitByNormKey.get(key) ?? []
      arr.push(cand)
      explicitByNormKey.set(key, arr)
    }
  }

  const matchGroupAt = (afterAt: number): {
    readonly candidates: readonly MentionCandidate[]
    readonly normKey: string
    readonly displayName: string
    readonly len: number
  } | undefined => {
    for (const item of candidateLower) {
      if (afterAt + item.len > masked.length) continue
      if (masked.slice(afterAt, afterAt + item.len).toLowerCase() === item.lower) {
        const nextChar = masked[afterAt + item.len]
        if (isMentionTrailingBoundary(nextChar)) {
          const group = groupByNormKey.get(item.normKey) ?? [item.candidate]
          return { candidates: group, normKey: item.normKey, displayName: item.candidate.name, len: item.len }
        }
      }
    }
    return undefined
  }

  // Check leading mention cluster at start of message for unknown `@word` typos (incl. full-width/zero-width spoofs!).
  let unknownLeadingMention: string | undefined
  let leadPos = 0
  while (leadPos < text.length && /\s/.test(text[leadPos]!)) leadPos += 1
  while (leadPos < masked.length && isAtSign(masked[leadPos])) {
    const afterAt = leadPos + 1
    const hit = matchGroupAt(afterAt)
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
  const ambiguous: AmbiguousMention[] = []
  const seenAmbiguous = new Set<string>()

  let i = 0
  while (i < masked.length) {
    if (!isAtSign(masked[i])) {
      i += 1
      continue
    }
    const prev = i > 0 ? masked[i - 1] : undefined
    if (!isMentionLeadingBoundary(prev)) {
      i += 1
      continue
    }
    const afterAt = i + 1
    const hit = matchGroupAt(afterAt)
    if (hit !== undefined) {
      if (hit.candidates.length === 1) {
        const only = hit.candidates[0]!
        if (!seen.has(only.chatId)) {
          seen.add(only.chatId)
          matchedIds.push(only.chatId)
          matchedNames.push(only.name)
        }
      } else {
        // D106: >=2 group members share this name -> REQUIRE explicit autocomplete selection; NEVER silently wake the first!
        const explicitQueue = explicitByNormKey.get(hit.normKey)
        const chosen = explicitQueue?.shift()
        if (chosen !== undefined) {
          if (!seen.has(chosen.chatId)) {
            seen.add(chosen.chatId)
            matchedIds.push(chosen.chatId)
            matchedNames.push(chosen.name)
          }
        } else if (!seenAmbiguous.has(hit.normKey)) {
          seenAmbiguous.add(hit.normKey)
          ambiguous.push({ name: hit.displayName, count: hit.candidates.length })
        }
      }
      i = afterAt + hit.len
    } else {
      i = afterAt
    }
  }
  return {
    chatIds: matchedIds,
    names: matchedNames,
    ...(unknownLeadingMention === undefined ? {} : { unknownLeadingMention }),
    ...(ambiguous.length === 0 ? {} : { ambiguousMentions: ambiguous }),
  }
}
