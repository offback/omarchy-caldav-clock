#!/usr/bin/env bash
# Offscreen smoke test: sync a mock calendar, create an event through the native
# editor, then confirm the cache reset lands and the panel returns to the day view.
#
# The harness is assembled in a temp dir (see shell.qml) because quickshell will
# not import modules from outside its own config folder. Nothing is written
# inside the plugin tree, so `omarchy plugin validate .` stays clean.
set -euo pipefail

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
src=$(cd "$here/../.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/caldav-smoke.XXXXXX")
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/fixture" "$work/home/rt" "$work/bin"
chmod 700 "$work/home/rt"
cp "$here/shell.qml" "$work/shell.qml"
# The mock stands in for `node`, and its own `#!/usr/bin/env node` would resolve
# straight back to itself on PATH. Pin the shebang to the real interpreter here.
printf '#!%s\n' "$(command -v node)" > "$work/bin/node"
tail -n +2 "$here/mock/node" >> "$work/bin/node"
chmod +x "$work/bin/node"
for f in Service.qml EventSession.qml Model.js EventsModel.js; do
  ln -s "$src/$f" "$work/fixture/$f"
done

log=$work/run.log
set +e
PATH="$work/bin:$PATH" HOME="$work/home" XDG_RUNTIME_DIR="$work/home/rt" \
  QT_QPA_PLATFORM=offscreen timeout 90 qs -p "$work" >"$log" 2>&1
status=$?
set -e

if [ "$status" -eq 0 ] && grep -q 'Smoke passed' "$log"; then
  echo "smoke: passed (exit $status)"
  exit 0
fi
echo "smoke: FAILED (exit $status)"
grep -E 'ERROR|WARN.*(unavailable|Failed|Error:)' "$log" | head -20 || tail -20 "$log"
exit 1
