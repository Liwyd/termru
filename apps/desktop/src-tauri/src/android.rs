//! Android's credential store is backed by a non-exportable Android Keystore key.
//! The database holds identity metadata. The volume never receives a copy of the
//! private key outside the encrypted credential store.

use std::sync::{Mutex, MutexGuard};

use keyring_core::{Entry, Error as KeyringError};
use serde::Serialize;
use ssh_key::getrandom::SysRng;
use ssh_key::rand_core::UnwrapErr;
use ssh_key::{Algorithm, HashAlg, LineEnding, PrivateKey};
use tauri::State;
use termru_core::identity::Identity;
use termru_core::ids::IdentityId;
use termru_ssh::SecretValue;
use termru_store::Store;

use crate::app_error::CommandError;
use crate::commands::secrets::blocking;
use crate::secrets::{SERVICE, SecretStore};
use crate::state::AppState;

const MAX_KEY_BYTES: usize = 128 * 1024;

// Host saves take this lock while checking their identity reference and
// writing the record. This makes that check mutually exclusive with forgetting
// an identity on the same device.
static CATALOG: Mutex<()> = Mutex::new(());

pub(crate) fn catalog_guard() -> MutexGuard<'static, ()> {
    CATALOG.lock().unwrap_or_else(|error| error.into_inner())
}

pub(crate) fn init_keyring() {
    match android_native_keyring_store::Store::new() {
        Ok(store) => keyring_core::set_default_store(store),
        Err(_) => tracing::warn!("Android Keystore is unavailable"),
    }
}

fn private_key_entry(id: IdentityId) -> Result<Entry, CommandError> {
    Entry::new(SERVICE, &format!("identity:{id}/private-key")).map_err(|_| vault_error())
}

fn vault_error() -> CommandError {
    CommandError::new("Android Keystore could not access the private key")
}

pub(crate) fn load_private_key(id: IdentityId) -> Result<SecretValue, CommandError> {
    match private_key_entry(id)?.get_password() {
        Ok(value) => Ok(SecretValue::new(value)),
        Err(KeyringError::NoEntry) => Err(CommandError::new(
            "The imported key is missing. Import the file again and select it for this host.",
        )),
        Err(_) => Err(vault_error()),
    }
}

fn remove_private_key(entry: &Entry) -> Result<(), CommandError> {
    match entry.delete_credential() {
        Ok(()) | Err(KeyringError::NoEntry) => Ok(()),
        Err(_) => Err(vault_error()),
    }
}

/// An Android document picker hands the WebView a File. Only the validated
/// OpenSSH bytes are passed to the platform store, and only metadata comes back.
#[tauri::command]
pub async fn identity_import(
    state: State<'_, AppState>,
    name: String,
    key: String,
) -> Result<Identity, CommandError> {
    let key = SecretValue::new(key);
    let store = state.store.clone();
    blocking(move || {
        let parsed = parse_key(key.expose())?;
        let identity = Identity::new(name.trim().to_string());
        let _catalog = catalog_guard();
        save_new_key(&store, identity, &parsed, key.expose())
    })
    .await
}

#[tauri::command]
pub async fn identity_forget(
    state: State<'_, AppState>,
    id: IdentityId,
) -> Result<(), CommandError> {
    let store = state.store.clone();
    blocking(move || {
        let _catalog = catalog_guard();
        let repos = store.repos();
        let mut identity = repos
            .identities()
            .get(id)?
            .ok_or_else(|| CommandError::not_found("identity", &id.to_string()))?;
        let entry = private_key_entry(id)?;
        // SQLite checks for references in the same transaction as this
        // soft delete. A failed transaction leaves the credential intact.
        repos.identities().soft_delete(id)?;
        let deleted = SecretStore::delete_identity_passphrase(&id.to_string())
            .and_then(|()| remove_private_key(&entry));
        if let Err(error) = deleted {
            // Keep the identity visible so the user can retry a failed
            // Keystore removal. A removed passphrase can be entered again.
            if let Err(restore_error) = repos.identities().save(&mut identity) {
                tracing::warn!(identity_id = %id, %restore_error, "could not restore identity metadata");
            }
            return Err(error);
        }
        Ok(())
    })
    .await
}

fn parse_key(text: &str) -> Result<PrivateKey, CommandError> {
    if text.len() > MAX_KEY_BYTES {
        return Err(CommandError::new("The private key exceeds 128 KiB"));
    }
    PrivateKey::from_openssh(text)
        .map_err(|_| CommandError::new("Choose a valid OpenSSH private key file"))
}

fn save_new_key(
    store: &Store,
    mut identity: Identity,
    key: &PrivateKey,
    text: &str,
) -> Result<Identity, CommandError> {
    identity.fingerprint = Some(key.fingerprint(HashAlg::Sha256).to_string());
    identity.validate()?;
    let entry = private_key_entry(identity.id)?;
    entry.set_password(text).map_err(|_| vault_error())?;
    if let Err(error) = store.repos().identities().save(&mut identity) {
        if remove_private_key(&entry).is_err() {
            tracing::warn!(identity_id = %identity.id, "could not roll back imported credential");
        }
        return Err(error.into());
    }
    Ok(identity)
}

#[derive(Serialize)]
pub(crate) struct PublicKey {
    public_key: String,
    fingerprint: String,
    algorithm: String,
    encrypted: bool,
}

fn public_key(key: &PrivateKey) -> Result<PublicKey, CommandError> {
    Ok(PublicKey {
        public_key: key
            .public_key()
            .to_openssh()
            .map_err(|_| CommandError::new("Could not read the public key"))?,
        fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
        algorithm: key.public_key().algorithm().to_string(),
        encrypted: key.is_encrypted(),
    })
}

#[derive(Serialize)]
pub(crate) struct GeneratedKey {
    identity: Identity,
    key: PublicKey,
    passphrase_note: Option<String>,
}

#[tauri::command]
pub(crate) async fn identity_generate_android(
    state: State<'_, AppState>,
    name: String,
    passphrase: String,
    remember_passphrase: bool,
) -> Result<GeneratedKey, CommandError> {
    let store = state.store.clone();
    let passphrase = SecretValue::new(passphrase);
    blocking(move || {
        let identity = Identity::new(name.trim().to_string());
        identity.validate()?;
        let passphrase = passphrase.expose();
        if !passphrase.is_empty() && passphrase.chars().count() < 5 {
            return Err(CommandError::new(
                "Use a passphrase of at least five characters",
            ));
        }
        let mut key = PrivateKey::random(&mut UnwrapErr(SysRng), Algorithm::Ed25519)
            .map_err(|_| CommandError::new("Could not generate the key"))?;
        key.set_comment(identity.name.clone());
        if !passphrase.is_empty() {
            key = key
                .encrypt(&mut SysRng, passphrase)
                .map_err(|_| CommandError::new("Could not encrypt the key"))?;
        }
        let public = public_key(&key)?;
        let text = key
            .to_openssh(LineEnding::LF)
            .map_err(|_| CommandError::new("Could not encode the key"))?;
        let _catalog = catalog_guard();
        let identity = save_new_key(&store, identity, &key, text.as_str())?;
        let passphrase_note = if remember_passphrase && !passphrase.is_empty() {
            SecretStore::set_identity_passphrase(&identity.id.to_string(), passphrase)
                .err()
                .map(|error| error.message)
        } else {
            None
        };
        Ok(GeneratedKey {
            identity,
            key: public,
            passphrase_note,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn identity_public_key_android(
    state: State<'_, AppState>,
    id: IdentityId,
) -> Result<Option<PublicKey>, CommandError> {
    let store = state.store.clone();
    blocking(move || {
        let _catalog = catalog_guard();
        if store.repos().identities().get(id)?.is_none() {
            return Err(CommandError::not_found("identity", &id.to_string()));
        }
        match private_key_entry(id)?.get_password() {
            Ok(text) => {
                let text = SecretValue::new(text);
                Ok(Some(public_key(&parse_key(text.expose())?)?))
            }
            Err(KeyringError::NoEntry) => Ok(None),
            Err(_) => Err(vault_error()),
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn identity_attach_android(
    state: State<'_, AppState>,
    id: IdentityId,
    key: String,
) -> Result<(), CommandError> {
    let store = state.store.clone();
    let key = SecretValue::new(key);
    blocking(move || {
        let parsed = parse_key(key.expose())?;
        let _catalog = catalog_guard();
        let identity = store
            .repos()
            .identities()
            .get(id)?
            .ok_or_else(|| CommandError::not_found("identity", &id.to_string()))?;
        if let Some(expected) = identity.fingerprint
            && parsed.fingerprint(HashAlg::Sha256).to_string() != expected
        {
            return Err(CommandError::new(
                "The selected key does not match the identity fingerprint",
            ));
        }
        let entry = private_key_entry(id)?;
        match entry.get_password() {
            Err(KeyringError::NoEntry) => {
                entry.set_password(key.expose()).map_err(|_| vault_error())
            }
            Ok(existing) => {
                let _existing = SecretValue::new(existing);
                Err(CommandError::new(
                    "This identity already has a key on this device",
                ))
            }
            Err(_) => Err(vault_error()),
        }
    })
    .await
}

#[tauri::command]
pub(crate) async fn identity_unlink_android(
    state: State<'_, AppState>,
    id: IdentityId,
) -> Result<(), CommandError> {
    let store = state.store.clone();
    blocking(move || {
        let _catalog = catalog_guard();
        if store.repos().identities().get(id)?.is_none() {
            return Err(CommandError::not_found("identity", &id.to_string()));
        }
        SecretStore::delete_identity_passphrase(&id.to_string())?;
        remove_private_key(&private_key_entry(id)?)
    })
    .await
}
