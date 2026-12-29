#!/usr/bin/env bash
# Whether latest-linux.yml names files that lie beside it, with the size and the checksum they have. The apps out there
# read this file; one that is wrong keeps every one of them from updating.
#   bash tools/check-update-manifest.sh <latest-linux.yml> [<version>]
set -euo pipefail
manifest="$1" folder="$(dirname "$1")"
fail() { echo "::error title=latest-linux.yml::$1"; exit 1; }
if [[ -n "${2:-}" ]]; then grep -qxF "version: $2" "$manifest" || fail "another version than $2"; fi
kinds=''
while read -r url sha512 size; do
  [[ -f "$folder/$url" ]] || fail "$url is not there"
  [[ "$(stat -c %s "$folder/$url")" == "$size" ]] || fail "$url has another size"
  [[ "$(openssl dgst -sha512 -binary "$folder/$url" | base64 -w0)" == "$sha512" ]] || fail "$url has another checksum"
  kinds+=" ${url##*.}"
done < <(awk '/^ *- url: / { url = $3 } /^ +sha512: / { sum = $2 } /^ +size: / { print url, sum, $2 }' "$manifest")
[[ "$(tr ' ' '\n' <<<"$kinds" | sort | xargs)" == 'AppImage deb' ]] || fail "it names$kinds instead of one AppImage and one .deb"
