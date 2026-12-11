#!/usr/bin/env node
/**
 * D-1.9.3 发版前门禁:插件 lib/*.js 里每个 require("<包>") 的第三方包,要么被 bundle 进产物,要么必须在用户的
 * DSH 安装里真实存在。要分两半查(2026-12-11 lead 核错一次后立的规矩):
 *   - 宿主半(lib/*.js 除 client.js):Node require,查 dsh/node_modules 的 package.json。
 *   - 浏览器半(lib/client.js):由 DSH 前端运行时注入,查前端产物——dsh-web-frontend/dist/assets 下的 js 与各
 *     dsh-client-ui-<包名>/lib/client.js。它们是 minified bundle 没有 package.json,字符串出现即视为存在。
 * 只有 @deepseek-ai/* 与 tsdown SHARED 列表里的包允许 external;其余必须 bundle。
 *
 * 用法:node scripts/check-platform-deps.mjs [--dsh-root <dir>] [--lib <dir>]
 *   --dsh-root 默认从 DSH_INSTALL_DIR 上溯三级(dsh/node_modules/@deepseek-ai/dsh -> dsh)。
 *   读 app.asar 需要 asar-aware 运行时:设 DSH_NODE_EXECUTABLE 时用它 + ELECTRON_RUN_AS_NODE=1 跑探测。
 * 退出码:0 通过;1 有 require 的包在平台里不存在;2 用法或环境错误。
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const arg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const libDir = resolve(arg('--lib') ?? 'lib')
const dshRoot = arg('--dsh-root') ?? process.env.DSH_PLATFORM_ROOT
  ?? (process.env.DSH_INSTALL_DIR ? resolve(process.env.DSH_INSTALL_DIR, '..', '..', '..') : undefined)
const electron = process.env.DSH_NODE_EXECUTABLE
if (!dshRoot || !existsSync(libDir)) {
  console.error('[check-platform-deps] 需要 --dsh-root 或 DSH_INSTALL_DIR,且 lib/ 已构建')
  process.exit(2)
}

const builtins = new Set(['fs', 'path', 'os', 'util', 'events', 'child_process', 'crypto', 'http', 'https', 'net', 'url', 'stream', 'zlib', 'assert', 'buffer', 'timers', 'worker_threads', 'module', 'process'])

// 1) 收集产物里 require("x") 的包名,宿主半 / 浏览器半分开
const files = readdirSync(libDir).filter(f => f.endsWith('.js'))
const hostRequired = new Set(), browserRequired = new Set()
for (const f of files) {
  const src = readFileSync(join(libDir, f), 'utf8')
  for (const m of src.matchAll(/require\((["'])([^"']+)\1\)/g)) {
    const spec = m[2]
    if (spec.startsWith('node:') || spec.startsWith('.') || spec.startsWith('/')) continue
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]
    ;(f === 'client.js' ? browserRequired : hostRequired).add(name)
  }
}

// 2) 用 Electron 运行时跑探测脚本(asar-aware);没有 Electron 时只查宿主半的普通目录
const runElectron = (script, ...argv) => execFileSync(electron, ['-e', script, '--', ...argv], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' })
const PROBE_HOST = [
  "const fs=require('fs'),path=require('path');const nm=process.argv[1];const names=JSON.parse(process.argv[2]);const out={};",
  "for(const n of names){let v=null;try{v=JSON.parse(fs.readFileSync(path.join(nm,n,'package.json'),'utf8')).version}catch{}out[n]=v}",
  "process.stdout.write(JSON.stringify(out))",
].join('\n')
const PROBE_FRONT = [
  "const fs=require('fs'),path=require('path');const root=process.argv[1];const names=JSON.parse(process.argv[2]);const hits=Object.fromEntries(names.map(n=>[n,null]));",
  "function walk(d,depth){if(depth>7)return;let ents;try{ents=fs.readdirSync(d,{withFileTypes:true})}catch{return}",
  "  for(const e of ents){const p=path.join(d,e.name);if(e.isDirectory()){if(e.name.startsWith('.'))continue;walk(p,depth+1)}",
  "  else if(/\\.m?js$/.test(e.name)){let st;try{st=fs.statSync(p)}catch{continue}if(st.size>40e6)continue;let s;try{s=fs.readFileSync(p,'utf8')}catch{continue}",
  "    for(const n of names){if(hits[n])continue;if(s.includes(n)){hits[n]=(st.size/1024|0)+'KB '+path.relative(root,p)}}}}}",
  "walk(root,0);process.stdout.write(JSON.stringify(hits))",
].join('\n')

let hostFound = {}, browserFound = {}
const hostNm = join(dshRoot, 'node_modules')
if (electron) {
  if (hostRequired.size) hostFound = JSON.parse(runElectron(PROBE_HOST, hostNm, JSON.stringify([...hostRequired])))
  if (browserRequired.size) browserFound = JSON.parse(runElectron(PROBE_FRONT, dshRoot, JSON.stringify([...browserRequired])))
} else {
  for (const n of hostRequired) { try { hostFound[n] = JSON.parse(readFileSync(join(hostNm, n, 'package.json'), 'utf8')).version } catch { hostFound[n] = null } }
  for (const n of browserRequired) browserFound[n] = null
  console.error('[check-platform-deps] 未设 DSH_NODE_EXECUTABLE:浏览器半无法探测 app.asar,按缺失处理')
}

// 3) 判定
const bad = []
for (const n of hostRequired) {
  if (builtins.has(n)) continue
  if (hostFound[n]) { console.log(`  host     ${n}@${hostFound[n]}`); continue }
  bad.push(`${n}  (宿主半 require,DSH node_modules 里没有 -> 运行时抛)`)
}
for (const n of browserRequired) {
  if (browserFound[n]) { console.log(`  browser  ${n}  ${browserFound[n]}`); continue }
  bad.push(`${n}  (浏览器半 require,DSH 前端产物里没有 -> 插件加载失败)`)
}
console.log(`[check-platform-deps] 宿主半 ${hostRequired.size} 个 / 浏览器半 ${browserRequired.size} 个,缺失 ${bad.length} 个`)
if (bad.length) { for (const b of bad) console.error('  x ' + b); process.exit(1) }
console.log('  ok 全部可解析')
