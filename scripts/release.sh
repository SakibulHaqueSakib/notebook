#!/usr/bin/env bash
# Helpers for .github/workflows/release.yml:
#   release.sh check   <tag> [package.json] [CHANGELOG.md]
#   release.sh notes   <tag> <files-dir> <out-notes> [CHANGELOG.md]
#   release.sh publish <tag> <files-dir> <notes-file>
#   release.sh report  <tag> <reports-dir> <files-dir> <out-dir> <release-status>
set -euo pipefail

read_version() {
  node -e '
    const pkg = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    if (typeof pkg.version !== "string" || !pkg.version) process.exit(1);
    process.stdout.write(pkg.version);
  ' "$1"
}

extract_changelog() {
  local ver=$1 file=$2 body
  [ -f "$file" ] || { echo "Missing changelog: $file" >&2; return 1; }
  body=$(awk -v ver="$ver" '
    { sub(/\r$/, "") }
    /^## / {
      if (in_sec) { exit }
      h = substr($0, 4)
      sub(/^\[/, "", h)
      sub(/[\] \t].*$/, "", h)
      if (h == ver) { found = 1; in_sec = 1; next }
    }
    in_sec { lines[++n] = $0 }
    END {
      if (!found) exit 2
      start = 1
      while (start <= n && lines[start] ~ /^[ \t]*$/) start++
      end = n
      while (end >= start && lines[end] ~ /^[ \t]*$/) end--
      for (i = start; i <= end; i++) print lines[i]
    }
  ' "$file") || {
    echo "CHANGELOG.md has no section for version '$ver'." >&2
    return 1
  }
  if [ -z "$body" ]; then
    echo "CHANGELOG.md section for version '$ver' is empty." >&2
    return 1
  fi
  printf '%s\n' "$body"
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

one_file() {
  local dir=$1 pattern=$2
  local -a matches=()
  shopt -s nullglob
  # shellcheck disable=SC2206
  matches=("$dir"/$pattern)
  shopt -u nullglob
  if [ "${#matches[@]}" -eq 0 ] && [ "${3:-}" = optional ]; then return 0; fi
  if [ "${#matches[@]}" -ne 1 ]; then
    echo "Expected 1 file matching '$pattern' in '$dir', found ${#matches[@]}." >&2
    return 1
  fi
  basename "${matches[0]}"
}

list_installers() {
  local dir=$1
  [ -d "$dir" ] || return 0
  (
    cd "$dir"
    shopt -s nullglob
    local -a found=(*.AppImage *.apk *.deb *.dmg *.exe)
    if [ "${#found[@]}" -gt 0 ]; then
      printf '%s\n' "${found[@]}" | LC_ALL=C sort
    fi
  )
}

cmd_check() {
  local tag=${1:?tag required}
  local pkg=${2:-package.json}
  local changelog=${3:-CHANGELOG.md}
  local version
  version=$(read_version "$pkg") || { echo "Could not read version from $pkg." >&2; exit 1; }
  if [ "$tag" != "v$version" ]; then
    echo "Tag '$tag' does not match $pkg version '$version' (expected 'v$version')." >&2
    exit 1
  fi
  extract_changelog "$version" "$changelog" >/dev/null
  echo "Version check ok: $tag matches $pkg ($version) and $changelog."
}

cmd_notes() {
  local tag=${1:?tag required}
  local files_dir=${2:?files dir required}
  local out=${3:?output file required}
  local changelog=${4:-CHANGELOG.md}
  local version=${tag#v}
  local deb appimage exe dmg_arm64 dmg_x64 apk changes sums

  deb=$(one_file "$files_dir" '*-amd64.deb')
  appimage=$(one_file "$files_dir" '*-x86_64.AppImage')
  exe=$(one_file "$files_dir" '*-x64.exe')
  local arm_deb arm_appimage arm_exe windows linux
  arm_deb=$(one_file "$files_dir" '*-arm64.deb' optional)
  arm_appimage=$(one_file "$files_dir" '*-arm64.AppImage' optional)
  arm_exe=$(one_file "$files_dir" '*-arm64.exe' optional)

  windows="- **Windows**: Most laptops (Intel or AMD) use x64 (\`$exe\`)."
  if [ -n "$arm_exe" ]; then
    windows+=" For Snapdragon, choose arm64 (\`$arm_exe\`)."
  fi
  linux="- **Linux**: For Intel or AMD, choose amd64 (\`$deb\`) or x86_64 (\`$appimage\`)."
  if [ -n "$arm_deb$arm_appimage" ]; then
    linux+=" For Raspberry Pi and other ARM computers, choose arm64:"
    if [ -n "$arm_deb" ]; then linux+=" \`$arm_deb\`"; fi
    if [ -n "$arm_deb" ] && [ -n "$arm_appimage" ]; then linux+=" or"; fi
    if [ -n "$arm_appimage" ]; then linux+=" \`$arm_appimage\`"; fi
    linux+="."
  fi
  local mac="- **macOS**: not in this version yet; its tests did not finish."
  if list_installers "$files_dir" | grep -q '\.dmg$'; then
    dmg_arm64=$(one_file "$files_dir" '*-arm64.dmg')
    dmg_x64=$(one_file "$files_dir" '*-x64.dmg')
    mac="- **macOS**: \`$dmg_arm64\` for an Apple chip, \`$dmg_x64\` for an Intel Mac. Open the \`.dmg\` and drag **Notebook** into **Applications**. The app is not signed, so macOS stops it the first time:
  1. Open **Notebook** from Applications. Click **Done**, not **Move to Trash**.
  2. Open **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next to Notebook.
  3. Click **Open** and confirm.

  If macOS says instead that the app is damaged, run \`xattr -dr com.apple.quarantine /Applications/Notebook.app\` once in Terminal and open it again."
  fi
  local android=""
  local signing_note="These installers are not signed yet."
  if list_installers "$files_dir" | grep -q '\.apk$'; then
    apk=$(one_file "$files_dir" '*.apk')
    android=$'\n'"- **Android**: \`$apk\` — Android 11 or later, signed with Notebook’s release key. Open the \`.apk\` on your phone to install or update (allow installs from that app the first time). If you installed an earlier debug build, save a copy of your desk first (**Settings → Save a copy**) and remove the old app before installing this one."
    signing_note="The computer installers are not signed yet."
  fi

  changes=$(extract_changelog "$version" "$changelog")

  sums=$(
    while IFS= read -r name; do
      [ -n "$name" ] || continue
      printf '%s  %s\n' "$(sha256_file "$files_dir/$name")" "$name"
    done < <(list_installers "$files_dir")
  )

  cat >"$out" <<EOF
### Which file do I need?

$windows
$linux

Notebook needs a 64-bit computer.

### Install

$signing_note

- **Windows**: Open the \`.exe\`. It installs for your account without administrator rights. On the first run, click **More info**, then **Run anyway**.
- **Ubuntu / Debian**: In Downloads, run \`sudo apt install ./FILE\` with your \`.deb\` name in place of \`FILE\`. This also puts \`notebook\` on your \`PATH\`.
- **Other Linux**: Make the \`.AppImage\` executable with \`chmod +x FILE\` using its file name, then open it. On Ubuntu 23.10 or later, use the \`.deb\` for sandbox support.
$mac$android

$changes

### SHA-256

\`\`\`
$sums
\`\`\`
EOF
}

cmd_publish() {
  local tag=${1:?tag required}
  local files_dir=${2:?files dir required}
  local notes=${3:?notes file required}
  local version=${tag#v}
  local prerelease=false
  case "$version" in
    # Such as 0.6.0-beta.1.
    *-*) prerelease=true ;;
  esac

  local -a files=()
  local name
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    files+=("$files_dir/$name")
  done < <(list_installers "$files_dir")

  if [ "${#files[@]}" -eq 0 ]; then
    echo "No installer files found in '$files_dir'." >&2
    exit 1
  fi

  if gh release view "$tag" >/dev/null 2>&1; then
    gh release edit "$tag" --title "Notebook $version" --notes-file "$notes" --prerelease="$prerelease"
    gh release upload "$tag" --clobber "${files[@]}"
    echo "Updated release $tag (prerelease=$prerelease, ${#files[@]} files)."
  else
    local -a args=(--title "Notebook $version" --notes-file "$notes" --verify-tag)
    [ "$prerelease" = true ] && args+=(--prerelease)
    gh release create "$tag" "${args[@]}" "${files[@]}"
    echo "Created release $tag (prerelease=$prerelease, ${#files[@]} files)."
  fi
}

cmd_report() {
  local tag=${1:?tag required}
  local reports_dir=${2:?reports dir required}
  local files_dir=${3:?files dir required}
  local out_dir=${4:?out dir required}
  local release_status=${5:-unknown}
  local check_fallback=${CHECK_RESULT:-unknown}
  local build_fallback=${BUILD_RESULT:-unknown}

  rm -rf "$out_dir"
  mkdir -p "$out_dir"

  local job status
  local -a failed_logs=()
  {
    echo "tag: $tag"
    echo "sha: ${GITHUB_SHA:-local}"
    echo "run: ${GITHUB_RUN_NUMBER:-local}"
    echo "time: $(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    echo ""
    echo "jobs:"
    for job in check linux windows linux-arm64 windows-arm64 mac android; do
      if [ -f "$reports_dir/report-$job/status.txt" ]; then
        status=$(tr -d '\r\n' < "$reports_dir/report-$job/status.txt")
      elif [ "$job" = check ]; then
        status=$check_fallback
      elif [ "$build_fallback" = skipped ]; then
        status=skipped
      else
        status="unknown (build: $build_fallback)"
      fi
      echo "  $job: $status"
      if [ "$status" != success ] && [ -f "$reports_dir/report-$job/run.log" ]; then
        cp "$reports_dir/report-$job/run.log" "$out_dir/$job.log"
        failed_logs+=("$job.log")
      fi
    done
    echo "  release: $release_status"
    if [ "$release_status" != success ] && [ -f "$reports_dir/release.log" ]; then
      cp "$reports_dir/release.log" "$out_dir/release.log"
      failed_logs+=("release.log")
    fi

    echo ""
    echo "files:"
    local count=0 name size hash
    while IFS= read -r name; do
      [ -n "$name" ] || continue
      size=$(wc -c < "$files_dir/$name" | tr -d ' ')
      hash=$(sha256_file "$files_dir/$name")
      echo "  $name  $size bytes  sha256 $hash"
      count=$((count + 1))
    done < <(list_installers "$files_dir")
    if [ "$count" -eq 0 ]; then
      echo "  none"
    fi

    echo ""
    echo "failed logs: ${failed_logs[*]:-none}"
  } > "$out_dir/summary.txt"
}

case "${1:-}" in
  check)   shift; cmd_check "$@" ;;
  notes)   shift; cmd_notes "$@" ;;
  publish) shift; cmd_publish "$@" ;;
  report)  shift; cmd_report "$@" ;;
  *) echo "Usage: $0 {check|notes|publish|report} ..." >&2; exit 2 ;;
esac
