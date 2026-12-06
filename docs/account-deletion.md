# Delete your Termru account and data

Termru has **no account with the Termru developers** and we hold no data about
you. The only account Termru can have is the optional **sync account** on a
Termru sync server that you, or an administrator you trust, operate. This page
explains how to delete that account and what happens to your data. See the
[privacy policy](privacy-policy.md) for what each party receives.

## Delete the sync account in the app

You need to be signed in to the sync account on a device.

1. Open Termru and go to **Settings → Account & Sync**.
2. Scroll to **Delete account** and tap **Delete account…**.
3. Enter the password of the account again and confirm.

The sync server then deletes the account at once. It needs the password so that
a stolen sign-in token alone cannot delete an account; a wrong password counts
as a failed sign-in and is refused.

### What is deleted

On the sync server:

* the account (e-mail address and password hash);
* all its devices, sign-in sessions and tokens, so every signed-in device is
  signed out at once;
* everything synced to it: hosts, folders, tags, identities (names, comments,
  fingerprints) and preferences, including their change history on the server;
* the account's e-mail address in the server's audit log (earlier entries are
  removed).

### What is kept

* **On your devices:** hosts, folders, identities, preferences and secrets
  stay exactly where they are. Termru only forgets the server address and the
  sign-in token. You can remove them in the app, clear Termru's storage in
  Android settings, or uninstall the app. A device that was signed out this way
  can sign in again with a new account and uploads what it holds.
* **One audit entry:** the server writes a single entry that an account was
  deleted (an anonymous account id, the time and the client address, without
  the e-mail address).
* **Server backups:** backups the operator took before the deletion still
  contain the account until the operator rotates them out.

Passwords, key passphrases and private keys were never on the server.

## If you no longer have the app

Install Termru again (Google Play or the APK on GitHub), open **Settings →
Account & Sync**, enter the server address, e-mail and password, and delete the
account as above. You can also call the server's API from any computer:

```sh
# sign in, then delete with the access token from the answer
curl -fsS -X POST https://your-server.example/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"…","device_id":"22222222-2222-4222-8222-222222222222","device_name":"cleanup"}'

curl -fsS -X DELETE https://your-server.example/v1/account \
  -H "authorization: Bearer $ACCESS_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"password":"…"}'
```

The server answers `204` with no body when the account is gone. The
[deployment guide](cloud/deployment.md#deleting-an-account) describes the call
and the errors in full.

## If you forgot the password or the server is not yours

Ask the operator of the sync server (the person or organization whose server
address you entered in Termru) to delete the account. The operator can remove
it from the database; the steps are in the
[deployment guide](cloud/deployment.md#deleting-an-account), and the sync
account's e-mail address is stored in lowercase:

```sql
BEGIN;
DELETE FROM audit_log
 WHERE user_id = (SELECT id FROM users WHERE email = 'you@example.com')
    OR detail ->> 'email' = 'you@example.com';
DELETE FROM login_attempts WHERE key = 'login:you@example.com';
DELETE FROM users WHERE email = 'you@example.com';
COMMIT;
```

Deleting the `users` row removes the account's devices, sessions, tokens, synced
records and applied changes with it. The Termru developers cannot do this for
you, because we do not run any sync server.

## Questions

Open an issue at
[github.com/Liwyd/termru/issues](https://github.com/Liwyd/termru/issues).
