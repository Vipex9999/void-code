#!/usr/bin/env bash
# Installs the .deb the way the README says, in a fresh system, and tries it: tools/deb-in-container.sh <image> <out dir>
# from the repository's folder, with the package in installer/ and the database in walk/. Runs on GitHub's machines,
# where tools/deb-test-linux.mjs agrees to work; the second half of this file is what happens inside the container.
set -euo pipefail
if [[ "${1:-}" != --inside ]]; then
  image="$1" out="$(mkdir -p "$2" && cd "$2" && pwd)"
  chmod 777 "$out"
  node="$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")"
  exec docker run --rm --shm-size=1g -v "$PWD:/work:ro" -v "$node:/node:ro" -v "$out:/out" -w /work \
    -e GITHUB_ACTIONS -e RUNNER_ENVIRONMENT -e VERSION "$image" bash tools/deb-in-container.sh --inside
fi

export DEBIAN_FRONTEND=noninteractive
# deb-test-linux.mjs works only for the account GitHub gives its machines, hence this name.
useradd --create-home --shell /bin/bash runner
as_user() { runuser -u runner -- env HOME=/home/runner USER=runner VOID_DEB_OUT=/out PATH="$PATH" "$@"; }
apt-get update -qq
cp installer/*.deb /tmp/void-code.deb
apt-get install -y /tmp/void-code.deb > /out/apt.txt 2>&1 || { tail -40 /out/apt.txt; exit 1; }
as_user /node/bin/node tools/deb-test-linux.mjs libraries
apt-get install -y -qq xvfb xauth dbus > /dev/null 2>&1
seed="$(find walk -name statev2.sqlite -print -quit)"
as_user xvfb-run -a -s '-screen 0 1600x1000x24' dbus-run-session -- /node/bin/node tools/deb-test-linux.mjs walk "$seed" /out/walk "$VERSION"
apt-get purge -y void-code >> /out/apt.txt 2>&1
as_user /node/bin/node tools/deb-test-linux.mjs removed /home/runner
