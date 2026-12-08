# Publishing Termru on Google Play: setup guide

Everything you do by hand in the Play Console and in GitHub settings to get
Termru on Google Play, in order. After the one-time setup, a release is a
version tag: CI builds the signed bundle and uploads it. Console menus are
renamed now and then, so follow the intent of each step if a label differs.

What is already in the repository:

| Item | Where |
|---|---|
| Play build and signed bundle | `.github/workflows/android.yml` (job `aab`) |
| Upload to Play | `.github/workflows/play-upload.yml`, called by `release.yml` and by a manual **Android** run |
| Listing text | `packaging/android/play/listing/en-US/` |
| Graphics | `packaging/android/play/graphics/` (icon, feature graphic, phone screenshots) |
| Data safety answers | [`data-safety.md`](data-safety.md) |
| Content rating answers | [`content-rating.md`](content-rating.md) |
| Privacy policy | <https://github.com/Liwyd/termru/blob/main/docs/privacy-policy.md> |
| Account deletion page | <https://github.com/Liwyd/termru/blob/main/docs/account-deletion.md> |

## 1. Developer account

1. Create a Google Play developer account (a one-time registration fee) and
   finish the identity verification.
2. Note the **account type**. A *personal* account created after November 2023
   must run a closed test with at least **12 testers opted in for 14
   consecutive days** before it may apply for production access (step 8). An
   *organization* account does not have that rule.

## 2. Create the app

**All apps → Create app**

* App name: `Termru: SSH Terminal & SFTP` (the text of `title.txt`).
* Default language: English (United States).
* App or game: **App**. Free or paid: **Free** (a free app cannot be made paid
  later).
* Accept the Developer Program Policies and the US export laws declaration.

The package name `com.liwyd.termru` is fixed by the first bundle you upload
and cannot change.

## 3. Play App Signing and the signing keys

Google Play re-signs what users install with the **app signing key**. Your own
key (the **upload key**) only proves who uploaded the bundle. There are two
choices for the app signing key.

### Option A (recommended): use the existing release key

Termru's GitHub APKs are signed with one persistent release key (its
certificate SHA-256 is in `packaging/android/release-certificate.sha256`).
Give that same key to Play App Signing, and installs from Google Play and from
GitHub carry the **same signature**:

* a user can move between the two sources without uninstalling (Android refuses
  to update an app with a different signature, and the in-app updater of the
  GitHub APK refuses too);
* the signing identity of Termru stays one identity.

The trade-off: Google now holds a copy of that key. If the key was ever
exposed, Play does not help you; you can only ask for an app signing key
upgrade for new installs, and only once. The key must be valid beyond October 2033 (check with
`keytool -list -v`). Keep the original keystore backed up offline.

How to hand it over, when Play asks for the app signing key on the first
upload (**Test and release → App integrity → App signing**, choose *Export and
upload a key from a Java keystore*):

1. Download Google's encryption key (`encryption_public_key.pem`) and the PEPK
   tool (`pepk.jar`) from that page.
2. On a trusted computer, with the release keystore (the file behind the
   `ANDROID_KEYSTORE_BASE64` secret) and its alias:

   ```sh
   java -jar pepk.jar --keystore=termru-release.p12 --alias=<alias> \
     --output=termru-signing-key.zip --include-cert --rsa-aes-encryption \
     --encryption-key-path=encryption_public_key.pem
   ```

3. Upload `termru-signing-key.zip` to the Console, then delete the zip.

### Option B: let Google generate the key

Play creates and keeps a fresh app signing key. The release key never leaves
your hands, and a leak of it cannot affect Play installs. The cost: **Play
installs and GitHub APKs are signed differently**, so they cannot update each
other and do not share data; a user has to uninstall one to use the other. Pick
this if you value the separation more than one identity. Do not change your mind
afterwards: apps cannot switch from a Google-generated key to your own.

### The upload key (optional, recommended)

You may sign the bundles you upload with the app signing key itself (the
release key, which CI already has), or with a **separate upload key**. A
separate one limits the damage of a CI leak: a leaked upload key can be reset
through Play support, while a leaked app signing key cannot.

1. Create it once:

   ```sh
   keytool -genkeypair -v -keystore termru-upload.p12 -storetype PKCS12 \
     -alias upload -keyalg RSA -keysize 4096 -validity 9125 \
     -dname "CN=Termru upload key"
   keytool -export -rfc -keystore termru-upload.p12 -alias upload \
     -file upload_certificate.pem
   ```

   The workflow signs with the algorithm the key type implies (RSA:
   `SHA256withRSA`, EC: `SHA256withECDSA`), so an RSA or an EC key works.
   The example above uses RSA, which is the conservative choice.
2. In the same Play App Signing step choose to use a different upload key and
   upload `upload_certificate.pem` (Console wording: *Use a different key for
   uploading*). Later you can change it under **App signing → Upload key
   certificate → Request upload key reset**.
3. Store the keystore in GitHub (**Settings → Secrets and variables → Actions →
   Secrets**), all four or none:

   ```sh
   gh secret set ANDROID_UPLOAD_KEYSTORE_BASE64 < <(base64 -w0 termru-upload.p12)
   gh secret set ANDROID_UPLOAD_KEYSTORE_PASSWORD
   gh secret set ANDROID_UPLOAD_KEY_ALIAS --body upload
   gh secret set ANDROID_UPLOAD_KEY_PASSWORD
   ```

Without these secrets the workflow signs the bundle with the release key
(`ANDROID_KEYSTORE_*`) and says so in its log. The run summary of the `aab` job
prints the certificate fingerprint of whichever key signed.

## 4. The first release is manual

The Play API can only update an app that already has a bundle uploaded in the
Console, so the very first upload is yours.

1. Run the bundle build: `gh workflow run android.yml` (or the **Android**
   workflow in the Actions tab), wait for it, and download the artifact
   **android-play-bundle** (`Termru_<version>_play.aab` and its `.sha256`;
   check the checksum).
2. **Test and release → Testing → Internal testing → Create new release**, finish
   the App signing step of section 3, upload the `.aab`, and add release notes
   (`packaging/android/play/listing`'s **What's new** text is generated by CI for
   later releases; for the first one, write a sentence).
3. Add testers: **Testers** tab, create a list of e-mail addresses (up to 100)
   and send the opt-in link.

The version code of a bundle is derived from the version (`major * 1000000 +
minor * 1000 + patch`, so 0.6.1 is 6001). Play never accepts a code twice, which
is why CI skips prereleases.

## 5. Store listing

**Grow users → Store presence → Main store listing**

| Field | Value |
|---|---|
| App name | `listing/en-US/title.txt` |
| Short description | `listing/en-US/short_description.txt` |
| Full description | `listing/en-US/full_description.txt` |
| App icon | `graphics/icon-512.png` (512 × 512, 32-bit PNG) |
| Feature graphic | `graphics/feature-graphic-1024x500.png` |
| Phone screenshots | `graphics/phone-01.png` … `phone-06.png` (1080 × 1920; `render-screenshots.mjs` redraws them from the dev mock) |

Tablet screenshots are optional. Then **Store settings**: category **Tools**
(application type: App), tags as you like, and the **store listing contact
details**: a public e-mail address, the website
`https://github.com/Liwyd/termru`, and optionally a phone number.

## 6. App content

**Policy and programs → App content**; each item must show as complete.

* **Privacy policy:**
  `https://github.com/Liwyd/termru/blob/main/docs/privacy-policy.md`
* **App access:** no login is needed. Add instructions anyway: the app is an SSH
  client, so a reviewer needs a server. Give a disposable test host, user and
  password (or key) that the reviewer can use, or say how to run one
  (`docker run` any OpenSSH image). Without it the reviewer may reject the app
  as "not functional".
* **Ads:** No.
* **Content rating:** answer the questionnaire from
  [`content-rating.md`](content-rating.md).
* **Target audience and content:** **18 and over** only. Not for children; no
  Families program.
* **Data safety:** enter the answers of [`data-safety.md`](data-safety.md). When
  asked for an **account deletion URL**, enter
  `https://github.com/Liwyd/termru/blob/main/docs/account-deletion.md` (Termru
  lets users create a sync account in the app, so the account deletion rules
  apply).
* **Advertising ID:** No.
* **Government apps, financial features, health apps, news apps:** none apply.

The app declares only the `INTERNET` permission, so there are no permission
declaration forms to fill.

## 7. Automatic uploads from CI

1. **Create the service account.** In the Google Cloud console create (or pick)
   a project, enable the **Google Play Android Developer API**, create a service
   account (no Cloud roles are needed) and a JSON key for it. The API must be
   enabled in the project that owns the key, not only in the Play Console:
   without it every call fails with `PERMISSION_DENIED` and a link to
   `console.developers.google.com/apis/api/androidpublisher.googleapis.com`.
   Enabling it is a one-time project-owner action; the service account itself
   does not need Cloud IAM roles.
2. **Let it release.** In the Play Console open **Users and permissions → Invite
   new users**, enter the service account's e-mail address, and under **App
   permissions** add Termru with the permissions **Release apps to testing
   tracks** and, for production, **Release to production, exclude devices, and
   use Play App Signing**. Send the invitation. The account then appears in the user list, and
   it can take some minutes, sometimes hours, before the API accepts it.
3. **Give GitHub the key and the settings** (**Settings → Secrets and
   variables → Actions**):

   ```sh
   gh secret set PLAY_SERVICE_ACCOUNT_JSON < service-account.json
   gh variable set PLAY_PUBLISH --body true
   gh variable set PLAY_TRACK --body internal          # internal, alpha, beta, production
   gh variable set PLAY_RELEASE_STATUS --body draft    # draft until the first release is published
   ```

   * `PLAY_PUBLISH=true` makes every stable release (a `v*` tag without a
     prerelease suffix) upload its bundle after the GitHub release is published.
   * `PLAY_TRACK` defaults to `internal`. A closed track's name is accepted too.
   * `PLAY_RELEASE_STATUS` defaults to `completed`. While the app has no
     published release yet, Play only accepts `draft`: you then press **Send for
     review / Roll out** in the Console yourself. Switch to `completed` when the
     app is live.
4. A manual upload of a released version: run the **Android** workflow with
   `commit` set to the release tag (for example `v0.6.2`) and `play_track` set
   to `internal`. This rebuilds the same tagged commit and uploads its bundle
   without touching the GitHub release. Without the secret that run fails, and
   a release run with `PLAY_PUBLISH=true` fails too instead of silently
   skipping the store.

The release notes ("What's new") come from the `CHANGELOG.md` section of the
version, keeping the entries that mention Android; with none, Play shows a short
generic line.

### Common API errors

* `PERMISSION_DENIED ... Google Play Android Developer API has not been used
  in project NNN ... or it is disabled`: the API is disabled in the Google
  Cloud project that owns the service-account key. Open the link in the error
  while signed in to the account that owns that exact project and enable it.
  This is free. The one-time US$25 Play developer registration is a different
  thing: it is required to create a Play developer account and an app, and it
  does not enable any Cloud API.
* If you cannot open that Cloud project, use **Play Console → Setup → API
  access** to create or link a project you can access, create a service
  account there, enable the **Google Play Android Developer API** in that
  project, invite the service account under **Users and permissions**, and
  replace the GitHub secret with its JSON key. The key's `project_id` must be
  the project where the API is enabled.
* `PERMISSION_DENIED` without the API-disabled message: the service account is
  not invited to the Play Console app, or the invitation has not propagated
  yet. Check **Users and permissions**; it can take minutes to hours.
* `404` for `com.liwyd.termru`: the app does not exist in Play Console yet.
  Create it there first; the API cannot create an app, and the first bundle
  upload is a Console action.
* `APK specifies a version code that has already been used`: that version code
  is already on a track. Play never accepts a code twice; bump the version.

## 8. From internal testing to production

1. **Internal testing** (no review of the testers; available within minutes):
   install from the opt-in link on your own devices and run the checklist below.
2. **Closed testing**: **Testing → Closed testing → Create track**, create a
   tester list of at least 12 people (a personal account needs them), release
   the same bundle to it and ask the testers to opt in **and stay opted in for 14
   consecutive days**. Set `PLAY_TRACK` to the closed track's name to automate
   the releases.
3. **Apply for production:** on the **Dashboard**, **Apply for production**
   answers a short questionnaire about the test and the app. Google reviews the
   application (typically a few days), then you can create a production release.
4. **Production:** set `PLAY_TRACK=production` and `PLAY_RELEASE_STATUS=draft`
   for the first release, check it in the Console and send it for review. The
   first review of a new app can take days. After that, `completed` rolls
   releases out on their own (a release still goes through Google's automatic
   review).

## 9. Pre-launch checklist on real devices

Run it on at least one Android 7 to 9 device, one recent phone and, if you can,
an emulator image with 16 KB pages, installed from the **internal testing**
link (so it is the bundle Play re-signed).

* **Install and updates:** the app opens; **Settings → About** says "Updates are
  delivered by Google Play" and has no update controls; Android never asks to
  allow installing apps from Termru. With Option A, install over a device that
  has the GitHub APK and confirm it updates in place; with Option B expect to
  uninstall first.
* **SSH, password:** add a host, connect, compare the host key fingerprint, accept
  it, reconnect (no prompt), then change the key on the test server and confirm
  Termru blocks with a warning.
* **SSH, key:** import an encrypted OpenSSH key (wrong passphrase first, then the
  right one) and an unencrypted one, select each for a host and connect.
* **Agent:** Android has no system SSH agent. Confirm a host that needs an agent
  fails with a clear message rather than hanging.
* **Server prompts:** connect to a host that asks keyboard-interactive questions.
* **Terminal and keyboard:** `Ctrl+C`, `Tab`, arrows and the extra keys bar
  (swipe it for Home, End, Page Up, Page Down), `Ctrl`/`Alt`/`Shift` for the next
  key, glide typing and voice input in the IME, a hardware keyboard if you have
  one, rotation, split-screen, and a full-screen program (`vim`, `htop`, `tmux`).
  Switch between two sessions.
* **SFTP:** open **Files**, create a folder, upload a file from local storage and
  from a cloud provider, accept an overwrite, download to both, rename, delete a
  folder with contents, cancel a large transfer and compare the received size.
  Try a host with SFTP disabled.
* **Local shell:** open one, run a command, resize, `exit` and restart it.
* **Keys:** generate an Ed25519 key, copy its public key, connect with it; import
  a key; delete one that a host uses and read the message.
* **Jump host and forward:** connect through a bastion; open a local forward and
  check its status.
* **Sync:** against a test sync server, register, sign in on a second device,
  see the hosts arrive, check that startup commands wait for your approval,
  rename and sign out a device, then **Delete account** with the password and
  confirm the server no longer knows the account while the hosts stay on the
  device.
* **Lifecycle:** background the app for a while with a live session, switch
  networks, come back; kill the app and reopen it (the layout and the saved
  passwords come back).
* **Back button and edge cases:** Back closes sheets before leaving a page; a
  host editor with unsaved changes asks before it closes.
* **Policy:** the **Privacy** row in Settings opens the privacy policy; the data
  safety form and the screenshots match what you see.
* **Pre-launch report:** after each upload the Console runs automated devices
  on the bundle; read its crash and accessibility findings (its robot cannot
  sign in to a server, which is expected).

## 10. Every release afterwards

1. Write the Android entries in `CHANGELOG.md` (they become "What's new").
2. Tag the release (`v0.x.y`). CI builds and verifies the APK and the bundle,
   publishes the GitHub release, then uploads the bundle to `PLAY_TRACK`.
3. If `PLAY_RELEASE_STATUS` is `draft`, finish the release in the Console.
4. When the data handling changes, update the privacy policy, the data safety
   form and the listing in the same release.
