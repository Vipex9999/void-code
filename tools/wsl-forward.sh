#!/usr/bin/env bash
# Applies Void Code to other upstream versions and builds today's upstream main. Uses its own clone.
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; B=/root/void-build
export VP_HOME=$B/vp PATH=$B/vp/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin CI=1
cd $B
[ -d fwd/.git ] || { git clone -q --filter=blob:none --no-checkout https://github.com/pingdotgg/t3code.git fwd; cd fwd; git sparse-checkout set --no-cone '/*' '!/.repos/'; cd ..; }
cd fwd; git fetch -q origin --tags
for t in v0.1.8 v0.1.9 v0.1.10 v0.1.11 v0.1.12 v0.1.13 origin/main; do
  git checkout -q -f "$t"; git clean -fdq -e node_modules
  echo "apply $t: $(node "$HERE/void/apply-source.mjs" . 2>&1 | grep -E '^Void Code:|Error:|^  [a-zA-Z"]' | head -2 | tr '\n' ' ')"
done
git reset -q --hard; git checkout -q -f origin/main; git log -1 --format='main %h %cd'; git describe --tags --abbrev=0
vp install 2>&1 | tail -1
node "$HERE/void/apply-source.mjs" . && node "$HERE/void/rename-texts.mjs" . && vp run build:desktop > $B/fwd-build.log 2>&1 && node "$HERE/void/apply-dist.mjs" . && echo FORWARD-BUILD-OK || { echo FORWARD-BUILD-FAILED; tail -15 $B/fwd-build.log; }
# Upstream's own tests of the renderer against the renamed source (baseline = same tests on clean source).
