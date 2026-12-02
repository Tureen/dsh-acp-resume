#!/usr/bin/env node
// 从 git 历史生成 CHANGELOG.md 草稿。三个来源按优先级:
//   1. 区间内的 release:/<ver> 摘要提交(人写的版本一句话)
//   2. IMPLEMENTATION-PLAN.md 的版本表(0.7.4 起)
//   3. 区间内 feat/fix/perf 提交的主题行(去掉 type 前缀与 D 编号括注)
// 用法: node scripts/changelog-draft.mjs [--since v0.1.16] > /tmp/CHANGELOG.draft.md
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const git = (args) => execSync(`git ${args}`, { encoding: 'utf8' }).trim()
const tags = git("tag -l 'v*' --sort=v:refname").split('\n').filter(Boolean)
const plan = readFileSync('IMPLEMENTATION-PLAN.md', 'utf8')
const planRow = (ver) => {
  const m = plan.match(new RegExp(`^\\| ${ver.replace(/\./g, '\\.')} \\| (.+?) \\| (.+?) \\|`, 'm'))
  return m ? { decision: m[1].trim(), change: m[2].trim() } : undefined
}
const strip = (s) => s
  .replace(/^release: \d+\.\d+\.\d+\((.*)\)$/, '$1')
  .replace(/^(feat|fix|perf|refactor|docs|test|chore|release)(\([^)]*\))?!?:\s*/, '')
  .replace(/^\d+\.\d+\.\d+[:(：]\s*/, '')
  .replace(/\s*(并|,|，)?\s*升至\s*\d+\.\d+\.\d+.*$/, '')
  .replace(/[)）]\s*$/, '')
  .trim()

const out = ['# 更新日志', '', '本文件记录每个版本对使用者可见的变化。格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/),版本号遵循语义化版本。', '']
let prev = ''
for (const tag of tags) {
  const ver = tag.slice(1)
  const range = prev === '' ? tag : `${prev}..${tag}`
  const subjects = git(`log --format=%s ${range}`).split('\n').filter(s => s && !/再生市场索引|^(test|docs|chore|构建)[:(]/.test(s))
  const date = git(`log -1 --format=%ad --date=short ${tag}`)
  const summary = subjects.find(s => /^(release: |\d+\.\d+\.\d+[:(：])/.test(s))
  const row = planRow(ver)
  const bullets = []
  if (summary) bullets.push(strip(summary))
  if (row) { if (row.decision && !bullets.some(b => b.includes(row.decision))) bullets.push(`${row.decision}:${row.change}`) }
  const feats = subjects.map(strip).filter(s => s && !/^(升级 DSH 基线|说明后端支持等级)/.test(s) && !bullets.some(b => b.includes(s.slice(0, 20))))
  bullets.push(...feats.slice(0, 6))
  out.push(`## [${ver}] - ${date}`, '')
  if (bullets.length === 0) out.push('_(无对使用者可见的变化记录;见提交历史)_', '')
  else for (const b of bullets) out.push(`- ${b}`, '')
  out.push(`[${ver}]: https://github.com/Tureen/dsh-acp-resume/releases/tag/${tag}`, '')
  prev = tag
}
out.shift(); out.shift(); out.shift(); out.shift() // 去掉头部,调用方自己拼
console.log(out.join('\n'))
