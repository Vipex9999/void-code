#!/usr/bin/env bash
# Opens the AppImage and the .deb after the build and reads what the system will: names, licence, start entry, links,
# the oldest glibc, the update source, and that nothing carries a name of T3 Code, whose app may be installed beside ours.
#   bash tools/check-linux-packages.sh <folder with both and latest-linux.yml> <version> <owner/repo of the updates>
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
folder="$(cd "$1" && pwd)" version="$2" repo="$3"
image="$folder/Void-Code-x86_64.AppImage" deb="$folder/Void-Code-$version-amd64.deb"
fail() { echo "::error title=Linux packages::$1"; exit 1; }

look="$(mktemp -d)"
trap 'rm -rf "$look"' EXIT
cd "$look"
dpkg-deb -I "$deb" | tee deb.txt
for line in 'Package: void-code' "Version: $version" 'License: Void Code License' 'Architecture: amd64'; do grep -qxF " $line" deb.txt || fail "the .deb does not say \"$line\""; done
grep -qF 'libc6 (>= 2.34)' deb.txt || fail 'the .deb asks for another glibc than 2.34'
dpkg-deb -x "$deb" deb
dpkg-deb -e "$deb" scripts
chmod +x "$image" && "$image" --appimage-extract > /dev/null

mapfile -t entries < <(find deb squashfs-root -maxdepth 4 -name '*.desktop' -type f)
(( ${#entries[@]} >= 2 )) || fail 'a package has no start entry'
desktop-file-validate "${entries[@]}"
for entry in "${entries[@]}"; do
  echo "== $entry"; cat "$entry"
  grep -qx 'StartupWMClass=dev.vpex.voidcode' "$entry" || fail "$entry: another window class"
  grep -qx 'MimeType=x-scheme-handler/voidcode;' "$entry" || fail "$entry: other links than voidcode://"
done

# Names of T3 Code where the system or the user's folders get to see them. Inside the app its parts keep theirs.
found="$( { find deb squashfs-root \( -name '*t3code*' -o -name 'com.t3tools*' \) -not -path '*/resources/*'
  grep -rlE 't3code|t3tools|T3 Code' scripts deb/usr/share/applications deb/usr/share/icons squashfs-root/*.desktop squashfs-root/AppRun
  grep -rlE 'snap-shot@t3|T3SnapShot|com\.t3tools|T3 Code|pingdotgg' 'deb/opt/Void Code/resources/gnome-extension' squashfs-root/resources/gnome-extension
  grep -lE 'com\.t3tools\.T3Code|T3 Code' 'deb/opt/Void Code/resources/'{kde,hyprland}-capture/*; } || true)"
[[ -z "$found" ]] || fail "a name of T3 Code in: ${found//$'\n'/, }"

# Where updates come from, and that the updater finds and accepts these very files.
for source in 'deb/opt/Void Code/resources/app-update.yml' squashfs-root/resources/app-update.yml; do
  for line in "owner: ${repo%/*}" "repo: ${repo#*/}" 'provider: github' 'updaterCacheDirName: void-code-updater'; do grep -qxF "$line" "$source" || fail "$source does not say \"$line\""; done
done
[[ "$(cat 'deb/opt/Void Code/resources/package-type')" == deb ]] || fail 'the .deb does not know that it is one'
bash "$here/check-update-manifest.sh" "$folder/latest-linux.yml" "$version"
echo "Both packages are fine: $(du -h "$image" "$deb" | awk '{ print $1 }' | paste -sd ' ')"
