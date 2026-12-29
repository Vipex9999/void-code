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
# The package manager's way to write a version with a hyphen; it still sorts void.9 before void.10.
for line in 'Package: void-code' "Version: ${version/-/'~'}" 'License: Void Code License' 'Architecture: amd64'; do grep -qxF " $line" deb.txt || fail "the .deb does not say \"$line\""; done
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

# Names of T3 Code where the system or the user's folders get to see them. Inside the app its parts keep theirs, and the
# description says, as the licence wants it, what Void Code is built on.
said() { grep -HE "$@" | grep -v 'It is built on the T3 Code source code' | cut -c1-200; }
apps=('deb/opt/Void Code/resources' squashfs-root/resources)
found="$( { find deb squashfs-root \( -name '*t3code*' -o -name 'com.t3tools*' \) -not -path '*/resources/*'
  said 't3code|t3tools|T3 Code' -r scripts/postinst scripts/postrm deb/usr/share/applications squashfs-root/*.desktop squashfs-root/AppRun
  for app in "${apps[@]}"; do
    said 'snap-shot@t3|T3SnapShot|com\.t3tools|T3 Code|pingdotgg' -r "$app/gnome-extension"
    said 'com\.t3tools\.T3Code|T3 Code' "$app"/{kde,hyprland}-capture/t3-*
  done; } || true)"
[[ -z "$found" ]] || { echo "$found"; fail 'a name of T3 Code, see above'; }

# Where updates come from, and that the updater finds and accepts these very files.
for source in "${apps[@]/%//app-update.yml}"; do
  for line in "owner: ${repo%/*}" "repo: ${repo#*/}" 'provider: github' 'updaterCacheDirName: void-code-updater'; do grep -qxF "$line" "$source" || fail "$source does not say \"$line\""; done
done
[[ "$(cat 'deb/opt/Void Code/resources/package-type')" == deb ]] || fail 'the .deb does not know that it is one'
bash "$here/check-update-manifest.sh" "$folder/latest-linux.yml" "$version"
echo "Both packages are fine: $(du -h "$image" "$deb" | awk '{ print $1 }' | paste -sd ' ')"
