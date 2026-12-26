#!/usr/bin/env bash
# Prepares /root/void-build in WSL for the trial build. Everything except the apt packages stays in that folder.
# T3 Code comes in the version Void Code stays on (void/backports/backports.json).
set -euo pipefail
B=/root/void-build; HERE="$(cd "$(dirname "$0")/.." && pwd)"
TAG="$(sed -nE 's/.*"tag": "(v[0-9.]+)".*/\1/p' "$HERE/void/backports/backports.json")"; mkdir -p $B; cd $B
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends libsecret-1-dev pkg-config build-essential python3 ca-certificates curl unzip xz-utils >/dev/null
export VP_HOME=$B/vp CI=1
if [ ! -x $VP_HOME/bin/vp ]; then curl -fsSL https://vite.plus -o vp-install.sh; VP_VERSION=1.8.0 bash vp-install.sh; fi
ls $VP_HOME $VP_HOME/bin
export PATH=$VP_HOME/bin:$PATH
vp --version
if [ ! -d src/.git ]; then
  git clone -q --depth 1 --branch "$TAG" --no-checkout https://github.com/pingdotgg/t3code.git src
  cd src; git sparse-checkout set --no-cone '/*' '!/.repos/'; git checkout -q "$TAG"
else cd src; fi
git log -1 --format='%H %s'
vp install 2>&1 | tail -15
echo SETUP-OK
