# 0021. Linux updates install themselves and reopen Termru

* Status: Accepted
* Date: 2026-12-06
* Supersedes the package handoff for Flatpak, Debian and RPM installations in
  ADR 0017, and the statement of ADR 0015 that the Flatpak grants no
  host-execution permission (it holds for bundles built before this change)
* Extends ADR 0015 and ADR 0017

## Context

ADR 0017 left Flatpak, Debian and RPM installations at a handoff: Termru
verified the package, asked the desktop to open it and reported that the
user had to finish the installation. For a Flatpak bundle this led nowhere
(0.5.1 downloaded and verified the bundle, then opened a file nothing on the
desktop handles). The AppImage and Windows installations already replace
themselves and reopen. Users expect the same from every format: one click,
install, Termru closes, the new version opens.

## Decision

The handoff stays as the fallback. Each format below installs in the
application only when it can do so; the interface then shows the same
"install and restart" flow as the AppImage (the target's kind is `restart`).
Otherwise the target keeps the kind `package` and the handoff of 0017.

All of it is Linux code in `apps/desktop/src-tauri/src/updates/linux.rs`.
Every path starts from the package that was downloaded and verified with the
minisign key embedded in Termru, verifies the staged bytes again immediately
before it installs, and refuses to run while detached session windows exist
(the same rules as the restart path of 0017). The installers run on a
blocking thread with no input; the last 4 KiB of their error output is
logged as `termru::update` and only a short, cleaned last line reaches the
interface.

### Flatpak

The bundle is built with `--talk-name=org.freedesktop.Flatpak`, which lets
the sandbox ask the Flatpak session helper to run a command on the host
(`flatpak-spawn --host`). Termru reads `/.flatpak-info` (at most 64 KiB) and
looks for `org.freedesktop.Flatpak` with the value `talk` or `own` in
`[Session Bus Policy]`. The file is parsed by a small pure function; no
crate is needed. Without the permission, which includes the user having
removed it with `flatpak override`, the handoff applies.

The installation scope comes from `[Instance] app-path`: a path containing
`/.local/share/flatpak/` or lying under `$HOME` is a user installation
(`--user`), any other path a system installation (`--system`). A sandbox that
does not report an absolute `app-path` uses the handoff.

Installing runs, with separate arguments and no shell:

    flatpak-spawn --host flatpak install <scope> --reinstall --noninteractive -y --bundle <staged path>

The staged package is in the app cache directory,
`$XDG_CACHE_HOME/com.liwyd.termru`, which the sandbox sets to
`~/.var/app/com.liwyd.termru/cache/com.liwyd.termru`. Flatpak mounts the
application's `~/.var/app/<id>` directory at the same path in the sandbox
and on the host, so the host's `flatpak` opens the same file. `--reinstall`
removes the old deployment first and keeps the user data in `~/.var/app`;
the bundle was verified before that starts.

On success Termru starts a detached host command,
`flatpak-spawn --host sh -c <script> sh com.liwyd.termru`, without
`--watch-bus` so that it outlives the sandbox. The application id is the
script's `$1` and never part of its text. The script prints `ready`, detaches
from the pipe, waits up to ten seconds (every 0.2 s) until
`flatpak ps --columns=application` no longer lists the application, and then
runs `flatpak run "$1"`. The wait matters because the single-instance plugin
makes a second Termru hand over to the first and quit. Termru reads the
`ready` line (at most five seconds) before it exits, because the sandbox
could otherwise end before `flatpak-spawn` reached the host; if the line
does not come, the user is told that the update is installed and that
Termru has to be opened again, and Termru keeps running. Then Termru exits.

### Debian and RPM

When `pkexec` is an executable file in an absolute `PATH` entry, the update
installs in the application. Termru writes the verified bytes to a fresh
directory of mode 0700 in the app cache directory (`termru-update.deb` or
`.rpm`, mode 0600, created exclusively) and runs
`pkexec /usr/bin/dpkg -i -- <path>` or `pkexec /usr/bin/rpm -U -- <path>`.
The programs are absolute so that the account's `PATH` does not choose what
runs as root. The plugin's `install()` is not used for these formats: after a
cancelled `pkexec` it asks for a password in a zenity box, feeds it to
`sudo -S` and then falls back to `sudo` in a terminal, which hangs when the
application has none.

Exit codes 126 (the dialog was dismissed) and 127 (not authorized) are a
cancellation: the error code is `cancelled`, the interface says
"Installation cancelled." and keeps the verified package so that the user can
install again. Any other failure is an error with the last line of the
installer's output. After a successful install Termru calls
`request_restart()`: Tauri cleans up, which releases the single-instance
name, before it starts the installed binary. Without `pkexec` the handoff
applies.

### Interface

`cancelled` from an install is a status, not an error. The confirmation of
the restart flow says that Termru closes and opens again, and for a Debian
or RPM package that the system asks for the administrator password. The
button reads "Installing…" while the installer runs.

## Consequences

**Security.** The Flatpak permission lets Termru run commands on the host. The
sandbox no longer confines the application: a compromise of Termru, or of
the webview that talks to it, is a compromise of the user's account. This is
the position of GNOME Console, Ptyxis and WezTerm, which also run commands
on the host. Termru's own local terminal still runs inside the sandbox
(`SHELL=/bin/sh`) and gains no host shell from this change. What Termru
asks the host to run is fixed: `flatpak install` of a package that verifies
against the embedded minisign key and a script that starts the application.
Nothing in them comes from the network, the webview or the terminal. Users
who prefer the sandbox can run
`flatpak override --user --no-talk-name=org.freedesktop.Flatpak com.liwyd.termru`
and keep the handoff.

For Debian and RPM, `pkexec` asks for the administrator password in the
desktop's authentication dialog; Termru never sees it. `rpm` and `dpkg`
read the package by path, so a process of the same account that wins a race
between the write and the read could substitute a package. The directory is
private and fresh, the file is written just before and the package was
verified immediately before it was written, but the window is not closed;
installing a package as root from a user-writable location is inherent to
this design.

**Migration.** Installations of 0.5.1 and older do not have the permission,
and a running application cannot grant it to itself, so they keep the
handoff. The first update to a version that carries the permission needs one
manual installation,

    flatpak install --user --reinstall --bundle Termru-<version>-x86_64.flatpak

and updates are automatic afterwards. A Debian or RPM installation updates
in the application as soon as it runs a version with this change and finds
`pkexec`.

**Packaging.** `scripts/package-flatpak.sh` adds the permission and fails if
the exported metadata lacks it. Nothing else in the release pipeline lists
the permissions.

**Not verified.** The commands were checked against the Flatpak command line
and with stand-ins for the host tools. No release bundle has been installed
over a running instance by itself, and the polkit dialog has not been shown
for an RPM or Debian update; the first release that carries this change is
the test. The host's session environment (`WAYLAND_DISPLAY`, `DISPLAY`) is
what the relaunched application inherits; a session helper without them
would start it without a display.
