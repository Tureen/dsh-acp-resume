#!/usr/bin/env bash
# D193 变异测试:故意改坏 src/pool.ts 的 D192 两处,看 tests/d192-reset-rebinds-bot-backend.spec.ts 红不红。
# 每个变异跑完立刻 `git checkout -- src/pool.ts` 还原;脚本退出时再还原一次(trap),保证不留痕。
#
# 用法:bash docs/design/d193-probes/mutate.sh [spec 路径,默认 tests/d192-reset-rebinds-bot-backend.spec.ts]
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
SPEC="${1:-tests/d192-reset-rebinds-bot-backend.spec.ts}"
TARGET=src/pool.ts
restore() { git checkout -- "$TARGET"; }
trap restore EXIT

# 变异表:名字<TAB>原串<TAB>替换串(\n 代表换行,python 侧还原)
MUTS=(
  $'M1 sameBackend 整个条件删掉\tif (sameBackend && entry.command\tif (entry.command'
  $'M2 backendForReset 回退成 current.backend\tconst backendForReset = bot === undefined ? current.backend : (bot.backend ?? null)\tconst backendForReset = current.backend'
  $'M3 左侧 ?? DEFAULT_BACKEND 删掉\t(entry.backend ?? DEFAULT_BACKEND) === (backendForAgent\tentry.backend === (backendForAgent'
  $'M4 右侧 ?? DEFAULT_BACKEND 删掉\t=== (backendForAgent ?? DEFAULT_BACKEND)\t=== backendForAgent'
  $'M5 resolved.backend.name 换成 current.backend\tbackend: resolved.backend.name,\tbackend: current.backend,'
  $'M6 sameBackend 取反\t=== (backendForAgent ?? DEFAULT_BACKEND)\t!== (backendForAgent ?? DEFAULT_BACKEND)'
  $'M7 assertSameAgent 不看 Bot(回退成 entry.backend)\tconst backendForAgent = botForAgent === undefined ? entry.backend : (botForAgent.backend ?? entry.backend)\tconst backendForAgent = entry.backend'
  $'M8 Bot 无 backend 时回落 DEFAULT 而非 entry.backend\t(botForAgent.backend ?? entry.backend)\t(botForAgent.backend ?? DEFAULT_BACKEND)'
  $'M9 backendForReset 回落 current.backend(复验建议修法,应活)\t(bot.backend ?? null)\t(bot.backend ?? current.backend)'
  $'M10 reset 不刷 args\tbackend: resolved.backend.name,\\n      command: resolved.command,\\n      args: [...resolved.args],\tbackend: resolved.backend.name,\\n      command: resolved.command,\\n      args: current.args,'
)

printf 'mutation\tresult\tdetail\n'
for m in "${MUTS[@]}"; do
  IFS=$'\t' read -r name from to <<<"$m"
  restore
  python3 - "$TARGET" "$from" "$to" <<'PY'
import sys
path, frm, to = sys.argv[1], sys.argv[2].replace('\\n', '\n'), sys.argv[3].replace('\\n', '\n')
src = open(path, encoding='utf-8').read()
n = src.count(frm)
if n != 1:
    print(f'ANCHOR-COUNT {n} for {frm!r}', file=sys.stderr); sys.exit(2)
open(path, 'w', encoding='utf-8').write(src.replace(frm, to))
PY
  if ! git diff --quiet -- "$TARGET"; then
    out=$(./node_modules/.bin/vitest run "$SPEC" 2>&1 || true)
    failed=$(printf '%s' "$out" | grep -E '^\s*Tests ' | sed -E 's/^\s*Tests\s+//' || true)
    names=$(printf '%s' "$out" | { grep -E '^\s*× ' || true; } | sed -E 's/^\s*× //' | cut -c1-70 | paste -sd '|' -)
    if printf '%s' "$out" | grep -qE 'Tests\s+[0-9]+ failed'; then
      printf '%s\tKILLED\t%s — %s\n' "$name" "$failed" "$names"
    else
      printf '%s\tALIVE\t%s\n' "$name" "$failed"
    fi
  else
    printf '%s\tSKIPPED\tanchor not applied\n' "$name"
  fi
done
restore
