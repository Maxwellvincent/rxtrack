#!/bin/bash
# One process per job. launchd serializes invocations and resumes after login.
set -eu
cd "$(dirname "$0")/.."
node scripts/build-functions-engine.mjs
label=com.louis.rxtrack-codex-reserves
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
python3 - "$plist" "$label" "$(command -v node)" "$(dirname "$(command -v gcloud)")" <<'PY'
import os,plistlib,sys
_,plist,label,node,cloud=sys.argv
log=os.path.expanduser('~/Library/Logs/rxtrack-codex-reserves.log')
settings=dict(Label=label,ProgramArguments=[node,os.path.abspath('scripts/codex-reserves.cjs')],
  EnvironmentVariables=dict(PATH=cloud+':'+os.path.dirname(node)+':/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'),
  StartInterval=120,RunAtLoad=True,ProcessType='Background',StandardOutPath=log,StandardErrorPath=log)
with open(plist,'wb') as f: plistlib.dump(settings,f)
PY
plutil -lint "$plist"
launchctl bootstrap "gui/$(id -u)" "$plist"
