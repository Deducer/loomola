#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd "$ROOT_DIR/.." && pwd)"
APP_NAME="${LOOM_DESKTOP_APP_NAME:-Loomola}"
INSTALL_DIR="${LOOM_DESKTOP_INSTALL_DIR:-/Applications}"
BUILD_APP_PATH="$ROOT_DIR/.build/$APP_NAME.app"
INSTALLED_APP_PATH="$INSTALL_DIR/$APP_NAME.app"

read_env_value() {
  local file="$1"
  local key="$2"
  local line
  line="$(grep -E "^${key}=" "$file" | tail -n 1 || true)"
  if [[ -z "${line}" ]]; then
    return 1
  fi

  local value="${line#*=}"
  value="${value%$'\r'}"
  if [[ "${value}" == \"*\" && "${value}" == *\" ]]; then
    value="${value:1:${#value}-2}"
  elif [[ "${value}" == \'*\' && "${value}" == *\' ]]; then
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "${value}"
}

set_env_from_file() {
  local target="$1"
  local file="$2"
  shift 2

  if [[ -n "${!target:-}" || ! -f "${file}" ]]; then
    return
  fi

  local key
  for key in "$@"; do
    local value
    value="$(read_env_value "${file}" "${key}" || true)"
    if [[ -n "${value}" ]]; then
      export "${target}=${value}"
      return
    fi
  done
}

cd "$ROOT_DIR"

set_env_from_file LOOM_SUPABASE_URL .env.local LOOM_SUPABASE_URL NEXT_PUBLIC_SUPABASE_URL SUPABASE_URL
set_env_from_file LOOM_SUPABASE_ANON_KEY .env.local LOOM_SUPABASE_ANON_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY SUPABASE_ANON_KEY
set_env_from_file LOOM_API_BASE_URL .env.local LOOM_DESKTOP_API_BASE_URL LOOM_API_BASE_URL
set_env_from_file LOOM_SUPABASE_URL "$REPO_ROOT/.env.local" LOOM_SUPABASE_URL NEXT_PUBLIC_SUPABASE_URL SUPABASE_URL
set_env_from_file LOOM_SUPABASE_ANON_KEY "$REPO_ROOT/.env.local" LOOM_SUPABASE_ANON_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY SUPABASE_ANON_KEY
set_env_from_file LOOM_API_BASE_URL "$REPO_ROOT/.env.local" LOOM_DESKTOP_API_BASE_URL LOOM_API_BASE_URL

# Last resort: Doppler. Works when this folder is linked with
# `doppler setup` (or DOPPLER_PROJECT / DOPPLER_CONFIG are set), so a fresh
# clone installs with no .env.local. Values are read, never printed.
set_env_from_doppler() {
  local target="$1"
  shift
  if [[ -n "${!target:-}" ]] || ! command -v doppler >/dev/null 2>&1; then
    return
  fi
  local key value
  for key in "$@"; do
    value="$(doppler secrets get "$key" --plain 2>/dev/null || true)"
    if [[ -n "${value}" ]]; then
      export "${target}=${value}"
      return
    fi
  done
}

set_env_from_doppler LOOM_SUPABASE_URL LOOM_SUPABASE_URL NEXT_PUBLIC_SUPABASE_URL
set_env_from_doppler LOOM_SUPABASE_ANON_KEY LOOM_SUPABASE_ANON_KEY NEXT_PUBLIC_SUPABASE_ANON_KEY

export LOOM_API_BASE_URL="${LOOM_API_BASE_URL:-https://loom.dissonance.cloud}"

if [[ -z "${LOOM_SUPABASE_URL:-}" || -z "${LOOM_SUPABASE_ANON_KEY:-}" ]]; then
  echo "Missing LOOM_SUPABASE_URL or LOOM_SUPABASE_ANON_KEY."
  echo "Create desktop/.env.local from desktop/.env.example, keep the public Supabase values in the repo-root .env.local,"
  echo "or link this folder to Doppler once with: doppler setup  (the script then reads them itself)."
  exit 1
fi

if [[ ! -d "$INSTALL_DIR" || ! -w "$INSTALL_DIR" ]]; then
  echo "$INSTALL_DIR is not writable. Set LOOM_DESKTOP_INSTALL_DIR to another Applications folder and run again."
  exit 1
fi

echo
echo "===================================="
echo "Loomola installer"
HEAD_COMMIT="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
if [[ "$HEAD_COMMIT" != "unknown" ]] && ! git -C "$REPO_ROOT" diff --quiet --ignore-submodules HEAD -- . ':(exclude).claude/settings.local.json' 2>/dev/null; then
  HEAD_COMMIT="$HEAD_COMMIT-dirty"
fi
HEAD_TITLE="$(git -C "$REPO_ROOT" log -1 --pretty=%s 2>/dev/null || echo)"
echo "  About to install commit: $HEAD_COMMIT"
echo "  ($HEAD_TITLE)"
echo "===================================="
echo

# Bootstrap the stable signing identity once. This avoids the TCC
# password-storm on every rebuild (Camera / Mic / Screen Recording
# / Accessibility grants persist when the code signature is stable).
"$ROOT_DIR/scripts/setup-signing-identity.sh"

echo "Building $APP_NAME for local installation..."
LOOM_DESKTOP_APP_PATH="$BUILD_APP_PATH" \
LOOM_DESKTOP_BUILD_CONFIGURATION="${LOOM_DESKTOP_BUILD_CONFIGURATION:-release}" \
  "$ROOT_DIR/scripts/build-dev-app.sh"

if [[ -e "$INSTALLED_APP_PATH" && ! -d "$INSTALLED_APP_PATH/Contents" ]]; then
  echo "$INSTALLED_APP_PATH exists but does not look like an app bundle. Move it aside and run again."
  exit 1
fi

# The auto-updater passes the app's capture marker: if a recording or
# upload started while we were building, stop here (exit 75, try later).
if [[ -n "${LOOM_DESKTOP_GUARD_MARKER:-}" && -f "$LOOM_DESKTOP_GUARD_MARKER" ]] &&
   [[ -n "$(find "$LOOM_DESKTOP_GUARD_MARKER" -mmin -2 2>/dev/null)" ]]; then
  echo "A recording or upload is in progress; not replacing the app now."
  rm -rf "$BUILD_APP_PATH"
  exit 75
fi

# Quit the installed Loomola (only that one: a .build debug run or a
# compile of LoomDesktopApp is left alone) so the bundle can be replaced.
# This runs after the build, so a slow or failed build never leaves the app
# closed. A clean Cmd-Q via AppleScript first, so its shutdown path runs.
# LOOM_DESKTOP_LAUNCH: always (default) opens the app when done; never
# leaves it closed (the auto-updater uses this when it wasn't running).
WAS_RUNNING=0
if pgrep -f "$INSTALLED_APP_PATH/Contents/MacOS/" >/dev/null 2>&1; then
  WAS_RUNNING=1
  echo "Loomola is running. Quitting it cleanly first..."
  osascript -e 'quit app "Loomola"' >/dev/null 2>&1 || true
  # Give it 3 seconds to wind down. If it's still alive, kill it.
  for _ in 1 2 3; do
    if ! pgrep -f "$INSTALLED_APP_PATH/Contents/MacOS/" >/dev/null 2>&1; then break; fi
    sleep 1
  done
  if pgrep -f "$INSTALLED_APP_PATH/Contents/MacOS/" >/dev/null 2>&1; then
    echo "  Forcing termination..."
    pkill -f "$INSTALLED_APP_PATH/Contents/MacOS/" || true
    sleep 1
  fi
fi

# Copy next to the old bundle first, then swap, so an interrupted install
# never leaves /Applications without the app.
STAGED_APP_PATH="$INSTALL_DIR/.$APP_NAME.app.new"
rm -rf "$STAGED_APP_PATH"
ditto "$BUILD_APP_PATH" "$STAGED_APP_PATH"
xattr -dr com.apple.quarantine "$STAGED_APP_PATH" 2>/dev/null || true
rm -rf "$INSTALLED_APP_PATH"
mv "$STAGED_APP_PATH" "$INSTALLED_APP_PATH"
# Drop the staging bundle: Spotlight indexes any .app under .build, so
# leaving it behind puts a second "Loomola" in Raycast / Spotlight.
rm -rf "$BUILD_APP_PATH"

# Verify the just-installed bundle's stamp matches HEAD. If it
# doesn't, something cached or skipped a build step — print loud.
INSTALLED_COMMIT="$(defaults read "$INSTALLED_APP_PATH/Contents/Resources/DesktopConfig.plist" LOOM_BUILD_COMMIT 2>/dev/null || echo unknown)"
echo
echo "===================================="
echo "Installed $APP_NAME to $INSTALLED_APP_PATH"
echo "  Bundle commit:  $INSTALLED_COMMIT"
echo "  Source HEAD:    $HEAD_COMMIT"
if [[ "$INSTALLED_COMMIT" != "$HEAD_COMMIT" && "$INSTALLED_COMMIT" != "unknown" ]]; then
  echo "  ⚠️  MISMATCH — installed bundle does not match source HEAD"
fi
echo "===================================="
echo
if [[ "${LOOM_DESKTOP_LAUNCH:-always}" == "never" ]]; then
  echo "Not launching $APP_NAME (LOOM_DESKTOP_LAUNCH=never; was running: $WAS_RUNNING)."
else
  echo "Launching $APP_NAME..."
  open "$INSTALLED_APP_PATH"
fi
