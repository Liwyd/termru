# Termru privacy policy

Effective date: 2026-12-07

This policy covers Termru for Android (the app on Google Play and the APK
published on GitHub) and the desktop apps. Termru is free, open-source
software ([Apache License 2.0](../LICENSE)) developed by the Termru
contributors in the public repository
[github.com/Liwyd/termru](https://github.com/Liwyd/termru). You can check every
statement below in the source code.

## In short

* The Termru contributors **do not receive any data from you**. There is no
  Termru account, no Termru server that the app talks to, and nothing is sent
  to us.
* Termru has **no advertising, no analytics, no tracking and no crash
  reporting**, and it contains no third-party SDK for any of them.
* Your hosts, settings and secrets are stored **on your device**. Passwords,
  key passphrases and private keys are kept in the Android Keystore-backed
  credential store, never in the app's database or logs. If your sync server
  enables encrypted password backup, saved SSH passwords can also be sent as
  client-encrypted data. Key passphrases and private keys never sync.
* The app connects only to servers **you choose**: your SSH servers and,
  if you turn it on, your own sync server. A build downloaded from GitHub also
  asks GitHub for new releases; the build from Google Play never does.

## Who is responsible

The Termru contributors publish the app. Because no data reaches us, we
operate no data service about you. For questions about this policy or your
data, open an issue at
[github.com/Liwyd/termru/issues](https://github.com/Liwyd/termru/issues).
Report security problems privately through GitHub's private vulnerability
reporting, as described in
[SECURITY.md](../SECURITY.md); please do not put them in a public issue.

## What Termru keeps on your device

Everything here stays in the app's private storage on your device, which other
apps cannot read. Termru turns Android's app backup off (`allowBackup` is
`false`), so Android does not copy this data to a cloud backup either.

* **Library:** the hosts you save (name, address, port, user name, how you sign
  in, jump hosts, port forwards, environment variables, startup command,
  notes), folders, tags, recently used hosts, and the names, comments,
  fingerprints and public keys of your SSH identities.
* **Settings:** appearance, terminal and keyboard preferences, the layout of
  your open sessions, and your approval of synced startup commands.
* **Trusted host keys:** the SSH host keys you accepted, so Termru can warn you
  when a server's key changes.
* **Secrets:** saved passwords, key passphrases, imported or generated private
  keys, and the sync sign-in token. They are stored in the Android
  Keystore-backed credential store, whose key cannot be exported from the
  device. Saving a password or passphrase is your choice; otherwise Termru asks
  each time. Saved SSH passwords may also be included in the optional encrypted
  sync backup when the server administrator has enabled it.
* **Logs:** a daily rotating diagnostic log in the app's private storage. It
  records application events and errors (for example that a connection failed).
  It may contain host names and addresses of connections. It never contains
  passwords, passphrases, private keys or terminal contents, and it is never
  sent anywhere. You can share it yourself if you choose to report a problem.
* **Terminal contents and files:** terminal output lives in memory while a
  session is open and is not written to storage. Files you transfer with SFTP
  pass through a temporary cache in the app's private storage, removed when the
  transfer ends, and are read from or written to places you pick with Android's
  document picker. Termru does not request storage permissions.
* **Clipboard:** Termru reads the clipboard only when you paste (into the
  terminal, or with **Paste a key**) and writes to it when you copy, select
  text in the terminal (if you keep that setting on) or copy a public key.

You can delete this data at any time: remove an item inside the app, use
**Settings → Account & Sync → Sign out** to forget the sync token, clear the
app's storage in Android settings, or uninstall Termru.

## SSH connections and the local shell

When you connect to a host, Termru opens a connection **directly from your
device** to the server you entered, optionally through jump hosts you
configured. Your user name, the credentials you chose (password, private key
signature or an answer to the server's prompts) and everything you type and see
travel over the encrypted SSH protocol to that server. Neither we nor any
service of ours is in between. Termru checks the server's host key against the
keys you have trusted and asks you before it trusts a new one.

What the operator of an SSH server does with the data you send is governed by
that operator's policy, not by this one.

The local shell on Android runs `/system/bin/sh` on your device in the app's
private directory. Nothing in it is sent anywhere.

## Optional sync (self-hosted)

Sync is **off by default**. It starts only when you enter the address of a
Termru sync server and sign in or register on it. We do not operate a sync
service: the server is run by you or by an administrator you trust, with the
open-source [Termru cloud server](cloud/deployment.md). Termru accepts both
`http://` and `https://` server addresses. A plain `http://` connection is not
encrypted: anyone who can observe it can read the synced data and the access
token. Use it only on a trusted network or behind a TLS proxy; the app warns
when the address is not encrypted.

The server receives:

* your sign-in details: the email address or username and password of the sync
  account. The password is sent to the server at sign-in or registration and the
  server stores a password hash, not the password;
* the name you gave this device and a random identifier of this installation;
* the **synced library**: hosts (name, address, port, user name, sign-in
  method and the identity it refers to, folder, tags, notes, terminal type,
  keepalive, jump hosts, port forwards, environment variables, startup
  command, whether agent forwarding is allowed), folders and tags, identities
  (name, comment and the SHA-256 fingerprint of the public key), and your
  portable preferences (theme, terminal, keyboard and accessibility settings);
* technical data any web service sees: your IP address and the time of each
  request. The server software also keeps a security audit log of account
  events (such as sign-in, failed sign-in and account deletion) with the client
  address.

When enabled by its administrator, the server receives a client-encrypted
backup of saved SSH passwords. The sync account password is also sent to the
server during sign-in or registration for authentication, so the server
operator is part of the trust boundary; use HTTPS and choose a server you
trust. Key passphrases, private keys, trusted host keys, terminal contents and
files are never sent to the sync server. Sync is not end-to-end encrypted for
the synced library: that library is stored on the server in readable form, so
the operator can read it. Do not put secrets in host descriptions,
environment variables or startup commands.

The server operator is the party that holds this data and decides how long it
is kept (the Termru cloud server keeps it until the account is deleted).
Termru gives you control from the app: **Settings → Account & Sync** lists the
devices signed in to your account (you can rename one or sign it out) and has
**Delete account**.

## Update checks (GitHub builds only)

The Google Play build **never** checks for, downloads or installs updates:
Google Play does that. The APK published on GitHub, and the desktop apps,
ask GitHub's public release API for the latest Termru release when they start
and when you ask, and download an update package only when you choose to.
These requests go to `github.com` and GitHub's download hosts and contain
what any request contains (your IP address and the app's user agent); GitHub's
privacy statement applies to them. The Android APK verifies a downloaded update
before it asks Android to install it. Installing it needs a permission that
Android asks you to grant to Termru.

## Permissions on Android

* **Internet** (`INTERNET`): to reach the SSH servers and the sync server you
  choose.
* The build from GitHub additionally declares the permission to install
  packages, used only for the update flow above. The Google Play build does
  not have it.

Termru asks for no location, contacts, camera, microphone, phone, SMS or
storage permission, and no access to your installed apps.

## Advertising, analytics and tracking

None. Termru shows no ads, does not build a profile of you, does not use
advertising identifiers and does not share data with data brokers or ad
networks. Termru contains no analytics or crash-reporting library.

## Retention and deletion

* **On your device:** Termru keeps your data until you delete it, clear the
  app's storage or uninstall the app.
* **On a sync server:** until the account is deleted. In the app, open
  **Settings → Account & Sync → Delete account** and enter the account
  password. The server then deletes the account and everything synced to it
  (devices, sign-in sessions and tokens, the synced library) and removes the
  account's address from its audit log; it keeps one entry stating that an
  account was deleted. Data on your devices stays. Backups the server operator
  took earlier are kept until the operator rotates them out. The steps for
  people who no longer have the app are on the
  [account deletion page](account-deletion.md).
* **SSH servers** keep whatever their operators decide; Termru cannot delete
  data there.

## Children

Termru is a tool for people who administer servers and is not directed to
children. We do not knowingly collect data from children; as stated above, we
do not collect data from anyone.

## Your rights

Because the Termru contributors hold no data about you, there is nothing for us
to access, correct or delete. If you use a sync server, the operator of that
server is responsible for the data on it and can answer your requests under
the law that applies to you (for example access, correction, deletion and
portability). You can correct and delete your library yourself in the app.

## Changes to this policy

When the app's data practices change, this page changes before or together with
the release that changes them, with a new effective date at the top. The full
history of this file is public in the repository.

## Contact

Questions: [github.com/Liwyd/termru/issues](https://github.com/Liwyd/termru/issues).
Security reports: [SECURITY.md](../SECURITY.md).
