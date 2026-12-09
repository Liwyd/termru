# Data safety form: the answers

These are the answers for **Play Console → Policy and programs → App content →
Data safety** for the Google Play edition of Termru (`com.liwyd.termru`), with
the reasoning, so that anyone can check them against the code and re-answer
when something changes. They are written for version 0.6.x. The facts come from
[`docs/privacy-policy.md`](../../../docs/privacy-policy.md), the sync code
(`apps/desktop/src-tauri/src/sync`, `crates/termru-core/src/sync.rs`) and the
Play manifest (INTERNET is the only permission).

## What the app does with data

* There is **no Termru-operated service**. The app never contacts the Termru
  developers, Google (apart from Google Play itself, which installs and updates
  the app), analytics, advertising or crash-reporting services. The Play edition
  has no update check, no analytics library and no advertising library.
* The app talks to servers **the user chooses**: SSH servers (the point of the
  app) and, only if the user turns sync on, a self-hosted Termru sync server.
* Secrets (SSH passwords, key passphrases, private keys, the sync token) live in
  the Android Keystore-backed credential store on the device. They are never
  in the database, in a log or in a sync payload.
* Android backup is off (`allowBackup=false`).

## Answers

### Data collection and security

| Question | Answer | Why |
|---|---|---|
| Does your app collect or share any of the required user data types? | **Yes** | Only because of the optional sync (below). Without sync nothing leaves the device except traffic to the SSH servers the user connects to. |
| Is all of the user data collected by your app encrypted in transit? | **No** | SSH is encrypted, but the optional sync may use a plain `http://` server: the app accepts `http://` and `https://`, warns when the address is not encrypted, and Android release builds permit cleartext (see `validate_server_url` and `usesCleartextTraffic`). |
| Do you provide a way for users to request that their data is deleted? | **Yes** | In the app: **Settings → Account & Sync → Delete account** (needs the account password). Web page: `https://github.com/Liwyd/termru/blob/main/docs/account-deletion.md`. |

### Data types

Declare exactly these, and nothing else. For each one: **Collected: yes,
Shared: no**; processing is **optional** ("users can choose whether this data is
collected": the sync account is opt-in); data is encrypted in transit when the
sync server uses `https://` (plain `http://` is allowed and warned about); it
can be **deleted on request**.

| Category | Data type | What it is in Termru | Purposes |
|---|---|---|---|
| Personal info | **Email address** | The e-mail address of the optional sync account. | App functionality, Account management |
| Personal info | **User IDs** | SSH user names saved in hosts, which sync with the host record. | App functionality |
| Personal info | **Other info** | The password of the sync account, sent once at sign-in or registration (Play has no separate category for sign-in passwords). The server stores a hash. | Account management |
| App activity | **Other user-generated content** | The library the user builds and syncs: host names and addresses, ports, folders, tags, notes, jump hosts, forwards, environment variables, startup commands, identity names, comments and public-key fingerprints, and portable preferences. | App functionality |
| Device or other IDs | **Device or other IDs** | A random identifier of the installation and the device name the user typed, sent to the sync server. | App functionality, Account management |

Every other category (Location, Financial info, Health and fitness, Messages,
Photos and videos, Audio, Files and docs, Calendar, Contacts, Web browsing, App
info and performance) is **not collected**.

### Data shared

**None.** "Share" means transferring data to a third party. The sync server is
run by the user or by an administrator the user chose and entered in the app;
the user starts that transfer and expects it. Google's guidance excludes
transfers that the user initiates and expects from "sharing". The Termru
developers receive none of it.

## Reasoning for what is not declared

* **SSH and SFTP traffic** (the user name and password or key signature the user
  types, commands, terminal output, files uploaded or downloaded): this goes
  from the device to the server the user entered, like a browser to a website.
  The app only handles it in memory to carry out the request and keeps none of it
  (ephemeral processing, which Google's definition of "collect" excludes), and
  the developers never see it. Saved passwords and keys are stored only on the
  device.
* **Diagnostic logs**: written to the app's private storage and never sent
  anywhere, so "App info and performance → Crash logs / Diagnostics" is not
  collected. If crash reporting is ever added, this answer changes.
* **Clipboard**: read only on an explicit paste, never transmitted except as
  the text the user pastes into a terminal.
* **Advertising ID**: not used. In **App content → Advertising ID** answer **No**.

## Security practices section

| Question | Answer |
|---|---|
| Data is encrypted in transit | No (SSH is encrypted; sync is encrypted only when the user enters an `https://` server) |
| You can request that data is deleted | Yes (the URL above) |
| Committed to follow the Play Families Policy | No (the audience is 18+) |
| Independent security review | No (the repository has an internal review, `docs/security/2026-12-review.md`, which is not independent) |

## Keep it true

Answer the form again, before the release, when any of these change: a new
network destination, an analytics or crash-reporting library, a new kind of
record in sync, a new permission, or a change in what the server stores. The
code that decides this lives in `crates/termru-core/src/sync.rs` (the list of
record kinds) and the permission list in
`apps/desktop/src-tauri/gen/android/app/src/main/AndroidManifest.xml`.
CI fails a Play bundle that has any permission other than `INTERNET` (and
the app's own signature-level receiver permission that AndroidX adds).
