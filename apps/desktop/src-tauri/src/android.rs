//! Android's credential store is backed by a non-exportable Android Keystore key.
//! The database holds identity metadata. The volume never receives a copy of the
//! private key outside the encrypted credential store.

use std::sync::{Mutex, MutexGuard};

use keyring_core::{Entry, Error as KeyringError};
use ssh_key::{HashAlg, PrivateKey};
use tauri::State;
use termru_core::identity::Identity;
use termru_core::ids::IdentityId;
use termru_ssh::SecretValue;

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
        if key.expose().len() > MAX_KEY_BYTES {
            return Err(CommandError::new("The private key exceeds 128 KiB"));
        }
        let mut identity = Identity::new(name.trim().to_string());
        identity.validate()?;
        let parsed = PrivateKey::from_openssh(key.expose())
            .map_err(|_| CommandError::new("Choose a valid OpenSSH private key file"))?;
        identity.fingerprint = Some(parsed.fingerprint(HashAlg::Sha256).to_string());
        let entry = private_key_entry(identity.id)?;
        entry.set_password(key.expose()).map_err(|_| vault_error())?;
        if let Err(error) = store.repos().identities().save(&mut identity) {
            if remove_private_key(&entry).is_err() {
                tracing::warn!(identity_id = %identity.id, "could not roll back imported credential");
            }
            return Err(error.into());
        }
        Ok(identity)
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
