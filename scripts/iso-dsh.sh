#!/bin/bash
# 起一个隔离的 DSH 0.3.0-rc.1(web profile),装指定 tgz,给一个可访问的 URL。
# 所有隔离硬规矩内置(docs/LESSONS.md §五 / 1.9.0-UX-AUDIT §0):
#   独立 DSH_HOME + HOME;pin 目录选择器(browse 一对);SSH_CONNECTION 兜底;假 osascript;
#   不碰用户桌面 DSH / ~/.dsh / ~/.gemini。用法: [ISO_PORT=0] [EXTRA_YAML_FILE=/path/to.yml] scripts/iso-dsh.sh <tag> <tgz> [lingee|lingee2]
#   <tag>            隔离目录名(/tmp/<tag>-dsh)
#   <tgz>            要装的插件包
#   lingee           (可选)把用户 profile 里的 lingee-cli 后端原样抄进隔离 profile(只读用户文件)
#   lingee2          (可选)抄入 lingee-cli(biz) 并追加第二个 lingee-prod(prod) 块(用于多实例验证)
#   ISO_PORT         (可选,默认 0 随机空闲端口)传给 --port,避免 3080 被其他实例占用报 EADDRINUSE
#   EXTRA_YAML_FILE  (可选)附加到 subagent-acp-resume config 下的 YAML 片段文件(如自定义 backends/defaultBackend)
set -euo pipefail
TAG="${1:?tag}"; TGZ="${2:?tgz}"; WITH_LINGEE="${3:-}"
ISO_PORT="${ISO_PORT:-0}"
EXTRA_YAML_FILE="${EXTRA_YAML_FILE:-}"
ROOT="/tmp/${TAG}-dsh"; export DSH_HOME="$ROOT/home"; export ISO_HOME="$ROOT/ws"
# HARD GATE (docs/LESSONS.md 2026-12-15): a launch that forgot DSH_HOME once read the USER's ~/.dsh/profiles/web
# and wrote into the user's storage. Every DSH invocation below goes through `dsh_cli`, which always sets it,
# and we refuse to run unless the isolated home is under /tmp.
case "$DSH_HOME" in /tmp/*) ;; *) echo "✗ DSH_HOME must be under /tmp, got $DSH_HOME"; exit 1;; esac
dsh_cli() { HOME="$ISO_HOME" DSH_HOME="$DSH_HOME" "$CLI" "$@"; }
APP="/Applications/DeepSeek Harness.app/Contents"
CLI="$APP/Resources/runtime/cli/bin/dsh"
mkdir -p "$DSH_HOME" "$ISO_HOME" "$ROOT/bin" "$ROOT/logs"
# --- 假 osascript:只记日志、exit 1(证据:验证没透传到用户桌面) ---
cat > "$ROOT/bin/osascript" <<'EOF'
#!/bin/bash
echo "$(date '+%H:%M:%S') osascript called: $*" >> "$(dirname "$0")/../logs/osascript.log"
exit 1
EOF
chmod +x "$ROOT/bin/osascript"
# --- 用户 profile 里 lingee-cli 后端(只读) ---
# --- 建 profile(桌面 app 自带的 CLI 0.3.0-rc.1;bin/dsh 自己就是 ELECTRON_RUN_AS_NODE 包装,直接跑它) ---
dsh_cli --profile web --dump-config > "$ROOT/logs/dump-before.txt" 2>&1 || true
PROFILE_YML="$DSH_HOME/profiles/web/cordis.patch.yml"
[ -f "$PROFILE_YML" ] || { echo "✗ profile 没建出来: $PROFILE_YML"; ls -R "$DSH_HOME" | head; exit 1; }
cp "$PROFILE_YML" "$ROOT/profile.orig.yml"
# --- pin 目录选择器:禁 auto + 禁 native + 插 browse 一对(整文件覆写模板的注释+[]) ---
cat > "$PROFILE_YML" <<'YAML'
# Your patch layer for this dsh profile, applied after every bundle layer.
# Isolated verification profile (docs/LESSONS.md §五): directory picker pinned to browse-only.
- id: directory-picker
  name: '@deepseek-ai/dsh-host-directory-picker-auto'
  disabled: true
- id: ui-directory-picker-native
  name: '@deepseek-ai/dsh-client-ui-directory-picker-native'
  disabled: true
- insert:
    - id: directory-picker-browse-host
      name: '@deepseek-ai/dsh-host-directory-picker-browse'
    - id: directory-picker-browse-surface
      name: '@deepseek-ai/dsh-client-ui-directory-picker-browse'
YAML
# --- 我们插件的配置(id-targeted override;never insert,DUPLICATE_PROVIDER);可选带 lingee 后端 ---
cat >> "$PROFILE_YML" <<'YAML'
- id: subagent-acp-resume
  name: 'dsh-acp-resume'
  config:
    providerName: acp-resume
    command: /Users/Tulane/.local/bin/kiro-cli
    args: [acp]
    permission: allow
YAML
if [ "$WITH_LINGEE" = "lingee" ] || [ "$WITH_LINGEE" = "lingee2" ]; then
  # 原样抄用户 profile 里的 lingee-cli 块(只读用户文件);块前面加 backends: 键
  {
    echo "    backends:"
    sed -n '/^      lingee-cli:/,/^      [a-z]/p' ~/.dsh/profiles/desktop/cordis.patch.yml | sed '$d'
    if [ "$WITH_LINGEE" = "lingee2" ]; then
      sed -n '/^      lingee-cli:/,/^      [a-z]/p' ~/.dsh/profiles/desktop/cordis.patch.yml | sed '$d' \
        | sed 's/^      lingee-cli:/      lingee-prod:/' \
        | sed 's|/lingee-cli/biz|/lingee-cli/prod|g'
    fi
  } >> "$PROFILE_YML"
  grep -q "lingee-cli:" "$PROFILE_YML" || { echo "✗ lingee 块没抄到"; exit 1; }
fi
if [ -n "$EXTRA_YAML_FILE" ]; then
  [ -f "$EXTRA_YAML_FILE" ] || { echo "✗ EXTRA_YAML_FILE 不存在: $EXTRA_YAML_FILE"; exit 1; }
  cat "$EXTRA_YAML_FILE" >> "$PROFILE_YML"
fi
# --- 装插件 ---
dsh_cli plugin --profile web add "$TGZ" > "$ROOT/logs/plugin-add.txt" 2>&1 || { echo "✗ 装插件失败:"; tail -5 "$ROOT/logs/plugin-add.txt"; exit 1; }
# --- 核四项 ---
DUMP=$(dsh_cli --profile web --dump-config 2>&1 || true)
echo "$DUMP" > "$ROOT/logs/dump-after.txt"
if echo "$DUMP" | grep -q "name mismatch"; then echo "✗ dump-config: name mismatch(pin 没生效)"; exit 1; fi
echo "$DUMP" | grep -q "directory-picker-auto" && echo "$DUMP" | grep -A1 "directory-picker-auto" | grep -q "disabled: true" || { echo "⚠ auto 行未见 disabled: true"; }
echo "$DUMP" | grep -q "dsh-client-ui-directory-picker-browse" || { echo "⚠ 未见 browse surface"; }
echo "$DUMP" | grep -qiE "incompatible|denies it|exemption" && { echo "⚠ dump 里有 incompatible 字样:"; echo "$DUMP" | grep -iE "incompatible|denies" | head -3; }
# --- 启动 ---
BEFORE=$(ps -Ao pid,comm | awk '$2=="osascript"' | wc -l | tr -d ' ')
PATH="$ROOT/bin:$PATH" SSH_CONNECTION="127.0.0.1 1 127.0.0.1 1" nohup env HOME="$ISO_HOME" DSH_HOME="$DSH_HOME" "$CLI" --profile web --port "$ISO_PORT" > "$ROOT/logs/dsh.log" 2>&1 &
DSH_PID=$!
echo "$DSH_PID" > "$ROOT/dsh.pid"
for i in $(seq 1 60); do
  URL=$(grep -oE 'http://127\.0\.0\.1:[0-9]+[^ ]*' "$ROOT/logs/dsh.log" | head -1 || true)
  [ -n "$URL" ] && break; sleep 1
done
AFTER=$(ps -Ao pid,comm | awk '$2=="osascript"' | wc -l | tr -d ' ')
# HARD CHECK: the launched process (strictly scoped to $DSH_PID / $ROOT — never global `pgrep --profile web`
# which could match and kill another isolated instance!) must open files under $DSH_HOME and ZERO under ~/.dsh.
sleep 3
LaunchedPid=""
if kill -0 "$DSH_PID" 2>/dev/null; then
  # Resolve direct child if wrapper shell spawned Electron/Node; otherwise check $DSH_PID itself.
  ChildPid=$(pgrep -P "$DSH_PID" | head -1 || true)
  LaunchedPid="${ChildPid:-$DSH_PID}"
else
  # Fallback strictly filtered by this instance's $ROOT path via lsof.
  LaunchedPid=$(lsof -t +D "$DSH_HOME" 2>/dev/null | head -1 || true)
fi
if [ -z "$LaunchedPid" ]; then echo "✗ no launched dsh process found for $ROOT"; exit 1; fi
OpenedIso=$(lsof -p "$LaunchedPid" 2>/dev/null | grep -c "$DSH_HOME" || true)
OpenedUser=$(lsof -p "$LaunchedPid" 2>/dev/null | grep -c "/Users/[^/]*/.dsh/" || true)
if [ "$OpenedIso" = "0" ] || [ "$OpenedUser" != "0" ]; then
  echo "✗ launched pid $LaunchedPid opened iso=$OpenedIso user=~/.dsh:$OpenedUser — killing"; kill "$LaunchedPid" 2>/dev/null || true; exit 1
fi
echo "=== 隔离 DSH 就位 ==="
echo "  URL:    ${URL:-✗ 60s 内没出 URL(看 $ROOT/logs/dsh.log)}"
echo "  PID:    $(cat "$ROOT/dsh.pid") | DSH_HOME: $DSH_HOME"
echo "  真实 osascript 启动前 $BEFORE / 启动后 $AFTER (应 0/0) | 假 osascript 日志: $(cat "$ROOT/logs/osascript.log" 2>/dev/null | wc -l | tr -d ' ') 条"
echo "  启动日志 incompatible/denies: $(grep -ciE 'incompatible|denies it' "$ROOT/logs/dsh.log" || echo 0) 行(应 0)"
echo "  lingee 后端: $([ -n "$WITH_LINGEE" ] && echo 已抄入 || echo 未配)"
