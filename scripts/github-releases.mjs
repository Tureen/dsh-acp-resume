#!/usr/bin/env node
// 为每个 v* tag 创建(或更新)GitHub Release,正文取 CHANGELOG.md 里对应版本的段。
// 用法: GITHUB_TOKEN=… node scripts/github-releases.mjs [--dry-run] [--only v0.9.0,v0.8.3]
// 幂等:已存在的 release 会被更新为 CHANGELOG 的当前内容(便于补写后同步)。
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const token = process.env.GITHUB_TOKEN
if (!token) { console.error('GITHUB_TOKEN is required'); process.exit(2) }
const args = process.argv.slice(2)
const dry = args.includes('--dry-run')
const onlyIdx = args.indexOf('--only')
const only = onlyIdx >= 0 ? new Set(args[onlyIdx + 1].split(',')) : undefined
const REPO = 'Tureen/dsh-acp-resume'

const changelog = readFileSync('CHANGELOG.md', 'utf8')
const sections = new Map()
for (const block of changelog.split(/(?=^## \[)/m)) {
  const m = block.match(/^## \[([0-9.]+)\] - (\d{4}-\d{2}-\d{2})/)
  if (!m) continue
  const body = block.split('\n').slice(1).join('\n').split(/\n\[/)[0].trim()
  sections.set(m[1], { date: m[1], body })
}

const tags = execSync("git tag -l 'v*' --sort=-v:refname", { encoding: 'utf8' }).trim().split('\n')
const gh = (method, path, body) => {
  const cmd = `curl -sS --max-time 30 -X ${method} -H "Authorization: Bearer ${token}" -H "Accept: application/vnd.github+json" "https://api.github.com${path}"${body ? ` -d '${JSON.stringify(body).replaceAll("'", "'\\''")}'` : ''}`
  return JSON.parse(execSync(cmd, { encoding: 'utf8' }))
}
const existing = new Map()
for (let page = 1; page <= 3; page++) {
  const list = gh('GET', `/repos/${REPO}/releases?per_page=100&page=${page}`)
  if (!Array.isArray(list) || list.length === 0) break
  for (const r of list) existing.set(r.tag_name, r)
  if (list.length < 100) break
}

let created = 0, updated = 0, skipped = 0, missing = 0
for (const tag of tags) {
  const ver = tag.slice(1)
  if (only && !only.has(tag)) continue
  const section = sections.get(ver)
  if (!section) { console.log(`  ✗ ${tag}: CHANGELOG 里没有这一版`); missing++; continue }
  const title = `${tag} — ${section.date}`
  const body = section.body || '_见提交历史。_'
  const prev = existing.get(tag)
  if (dry) { console.log(`  ${prev ? 'update' : 'create'} ${tag} (${body.length} 字)`); continue }
  if (prev) {
    if (prev.body === body && prev.name === title) { skipped++; continue }
    gh('PATCH', `/repos/${REPO}/releases/${prev.id}`, { name: title, body, tag_name: tag, draft: false, prerelease: false })
    updated++
  } else {
    gh('POST', `/repos/${REPO}/releases`, { tag_name: tag, name: title, body, draft: false, prerelease: false })
    created++
  }
}
console.log(`  created ${created} · updated ${updated} · unchanged ${skipped} · missing ${missing}${dry ? ' (dry run)' : ''}`)
