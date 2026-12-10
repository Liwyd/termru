# Accessibility

What is checked, how to check it again, and how to reach and operate every
control of every page without a mouse. Shortcuts are the Linux and Windows
defaults (`Ctrl+Shift+…`); on macOS they are `Cmd+…` (see Preferences, Keyboard
shortcuts, which shows both columns and lets you rebind any of them).

## What is tested

`apps/desktop/src/lib/a11y.test.ts` mounts the whole app (shell and page, as a
screen reader meets it) in jsdom and runs axe-core 4.14 over it with the tags
`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` and `best-practice`.
It covers:

- every route: Hosts (loaded, with sessions running, empty, failed to load),
  Sessions (a live tab, nothing open, the files of a session: the list, an
  empty folder, each failure, loading, a session that is not connected, a name
  being typed), the host editor (new, editing, with
  errors showing), Folders (loaded, empty, a folder selected, the new-folder
  form), Identities (loaded, empty, the new-identity forms), Sync (signed out,
  with form errors, signed in with a conflict), Preferences (and with a custom
  font and a shortcut being recorded);
- every dialog and layer: the delete confirmation, the row menu, the connect
  dialog, the host key question (unknown and changed), the sign-in question
  (keyboard-interactive and passphrase), the close-session question, the
  multi-line paste question, the command palette, the restore-defaults
  question, notices, the questions of the files (delete, replace), the menu of
  a file and the transfers in progress;
- form errors: in every form (host editor, Sync sign-in, Preferences, Folders,
  Identities, the passphrase retry) each control that reports an error has
  `aria-invalid="true"` and an `aria-describedby` that points at the text that
  explains it, and every field message is pointed at by its control.

**axe cannot judge everything in jsdom.** There is no layout engine and no
canvas there, so these rules are switched off in `src/lib/test-support/axe.ts`
(not skipped silently):

| Rule | Why it is off | What covers it instead |
|---|---|---|
| `color-contrast`, `color-contrast-enhanced` | needs rendered colours | `design-tokens.test.ts` computes the WCAG ratio of every text and background pair of both palettes |
| `target-size` | needs element rectangles | by hand: row actions are 28 px high, the More button 28 px wide (WCAG 2.2 asks for 24); buttons are 32 px, the sidebar items 30 px |
| `scrollable-region-focusable` | needs scroll sizes | by hand: the scrolling regions (the hosts table, the folder tree) hold focusable rows and buttons |
| `link-in-text-block` | needs computed colours | there are no inline links in running text; links are buttons |

Run it with `npx vitest run src/lib/a11y.test.ts --maxWorkers=1` in
`apps/desktop`.

## Conventions

- **Landmarks.** The sidebar is the `aside` "Sidebar"; its `nav` "Primary" holds
  the running sessions, the library and the folders, and the group "Workspace"
  holds Identities, Sync and Preferences; the page is `main`; the status bar is
  the `footer` "Status" (it is not a live region: the time since the last sync
  would be read out every half minute); notices are the region "Notices". Every
  page has one `h1` (the page title, in the one-line header).
- **Names.** Every control has a visible label or an `aria-label`; an icon
  button says what it does and, for rows, to which host ("More actions for
  atlas-prod"). A toggle is a `switch` with the name of its setting.
- **Errors.** The message sits under the field, in a polite live region, and
  is linked with `aria-describedby`; the field has `aria-invalid="true"`. The
  check is on blur, not while typing. A save with errors focuses the first bad
  field and says how many there are. A message that belongs to no single field
  (a refused save, a failed sync) is `role="alert"`.
- **Disabled.** A button is not silently disabled: it carries a reason as a
  `title` (and `aria-disabled` where it must stay reachable).
- **Focus.** A 2 px accent ring with a 2 px offset on every control (3 px with
  the High-visibility focus preference); never removed. A dialog traps Tab,
  focuses its first control (the safe answer where there is one: Cancel, or the
  host key question's Cancel) and gives the focus back to what opened it.
- **Status is never colour alone.** A connected session is a square glyph plus
  the word "Connected", a live host says "Live", the sync dot of the sidebar has
  text for screen readers ("signed in", "offline", "needs attention"); the
  current page of the sidebar carries `aria-current="page"` and a raised item.
- **Motion.** Nothing a key starts is animated (palette, tab and route
  switches, pane focus, menus opened with the keyboard). Reduced motion (the
  operating system setting or Preferences, Reduce motion) removes every move
  and keeps an 80 ms fade.
- **Language.** `lang="en"`; the interface is English only.

## Keyboard checklist

Every page is reached from the sidebar (Tab to its item; Enter or Space opens
it; each item is one Tab stop) or with the command palette (`Ctrl+Shift+P`, type
"Go to Folders"). The sidebar collapses to an icon rail (`Ctrl+Shift+B` or its
button); the items keep their names. From anywhere:

| Key | Does |
|---|---|
| `Ctrl+Shift+P` | Command palette: type, Up and Down choose, Enter runs, `Shift+Enter` runs the second action (edit a host), Escape closes |
| `Ctrl+Shift+B` | Collapse or expand the sidebar |
| `Ctrl+Shift+N` | Add a host |
| `Ctrl+Shift+F` | Search hosts (Hosts page; focuses and selects the field) |
| `Ctrl+Shift+S` / `Ctrl+,` | Sync / Preferences |
| `Ctrl+Shift+L` | Toggle the theme |
| `Ctrl+Plus` / `Ctrl+Minus` | Larger or smaller terminal font |
| `Ctrl+Shift+T`, `Ctrl+Shift+W`, `Ctrl+Shift+D` | New, close, duplicate tab |
| `Ctrl+Tab`, `Ctrl+Shift+Tab` | Next, previous tab |

Shortcuts do not fire while a text field has the focus (except the palette
chord) or while a dialog is open.

The tab order of every page starts in the shell: the window buttons (Windows
only: Linux keeps the native title bar, macOS the traffic lights), the sidebar
(collapse, "Search or run", the live sessions, the library, the folders with
their New folder button, then Identities, Sync, Preferences), then the page,
then the notices (a notice's buttons come last, in the order the notices
appeared). The status bar has no focusable controls.

### Hosts

Order: the order chips (Recent activity, Name, Folder), Search hosts, Import
~/.ssh/config, the inspector toggle, New host, the table, the running-sessions
strip, then the inspector. The view (All hosts, Favorites, Recent, a folder,
Unfiled) is chosen in the sidebar.

| Control | How | Operate |
|---|---|---|
| Order chips | Tab through three toggle buttons | Enter or Space; the pressed one says `aria-pressed` and is raised. Their names are the full labels also where the header shows the short ones |
| Search | `Ctrl+Shift+F` or Tab | Type; the table filters as you type. The clear button of the search field empties it |
| Table | Tab once: the table has one stop, the selected row | Up, Down, Home, End, PageUp, PageDown move the selection (a row scrolls into view; the inspector follows without any motion); Enter connects (or opens the running session); `E` or `F2` edits; the Menu key or `Shift+F10` opens the row menu |
| Buttons of a row | Tab from the row: Star, Connect or Open, More (only the selected row's buttons are tab stops; they show for the row you point at, the selected row and the row the keyboard is in) | Enter or Space. Star toggles the favorite (`aria-pressed`). More opens a menu |
| Row menu | Opens on the first entry | Open running session (when live), Connect, Edit…, favorite, Delete. Up, Down, Home, End move; Enter chooses; Escape closes and returns to the button; Tab leaves |
| Delete | row menu, then a confirmation | The confirmation focuses Cancel; Tab to Delete |
| Strip | Tab after the table | "Return to …" opens the first running session |
| Inspector | Tab after the strip; the toggle in the header hides it (it is also left out below about 820 px of room) | Connect or Open session, Edit and More work as the row's; Review… opens the approval of synced settings. Its content changes with the selection, with a 120 ms fade only for a click |
| Empty, filtered-empty, error | the state's buttons | New host and Import ~/.ssh/config, Clear filters, Retry |

### Sessions

Order: the open sessions (each: its name, then its close button), New session,
the toolbar (the synced-settings notice when there is one, the forwards chip,
Files, Split right, Split down, Duplicate, Detach, More), the panes (the
terminal; a split pane also has its header buttons; a session that is not
ready has a banner with Reconnect).
The tabs, the new-session button and the toolbar are one row.

| Control | How | Operate |
|---|---|---|
| Session list | Tab through name and close buttons | Enter or Space on the name switches to it (`aria-current` marks the open one); `F2` renames (Enter keeps, Escape cancels); the close button asks first when the session is live. The state of a session is the colour of its dot and, when it is not connected, a word after the name; a connected session says "Connected" to a screen reader |
| Toolbar | Tab | Enter or Space. A disabled button says why in its title. More holds Reconnect, Find, Clear scrollback, Copy SSH command, Review synced settings (when they are not approved), Close pane and Close session |
| Pane | `Ctrl+Alt+Right`, `Ctrl+Alt+Left` or click | The terminal has the focus: typing goes to the shell. The focused pane of a split says `aria-current` and has a 1 px iris line inside its edge. `Ctrl+Shift+E` and `Ctrl+Shift+O` split, `Ctrl+Shift+Q` closes the pane |
| Pane header | Tab, in a split | Expand or Restore the pane, Close the pane (a pane alone in its tab has no header). The tooltip of the title is `user@host:port` and the folder |
| Status banner | Tab, when the session is not ready | Reconnect. The reason is read as a status message |
| Divider | Tab (it is a focusable separator with a value) | Arrow keys resize by 5 %; double-click evens the panes. The 1 px gap between the panes is the divider; an iris bar shows when it has the focus |
| Terminal menu | the Menu key or `Shift+F10` in the terminal | Copy, Paste, Select all, Clear scrollback, Find, Split. Same keys as every menu |
| Find in terminal | `Ctrl+Shift+F` in the terminal | Enter next, `Shift+Enter` previous, Escape closes and returns to the terminal |
| Paste | `Ctrl+Shift+V` | A paste of several lines asks first |
| Empty pane | Tab | Search hosts for this pane, then a host's button |
| Files | the Files button of the toolbar, More, the terminal menu or the palette ("Open files for <host>") | The pane shows the files of the session; the terminal behind it is `inert` (no keys, not read out). `aria-pressed` on the toolbar button says which one is shown; **Terminal** in the files toolbar goes back |

#### The files of a session

The list is a `grid` (a header row and one `row` per entry) that holds the
focus; the selected row is its `aria-activedescendant` and `aria-selected`, and
a row is read as `name, kind, size, modified …, points to …`. Order: Terminal,
the path (its crumbs, then Type a path), Parent folder, Upload, New folder,
Download, Refresh, then the list.

| Key | Does |
|---|---|
| Up, Down, Page Up, Page Down, Home, End | Move the selection |
| Letters | Jump to the next name that starts with what was typed (resets after 0.7 s) |
| Enter | Open the selected folder (or the folder a link points to); a file does nothing |
| Backspace, `Alt+Up` | Parent folder |
| F2 | Rename in place (the name without its extension is selected; Enter renames, Escape cancels; a name that is taken or not allowed is said under the field, `aria-invalid` and `aria-describedby`) |
| Delete | Ask, then delete; a folder with entries asks a second time before everything in it goes |
| `Ctrl+Shift+N` (`⌘⇧N`) | New folder in the folder shown. Inside the list this key belongs to the pane: it does not open "Add host" |
| `Ctrl+L` (`⌘L`) | Type a path (Enter goes, Escape stays) |
| F5 | Read the folder again |
| Menu key, `Shift+F10` | The menu of the selected entry (Download, Rename, Copy path, Delete); on no entry, of the folder |

The state of a folder is text, not only colour: the loading skeleton has a
status line, the empty folder and each failure have a title and a sentence,
a failure is `role="alert"`. A transfer in progress is a labelled group with a
native `<progress>` and a Cancel button, in its own region (**Transfers**); it
is not a live region, so the bar is not read out ten times a second, and what
the transfer came to is a notice like any other.

### Host editor

Order: the back button of the header ("Back to hosts"), the section index, the
not-approved strip (when there is one), the six groups top to bottom, the
connection preview, the footer.

| Control | Operate |
|---|---|
| Section index | The navigation "Sections of this host": a button per group (Connection, Sign-in, Jump hosts, Forwards, Advanced, Organization). Enter or Space scrolls the group to the top and puts the focus on its heading, so a screen reader starts reading there; the one you are reading is `aria-current="location"` and follows the scroll. They are buttons, not links: the app routes by the URL hash |

| Group | Controls |
|---|---|
| Connection | Name, Username, Address, Port |
| Sign-in | Method (three radio buttons: Left and Right move, Space selects), then the password field, "Save in this device's credential store" and, when one is stored, Forget password; or the Identity select, the key file and fingerprint, Forget passphrase (when one is stored) and "Manage identities…"; or nothing for the agent |
| Jump hosts | Per hop: move earlier, move later, remove (a button at either end says why it does nothing); then the "Add a jump host" select (Arrow keys choose, the host is added at once). The route (`you → bastion → app`) is a polite live region; a problem with the route is the select's error |
| Forwards | Per forward: Type (select), Bind address, Bind port, Target host and Target port (not for a SOCKS forward), the Enabled switch, Remove. Then Add forward (the focus goes to the new row's Type) |
| Advanced | Terminal type, Keepalive; Environment variables (a name and a value per row, Remove, Add variable); Startup command; Forward my SSH agent (a checkbox; its risk is the text under it); Authentication order (two radio buttons, then for a custom order each method with earlier, later and remove, and an Add a method select) |
| Organization | Folder, Favorite (a toggle), Tags (one toggle per tag), New tag with Add tag (Enter in the field adds), Comment |
| Not approved strip | "Review them…" when the synced settings of the host are not approved on this device |
| Footer | Cancel, Save host, Save & connect |

The status of what this device stores is a polite region in Sign-in (it is
read when it changes: "A password is stored on this device", "No password is
stored…"). The unsaved marker in the header ("Unsaved changes") is a polite
region too; it is a dot and words, never colour alone.

After a row is added, moved or removed the focus stays on the control that was used
(or on the Add button after a removal). An error of a forward or a variable is
on the field of its row (`aria-invalid` and `aria-describedby`); an error about a
whole section (too many, a refusal by the backend) is a message the section's Add
control points at.

A field is checked when you leave it. Save host with a problem focuses the
first field that has one and announces "Fix N fields before saving". Leaving
with unsaved changes (the back button, a sidebar item, Cancel, closing the window)
asks first: the question focuses Keep editing; Escape keeps editing.

### Forwards menu, approval review and SSH config import

| Control | How | Operate |
|---|---|---|
| Forwards chip | Tab in the session toolbar, after the folder | Enter or Space opens a menu with one entry per forward and its state (a failed one is read, not chosen: its reason is on the entry and in its title); choosing a listening one copies its address. Same keys as every menu |
| "Synced settings off" chip | the next stop | Opens the approval review |
| Approval review | a dialog; it focuses "Approve on this device" | Enter approves, Escape or "Not now" closes without approving. The fields are text; control and bidirectional characters are written out as `‹U+202E›` |
| Import from SSH config | Hosts page, next to New host | A dialog with a checkbox per host (a host that cannot be ticked says why under it, and the checkbox points at the reason), "Select all new", "Select none", Cancel, Import N hosts. The result is a summary; Done closes |
| Connect dialog with jump hosts | a field per hop first, then the host's own | Each hop's field is labelled "Password for *name*" with its own "Save … in this device's credential store" box; an empty one says which hop it is |

### Folders

Order: New folder, the folder tree, the hosts of the selection (a Move select
per host, Choose hosts), the inspector.

| Control | How | Operate |
|---|---|---|
| Folder tree | Tab through every folder (the selected one has `aria-current`) | Up and Down move the focus; Enter or Space selects (and never animates the inspector). The tree is always open |
| Move | the select of a host row | Arrow keys choose the folder; the host moves at once |
| Choose hosts | Tab | Opens a search field and a list of hosts; "Move here" per host |
| Inspector form | Tab | Name, Parent folder, Cancel, Save folder; an impossible parent says why (cycle guard) |
| Delete folder | Tab to the inspector | The line over the button says what would move; the confirmation says it again and focuses Cancel |

The inspector is the region "Edit folder" ("New folder" while one is being
made). Under 860 px of room it sits under the hosts and the page scrolls; the
order of the keyboard is the same.

### Identities

Order: New identity, the list, the inspector (Choose key…, Unbind, Copy, Edit
of a host, the form).

| Control | How | Operate |
|---|---|---|
| List | Tab through the identities | Enter or Space selects. A row reads its name, short fingerprint, algorithm and how many hosts use it |
| Inspector form (new) | Tab | "Where the key comes from" (two radio buttons), Name, Comment, the passphrase and "Remember the passphrase on this device", or "Choose key file…" |
| Inspector form (edit) | Tab | Name, Comment, Cancel, Save identity |
| Copy | the Fingerprint and Public key groups | Enter or Space copies; the button says "Copied" and a status says it aloud |
| Delete identity | Tab to the inspector | The line over the button and the confirmation say what the deletion affects; the confirmation focuses Cancel |

### Sync

Signed out: Server address, Email, Password, Device name, Sign in (errors on
blur; a bad field takes the focus on submit). Signed in: Sync now, the
conflicts (for each: Take the server's copy, Keep this device's copy), Change
server or account (a disclosure: `aria-expanded`), Sign out. The status line is
a polite live region: it announces "Talking to the server", "Up to date", "Sync
offline" and "Last sync failed" when they change. The status has a shape per
state besides its colour (dot, ring, diamond, bar).

### Preferences

Order: Restore defaults, the section index, then Appearance (the preview is not
interactive: it is hidden from screen readers and has a text description),
Theme, Font family, Custom font family (when "Other…" is chosen), Size, Line
height; Terminal (Cursor, Cursor blink, Scrollback, Copy on select, Confirm
multi-line paste); the shortcut table; Motion & accessibility (Reduce motion,
High-visibility focus); Notifications (Routine notices, Preview notice); About.

| Control | Operate |
|---|---|
| Section index | The navigation "Sections of Preferences": a button per section; Enter or Space scrolls it to the top and focuses its heading (the palette's "Preferences: …" entries do the same) |
| Selects | Arrow keys change the value; it applies and saves at once |
| Number fields (Size, Line height, Scrollback) | Type; checked when you leave the field or press Enter; an out-of-range value says the range and saves nothing |
| Switches | Space or Enter flips it (`role="switch"`, `aria-checked`) |
| Shortcut table | A row has Record, Unbind and Reset buttons, each named for its command. Record says "Press the new keys" (a status); press the chord; Escape stops. A chord that is taken says which command has it |
| Restore defaults | A confirmation that focuses Cancel |

### Dialogs, in short

Connect (password), host key, sign-in question, close session, paste,
discard changes, delete, restore defaults: each is `role="dialog"` or
`"alertdialog"` with a title (`aria-labelledby`) and, where there is one, a
description (`aria-describedby`). Tab and Shift+Tab stay inside; Escape cancels
(for the host key question and the sign-in question that answers "no"); Enter
submits a form dialog. The focus returns to the control that opened it.

## Screen reader notes

- The Hosts table is an ARIA table with `aria-rowcount` and `aria-rowindex`
  (10,000 hosts are 10,001 rows) although only about twenty rows are in the
  page at a time. A screen reader's own row navigation and the webview's
  find-in-page reach the rendered rows only; use the search field to narrow
  the list.
- The session list says which session is open with `aria-current`; a session
  with panes says "/ 2 panes" in its name. The state word (Connected,
  Reconnecting…) is text in the same button.
- A connection that fails or drops puts a `role="alert"` in the pane; the
  status bar line and the pane footer ("INPUT READY · UTF-8", "CONNECTION
  FAILED · INPUT OFF") are text, not colour.
- Notices are `role="status"` (saved, copied) or `role="alert"` (a failure,
  a warning). They take no focus; Preferences, "Routine notices" turns the
  routine ones off, failures always show.
- The tab strip is a list of buttons, not a `tablist` (a tab may not contain
  the close button, and the strip has no arrow-key behaviour). Mind it if you
  expect "tab 1 of 3": you will hear a list of three items.

## Known gaps

- **No test with a real screen reader.** The checks are axe in jsdom and a
  read of the markup. Orca, NVDA and VoiceOver on a real desktop have not been
  used; the announcements above are what the markup asks for.
- **The terminal itself is not read.** xterm's screen reader mode is not
  switched on, so what the remote shell prints is not announced. A screen
  reader user can copy the output and read it elsewhere, but cannot follow a
  session live. This needs a preference and a decision on what to announce.
- **Reordering session tabs is a drag only.** The Move menu of a tab (the Menu
  key or Shift+F10 on it) docks the tab next to a pane or opens it in a window
  from the keyboard, and has a dialog for a pane's place, but no keyboard way
  changes a tab's place in the strip.
- **`role="toolbar"` without arrow keys.** The session toolbar and every
  button in it is a tab stop (about five); the toolbar pattern would make it
  one stop with Left and Right inside.
- **No skip link.** The sidebar's items (a dozen, more with many folders) and
  the window buttons on Windows come before the page content.
- **Contrast and target size are not measured in a browser.** The palette
  pairs are computed from the tokens; hover and selection tints (the accent
  tint of a selected row under muted text) are not.
- **Forced colours (Windows High Contrast) are untried.** The selected row, a
  pressed filter and the active page use a tint and weight; in forced colours
  the tint disappears and only the weight and the underline are left.
- **Zoom.** The narrow layout (760 px) is checked in screenshots; browser zoom
  at 200 % and a larger system text size have not been.
- **The folder tree is a list of buttons, not an ARIA `tree`.** It is always
  open, so there is nothing to expand; the indent is visual, and the tooltip
  and the detail path carry the hierarchy.
- **Real desktop webviews.** Focus rings, the select arrow and the shortcut
  recorder were only looked at in headless Chrome (see `TODO.md`).
