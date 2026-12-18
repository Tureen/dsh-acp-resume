/**
 * Browser-local persistence for attachments that queue recovery put back into a composer (D171).
 *
 * Composer drafts persist text only (D103), so attachments restored from a dropped or restart-orphaned queued
 * send used to vanish on the next page refresh once their queue backup was deleted. This module keeps the
 * restored attachment references (host-side `path`s, never file bytes) per draft key in `localStorage`:
 * - recorded when recovery writes them into the composer;
 * - re-staged when the same composer mounts again;
 * - dropped one by one as the user removes them, or all at once when a send succeeds. While a send is in flight the
 *   composer is cleared optimistically; that must not count as removal, or a failed send would lose them (D173).
 * Attachments the user staged by hand keep the D162 behaviour and are not recorded here.
 *
 * Zero `node:*` imports; every storage access is `try/catch`-guarded.
 *
 * @module dsh-acp-resume/client/restored-attachments
 */
import { useEffect, useRef } from 'react'
import type { PanelGroupPostFile, PanelGroupPostImage } from './face.ts'

export const RESTORED_ATTACHMENTS_STORAGE_KEY = 'dsh-acp-resume:restored-attachments:v1'

const MAX_KEYS = 32
const MAX_PER_KIND = 32

export interface RestoredAttachments {
  readonly images: readonly PanelGroupPostImage[]
  readonly files: readonly PanelGroupPostFile[]
}

interface StoredRecord extends RestoredAttachments {
  readonly k: string
}

function storage(): Storage | undefined {
  try {
    return typeof globalThis.localStorage === 'object' && globalThis.localStorage !== null ? globalThis.localStorage : undefined
  } catch {
    return undefined
  }
}

function isImage(v: unknown): v is PanelGroupPostImage {
  return typeof v === 'object' && v !== null && typeof Reflect.get(v, 'path') === 'string' && typeof Reflect.get(v, 'name') === 'string'
}

function isFile(v: unknown): v is PanelGroupPostFile {
  return isImage(v) && typeof Reflect.get(v, 'size') === 'number'
}

function readAll(): StoredRecord[] {
  const s = storage()
  if (s === undefined) return []
  try {
    const raw = s.getItem(RESTORED_ATTACHMENTS_STORAGE_KEY)
    if (raw === null || raw.trim() === '') return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: StoredRecord[] = []
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue
      const k = Reflect.get(item, 'k')
      if (typeof k !== 'string' || k === '') continue
      const images = Reflect.get(item, 'images')
      const files = Reflect.get(item, 'files')
      const rec: StoredRecord = {
        k,
        images: Array.isArray(images) ? images.filter(isImage).slice(0, MAX_PER_KIND) : [],
        files: Array.isArray(files) ? files.filter(isFile).slice(0, MAX_PER_KIND) : [],
      }
      if (rec.images.length > 0 || rec.files.length > 0) out.push(rec)
    }
    return out.slice(-MAX_KEYS)
  } catch {
    return []
  }
}

function writeAll(records: readonly StoredRecord[]): void {
  const s = storage()
  if (s === undefined) return
  try {
    const kept = records.filter(r => r.images.length > 0 || r.files.length > 0).slice(-MAX_KEYS)
    if (kept.length === 0) s.removeItem(RESTORED_ATTACHMENTS_STORAGE_KEY)
    else s.setItem(RESTORED_ATTACHMENTS_STORAGE_KEY, JSON.stringify(kept))
  } catch {
    /* quota or private mode: the composer still holds the attachments in memory */
  }
}

function uniqueByPath<T extends { readonly path: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    if (seen.has(item.path)) continue
    seen.add(item.path)
    out.push(item)
  }
  return out.slice(0, MAX_PER_KIND)
}

/** Restored attachments recorded for `draftKey`, or `undefined` when there are none. */
export function readRestoredAttachments(draftKey: string): RestoredAttachments | undefined {
  const rec = readAll().find(r => r.k === draftKey)
  return rec === undefined ? undefined : { images: rec.images, files: rec.files }
}

/** Record attachments recovery wrote into the composer for `draftKey`; `replace` drops what was recorded before. */
export function rememberRestoredAttachments(
  draftKey: string,
  attachments: RestoredAttachments,
  mode: 'replace' | 'merge',
): void {
  if (draftKey === '') return
  const all = readAll()
  const prev = all.find(r => r.k === draftKey)
  const rest = all.filter(r => r.k !== draftKey)
  const images = uniqueByPath(mode === 'merge' && prev !== undefined ? [...prev.images, ...attachments.images] : attachments.images)
  const files = uniqueByPath(mode === 'merge' && prev !== undefined ? [...prev.files, ...attachments.files] : attachments.files)
  writeAll([...rest, { k: draftKey, images, files }])
}

/** Forget every recorded attachment of `draftKey` (a send that carried them succeeded, D173). */
export function clearRestoredAttachments(draftKey: string): void {
  const all = readAll()
  if (!all.some(r => r.k === draftKey)) return
  writeAll(all.filter(r => r.k !== draftKey))
}

/** Forget recorded attachments of `draftKey` by host path. */
export function forgetRestoredAttachmentPaths(draftKey: string, paths: readonly string[]): void {
  if (paths.length === 0) return
  const drop = new Set(paths)
  const all = readAll()
  const prev = all.find(r => r.k === draftKey)
  if (prev === undefined) return
  const next = { k: draftKey, images: prev.images.filter(i => !drop.has(i.path)), files: prev.files.filter(f => !drop.has(f.path)) }
  writeAll([...all.filter(r => r.k !== draftKey), next])
}

/**
 * Keep a composer's restored attachments across remounts (D171). Call it AFTER the composer's own effect that
 * resets staged attachments on a draft-key change, so the restage lands on top of that reset.
 * @param restage - merge the given attachments into the staged list (deduplicated by path), leaving text as is.
 */
export function useRestoredAttachmentsDraft(options: {
  readonly draftKey: string
  readonly stagedPaths: readonly string[]
  readonly restage: (attachments: RestoredAttachments) => void
  /** True while a send is in flight: the optimistic composer clear is not a removal (D173). */
  readonly suspended?: boolean
}): void {
  const { draftKey, stagedPaths, restage, suspended = false } = options
  const restageRef = useRef(restage)
  restageRef.current = restage
  const seenRef = useRef<{ key: string; paths: Set<string> }>({ key: '', paths: new Set() })
  const restoredKeyRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    if (restoredKeyRef.current === draftKey) return
    restoredKeyRef.current = draftKey
    seenRef.current = { key: draftKey, paths: new Set() }
    const rec = readRestoredAttachments(draftKey)
    if (rec !== undefined) restageRef.current(rec)
  }, [draftKey])

  const stagedSignature = stagedPaths.join('\n')
  useEffect(() => {
    if (suspended) return
    const rec = readRestoredAttachments(draftKey)
    if (rec === undefined) return
    const staged = new Set(stagedSignature === '' ? [] : stagedSignature.split('\n'))
    const seen = seenRef.current.key === draftKey ? seenRef.current.paths : new Set<string>()
    for (const p of [...rec.images.map(i => i.path), ...rec.files.map(f => f.path)]) {
      if (staged.has(p)) seen.add(p)
    }
    // Only a path that was on screen and is gone now counts as removed: a reset racing the restage must not wipe it.
    const removed = [...seen].filter(p => !staged.has(p))
    for (const p of removed) seen.delete(p)
    seenRef.current = { key: draftKey, paths: seen }
    if (removed.length > 0) forgetRestoredAttachmentPaths(draftKey, removed)
  }, [draftKey, stagedSignature, suspended])
}
