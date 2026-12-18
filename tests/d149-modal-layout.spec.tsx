// @vitest-environment jsdom
/**
 * 2.1.7 Workbench Modal Layout & Overflow Hardening Mutations:
 * ① 8 KB long-term memory in BotSettingsModal defaults to collapsed preview + bounded modal shell
 *    (`max-height: min(85vh, 760px)`, scrollable body, pinned footer with visible save button).
 * ② Clicking 「展开全文」 expands full memory inside its own bounded inner scroll container without
 *    growing the modal; clicking 「收起」 folds it back.
 * ③ GroupSettingsModal with 10 members keeps member list internally scrollable and uses the same
 *    bounded modal shell so save button stays pinned in viewport.
 * ④ Long remoteSessionId renders middle-ellipsized (not overflowing width), exposes full ID on hover
 *    `title`, and copies the full ID via the copy button; purpose textarea has fixed rows + maxHeight.
 * ⑤ CreateBotModal, BotSettingsModal, CreateGroupModal, and GroupSettingsModal share the exact same
 *    modal dialog class, content class, and form body style skeleton.
 */

import { type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'

vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({
  Button: ({ children, variant: _v, size: _s, icon, ...rest }: Record<string, unknown> & { children?: ReactNode; icon?: ReactNode }) =>
    <button type="button" {...rest}>{icon}{children}</button>,
  IconCheckOutlineRegular: () => <svg data-icon="check" aria-hidden="true" />,
  IconChevronDownOutlineRegular: () => <svg data-icon="chevron-down" aria-hidden="true" />,
  IconCopyOutlineRegular: () => <svg data-icon="copy" aria-hidden="true" />,
  IconWarningOutlineRegular: () => <svg data-icon="warning" aria-hidden="true" />,
  Input: ({ icon: _i, ...rest }: Record<string, unknown> & { icon?: ReactNode }) => <span><input {...rest} /></span>,
  Menu: ({ open, anchor, children }: { open?: boolean; anchor?: ReactNode; children?: ReactNode }) => (
    <div>{anchor}{open ? <div role="menu">{children}</div> : null}</div>
  ),
  MenuItemButton: ({ children, onSelect, current: _c, disabledReason: _dr, ...rest }: Record<string, unknown> & { children?: ReactNode; onSelect?: () => void }) =>
    <button type="button" role="menuitem" onClick={onSelect} {...rest}>{children}</button>,
  Modal: ({ open, children, footer, className, contentClassName }: {
    open?: boolean
    children?: ReactNode
    footer?: ReactNode
    className?: string
    contentClassName?: string
  }) => open ? (
    <div role="dialog" data-modal="" className={className}>
      <div data-modal-content="" className={contentClassName}>
        <div data-modal-header="">Header</div>
        <div data-modal-body="">{children}</div>
      </div>
      <div data-modal-footer="">{footer}</div>
    </div>
  ) : null,
  Tag: ({ children, tone }: { children?: ReactNode; tone?: string }) => <span data-tag={tone ?? ''}>{children}</span>,
}))

import type { PanelBotProfile, PanelChat, PanelGroupRecord } from '../src/client/face.ts'
import { zh, type PanelCopyKey, type PanelTranslate } from '../src/client/locales.ts'
import {
  COMPACT_STYLE_ATTR,
  WORKBENCH_MODAL_CONTENT_CLASS,
  WORKBENCH_MODAL_DIALOG_CLASS,
} from '../src/client/panel-chrome.tsx'
import {
  BotSettingsModal,
  CreateBotModal,
  CreateGroupModal,
  formatMiddleEllipsis,
  GroupSettingsModal,
} from '../src/client/WorkbenchModals.tsx'

afterEach(() => { cleanup() })

const t: PanelTranslate = (key: PanelCopyKey, params?: Record<string, string | number>) => {
  let out = zh[key] as string
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) out = out.replaceAll(`{${k}}`, String(v))
  }
  return out
}

const sampleBot: PanelBotProfile = {
  id: 'bot-1',
  name: '构建师',
  purpose: '负责编码实现与回归验证',
  backend: 'default',
  defaultCwd: '/Users/dev/project',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
}

const longSessionId = '17e1aed5-46b0-48ff-a827-41d6ccc85042-long-suffix-9876'

const sampleChat: PanelChat = {
  chatId: 'chat-1',
  remoteSessionId: longSessionId,
  cwd: '/Users/dev/project',
  backend: 'default',
  active: true,
  lastActive: 1_700_000_010_000,
  botId: 'bot-1',
  direct: true,
  sessionStartedAt: 1_700_000_000_000,
}

describe('Workbench Modal Layout & Overflow Hardening (2.1.7)', () => {
  it('① & ② 8 KB memory folds by default, expands into bounded inner scroll without growing modal, and injects viewport-capped modal CSS', async () => {
    const bigMemory = Array.from({ length: 120 }, (_, i) => `- 规则条目 ${i + 1}：保持版本对齐并先跑全量回归验证，避免遗漏边界场景。`).join('\n')
    expect(new TextEncoder().encode(bigMemory).byteLength).toBeGreaterThan(7_500)

    const { container } = render(
      <BotSettingsModal
        open
        bot={sampleBot}
        chat={sampleChat}
        readMemory={async () => bigMemory}
        onSave={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    // Injected CSS caps modal height at min(85vh, 760px) and scrolls body while pinning footer
    const styleEl = document.head.querySelector(`style[${COMPACT_STYLE_ATTR}]`)
    expect(styleEl?.textContent).toContain(`.${WORKBENCH_MODAL_DIALOG_CLASS}`)
    expect(styleEl?.textContent).toContain('max-height: min(100%, 85vh, 760px)')
    expect(styleEl?.textContent).toContain('overflow-y: auto')

    const dialog = container.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.classList.contains(WORKBENCH_MODAL_DIALOG_CLASS)).toBe(true)

    // Default collapsed preview for 8 KB memory
    await waitFor(() => {
      expect(container.querySelector('[data-bot-memory-toggle="collapsed"]')).not.toBeNull()
    })
    const toggle = container.querySelector('[data-bot-memory-toggle="collapsed"]') as HTMLButtonElement
    expect(toggle.textContent).toMatch(/展开全文（\d+ 字）/)
    const collapsedBox = container.querySelector('[data-bot-memory-readonly]') as HTMLElement
    expect(collapsedBox.textContent).not.toContain('规则条目 120')

    // Save button lives in pinned footer, visible & clickable
    const saveBtn = container.querySelector('[data-bot-settings-save]') as HTMLButtonElement
    expect(saveBtn).not.toBeNull()
    expect(saveBtn.closest('[data-modal-footer]')).not.toBeNull()
    expect(saveBtn.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight)

    // ② Expand -> full memory renders inside bounded inner scroll container; modal keeps same class
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(container.querySelector('[data-bot-memory-toggle="expanded"]')).not.toBeNull()
    })
    const scrollBox = container.querySelector('[data-bot-memory-scroll]') as HTMLElement
    expect(scrollBox).not.toBeNull()
    expect(scrollBox.style.overflowY).toBe('auto')
    expect(parseInt(scrollBox.style.maxHeight, 10)).toBeLessThanOrEqual(240)
    expect(scrollBox.textContent).toContain('规则条目 120')
    expect(dialog.classList.contains(WORKBENCH_MODAL_DIALOG_CLASS)).toBe(true)

    // Collapse back
    fireEvent.click(container.querySelector('[data-bot-memory-toggle="expanded"]')!)
    await waitFor(() => {
      expect(container.querySelector('[data-bot-memory-toggle="collapsed"]')).not.toBeNull()
    })
  })

  it('③ GroupSettingsModal with 10 members uses the bounded modal shell and internally scrollable member list', () => {
    const members: (PanelChat & { readonly displayName: string })[] = Array.from({ length: 10 }, (_, i) => ({
      chatId: `chat-${i + 1}`,
      cwd: `/Users/dev/project-${i + 1}`,
      backend: 'kiro',
      backendDisplay: 'Kiro CLI',
      active: true,
      lastActive: 1_700_000_000_000 + i,
      displayName: `成员 Bot ${i + 1}`,
    }))
    const group: PanelGroupRecord = {
      id: 'grp-10',
      name: '十人协作大群',
      hostChatId: 'chat-1',
      members: members.map(m => ({ chatId: m.chatId, displayName: m.displayName })),
      revision: 1,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
    }

    const { container } = render(
      <GroupSettingsModal
        open
        group={group}
        memberChats={members}
        candidates={[]}
        onUpdate={async () => {}}
        onAddMember={async () => {}}
        onRemoveMember={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    const dialog = container.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.classList.contains(WORKBENCH_MODAL_DIALOG_CLASS)).toBe(true)
    const memberList = container.querySelector('[data-group-members-list]') as HTMLElement
    expect(memberList).not.toBeNull()
    expect(memberList.style.overflowY).toBe('auto')
    expect(parseInt(memberList.style.maxHeight, 10)).toBeLessThanOrEqual(180)
    const saveBtn = container.querySelector('[data-group-settings-save]') as HTMLButtonElement
    expect(saveBtn.closest('[data-modal-footer]')).not.toBeNull()
    expect(saveBtn.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight)
  })

  it('④ Long remoteSessionId middle-ellipsizes without overflowing, exposes full title, copies full ID; purpose textarea is bounded', async () => {
    expect(formatMiddleEllipsis('rem-aaa-998877')).toBe('rem-aaa-998877')
    const shortened = formatMiddleEllipsis(longSessionId)
    expect(shortened).toContain('…')
    expect(shortened.length).toBeLessThanOrEqual(24)

    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    const { container } = render(
      <BotSettingsModal
        open
        bot={sampleBot}
        chat={sampleChat}
        readMemory={async () => '简短记忆'}
        onSave={async () => {}}
        onDelete={async () => {}}
        onClose={() => {}}
        t={t}
      />,
    )

    const idSpan = container.querySelector('[data-bot-remote-session-id]') as HTMLElement
    expect(idSpan.textContent).toBe(shortened)
    expect(idSpan.getAttribute('title')).toBe(longSessionId)
    expect(parseInt(idSpan.style.minWidth, 10)).toBe(0)
    expect(idSpan.style.overflow).toBe('hidden')

    const copyBtn = container.querySelector('[data-bot-copy-session-id]') as HTMLButtonElement
    expect(copyBtn).not.toBeNull()
    fireEvent.click(copyBtn)
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(longSessionId)
    })

    const textarea = container.querySelector('#acp-edit-bot-purpose') as HTMLTextAreaElement
    expect(textarea.getAttribute('rows')).toBe('3')
    expect(textarea.style.overflowY).toBe('auto')
    expect(parseInt(textarea.style.maxHeight, 10)).toBeLessThanOrEqual(160)
  })

  it('⑤ All 4 workbench modals share the exact same dialog class, content class, and form body skeleton', () => {
    const group: PanelGroupRecord = {
      id: 'grp-1',
      name: 'G1',
      members: [],
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    }
    const renders = [
      render(<CreateBotModal open onCreate={async () => {}} onClose={() => {}} t={t} />),
      render(<BotSettingsModal open bot={sampleBot} readMemory={async () => ''} onSave={async () => {}} onDelete={async () => {}} onClose={() => {}} t={t} />),
      render(<CreateGroupModal open candidates={[]} onCreate={async () => {}} onClose={() => {}} t={t} />),
      render(<GroupSettingsModal open group={group} memberChats={[]} candidates={[]} onUpdate={async () => {}} onAddMember={async () => {}} onRemoveMember={async () => {}} onDelete={async () => {}} onClose={() => {}} t={t} />),
    ]
    const bodyStyles = renders.map(({ container }) => {
      const dialog = container.querySelector('[role="dialog"]') as HTMLElement
      const content = container.querySelector('[data-modal-content]') as HTMLElement
      const body = container.querySelector('[data-workbench-modal-body]') as HTMLElement
      expect(dialog.classList.contains(WORKBENCH_MODAL_DIALOG_CLASS)).toBe(true)
      expect(content.classList.contains(WORKBENCH_MODAL_CONTENT_CLASS)).toBe(true)
      expect(body).not.toBeNull()
      return body.getAttribute('style')
    })
    for (const s of bodyStyles) {
      expect(s).toBe(bodyStyles[0])
    }
  })
})
