#!/usr/bin/env bash
# Builds the Windows installer in WSL, the same way GitHub Actions will. Usage: wsl-build.sh <version>
set -euo pipefail
VERSION="${1:?version}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
B=/root/void-build
export VP_HOME=$B/vp PATH=$B/vp/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin CI=1
cd $B/src
git reset -q --hard
git clean -fdq -e node_modules
rm -rf apps/*/dist apps/*/dist-electron release
# The patches first, then the packages: the folder may still hold those of an earlier list of patches.
node "$HERE/void/apply-backports.mjs" .
vp install 2>&1 | tail -3
# Public sign-in and relay ids, the same ones official preview builds take from .env.example.
set -a; eval "$(grep -E '^T3CODE_(CLERK_PUBLISHABLE_KEY|CLERK_JWT_TEMPLATE|CLERK_CLI_OAUTH_CLIENT_ID|RELAY_URL)=' .env.example)"; set +a
t() { local s=$SECONDS; echo "== $1"; shift; "$@"; echo "   took $((SECONDS - s))s"; }
t "apply source" node "$HERE/void/apply-source.mjs" .
t "rename texts" node "$HERE/void/rename-texts.mjs" .
t "german texts" node "$HERE/void/add-texts.mjs" .
t "untranslated" node "$HERE/void/untranslated.mjs" . --out "$HERE/build/untranslated.json"
t "version" node scripts/update-release-package-versions.ts "$VERSION"
t "build" vp run build:desktop
t "web icons" node scripts/apply-web-brand-assets.ts production apps/server/dist/client
t "apply dist" node "$HERE/void/apply-dist.mjs" .
mkdir -p native/resource-monitor/target/x86_64-pc-windows-msvc/release
cp "$HERE/build/t3-resource-monitor.exe" native/resource-monitor/target/x86_64-pc-windows-msvc/release/
export T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR=true
export T3CODE_DESKTOP_UPDATE_REPOSITORY="$(node -p "require('$HERE/void/brand.json').updateRepository")"
t "package" node scripts/build-desktop-artifact.ts --platform win --target nsis --arch x64 --build-version "$VERSION" --skip-build --keep-stage --verbose
ls -la release
cat release/latest.yml
mkdir -p "$HERE/build/release"
cp release/* "$HERE/build/release/"
echo BUILD-OK
