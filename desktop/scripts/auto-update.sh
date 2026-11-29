#!/bin/zsh
# Loomola desktop auto-update. Run by the launchd agent that
# scripts/install-auto-update.sh sets up (daily at 04:15 and at login, in the
# logged-in session, where codesign can use the keychain). After pushing a
# desktop change, run it with --force on each Mac to update right away.
#
# Each run:
#   1. fetches origin/main into the dev checkout (no checkout, no pull: the
#      dev working tree and its branch are never touched),
#   2. finds the newest commit on origin/main that changed desktop/,
#   3. if the installed app is older than that, waits for a safe moment
#      and reinstalls from a separate worktree that tracks origin/main.
#
# A safe moment is: no recording or upload in progress (the app keeps
# ~/Library/Application Support/LoomDesktop/capture-active fresh while one
# is), and either Loomola isn't running or the Mac has been idle 10+ min.
# A relaunch only happens if Loomola was running.
#
# Log: ~/Library/Logs/loomola-autoupdate.log. Wrapped in main() so a
# checkout that rewrites this file mid-run can't confuse zsh.

main() {
  set -u
  local repo="${LOOMOLA_REPO:-$HOME/Development/03Utilities/Loom_Clone}"
  local work="${LOOMOLA_UPDATE_WORKTREE:-$HOME/Library/Application Support/LoomolaUpdater/src}"
  local app="/Applications/Loomola.app"
  local marker="$HOME/Library/Application Support/LoomDesktop/capture-active"
  local idle_min="${LOOMOLA_UPDATE_IDLE_MIN:-10}"
  local force="${1:-}"
  export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
  # The worktree isn't `doppler setup`-linked; the installer reads the
  # public Supabase values from these when there's no .env.local.
  export DOPPLER_PROJECT="${DOPPLER_PROJECT:-dissonance-cloud}"
  export DOPPLER_CONFIG="${DOPPLER_CONFIG:-prd_loom}"

  log() { print -r -- "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

  # One run at a time.
  # Global (not local): the EXIT trap runs after main returns.
  LOOMOLA_UPDATE_LOCK="${TMPDIR:-/tmp}/loomola-autoupdate.lock"
  local lock="$LOOMOLA_UPDATE_LOCK"
  if ! mkdir "$lock" 2>/dev/null; then
    if [[ -n "$(find "$lock" -maxdepth 0 -mmin +120 2>/dev/null)" ]]; then
      rmdir "$lock" 2>/dev/null; mkdir "$lock" 2>/dev/null || return 0
    else
      return 0
    fi
  fi
  trap 'rmdir "$LOOMOLA_UPDATE_LOCK" 2>/dev/null' EXIT

  git -C "$repo" fetch --quiet origin main 2>/dev/null || { log "fetch failed; will retry"; return 0; }
  local target
  # Only commits that change the app itself; scripts and tests don't need a
  # rebuild (re-run install-auto-update.sh to pick up a new script).
  target="$(git -C "$repo" rev-list -1 origin/main -- desktop ':(exclude)desktop/scripts' ':(exclude)desktop/Tests')"
  [[ -n "$target" ]] || { log "no desktop commit on origin/main?"; return 0; }

  local installed
  installed="$(defaults read "$app/Contents/Resources/DesktopConfig.plist" LOOM_BUILD_COMMIT 2>/dev/null || echo unknown)"
  if [[ "$force" != "--force" && "$installed" != unknown ]]; then
    # A build of uncommitted work is someone testing: leave it.
    if [[ "$installed" == *-dirty ]]; then
      log "installed ${installed} is a local build of uncommitted changes; leaving it"
      return 0
    fi
    if git -C "$repo" merge-base --is-ancestor "$target" "$installed" 2>/dev/null; then
      return 0  # up to date (or newer)
    fi
    # A build of a commit that isn't on main (a branch being tested) is
    # left alone for a week, then main wins (covers squash-merged PRs).
    # An unknown hash counts as a branch build.
    if ! git -C "$repo" merge-base --is-ancestor "$installed" origin/main 2>/dev/null; then
      local built_at
      built_at="$(git -C "$repo" log -1 --format=%ct "$installed" 2>/dev/null || echo 0)"
      if (( built_at == 0 || $(date +%s) - built_at < 7 * 86400 )); then
        log "installed ${installed} is not on main (a branch build); leaving it"
        return 0
      fi
    fi
  fi

  # A main that fails to build is tried once, then skipped until main moves.
  local failed_file="${work:h}/failed-target"
  if [[ "$force" != "--force" && -f "$failed_file" && "$(<"$failed_file")" == "$target" ]]; then
    return 0
  fi

  # Safe moment?
  if [[ -f "$marker" && -n "$(find "$marker" -mmin -2 2>/dev/null)" ]]; then
    log "update to ${target:0:7} waiting: a recording or upload is in progress"
    return 0
  fi
  local running=0
  pgrep -f "$app/Contents/MacOS/" >/dev/null 2>&1 && running=1
  if (( running )) && [[ "$force" != "--force" ]]; then
    local idle_ns idle
    idle_ns="$(ioreg -c IOHIDSystem | awk '/HIDIdleTime/ {print $NF; exit}')"
    idle=$(( ${idle_ns:-0} / 1000000000 / 60 ))
    if (( idle < idle_min )); then
      log "update to ${target:0:7} waiting: Mac in use (idle ${idle} min < ${idle_min})"
      return 0
    fi
  fi

  if [[ ! -d "$work/.git" && ! -f "$work/.git" ]]; then
    mkdir -p "${work:h}"
    git -C "$repo" worktree add --detach "$work" origin/main >/dev/null 2>&1 ||
      { log "could not create worktree at $work"; return 1; }
  fi
  git -C "$work" checkout --quiet --detach --force origin/main ||
    { log "could not check out origin/main in $work"; return 1; }
  git -C "$work" clean -fdq -e .build -e desktop/.build -e .env.local -e desktop/.env.local
  for f in .env.local desktop/.env.local; do
    [[ -f "$repo/$f" && ! -e "$work/$f" ]] && ln -s "$repo/$f" "$work/$f"
  done

  local title
  title="$(git -C "$work" log -1 --pretty=%s "$target")"
  log "installing ${target:0:7} ($title); was ${installed}; app running: $running"
  LOOM_DESKTOP_LAUNCH="$([[ $running == 1 ]] && echo always || echo never)" \
  LOOM_DESKTOP_GUARD_MARKER="$marker" \
    "$work/desktop/scripts/install-local-app.sh"
  local rc=$?
  if (( rc == 0 )); then
    rm -f "$failed_file"
    log "installed ${target:0:7}"
    local safe="${title//[\\\"]/}"
    osascript -e "display notification \"Updated to ${target:0:7}: ${safe}\" with title \"Loomola updated\"" >/dev/null 2>&1 || true
  elif (( rc == 75 )); then
    log "install of ${target:0:7} deferred: a recording or upload started during the build"
  else
    print -r -- "$target" >"$failed_file"
    log "install of ${target:0:7} failed (exit $rc); skipping it until main moves on"
    return 1
  fi
}

main "$@" >>"$HOME/Library/Logs/loomola-autoupdate.log" 2>&1
exit $?
