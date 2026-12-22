// What the web bridge runs on the owner's machine over an exec channel: the command src/remote.ts
// builds for the Pine app (`remoteCommand()`), copied, since that file loads Node's own modules and
// the browser build cannot carry it. test/web-remote.test.ts at the root fails when they differ.
// It prints `pine service`'s one line of JSON (where the daemon answers, its token), then holds
// the session with `cat`, so that a daemon it started lives as long as the channel.

const SCRIPT = [
	`p=$("\${SHELL:-/bin/sh}" -l -c "printenv PATH" </dev/null 2>/dev/null | tail -n 1)`,
	`[ -n "$p" ] || p=$("\${SHELL:-/bin/sh}" -c "printenv PATH" </dev/null 2>/dev/null | tail -n 1)`,
	`[ -n "$p" ] && PATH="$p" && export PATH`,
	`[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1`,
	`[ -n "$HOME" ] && [ -d "$HOME/.local/bin" ] && case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="\${PATH:+$PATH:}$HOME/.local/bin" && export PATH ;; esac`,
	`if command -v pine >/dev/null 2>&1; then set -- pine; else set --; for app in "$HOME/Applications/Pine.app" /Applications/Pine.app; do if [ -x "$app/Contents/Resources/node/bin/node" ] && [ -f "$app/Contents/Resources/pine/bin/pine.js" ]; then set -- "$app/Contents/Resources/node/bin/node" "$app/Contents/Resources/pine/bin/pine.js"; break; fi; done; fi`,
	`[ "$#" -gt 0 ] || { echo "pine is not installed there: no pine command on its PATH or in Pine.app." >&2; exit 127; }`,
	`"$@" service && exec cat >/dev/null`,
].join("; ");

export const REMOTE_COMMAND = `exec /bin/sh -c '${SCRIPT}'`;
