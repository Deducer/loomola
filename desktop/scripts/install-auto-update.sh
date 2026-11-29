#!/bin/zsh
# Set up (or remove with --uninstall) the launchd agent that keeps this
# Mac's Loomola desktop app current with origin/main. See auto-update.sh.
#
# Run in the Mac's own Terminal, or over SSH (the agent itself runs in the
# logged-in session, so the keychain is unlocked when it builds and signs).
set -eu
label="com.iancross.loomola-autoupdate"
plist="$HOME/Library/LaunchAgents/$label.plist"
support="$HOME/Library/Application Support/LoomolaUpdater"
script_src="$(cd "$(dirname "$0")" && pwd)/auto-update.sh"
uid="$(id -u)"

launchctl bootout "gui/$uid/$label" 2>/dev/null || true
if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$plist"
  echo "Removed $label."
  exit 0
fi

# The agent runs a copy that each run refreshes from the update worktree,
# so a later change to auto-update.sh on main reaches it.
mkdir -p "$support" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cp "$script_src" "$support/auto-update.sh"
chmod +x "$support/auto-update.sh"

cat >"$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/zsh</string>
    <string>-lc</string>
    <string>f="\$HOME/Library/Application Support/LoomolaUpdater/src/desktop/scripts/auto-update.sh"; d="\$HOME/Library/Application Support/LoomolaUpdater"; [ -f "\$f" ] &amp;&amp; cp "\$f" "\$d/.auto-update.sh.new" &amp;&amp; chmod +x "\$d/.auto-update.sh.new" &amp;&amp; mv "\$d/.auto-update.sh.new" "\$d/auto-update.sh"; exec "\$HOME/Library/Application Support/LoomolaUpdater/auto-update.sh"</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>4</integer><key>Minute</key><integer>15</integer></dict>
  <key>RunAtLoad</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
</dict>
</plist>
PLIST

launchctl bootstrap "gui/$uid" "$plist"
echo "Installed $label: checks daily at 04:15 (or on wake if asleep then) and at login. Log: ~/Library/Logs/loomola-autoupdate.log"
