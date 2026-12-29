#!/usr/bin/env bash
# Puts together what a release holds, from the installers of this run, and checks that nothing is missing or too much.
# Publishes nothing. Used by the job that publishes and, in every run, by one that only shows the list.
#   bash tools/release-files.sh <folder> <version> <linux: true|false> [<tag of the last release>]
# Linux apps look for latest-linux.yml in the newest release. A release without Linux ("false") therefore carries the
# packages of the last one on: the apps find their own version there and nothing to complain about.
set -euo pipefail
folder="$1" version="$2" linux="$3" last="${4:-}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fail() { echo "::error title=Files of the release::$1"; exit 1; }

cd "$folder"
wanted=("Void-Code-$version-x64.exe" "Void-Code-$version-x64.exe.blockmap" latest.yml)
if [[ "$linux" == true ]]; then
  wanted+=(Void-Code-x86_64.AppImage "Void-Code-$version-amd64.deb" latest-linux.yml)
  bash "$here/check-update-manifest.sh" latest-linux.yml "$version"
elif [[ -n "$last" ]] && gh release view "$last" -R "$GITHUB_REPOSITORY" --json assets --jq '.assets[].name' | grep -qx latest-linux.yml; then
  gh release download "$last" -R "$GITHUB_REPOSITORY" -p latest-linux.yml -p '*.AppImage' -p '*.deb'
  bash "$here/check-update-manifest.sh" latest-linux.yml
  wanted+=(Void-Code-x86_64.AppImage "$(ls ./*.deb | sed 's|^\./||')" latest-linux.yml)
  echo "::notice::The Linux packages of $last are carried on."
else
  echo "::notice::This release has no Linux packages, and ${last:-no release before it} had none."
fi
rm -f SHA256SUMS
diff <(printf '%s\n' "${wanted[@]}" | sort) <(ls -1 | sort) || fail 'not the files it should hold (left: wanted, right: there)'
sha256sum -- * > SHA256SUMS
{
  echo "### Void Code $version: files of the release"
  echo
  echo '| File | MB |'
  echo '| --- | ---: |'
  for file in *; do echo "| \`$file\` | $(awk -v n="$(stat -c %s "$file")" 'BEGIN { printf "%.1f", n / 1e6 }') |"; done
  echo
  echo '```'
  cat SHA256SUMS
  echo '```'
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
