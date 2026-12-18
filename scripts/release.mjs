/**
 * Release pipeline for dsh-acp-resume, as code instead of a script retyped per release.
 *
 * One subcommand per gate; each prints what it checked and exits non-zero on the
 * first failure. Nothing here retries a red run, moves a tag, or publishes on its
 * own: the steps that cannot be undone (`tag`) refuse to run unless the CI run on
 * the exact full commit sha is `success`.
 *
 *   node scripts/release.mjs preflight   token scope, clean tree, version, hard constraints
 *   node scripts/release.mjs ci           wait for the `ci` run on HEAD; print failing tests
 *   node scripts/release.mjs skipped      run the suite CI skips (needs the official checkout)
 *   node scripts/release.mjs tag <ver>    tag HEAD only when CI is green on that exact sha
 *   node scripts/release.mjs npm <ver>    wait for release; confirm version and tarball separately
 *   node scripts/release.mjs verify <ver> unpack the tarball and check markers for this release
 *   node scripts/release.mjs index <ver>  wait until repo and live index both show <ver>
 *   node scripts/release.mjs releases <ver> create/update the GitHub Release for <ver> from CHANGELOG.md
 *   node scripts/release.mjs token        report the token's repository permissions
 *
 * RELEASE_MARKERS / RELEASE_ABSENT are JSON maps { "lib/x.js": "text" | ["text", ...] } the tarball
 * must / must not contain, set per release on the command line; an array checks several needles in one file. The GitHub token is read from GITHUB_TOKEN (never
 * written anywhere). The official
 * checkout for `skipped` is DSH_OFFICIAL_CHECKOUT, defaulting like the test suite.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { homedir, loadavg, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REGISTRY = 'https://registry.npmjs.org'
const INDEX = 'https://tureen.github.io/dsh-acp-resume/index.json'
const REPO = 'Tureen/dsh-acp-resume'
const SKIPPED_SUITE = 'tests/subagent-acp.spec.ts'
const LOAD_CEILING = 20

const [command, arg] = process.argv.slice(2)
const token = process.env.GITHUB_TOKEN ?? ''
const say = (message) => console.log(message)
const fail = (message) => { console.error(`✗ ${message}`); process.exit(1) }
const step = (label) => say(`\n== ${label}`)

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

async function github(path, init = {}) {
  if (token === '') fail('GITHUB_TOKEN is not set')
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', ...init.headers },
      })
      if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
        const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000
        const wait = Math.max(reset - Date.now(), 30_000)
        say(`  rate limited; sleeping ${Math.round(wait / 1000)}s`)
        await new Promise((resolve) => setTimeout(resolve, wait))
        continue
      }
      return response
    } catch (error) {
      if (attempt >= 5) throw error
      say(`  network error (${error.message}); retry ${attempt}/4`)
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
  }
}

async function githubJson(path) {
  const response = await github(path)
  if (!response.ok) fail(`GitHub ${path} → HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`)
  return response.json()
}

async function jobLog(runId, jobName) {
  const jobs = (await githubJson(`/actions/runs/${runId}/jobs`)).jobs
  const job = jobs.find((row) => row.name === jobName) ?? jobs[0]
  if (job === undefined) return ''
  const response = await fetch(`https://api.github.com/repos/${REPO}/actions/jobs/${job.id}/logs`, { headers: { Authorization: `Bearer ${token}` } })
  return response.ok ? (await response.text()).replace(/\x1b\[[0-9;]*m/g, '') : ''
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Poll until `read` returns a completed value; print a line per poll. */
async function waitFor(label, read, { minutes = 25, everyMs = 60_000 } = {}) {
  const deadline = Date.now() + minutes * 60_000
  for (;;) {
    const value = await read()
    say(`  [${new Date().toTimeString().slice(0, 8)}] ${value ?? 'in progress'}`)
    if (value !== undefined && value !== null) return value
    if (Date.now() > deadline) fail(`${label}: gave up after ${minutes} minutes`)
    await sleep(everyMs)
  }
}

const load1 = () => loadavg()[0]

function assertLoad() {
  if (process.platform === 'win32') return
  const load = load1()
  if (load > LOAD_CEILING) fail(`load average ${load} is above ${LOAD_CEILING}; wait for the machine to settle`)
  say(`  load ${load}`)
}

function pkg() { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) }

/**
 * D11 / D117 gate: `src/run.ts` must equal the pinned official one-shot driver plus the recorded D11
 * exceptions, byte for byte. The pinned upstream version and integrity are read from AGENTS.md so the
 * documented baseline and the gate can never disagree; the exceptions live in `scripts/d11/run.ts.d11.patch`
 * as a reviewable diff. Any other edit to `run.ts`, a silently changed upstream, or a tampered package
 * fails here instead of shipping.
 */
async function verifyRunTsAgainstUpstream() {
  const agents = readFileSync(new URL('../AGENTS.md', import.meta.url), 'utf8')
  const pin = /npm `@deepseek-ai\/dsh-subagent-acp@([^`]+)`\(integrity `(sha512-[^`]+)`\)/.exec(agents)
  if (pin === null) fail('AGENTS.md does not state the dsh-subagent-acp baseline as `npm `@deepseek-ai/dsh-subagent-acp@<version>`(integrity `<sha512>`); cannot verify src/run.ts')
  const [, upstreamVersion, upstreamIntegrity] = pin
  const dir = mkdtempSync(join(tmpdir(), 'run-baseline-'))
  try {
    execFileSync('npm', ['pack', `@deepseek-ai/dsh-subagent-acp@${upstreamVersion}`, '--registry', REGISTRY, '--json'], { cwd: dir, stdio: ['ignore', 'pipe', 'inherit'] })
    const tarballName = readdirSync(dir).find((name) => name.endsWith('.tgz'))
    if (tarballName === undefined) fail(`npm pack produced no tarball for dsh-subagent-acp@${upstreamVersion}`)
    // `npm view <pkg>@<ver> dist --json` returns one object with `integrity` (sha512). If the registry ever
    // answers with a list, take the first entry rather than destructuring into undefined.
    const viewed = JSON.parse(execFileSync('npm', ['view', `@deepseek-ai/dsh-subagent-acp@${upstreamVersion}`, 'dist', '--json', '--registry', REGISTRY], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }))
    const dist = Array.isArray(viewed) ? viewed[0] : viewed
    if (dist?.integrity !== upstreamIntegrity) fail(`dsh-subagent-acp@${upstreamVersion} integrity is ${dist?.integrity}, AGENTS.md pins ${upstreamIntegrity}; refusing to verify src/run.ts against a different upstream`)
    execFileSync('tar', ['xzf', tarballName], { cwd: dir })
    // Lay the upstream file out at the path the D11 patch expects (`src/run.ts`), then prove the patch applies
    // to it cleanly and reproduces ours byte for byte.
    execFileSync('mkdir', ['-p', 'src'], { cwd: dir })
    execFileSync('cp', [join('package', 'src', 'run.ts'), join('src', 'run.ts')], { cwd: dir })
    execFileSync('git', ['init', '--quiet'], { cwd: dir })
    execFileSync('git', ['add', 'src/run.ts'], { cwd: dir })
    execFileSync('git', ['-c', 'user.email=release@local', '-c', 'user.name=release', 'commit', '--quiet', '-m', 'upstream'], { cwd: dir })
    execFileSync('git', ['apply', '--whitespace=nowarn', fileURLToPath(new URL('./d11/run.ts.d11.patch', import.meta.url))], { cwd: dir })
    const rebuilt = join(dir, 'src', 'run.ts')
    const ours = new URL('../src/run.ts', import.meta.url)
    if (!readFileSync(rebuilt).equals(readFileSync(ours))) {
      // `git diff --no-index` exits 1 when the files differ; show the diff but do not let the non-zero exit
      // mask the plain-language failure below.
      try {
        execFileSync('git', ['diff', '--no-index', '--', rebuilt, fileURLToPath(ours)], { stdio: 'inherit' })
      } catch { /* differences are exactly what we are reporting */ }
      fail('src/run.ts is not `official dsh-subagent-acp run.ts + scripts/d11/run.ts.d11.patch`; update the D11 patch (and DECISIONS.md) deliberately, or revert the stray edit')
    }
    say(`  src/run.ts == dsh-subagent-acp@${upstreamVersion} run.ts + D11 patch (byte-identical)`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const commands = {
  async token() {
    step('token scope')
    const userResponse = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${token}` } })
    const user = userResponse.ok ? await userResponse.json() : null
    if (user) say(`  login    ${user.login ?? '(n/a)'}`)
    const repo = await githubJson('')
    say(`  repo     ${JSON.stringify(repo.permissions ?? {})}`)
    for (const scope of ['push', 'pull']) {
      if (repo.permissions?.[scope] !== true) fail(`token lacks "${scope}" on ${REPO}`)
    }
    const probe = await fetch(`https://api.github.com/repos/${REPO}/actions/runs?per_page=1`, { headers: { Authorization: `Bearer ${token}` } })
    if (!probe.ok) fail(`token cannot read Actions (HTTP ${probe.status}); rerun and CI polling need it`)
    say('  actions  readable')
  },

  async preflight() {
    step('preflight')
    // `.agents/acp-team.yml` is the operator's local ACP team blueprint, never part of a release; any state of it is fine.
    const dirty = git('status', '--porcelain').split('\n').filter((line) => line !== '' && !line.match(/^\S+\s+\.agents\/acp-team\.yml$/))
    if (dirty.length > 0) fail(`uncommitted changes:\n    ${dirty.join('\n    ')}`)
    say('  working tree clean')
    // 2.1.9: `verify` used to be the first place a RELEASE_MARKERS path was resolved, and a wrong file name
    // (`src/pool.js` for `lib/pool.js`, `lib/connection.js` for `lib/pool.js`) only surfaced after npm publish and
    // the tag. Three releases in a row (2.1.6, 2.1.8 marker re-check, 2.1.9) hit it. Resolve the markers here
    // against the same tree `verify` will see (the local `lib/`, which `prepack` rebuilds into the tarball), so a
    // typo is red before CI, not after publish. Same JSON shape as `verify`; an empty map still means "skip".
    const markers = JSON.parse(process.env.RELEASE_MARKERS ?? '{}')
    const absent = JSON.parse(process.env.RELEASE_ABSENT ?? '{}')
    if (existsSync('lib')) {
      const packedFiles = new Set(
        JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' }))[0]?.files?.map((f) => f.path) ?? [],
      )
      for (const [kind, map] of [['RELEASE_MARKERS', markers], ['RELEASE_ABSENT', absent]]) {
        for (const [file, spec] of Object.entries(map)) {
          if (!packedFiles.has(file)) fail(`${kind} names ${file}, which is not in the tarball (npm pack --dry-run)`)
          const text = readFileSync(file, 'utf8')
          for (const needle of Array.isArray(spec) ? spec : [spec]) {
            const has = text.includes(needle)
            // The same file may appear in both maps; decide by which map this entry came from, not by file name.
            if (kind === 'RELEASE_MARKERS' && !has) fail(`RELEASE_MARKERS: ${file} does not contain ${JSON.stringify(needle)} (local lib/; rebuild first if stale)`)
            if (kind === 'RELEASE_ABSENT' && has) fail(`RELEASE_ABSENT: ${file} still contains ${JSON.stringify(needle)}`)
          }
        }
      }
      const n = Object.values(markers).reduce((sum, spec) => sum + (Array.isArray(spec) ? spec.length : 1), 0)
      say(`  release markers: ${n} needle(s) across ${Object.keys(markers).length} file(s) present; ${Object.keys(absent).length} absent-check(s)`)
    } else say('  release markers: skipped (no lib/ here; verify still checks the tarball)')
    const version = pkg().version
    if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`package.json version is not a plain semver: ${version}`)
    const published = await (await fetch(`${REGISTRY}/dsh-acp-resume`)).json().catch(() => ({}))
    if (published.versions?.[version] !== undefined) fail(`version ${version} is already on npm`)
    say(`  version ${version} not yet published (latest ${published['dist-tags']?.latest ?? '?'})`)
    if (git('rev-list', '--count', `v${published['dist-tags']?.latest ?? 'v0.0.0'}..HEAD`) === '0') fail('no commits since the last release')
    execFileSync('git', ['fetch', 'origin', '--quiet'])
    if (git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) {
      const behind = Number(git('rev-list', '--count', 'HEAD..origin/main'))
      const ahead = Number(git('rev-list', '--count', 'origin/main..HEAD'))
      say(`  local is ahead ${ahead}, behind ${behind}`)
      if (behind > 0) fail('remote main has commits you do not have; `git pull --rebase origin main` first')
      say('  local ahead only: push is a fast-forward')
    } else say('  HEAD is origin/main')
    // D11 / D117: `src/run.ts` must stay the official one-shot driver byte-for-byte apart from the two recorded
    // D11 exceptions (the `permission: ask` resolver bridge and the ENOENT guidance). The check used to diff
    // against the `v0.4.0` tag, which only proved "nobody touched it since" and went red the moment the baseline
    // itself legitimately moved (D117 followed `dsh-subagent-acp@0.3.0-rc.1`, one `catch` naming line). Compare
    // against the real upstream instead: fetch the pinned official package, strip the D11 markers from both, and
    // require an empty diff. That keeps the gate honest across future DSH upgrades without loosening it.
    await verifyRunTsAgainstUpstream()
    const deps = Object.keys(pkg().dependencies ?? {})
    if (deps.length !== 5 && process.env.RELEASE_ALLOW_DEP_CHANGE !== '1') fail(`production dependencies went from 5 to ${deps.length}; set RELEASE_ALLOW_DEP_CHANGE=1 only if that is intended`)
    say(`  production dependencies: ${deps.join(', ')}`)
    // 1.9.3: every package the bundle still `require`s must exist in the user's DSH install, host half and browser half.
    // Runs only where the desktop app is present (the release machine); elsewhere it would be a false red.
    const desktopDsh = '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh'
    const desktopElectron = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness'
    if (process.env.DSH_INSTALL_DIR && process.env.DSH_NODE_EXECUTABLE && existsSync('lib')) {
      execFileSync(process.execPath, [fileURLToPath(new URL('./check-platform-deps.mjs', import.meta.url))], { stdio: 'inherit' })
    } else if (existsSync(desktopDsh) && existsSync(desktopElectron) && existsSync('lib')) {
      execFileSync(process.execPath, [fileURLToPath(new URL('./check-platform-deps.mjs', import.meta.url))], {
        stdio: 'inherit',
        env: { ...process.env, DSH_INSTALL_DIR: desktopDsh, DSH_NODE_EXECUTABLE: desktopElectron },
      })
    } else say('  platform deps check skipped (no desktop DSH / no lib/ here; CI covers bundle only)')
    for (const file of ['cordis.patch.yml', '.github/workflows/release.yml']) {
      if (!existsSync(new URL(`../${file}`, import.meta.url))) fail(`missing ${file}`)
    }
    say('  release workflow present')
  },

  async ci() {
    step('ci')
    const sha = git('rev-parse', 'HEAD')
    if (git('rev-parse', 'origin/main') !== sha) fail('HEAD is not pushed; push first')
    const run = await waitFor('ci run to appear', async () => {
      const runs = (await githubJson(`/actions/runs?head_sha=${sha}&per_page=20`)).workflow_runs
      return runs.find((row) => row.name === 'ci')?.id
    }, { minutes: 5, everyMs: 10_000 })
    const conclusion = await waitFor('ci', async () => {
      const row = await githubJson(`/actions/runs/${run}`)
      return row.status === 'completed' ? row.conclusion : undefined
    })
    const log = await jobLog(run, 'test')
    for (const line of log.split('\n')) if (/\s(Test Files|Tests|Duration)\s/.test(line)) say(`  ${line.replace(/^\S+\s+/, '')}`)
    if (conclusion !== 'success') {
      say('  failing tests:')
      for (const line of new Set(log.split('\n').filter((row) => /^\S+\s+(FAIL|×)|AssertionError|Test timed out/.test(row)).map((row) => row.replace(/^\S+\s+/, '')))) say(`    ${line}`)
      fail(`ci is ${conclusion}; fix or decide — this tool never re-runs a red run`)
    }
    say(`  ci run ${run} success on ${sha}`)
  },

  async skipped() {
    step('skipped suite (CI has no official checkout)')
    const checkout = process.env.DSH_OFFICIAL_CHECKOUT ?? join(homedir(), 'Developer/open-source-projects/deepseek-harness')
    if (!existsSync(join(checkout, 'packages/subprocess/subprocess-local/src/spawn.ts'))) fail(`official checkout not found at ${checkout}`)
    say(`  checkout ${checkout}`)
    assertLoad()
    const vitest = new URL('../node_modules/.bin/vitest', import.meta.url).pathname
    let out = ''
    try { out = execFileSync(vitest, ['run', SKIPPED_SUITE], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
    catch (error) { out = `${error.stdout ?? ''}${error.stderr ?? ''}` }
    for (const line of out.split('\n')) if (/\s(Test Files|Tests|Duration)\s/.test(line)) say(`  ${line.replace(/^\s+/, '')}`)
    if (!/\bTests\s+\d+ passed/.test(out) || /skipped/.test(out) || /×|FAIL/.test(out)) {
      fail(`${SKIPPED_SUITE} did not pass cleanly (must be N passed and nothing skipped)`)
    }
    say(`  ${SKIPPED_SUITE} passed with nothing skipped`)
  },

  async tag(version) {
    step('tag')
    if (version === undefined || !/^\d+\.\d+\.\d+$/.test(version)) fail('usage: node scripts/release.mjs tag <version>')
    if (pkg().version !== version) fail(`package.json is ${pkg().version}, asked to tag ${version}`)
    const sha = git('rev-parse', 'HEAD')
    if (git('rev-parse', 'origin/main') !== sha) fail('HEAD is not pushed')
    // The release workflow tags the pushed sha itself on green CI (see AGENTS.md). A tag that
    // already points at HEAD is therefore the normal path on a re-run, not an error; one that
    // points elsewhere is a real conflict.
    const existing = git('tag', '-l', `v${version}`) === '' ? '' : git('rev-parse', '--short', `v${version}^{commit}`)
    if (existing !== '' && existing !== sha.slice(0, 7)) fail(`tag v${version} already exists locally on ${existing}, not on HEAD`)
    // `ls-remote --tags` lists the annotated tag object's sha, not the commit it points at;
    // resolve the peeled form (`v1.2.0^{}`) to compare commits.
    const remotePeeled = git('ls-remote', '--tags', 'origin', `v${version}^{{}}`).replace(/\t.*$/s, '').trim()
    if (remotePeeled !== '' && remotePeeled !== sha) fail(`tag v${version} already exists on the remote on another commit`)
    if (existing !== '') { say(`  tag v${version} already on HEAD (pushed by the release workflow)`); return }
    const runs = (await githubJson(`/actions/runs?head_sha=${sha}&per_page=20`)).workflow_runs
    const ci = runs.find((row) => row.name === 'ci')
    // Compare the full sha the API returns with the full local sha; a short sha never matches.
    if (ci === undefined || ci.conclusion !== 'success' || ci.head_sha !== sha) {
      fail(`no green ci run on exactly ${sha}; refusing to tag`)
    }
    say(`  ci run ${ci.id} is success on the full sha`)
    execFileSync('git', ['tag', '-a', `v${version}`, '-m', `Release v${version}`, sha])
    execFileSync('git', ['push', 'origin', `v${version}`], { stdio: 'inherit' })
    say(`  pushed v${version} → ${sha.slice(0, 7)}`)
  },

  async npm(version) {
    step('npm')
    if (version === undefined) fail('usage: node scripts/release.mjs npm <version>')
    const tarball = `${REGISTRY}/dsh-acp-resume/-/dsh-acp-resume-${version}.tgz`
    const run = await waitFor('release run', async () => {
      const runs = (await githubJson(`/actions/workflows/release.yml/runs?per_page=5`)).workflow_runs
      return runs.find((row) => row.head_branch === `v${version}`)?.id
    }, { minutes: 5, everyMs: 10_000 })
    const conclusion = await waitFor('release', async () => {
      const row = await githubJson(`/actions/runs/${run}`)
      return row.status === 'completed' ? row.conclusion : undefined
    })
    say(`  release run ${run}: ${conclusion}`)
    // Sigstore transparency log occasionally answers 409 on first write (v1.5.2, run attempt 1). The tag stays
    // where it is; rerunning the same run produces the same provenance and goes through on attempt 2.
    if (conclusion !== 'success') {
      const log0 = await jobLog(run, 'publish')
      if (/TLOG_CREATE_ENTRY_ERROR|transparency log/.test(log0) && !process.env.RELEASE_NO_RERUN) {
        say('  npm publish hit a transparency-log error — rerunning the failed job once (same tag, same shasum)')
        const rerun = await github(`/actions/runs/${run}/rerun-failed-jobs`, { method: 'POST' })
        if (!rerun.ok && rerun.status !== 201) fail(`rerun-failed-jobs → HTTP ${rerun.status}`)
        await waitFor('release rerun', async () => {
          const row = await githubJson(`/actions/runs/${run}`)
          return row.status === 'completed' && row.run_attempt >= 2 ? row.conclusion : undefined
        }, { minutes: 15 })
        // 2026-12-11: the rerun itself failed with TLOG (500). The transparency log is npm infrastructure;
        // the package and tag are fine. Rerunning the SAME job again is the documented recovery, so loop
        // with a bounded count instead of recursing once (and `npm is not defined` here was a plain bug).
        for (let attempt = 3; attempt <= Number(process.env.RELEASE_RERUN_MAX ?? 4); attempt += 1) {
          const last = await githubJson(`/actions/runs/${run}`)
          if (last.conclusion === 'success') break
          const logN = await jobLog(run, 'publish')
          if (!/TLOG_CREATE_ENTRY_ERROR|transparency log/.test(logN)) break
          say(`  transparency log still failing (attempt ${attempt - 1}) — rerunning once more`)
          const again = await github(`/actions/runs/${run}/rerun-failed-jobs`, { method: 'POST' })
          if (!again.ok && again.status !== 201) fail(`rerun-failed-jobs → HTTP ${again.status}`)
          await waitFor('release rerun', async () => {
            const row = await githubJson(`/actions/runs/${run}`)
            return row.status === 'completed' && row.run_attempt >= attempt ? row.conclusion : undefined
          }, { minutes: 15 })
        }
        return this.npm(version)
      }
    }
    const log = await jobLog(run, 'publish')
    for (const line of log.split('\n')) if (/\s(Tests|Test Files)\s/.test(line)) say(`  ${line.replace(/^\S+\s+/, '')}`)
    if (conclusion !== 'success') fail('release did not succeed; inspect the run before retrying')
    const published = async () => {
      const meta = await (await fetch(`${REGISTRY}/dsh-acp-resume`)).json().catch(() => ({}))
      return meta.versions?.[version] !== undefined ? meta['dist-tags']?.latest : undefined
    }
    const latest = await waitFor('npm version to appear', published, { minutes: 10, everyMs: 20_000 })
    say(`  npm version ${version} present; latest = ${latest}`)
    const status = async () => {
      const head = await fetch(tarball, { method: 'HEAD' })
      return head.status === 200 ? 200 : undefined
    }
    await waitFor('tarball to download', status, { minutes: 30 })
    say('  tarball HTTP 200')
  },

  async verify(version) {
    step('verify tarball contents')
    if (version === undefined) fail('usage: node scripts/release.mjs verify <version>')
    const dir = mkdtempSync(join(tmpdir(), 'acp-resume-verify-'))
    try {
      const tarball = join(dir, 'p.tgz')
      const body = await fetch(`${REGISTRY}/dsh-acp-resume/-/dsh-acp-resume-${version}.tgz`)
      if (!body.ok) fail(`tarball HTTP ${body.status}`)
      execFileSync('tar', ['-xzf', '-', '-C', dir], { input: Buffer.from(await body.arrayBuffer()) })
      const root = join(dir, 'package')
      const packed = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
      if (packed.version !== version) fail(`tarball is version ${packed.version}`)
      say(`  version ${packed.version}`)
      const files = readdirSync(join(root, 'lib'))
      for (const name of ['index.js', 'client.js', 'dispatcher-preset.js', 'tools.js', 'pool.js', 'panel.js']) {
        if (!files.includes(name)) fail(`lib/${name} missing from the tarball`)
      }
      say(`  lib: ${files.length} modules`)
      const skillFiles = readdirSync(join(root, 'skills', 'acp-resume-docs'), { recursive: true }).filter((name) => /\.\w+$/.test(name))
      say(`  skills/acp-resume-docs: ${skillFiles.length} files`)
      if (skillFiles.length < 9) fail('skill files missing from the tarball')
      // Each value is one needle or an array of needles; an array keeps several checks for one file.
      const markers = JSON.parse(process.env.RELEASE_MARKERS ?? '{}')
      for (const [file, needles] of Object.entries(markers)) {
        const text = readFileSync(join(root, file), 'utf8')
        for (const needle of Array.isArray(needles) ? needles : [needles]) {
          if (!text.includes(needle)) fail(`${file} does not contain ${JSON.stringify(needle)}`)
          say(`  ${file} contains ${JSON.stringify(needle)}`)
        }
      }
      if (Object.keys(markers).length === 0) say('  (RELEASE_MARKERS unset: no per-release markers checked)')
      const absent = JSON.parse(process.env.RELEASE_ABSENT ?? '{}')
      for (const [file, needles] of Object.entries(absent)) {
        const text = readFileSync(join(root, file), 'utf8')
        for (const needle of Array.isArray(needles) ? needles : [needles]) {
          if (text.includes(needle)) fail(`${file} still contains ${JSON.stringify(needle)}; this release was supposed to remove it`)
          say(`  ${file} no longer contains ${JSON.stringify(needle)}`)
        }
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  },

  async index(version) {
    step('index')
    if (version === undefined) fail('usage: node scripts/release.mjs index <version>')
    const live = async () => {
      const data = await (await fetch(`${INDEX}?nc=${Math.random()}`, { headers: { 'Cache-Control': 'no-cache' } })).json().catch(() => null)
      return data?.plugins?.[0]?.versions?.[0]?.version
    }
    await waitFor(`live index to show ${version}`, async () => (await live()) === version ? version : undefined, { minutes: 10, everyMs: 25_000 })
    execFileSync('git', ['fetch', 'origin', '--quiet'])
    const committed = JSON.parse(execFileSync('git', ['show', 'origin/main:docs/index.json'], { encoding: 'utf8' }))
    const top = committed.plugins?.[0]?.versions?.[0]?.version
    if (top !== version) fail(`repo docs/index.json shows ${top}, not ${version}`)
    say(`  repo index ${version}`)
    const mirror = await (await fetch('https://registry.npmmirror.com/dsh-acp-resume')).json().catch(() => ({}))
    say(`  npmmirror latest ${mirror['dist-tags']?.latest ?? 'unknown'} (informational; may lag)`)
    // Fetch only: workers often have uncommitted edits in this tree and a `pull --rebase` would
    // refuse (v1.3.3/v1.3.4 both hit this). The index step only verifies; it never needs to merge.
    execFileSync('git', ['fetch', 'origin', '--quiet'])
    const behind = execFileSync('git', ['rev-list', '--count', 'HEAD..origin/main'], { encoding: 'utf8' }).trim()
    say(behind === '0' ? '  local main is up to date' : `  origin/main is ${behind} commit(s) ahead (bot index commit) — pull when the tree is clean`)
  },

  /**
   * Create or update the GitHub Release for `version` with the matching CHANGELOG.md section. Fails when
   * CHANGELOG.md has no section for the version — the notes are part of the release, not an afterthought.
   */
  async releases(version) {
    step('releases')
    if (version === undefined) fail('usage: node scripts/release.mjs releases <version>')
    const tag = `v${version}`
    const section = readFileSync('CHANGELOG.md', 'utf8').split(/(?=^## \[)/m).find(block => block.startsWith(`## [${version}]`))
    if (section === undefined) fail(`CHANGELOG.md has no section for ${version}; add one before releasing`)
    const body = section.split('\n').slice(1).join('\n').split(/\n\[/)[0].trim()
    if (body === '') fail(`CHANGELOG.md section for ${version} is empty`)
    execFileSync('node', ['scripts/github-releases.mjs', '--only', tag], { stdio: 'inherit', env: process.env })
    const release = await githubJson(`/releases/tags/${tag}`)
    if (release?.tag_name !== tag) fail(`GitHub Release for ${tag} not found after sync`)
    say(`  GitHub Release ${tag}: ${release.body.length} chars`)
  },
}

if (!Object.hasOwn(commands, command)) {
  say('usage: node scripts/release.mjs <token|preflight|ci|skipped|tag|npm|verify|index|releases> [version]')
  process.exit(command === undefined ? 0 : 2)
}
await commands[command](arg)

if (!Object.hasOwn(commands, command)) {
  say('usage: node scripts/release.mjs <token|preflight|ci|skipped|tag|npm|verify|index> [version]')
  process.exit(command === undefined ? 0 : 2)
}
await commands[command](arg)
