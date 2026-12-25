//! The sync engine: signs in, pushes local changes, pulls remote changes.
//!
//! The engine is deliberately boring: it owns no state of its own beyond a
//! cached transport, so the local database stays the single source of truth
//! for "what changed" and "what conflicts".
//!
//! Failure handling follows the offline-first rule: a failed cycle records the
//! error and leaves the queue untouched, so the next cycle retries. The
//! SSH engine is never affected by the state of the cloud service.

pub mod client;
pub mod scheduler;
pub mod tokens;
pub mod vault;

use std::sync::{Arc, Mutex};

use base64::{Engine as _, engine::general_purpose::STANDARD_NO_PAD};
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use termru_core::Host;
use termru_core::sync::{PushMutation, PushRequest, RecordKind};
use termru_store::Store;

use crate::app_error::CommandError;
use crate::sync::client::{
    AuthResponse, DeviceView, HttpTransport, SyncError, SyncTransport, VaultPutResponse, VaultView,
};
use crate::sync::tokens::{KeyringTokens, TokenStorage};
use crate::sync::vault::{
    EncryptedVault, PasswordTarget, decrypt_with_key, derive_key, encrypt_with_key,
};

/// The number of records a single pull page may contain.
const PULL_LIMIT: i64 = 200;

/// The settings of the sync feature. None of them is a secret.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SyncSettings {
    /// The URL of the sync server (empty = the feature is off).
    pub server_url: String,
    /// The account email or username.
    pub email: String,
    /// The display name of this installation.
    pub device_name: String,
    /// The stable id of this installation.
    pub device_id: String,
}

/// The state of the sync feature.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SyncStatus {
    /// The current settings.
    pub settings: SyncSettings,
    /// Whether usable tokens are stored.
    pub signed_in: bool,
    /// The number of local changes waiting to be pushed.
    pub pending: usize,
    /// The number of unresolved conflicts.
    pub conflicts: usize,
    /// The revision the local database is up to.
    pub cursor: i64,
    /// When the last successful cycle ran.
    pub last_sync_at: Option<DateTime<Utc>>,
    /// The message of the last failed cycle.
    pub last_error: Option<String>,
}

/// The result of one sync cycle.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct SyncOutcome {
    /// The number of mutations the server accepted.
    pub pushed: usize,
    /// The number of records the server sent.
    pub pulled: usize,
    /// The number of pulled records that were written locally.
    pub applied: usize,
    /// The number of conflicts that are open after the cycle.
    pub conflicts: usize,
    /// The revision the local database is up to.
    pub cursor: i64,
}

/// A conflict between the local and the remote copy of a record.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct ConflictView {
    /// The id of the record.
    pub record_id: String,
    /// The kind of the record.
    pub kind: RecordKind,
    /// The revision the server reported.
    pub server_rev: i64,
    /// When the conflict was observed.
    pub observed_at: DateTime<Utc>,
    /// The local copy of the record.
    pub local: Option<serde_json::Value>,
    /// The copy the server holds.
    pub remote: Option<serde_json::Value>,
}

/// Where the transport comes from.
enum TransportSource {
    /// A fixed transport (used by the tests).
    Injected(Arc<dyn SyncTransport>),
    /// The transport of the currently configured server URL.
    Cached {
        url: String,
        transport: Arc<dyn SyncTransport>,
    },
}

/// Drives the sync between the local database and the cloud server.
pub struct SyncEngine {
    store: Arc<Store>,
    /// Where the tokens are kept.
    tokens: Arc<dyn TokenStorage>,
    vault_credentials: Arc<dyn VaultCredentialStore>,
    /// The transport for the currently configured server URL (`None` until
    /// the first cycle).
    transport: Mutex<Option<TransportSource>>,
    /// Called with the number of remote changes a cycle applied locally, so
    /// the UI can reload what it shows. Set once at startup.
    on_applied: Mutex<Option<AppliedHook>>,
}

/// Callback invoked after a cycle that applied remote changes.
pub type AppliedHook = Arc<dyn Fn(usize) + Send + Sync>;

/// Boundary for vault credentials, injectable for integration tests.
pub trait VaultCredentialStore: Send + Sync {
    fn get_key(&self, scope: &str) -> Option<String>;
    fn set_key(&self, scope: &str, key: &str) -> Result<(), CommandError>;
    fn delete_key(&self, scope: &str) -> Result<(), CommandError>;
    fn get_password(&self, host_id: &str) -> Option<String>;
    fn set_password(&self, host_id: &str, password: &str) -> Result<(), CommandError>;
    fn delete_password(&self, host_id: &str) -> Result<(), CommandError>;
    fn is_deleted(&self, scope: &str, host_id: &str) -> bool;
    fn set_deleted(&self, scope: &str, host_id: &str) -> Result<(), CommandError>;
    fn clear_deleted(&self, scope: &str, host_id: &str) -> Result<(), CommandError>;
    fn get_baseline(&self, scope: &str, host_id: &str) -> Option<String>;
    fn set_baseline(
        &self,
        scope: &str,
        host_id: &str,
        fingerprint: &str,
    ) -> Result<(), CommandError>;
    fn clear_baseline(&self, scope: &str, host_id: &str) -> Result<(), CommandError>;
}

struct OsVaultCredentials;

impl VaultCredentialStore for OsVaultCredentials {
    fn get_key(&self, scope: &str) -> Option<String> {
        crate::secrets::SecretStore::get_vault_key(scope)
    }
    fn set_key(&self, scope: &str, key: &str) -> Result<(), CommandError> {
        crate::secrets::SecretStore::set_vault_key(scope, key)
    }
    fn delete_key(&self, scope: &str) -> Result<(), CommandError> {
        crate::secrets::SecretStore::delete_vault_key(scope)
    }
    fn get_password(&self, host_id: &str) -> Option<String> {
        crate::secrets::SecretStore::get(host_id, crate::secrets::SecretKind::Password)
    }
    fn set_password(&self, host_id: &str, password: &str) -> Result<(), CommandError> {
        crate::secrets::SecretStore::set(host_id, crate::secrets::SecretKind::Password, password)
    }
    fn delete_password(&self, host_id: &str) -> Result<(), CommandError> {
        crate::secrets::SecretStore::delete(host_id, crate::secrets::SecretKind::Password)
    }
    fn is_deleted(&self, scope: &str, host_id: &str) -> bool {
        crate::secrets::SecretStore::has_vault_deleted(scope, host_id)
    }
    fn set_deleted(&self, scope: &str, host_id: &str) -> Result<(), CommandError> {
        crate::secrets::SecretStore::set_vault_deleted(scope, host_id)
    }
    fn clear_deleted(&self, scope: &str, host_id: &str) -> Result<(), CommandError> {
        crate::secrets::SecretStore::clear_vault_deleted(scope, host_id)
    }
    fn get_baseline(&self, scope: &str, host_id: &str) -> Option<String> {
        crate::secrets::SecretStore::get_vault_baseline(scope, host_id)
    }
    fn set_baseline(
        &self,
        scope: &str,
        host_id: &str,
        fingerprint: &str,
    ) -> Result<(), CommandError> {
        crate::secrets::SecretStore::set_vault_baseline(scope, host_id, fingerprint)
    }
    fn clear_baseline(&self, scope: &str, host_id: &str) -> Result<(), CommandError> {
        crate::secrets::SecretStore::clear_vault_baseline(scope, host_id)
    }
}

impl SyncEngine {
    /// Creates an engine for the given store.
    pub fn new(store: Arc<Store>) -> Self {
        Self {
            store,
            tokens: Arc::new(KeyringTokens::default()),
            vault_credentials: Arc::new(OsVaultCredentials),
            transport: Mutex::new(None),
            on_applied: Mutex::new(None),
        }
    }

    /// Creates an engine that talks to the configured server URL but keeps
    /// the tokens in the given store instead of the credential store. Used by
    /// the end-to-end test, which has no credential store.
    pub fn with_token_store(store: Arc<Store>, tokens: Arc<dyn TokenStorage>) -> Self {
        Self {
            store,
            tokens,
            vault_credentials: Arc::new(OsVaultCredentials),
            transport: Mutex::new(None),
            on_applied: Mutex::new(None),
        }
    }

    /// Creates an engine with an injected transport and token store. Used by
    /// the tests to exercise the cycle without a network.
    pub fn with_transport(
        store: Arc<Store>,
        transport: Arc<dyn SyncTransport>,
        tokens: Arc<dyn TokenStorage>,
    ) -> Self {
        Self {
            store,
            tokens,
            vault_credentials: Arc::new(OsVaultCredentials),
            transport: Mutex::new(Some(TransportSource::Injected(transport))),
            on_applied: Mutex::new(None),
        }
    }

    /// Creates an engine with injectable vault credential storage.
    pub fn with_vault_credential_store(
        store: Arc<Store>,
        transport: Arc<dyn SyncTransport>,
        tokens: Arc<dyn TokenStorage>,
        vault_credentials: Arc<dyn VaultCredentialStore>,
    ) -> Self {
        Self {
            store,
            tokens,
            vault_credentials,
            transport: Mutex::new(Some(TransportSource::Injected(transport))),
            on_applied: Mutex::new(None),
        }
    }

    /// The current settings.
    pub fn settings(&self) -> Result<SyncSettings, StoreErrorLike> {
        let prefs = self.store.repos().prefs().device_prefs()?;
        Ok(SyncSettings {
            server_url: prefs.sync_url,
            email: prefs.sync_email,
            device_name: prefs.device_name,
            device_id: prefs.sync_device_id,
        })
    }

    /// Signs in and stores the tokens in the credential store.
    pub async fn sign_in(
        &self,
        server_url: &str,
        email: &str,
        password: &str,
        device_name: &str,
    ) -> Result<AuthResponse, SyncError> {
        let server_url = crate::sync::client::validate_server_url(server_url)?;
        if email.trim().is_empty() {
            return Err(SyncError::InvalidUrl(
                "the email or username is empty".to_string(),
            ));
        }

        let device_id = self.device_id()?;
        let transport = self.transport_for(&server_url).await?;
        // The server answers a login for an unknown account exactly like a
        // wrong password (it must not reveal which accounts exist), so the
        // client creates the account first and only signs in when the server
        // says the account is already there.
        let response = match transport
            .register(email.trim(), password, &device_id, device_name)
            .await
        {
            Ok(response) => response,
            Err(SyncError::Conflict(_)) => {
                transport
                    .sign_in(email.trim(), password, &device_id, device_name)
                    .await?
            }
            Err(error) => return Err(error),
        };

        self.tokens
            .set(&response)
            .map_err(|error| SyncError::Store(error.message))?;

        let previous = self.settings()?;
        if let (Some(old_scope), Some(new_scope)) = (
            vault_scope(&previous.server_url, &previous.email),
            vault_scope(&server_url, email),
        ) && old_scope != new_scope
        {
            let _ = self.vault_credentials.delete_key(&old_scope);
        }
        self.save_settings(&server_url, email, device_name, &device_id)?;
        // A one-time re-login provisions the missing derived key in
        // the OS credential store. The account password is discarded here.
        let remote = match transport.get_vault(&response.access_token).await {
            Ok(remote) => Some(remote),
            Err(error) if vault_unavailable(&error) => None,
            Err(error) => return Err(error),
        };
        if let Some(remote) = remote
            && remote.enabled
            && let Some(scope) = vault_scope(&server_url, email)
            && self.vault_credentials.get_key(&scope).is_none()
        {
            let salt = if let Some(payload) = remote.payload.as_ref() {
                let vault: EncryptedVault =
                    serde_json::from_value(payload.clone()).map_err(|_| {
                        SyncError::Protocol("the encrypted password vault is malformed".into())
                    })?;
                let bytes = STANDARD_NO_PAD.decode(vault.salt).map_err(|_| {
                    SyncError::Protocol("the encrypted password vault salt is malformed".into())
                })?;
                Some(bytes.try_into().map_err(|_| {
                    SyncError::Protocol("the encrypted password vault salt is malformed".into())
                })?)
            } else {
                account_vault_salt(&server_url, email)
            };
            if let Some(salt) = salt {
                let key = derive_key(password, &salt).map_err(|_| {
                    SyncError::Store("could not derive the password vault key".into())
                })?;
                let mut material = Vec::with_capacity(48);
                material.extend_from_slice(&salt);
                material.extend_from_slice(&key);
                let encoded = STANDARD_NO_PAD.encode(material);
                self.vault_credentials
                    .set_key(&scope, &encoded)
                    .map_err(|error| SyncError::Store(error.message))?;
            }
        }
        Ok(response)
    }

    /// Forgets the tokens and the settings.
    pub fn sign_out(&self) -> Result<(), CommandError> {
        let settings = self
            .settings()
            .map_err(|error| CommandError::new(error.to_string()))?;
        if let Some(scope) = vault_scope(&settings.server_url, &settings.email) {
            let _ = self.vault_credentials.delete_key(&scope);
            for host in self.store.repos().hosts().list()? {
                let _ = self
                    .vault_credentials
                    .clear_baseline(&scope, &host.id.to_string());
                let _ = self
                    .vault_credentials
                    .clear_deleted(&scope, &host.id.to_string());
            }
        }
        self.tokens.delete()?;
        let mut prefs = self.store.repos().prefs().device_prefs()?;
        prefs.sync_url = String::new();
        prefs.sync_email = String::new();
        self.store.repos().prefs().set_device_prefs(&prefs)?;
        Ok(())
    }

    /// The transport and a token that is not about to expire, for a call that
    /// is not a sync cycle (the device list, the account).
    async fn session(&self) -> Result<(Arc<dyn SyncTransport>, AuthResponse), SyncError> {
        let settings = self.settings()?;
        if settings.server_url.is_empty() {
            return Err(SyncError::NotSignedIn);
        }
        let Some(tokens) = self.tokens.get() else {
            return Err(SyncError::NotSignedIn);
        };
        let transport = self.transport_for(&settings.server_url).await?;
        let tokens = if self.needs_refresh(&tokens) {
            self.refresh(&transport, &tokens).await?
        } else {
            tokens
        };
        Ok((transport, tokens))
    }

    /// The devices of the account, this one included.
    pub async fn devices(&self) -> Result<Vec<DeviceView>, SyncError> {
        let (transport, tokens) = self.session().await?;
        match transport.devices(&tokens.access_token).await {
            Err(SyncError::Unauthorized(_)) => {
                let tokens = self.refresh(&transport, &tokens).await?;
                transport.devices(&tokens.access_token).await
            }
            other => other,
        }
    }

    /// Fetches the account's encrypted password vault.
    pub async fn get_vault(&self) -> Result<VaultView, SyncError> {
        let (transport, tokens) = self.session().await?;
        match transport.get_vault(&tokens.access_token).await {
            Err(SyncError::Unauthorized(_)) => {
                let tokens = self.refresh(&transport, &tokens).await?;
                transport.get_vault(&tokens.access_token).await
            }
            other => other,
        }
    }

    /// Optimistically replaces the account's encrypted password vault.
    pub async fn put_vault(
        &self,
        base_revision: Option<i64>,
        payload: serde_json::Value,
    ) -> Result<VaultPutResponse, SyncError> {
        let (transport, tokens) = self.session().await?;
        match transport
            .put_vault(&tokens.access_token, base_revision, payload.clone())
            .await
        {
            Err(SyncError::Unauthorized(_)) => {
                let tokens = self.refresh(&transport, &tokens).await?;
                transport
                    .put_vault(&tokens.access_token, base_revision, payload)
                    .await
            }
            other => other,
        }
    }

    /// Synchronizes the encrypted saved-password snapshot when this device
    /// has derived key material from a successful account sign-in.
    pub async fn sync_vault(&self) -> Result<(), SyncError> {
        let settings = self.settings()?;
        let Some(scope) = vault_scope(&settings.server_url, &settings.email) else {
            return Ok(());
        };
        if self.vault_credentials.get_key(&scope).is_none() {
            return Ok(());
        }
        let remote = match self.get_vault().await {
            Ok(remote) => remote,
            Err(error) if vault_unavailable(&error) => return Ok(()),
            Err(error) => return Err(error),
        };
        self.sync_vault_with(remote, &settings.server_url, &settings.email)
            .await
    }

    /// Records a local password deletion for the next online sync.
    pub fn mark_vault_deleted(&self, host_id: &str) -> Result<(), SyncError> {
        let settings = self.settings()?;
        if let Some(scope) = vault_scope(&settings.server_url, &settings.email) {
            self.vault_credentials
                .set_deleted(&scope, host_id)
                .map_err(|error| SyncError::Store(error.message))?;
        }
        Ok(())
    }

    /// Clears the local deletion marker after the server accepts its removal.
    pub fn clear_vault_deleted(&self, host_id: &str) -> Result<(), SyncError> {
        let settings = self.settings()?;
        if let Some(scope) = vault_scope(&settings.server_url, &settings.email) {
            self.vault_credentials
                .clear_deleted(&scope, host_id)
                .map_err(|error| SyncError::Store(error.message))?;
        }
        Ok(())
    }

    /// Marks a newly saved local password as an explicit local edit.
    pub fn clear_vault_baseline(&self, host_id: &str) -> Result<(), SyncError> {
        let settings = self.settings()?;
        if let Some(scope) = vault_scope(&settings.server_url, &settings.email) {
            self.vault_credentials
                .clear_baseline(&scope, host_id)
                .map_err(|error| SyncError::Store(error.message))?;
        }
        Ok(())
    }

    async fn sync_vault_with(
        &self,
        remote: VaultView,
        server_url: &str,
        email: &str,
    ) -> Result<(), SyncError> {
        if !remote.enabled {
            return Ok(());
        }
        let Some(scope) = vault_scope(server_url, email) else {
            return Ok(());
        };
        let Some(material) = self.vault_credentials.get_key(&scope) else {
            return Ok(());
        };
        let bytes = STANDARD_NO_PAD
            .decode(material)
            .map_err(|_| SyncError::Store("the local vault key is unreadable".into()))?;
        let bytes: [u8; 48] = bytes
            .try_into()
            .map_err(|_| SyncError::Store("the local vault key is unreadable".into()))?;
        let salt: [u8; 16] = bytes[..16]
            .try_into()
            .map_err(|_| SyncError::Store("the local vault key is unreadable".into()))?;
        let key: [u8; 32] = bytes[16..]
            .try_into()
            .map_err(|_| SyncError::Store("the local vault key is unreadable".into()))?;

        if !remote.enabled {
            return Ok(());
        }

        let local = self.local_passwords()?;
        let mut merged = local.clone();
        let mut remote_entries = Vec::new();
        if remote.payload.is_none() && remote.revision.is_some() {
            return Err(SyncError::Protocol(
                "the password vault has a revision but no ciphertext".into(),
            ));
        }
        if let Some(payload) = remote.payload.clone() {
            let vault: EncryptedVault = serde_json::from_value(payload).map_err(|_| {
                SyncError::Protocol("the encrypted password vault is malformed".into())
            })?;
            // A failed AEAD check must never turn into a replacement upload.
            let records = decrypt_with_key(&key, &vault).map_err(|_| {
                SyncError::Store(
                    "the encrypted password vault could not be unlocked with this account password"
                        .into(),
                )
            })?;
            for record in records {
                remote_entries.push((record.target.clone(), record.password.clone()));
                if self
                    .vault_credentials
                    .is_deleted(&scope, &record.target.host_id)
                {
                    continue;
                }
                let Some(host) = self.store.repos().hosts().get(
                    record
                        .target
                        .host_id
                        .parse::<termru_core::ids::HostId>()
                        .map_err(|_| SyncError::Protocol("vault host id is invalid".into()))?,
                )?
                else {
                    merged.push((record.target, record.password));
                    continue;
                };
                if target_for_host(&host) != record.target {
                    let owner = host.id.to_string();
                    let fingerprint = vault_fingerprint(&key, &record.target, &record.password);
                    let baseline = self.vault_credentials.get_baseline(&scope, &owner);
                    let current = self.vault_credentials.get_password(&owner);
                    if baseline.as_deref() == Some(fingerprint.as_str())
                        && current.as_deref() == Some(record.password.as_str())
                    {
                        // The old target's password is unchanged locally. Drop
                        // it so metadata changes cannot silently rebind it.
                        self.vault_credentials
                            .delete_password(&owner)
                            .map_err(|error| SyncError::Store(error.message))?;
                        self.vault_credentials
                            .clear_baseline(&scope, &owner)
                            .map_err(|error| SyncError::Store(error.message))?;
                        merged.retain(|(target, _)| target.host_id != owner);
                    } else {
                        merged.push((record.target, record.password));
                    }
                    continue;
                }
                let owner = host.id.to_string();
                let remote_fingerprint = vault_fingerprint(&key, &record.target, &record.password);
                let baseline = self.vault_credentials.get_baseline(&scope, &owner);
                let current_value = self.vault_credentials.get_password(&owner);
                let current_fingerprint = current_value
                    .as_ref()
                    .map(|current| vault_fingerprint(&key, &record.target, current));
                match current_value {
                    None => {
                        self.vault_credentials
                            .set_password(&owner, &record.password)
                            .map_err(|error| SyncError::Store(error.message))?;
                        merged.push((record.target, record.password));
                    }
                    Some(current)
                        if current != record.password
                            && baseline.as_deref() == Some(remote_fingerprint.as_str()) =>
                    {
                        // Local secret changed since its last accepted cloud version.
                    }
                    Some(current)
                        if current != record.password
                            && baseline.as_deref() == current_fingerprint.as_deref() =>
                    {
                        // The local value is unchanged; accept the remote update.
                        self.vault_credentials
                            .set_password(&owner, &record.password)
                            .map_err(|error| SyncError::Store(error.message))?;
                        merged.retain(|(target, _)| target.host_id != owner);
                        merged.push((record.target, record.password));
                    }
                    Some(_) => {}
                }
            }
        }

        // A missing remote entry means another device removed it. Remove a
        // local value only when its keyed baseline proves it was unchanged.
        for (target, password) in &local {
            let owner = &target.host_id;
            if remote_entries
                .iter()
                .any(|(remote_target, _)| remote_target == target)
                || self.vault_credentials.is_deleted(&scope, owner)
            {
                continue;
            }
            let current_fingerprint = vault_fingerprint(&key, target, password);
            if self
                .vault_credentials
                .get_baseline(&scope, owner)
                .as_deref()
                == Some(current_fingerprint.as_str())
            {
                self.vault_credentials
                    .delete_password(owner)
                    .map_err(|error| SyncError::Store(error.message))?;
                merged.retain(|(candidate, _)| candidate != target);
                self.vault_credentials
                    .clear_baseline(&scope, owner)
                    .map_err(|error| SyncError::Store(error.message))?;
            }
        }

        if remote.payload.is_none() || !same_entries(&merged, &remote_entries) {
            let encrypted = encrypt_with_key(&key, salt, &merged)
                .map_err(|_| SyncError::Store("could not encrypt saved passwords".into()))?;
            let payload = serde_json::to_value(encrypted).map_err(|_| {
                SyncError::Store("could not encode encrypted saved passwords".into())
            })?;
            self.put_vault(remote.revision, payload).await?;
        }
        for (target, password) in self.local_passwords()? {
            let fingerprint = vault_fingerprint(&key, &target, &password);
            self.vault_credentials
                .set_baseline(&scope, &target.host_id, &fingerprint)
                .map_err(|error| SyncError::Store(error.message))?;
            self.clear_vault_deleted(&target.host_id)?;
        }
        Ok(())
    }

    fn local_passwords(&self) -> Result<Vec<(PasswordTarget, String)>, SyncError> {
        let mut entries = Vec::new();
        for host in self.store.repos().hosts().list()? {
            if host.deleted {
                continue;
            }
            if let Some(password) = self.vault_credentials.get_password(&host.id.to_string()) {
                entries.push((target_for_host(&host), password));
            }
        }
        Ok(entries)
    }

    /// Renames a device of the account.
    pub async fn rename_device(&self, device_id: uuid::Uuid, name: &str) -> Result<(), SyncError> {
        let (transport, tokens) = self.session().await?;
        match transport
            .rename_device(&tokens.access_token, device_id, name)
            .await
        {
            Err(SyncError::Unauthorized(_)) => {
                let tokens = self.refresh(&transport, &tokens).await?;
                transport
                    .rename_device(&tokens.access_token, device_id, name)
                    .await
            }
            other => other,
        }
    }

    /// Revokes a device of the account: its tokens stop working at once.
    pub async fn revoke_device(&self, device_id: uuid::Uuid) -> Result<(), SyncError> {
        let (transport, tokens) = self.session().await?;
        match transport
            .revoke_device(&tokens.access_token, device_id)
            .await
        {
            Err(SyncError::Unauthorized(_)) => {
                let tokens = self.refresh(&transport, &tokens).await?;
                transport
                    .revoke_device(&tokens.access_token, device_id)
                    .await
            }
            other => other,
        }
    }

    /// Deletes the account on the server (which checks the password again),
    /// then forgets the server on this device: the tokens and the server
    /// address go, and the local hosts, identities and preferences stay, queued
    /// for whichever account is signed in next.
    ///
    /// A refused password is not an expired token: the server answers it with
    /// `403`, so it is reported as it is and the call is not retried.
    pub async fn delete_account(&self, password: &str) -> Result<(), SyncError> {
        let (transport, tokens) = self.session().await?;
        match transport
            .delete_account(&tokens.access_token, password)
            .await
        {
            Err(SyncError::Unauthorized(_)) => {
                let tokens = self.refresh(&transport, &tokens).await?;
                transport
                    .delete_account(&tokens.access_token, password)
                    .await?;
            }
            other => other?,
        }
        self.sign_out()
            .map_err(|error| SyncError::Store(error.message))?;
        self.store.repos().sync().detach()?;
        Ok(())
    }

    /// Runs one sync cycle.
    ///
    /// When the access token is expired (or about to expire), the cycle
    /// refreshes it first; when the server refuses a request, the cycle
    /// refreshes once and retries. A failure never changes the local data.
    pub async fn run_cycle(&self) -> Result<SyncOutcome, SyncError> {
        let outcome = self.run_cycle_inner().await?;
        // Apply hosts before credentials, so restored passwords are bound to
        // the latest host target pulled from the account.
        self.sync_vault().await?;
        // One place for both callers (the background scheduler and the
        // `sync_now` command): whatever pulled remote changes tells the UI.
        if outcome.applied > 0 {
            self.notify_applied(outcome.applied);
        }
        Ok(outcome)
    }

    /// Registers the callback that is told about applied remote changes.
    pub fn set_applied_hook(&self, hook: AppliedHook) {
        *self
            .on_applied
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(hook);
    }

    fn notify_applied(&self, applied: usize) {
        let hook = self
            .on_applied
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        if let Some(hook) = hook {
            hook(applied);
        }
    }

    async fn run_cycle_inner(&self) -> Result<SyncOutcome, SyncError> {
        match self.cycle().await {
            Err(SyncError::Unauthorized(_)) => {
                let settings = self.settings()?;
                if settings.server_url.is_empty() {
                    return Err(SyncError::NotSignedIn);
                }
                let Some(tokens) = self.tokens.get() else {
                    return Err(SyncError::NotSignedIn);
                };
                let transport = self.transport_for(&settings.server_url).await?;
                self.refresh(&transport, &tokens).await?;
                self.cycle().await
            }
            other => other,
        }
    }

    /// Exchanges the refresh token for a new token pair and stores it.
    async fn refresh(
        &self,
        transport: &Arc<dyn SyncTransport>,
        tokens: &AuthResponse,
    ) -> Result<AuthResponse, SyncError> {
        let response = transport.refresh(&tokens.refresh_token).await?;
        self.tokens
            .set(&response)
            .map_err(|error| SyncError::Store(error.message))?;
        Ok(response)
    }

    /// True when the access token expires within the next minute.
    fn needs_refresh(&self, tokens: &AuthResponse) -> bool {
        let now = Utc::now();
        (tokens.access_expires_at - now).num_seconds() < 60
    }

    /// One sync cycle: push the local changes, then pull the remote ones.
    async fn cycle(&self) -> Result<SyncOutcome, SyncError> {
        let settings = self.settings()?;
        if settings.server_url.is_empty() {
            return Err(SyncError::NotSignedIn);
        }
        let Some(tokens) = self.tokens.get() else {
            return Err(SyncError::NotSignedIn);
        };

        let transport = self.transport_for(&settings.server_url).await?;
        // Refresh before the token expires, so a cycle does not fail on a
        // token that ran out in the meantime.
        if self.needs_refresh(&tokens) {
            self.refresh(&transport, &tokens).await?;
        }
        let mut outcome = SyncOutcome::default();

        // --- push ---------------------------------------------------------
        let queued = self.store.repos().sync().build_push()?;
        if !queued.is_empty() {
            let mutations: Vec<PushMutation> = queued
                .iter()
                .map(|record| PushMutation {
                    mutation_id: record.mutation_id,
                    id: record.record_id.clone(),
                    kind: record.kind,
                    base_rev: record.base_rev,
                    deleted: record.deleted,
                    payload: record.payload.clone(),
                    updated_at: record.updated_at,
                })
                .collect();
            let request = PushRequest { mutations };
            let response = transport.push(&tokens.access_token, request).await?;

            for accepted in &response.accepted {
                if let Some(record) = queued
                    .iter()
                    .find(|record| record.mutation_id == accepted.mutation_id)
                {
                    self.store.repos().sync().acknowledge(
                        &record.record_id,
                        record.kind,
                        accepted.rev,
                    )?;
                }
                outcome.pushed += 1;
            }

            for conflict in &response.conflicts {
                if let Some(server_record) = &conflict.server_record {
                    self.store
                        .repos()
                        .sync()
                        .observe_push_conflict(server_record)?;
                }
                outcome.conflicts += 1;
            }
        }

        // --- pull ---------------------------------------------------------
        let mut cursor = self.store.repos().sync().meta()?.cursor;
        loop {
            let page = transport
                .pull(&tokens.access_token, cursor, PULL_LIMIT)
                .await?;
            outcome.pulled += page.records.len();
            for record in &page.records {
                let outcome_of_record = self.store.repos().sync().apply_remote(record)?;
                if matches!(
                    outcome_of_record,
                    termru_store::ApplyOutcome::Applied | termru_store::ApplyOutcome::RemoteDeleted
                ) {
                    outcome.applied += 1;
                }
            }
            cursor = page.next_rev;
            if !page.has_more {
                break;
            }
        }

        self.store
            .repos()
            .sync()
            .record_sync_outcome(Some(cursor), None)?;
        // The stored cursor never moves backwards, so the outcome reports the
        // effective cursor and not the raw value of the last page.
        outcome.cursor = self.store.repos().sync().meta()?.cursor;
        outcome.conflicts = self.store.repos().conflicts().list()?.len();
        Ok(outcome)
    }

    /// The current status of the sync feature.
    pub fn status(&self) -> Result<SyncStatus, StoreErrorLike> {
        let settings = self.settings()?;
        let meta = self.store.repos().sync().meta()?;
        let pending = self.store.repos().sync().pending()?.len();
        let conflicts = self.store.repos().conflicts().list()?.len();
        Ok(SyncStatus {
            signed_in: self.tokens.get().is_some(),
            settings,
            pending,
            conflicts,
            cursor: meta.cursor,
            last_sync_at: meta.last_sync_at,
            last_error: meta.last_error,
        })
    }

    /// The open conflicts, with the local and the remote copy.
    pub fn conflicts(&self) -> Result<Vec<ConflictView>, StoreErrorLike> {
        let conflicts = self.store.repos().conflicts().list()?;
        let mut views = Vec::with_capacity(conflicts.len());
        for conflict in conflicts {
            let local = self
                .store
                .repos()
                .sync()
                .local_payload(conflict.kind, &conflict.record_id)?;
            views.push(ConflictView {
                record_id: conflict.record_id,
                kind: conflict.kind,
                server_rev: conflict.server_rev,
                observed_at: conflict.observed_at,
                local,
                remote: conflict.server_record.payload.clone(),
            });
        }
        Ok(views)
    }

    /// Resolves a conflict in favour of the local or the remote copy.
    pub fn resolve_conflict(
        &self,
        record_id: &str,
        keep_local: bool,
    ) -> Result<(), StoreErrorLike> {
        if keep_local {
            self.store.repos().sync().resolve_keep_local(record_id)?;
        } else {
            self.store.repos().sync().resolve_take_remote(record_id)?;
        }
        Ok(())
    }

    /// Records the message of a failed cycle, so the UI can show it.
    pub fn record_failure(&self, message: &str) {
        let _ = self
            .store
            .repos()
            .sync()
            .record_sync_outcome(None, Some(message.to_string()));
    }

    /// The transport for the given URL, reusing the cached one.
    async fn transport_for(&self, server_url: &str) -> Result<Arc<dyn SyncTransport>, SyncError> {
        {
            let cache = self.transport.lock().unwrap_or_else(|e| e.into_inner());
            match cache.as_ref() {
                Some(TransportSource::Injected(transport)) => return Ok(transport.clone()),
                Some(TransportSource::Cached { url, transport }) if url == server_url => {
                    return Ok(transport.clone());
                }
                _ => {}
            }
        }
        let transport: Arc<dyn SyncTransport> = Arc::new(HttpTransport::new(server_url)?);
        let mut cache = self.transport.lock().unwrap_or_else(|e| e.into_inner());
        *cache = Some(TransportSource::Cached {
            url: server_url.to_string(),
            transport: transport.clone(),
        });
        Ok(transport)
    }

    /// The stable id of this installation (generated on first use).
    fn device_id(&self) -> Result<String, SyncError> {
        let mut prefs = self.store.repos().prefs().device_prefs()?;
        if prefs.sync_device_id.is_empty() {
            prefs.sync_device_id = uuid::Uuid::new_v4().to_string();
            self.store.repos().prefs().set_device_prefs(&prefs)?;
        }
        Ok(prefs.sync_device_id)
    }

    /// Stores the settings in the device-local preferences.
    fn save_settings(
        &self,
        server_url: &str,
        email: &str,
        device_name: &str,
        device_id: &str,
    ) -> Result<(), StoreErrorLike> {
        let mut prefs = self.store.repos().prefs().device_prefs()?;
        prefs.sync_url = server_url.to_string();
        prefs.sync_email = email.trim().to_string();
        if !device_name.trim().is_empty() {
            prefs.device_name = device_name.trim().to_string();
        }
        prefs.sync_device_id = device_id.to_string();
        self.store.repos().prefs().set_device_prefs(&prefs)?;
        Ok(())
    }
}

/// A local error of the sync engine (the store refused an operation).
pub type StoreErrorLike = termru_store::StoreError;

fn target_for_host(host: &Host) -> PasswordTarget {
    PasswordTarget {
        host_id: host.id.to_string(),
        address: host.address.clone(),
        username: host.username.clone(),
        port: host.port,
    }
}

fn account_vault_salt(server_url: &str, email: &str) -> Option<[u8; 16]> {
    let scope = vault_scope(server_url, email)?;
    let mut hasher = Sha256::new();
    hasher.update(b"termru-password-vault-kdf-v1\0");
    hasher.update(scope.as_bytes());
    let digest = hasher.finalize();
    let mut salt = [0u8; 16];
    salt.copy_from_slice(&digest[..16]);
    Some(salt)
}

fn vault_scope(server_url: &str, email: &str) -> Option<String> {
    if server_url.is_empty() || email.is_empty() {
        return None;
    }
    let mut hasher = Sha256::new();
    hasher.update(server_url.as_bytes());
    hasher.update([0]);
    hasher.update(email.trim().to_lowercase().as_bytes());
    Some(hex::encode(hasher.finalize()))
}

fn same_entries(left: &[(PasswordTarget, String)], right: &[(PasswordTarget, String)]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter().all(|item| right.contains(item))
}

fn vault_fingerprint(key: &[u8; 32], target: &PasswordTarget, password: &str) -> String {
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(key) else {
        return String::new();
    };
    let Ok(target_json) = serde_json::to_vec(target) else {
        return String::new();
    };
    mac.update(&target_json);
    mac.update(&[0]);
    mac.update(password.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn vault_unavailable(error: &SyncError) -> bool {
    match error {
        SyncError::Server(message) => {
            message.contains("HTTP 404")
                || message.contains("cannot fetch a password vault")
                || message.contains("password backup is disabled")
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use termru_core::Host;
    use termru_core::sync::{PullResponse, PushResponse};

    use crate::sync::tokens::MemoryTokens;
    use std::collections::{HashMap, HashSet};

    /// A transport that records the calls and answers with fixed data.
    struct FakeTransport {
        pushed: Mutex<Vec<PushRequest>>,
        pull_since: Mutex<Vec<i64>>,
        pull_page: Mutex<PullResponse>,
        accepted: Mutex<Vec<(uuid::Uuid, i64)>>,
        /// How often the client refreshed the token pair.
        refreshes: Mutex<usize>,
        /// Refuse the next pull with "unauthorized".
        refuse_next_pull: Mutex<bool>,
        vault: Mutex<VaultView>,
        vault_puts: Mutex<usize>,
    }

    impl FakeTransport {
        fn new() -> Self {
            Self {
                pushed: Mutex::new(Vec::new()),
                pull_since: Mutex::new(Vec::new()),
                pull_page: Mutex::new(PullResponse {
                    records: Vec::new(),
                    next_rev: 0,
                    has_more: false,
                    server_time: Utc::now(),
                }),
                accepted: Mutex::new(Vec::new()),
                refreshes: Mutex::new(0),
                refuse_next_pull: Mutex::new(false),
                vault: Mutex::new(VaultView {
                    enabled: false,
                    revision: None,
                    payload: None,
                }),
                vault_puts: Mutex::new(0),
            }
        }
    }

    #[async_trait]
    impl SyncTransport for FakeTransport {
        async fn register(
            &self,
            _email: &str,
            _password: &str,
            _device_id: &str,
            _device_name: &str,
        ) -> Result<AuthResponse, SyncError> {
            Ok(AuthResponse {
                user_id: uuid::Uuid::nil(),
                device_id: uuid::Uuid::nil(),
                access_token: "access".to_string(),
                refresh_token: "refresh".to_string(),
                access_expires_at: Utc::now(),
                refresh_expires_at: Utc::now(),
            })
        }

        async fn sign_in(
            &self,
            _email: &str,
            _password: &str,
            _device_id: &str,
            _device_name: &str,
        ) -> Result<AuthResponse, SyncError> {
            Ok(AuthResponse {
                user_id: uuid::Uuid::nil(),
                device_id: uuid::Uuid::nil(),
                access_token: "access".to_string(),
                refresh_token: "refresh".to_string(),
                access_expires_at: Utc::now(),
                refresh_expires_at: Utc::now(),
            })
        }

        async fn refresh(&self, _refresh_token: &str) -> Result<AuthResponse, SyncError> {
            *self.refreshes.lock().unwrap_or_else(|e| e.into_inner()) += 1;
            Ok(AuthResponse {
                user_id: uuid::Uuid::nil(),
                device_id: uuid::Uuid::nil(),
                access_token: "access-2".to_string(),
                refresh_token: "refresh-2".to_string(),
                access_expires_at: Utc::now() + chrono::Duration::hours(1),
                refresh_expires_at: Utc::now() + chrono::Duration::days(30),
            })
        }

        async fn pull(
            &self,
            _access_token: &str,
            since: i64,
            _limit: i64,
        ) -> Result<PullResponse, SyncError> {
            let mut refuse = self
                .refuse_next_pull
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if *refuse {
                *refuse = false;
                return Err(SyncError::Unauthorized("token expired".to_string()));
            }
            drop(refuse);
            self.pull_since
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(since);
            Ok(self
                .pull_page
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone())
        }

        async fn push(
            &self,
            _access_token: &str,
            request: PushRequest,
        ) -> Result<PushResponse, SyncError> {
            let accepted = self
                .accepted
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            self.pushed
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(request);
            Ok(PushResponse {
                accepted: accepted
                    .into_iter()
                    .map(|(mutation_id, rev)| termru_core::sync::AcceptedMutation {
                        mutation_id,
                        id: String::new(),
                        rev,
                    })
                    .collect(),
                conflicts: Vec::new(),
                server_time: Utc::now(),
            })
        }

        async fn get_vault(&self, _access_token: &str) -> Result<VaultView, SyncError> {
            Ok(self.vault.lock().unwrap_or_else(|e| e.into_inner()).clone())
        }

        async fn put_vault(
            &self,
            _access_token: &str,
            base_revision: Option<i64>,
            payload: serde_json::Value,
        ) -> Result<VaultPutResponse, SyncError> {
            let mut vault = self.vault.lock().unwrap_or_else(|e| e.into_inner());
            if base_revision != vault.revision {
                return Err(SyncError::Conflict("stale vault revision".into()));
            }
            let revision = vault.revision.unwrap_or(0) + 1;
            *vault = VaultView {
                enabled: true,
                revision: Some(revision),
                payload: Some(payload),
            };
            *self.vault_puts.lock().unwrap_or_else(|e| e.into_inner()) += 1;
            Ok(VaultPutResponse { revision })
        }
    }

    #[derive(Default)]
    struct MemoryVaultCredentials {
        keys: Mutex<HashMap<String, String>>,
        passwords: Mutex<HashMap<String, String>>,
        tombstones: Mutex<HashSet<(String, String)>>,
        baselines: Mutex<HashMap<(String, String), String>>,
    }

    impl VaultCredentialStore for MemoryVaultCredentials {
        fn get_key(&self, scope: &str) -> Option<String> {
            self.keys.lock().unwrap().get(scope).cloned()
        }
        fn set_key(&self, scope: &str, key: &str) -> Result<(), CommandError> {
            self.keys.lock().unwrap().insert(scope.into(), key.into());
            Ok(())
        }
        fn delete_key(&self, scope: &str) -> Result<(), CommandError> {
            self.keys.lock().unwrap().remove(scope);
            Ok(())
        }
        fn get_password(&self, host_id: &str) -> Option<String> {
            self.passwords.lock().unwrap().get(host_id).cloned()
        }
        fn set_password(&self, host_id: &str, password: &str) -> Result<(), CommandError> {
            self.passwords
                .lock()
                .unwrap()
                .insert(host_id.into(), password.into());
            Ok(())
        }
        fn delete_password(&self, host_id: &str) -> Result<(), CommandError> {
            self.passwords.lock().unwrap().remove(host_id);
            Ok(())
        }
        fn is_deleted(&self, scope: &str, host_id: &str) -> bool {
            self.tombstones
                .lock()
                .unwrap()
                .contains(&(scope.into(), host_id.into()))
        }
        fn set_deleted(&self, scope: &str, host_id: &str) -> Result<(), CommandError> {
            self.tombstones
                .lock()
                .unwrap()
                .insert((scope.into(), host_id.into()));
            Ok(())
        }
        fn clear_deleted(&self, scope: &str, host_id: &str) -> Result<(), CommandError> {
            self.tombstones
                .lock()
                .unwrap()
                .remove(&(scope.into(), host_id.into()));
            Ok(())
        }
        fn get_baseline(&self, scope: &str, host_id: &str) -> Option<String> {
            self.baselines
                .lock()
                .unwrap()
                .get(&(scope.into(), host_id.into()))
                .cloned()
        }
        fn set_baseline(
            &self,
            scope: &str,
            host_id: &str,
            value: &str,
        ) -> Result<(), CommandError> {
            self.baselines
                .lock()
                .unwrap()
                .insert((scope.into(), host_id.into()), value.into());
            Ok(())
        }
        fn clear_baseline(&self, scope: &str, host_id: &str) -> Result<(), CommandError> {
            self.baselines
                .lock()
                .unwrap()
                .remove(&(scope.into(), host_id.into()));
            Ok(())
        }
    }

    fn engine_with(
        transport: Arc<FakeTransport>,
    ) -> (tempfile::TempDir, Arc<Store>, SyncEngine, Arc<MemoryTokens>) {
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(Store::open(&dir.path().join("sync.sqlite")).expect("store"));
        let tokens = Arc::new(MemoryTokens::new());
        let engine = SyncEngine::with_transport(store.clone(), transport, tokens.clone());
        (dir, store, engine, tokens)
    }

    fn engine() -> (tempfile::TempDir, SyncEngine) {
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(Store::open(&dir.path().join("sync.sqlite")).expect("store"));
        let engine = SyncEngine::with_token_store(store, Arc::new(MemoryTokens::new()));
        (dir, engine)
    }

    /// Configures the engine as if the user had signed in.
    fn configure(store: &Store) {
        let mut prefs = store.repos().prefs().device_prefs().expect("prefs");
        prefs.sync_url = "https://sync.example.com".to_string();
        prefs.sync_email = "user@example.com".to_string();
        prefs.sync_device_id = uuid::Uuid::new_v4().to_string();
        store
            .repos()
            .prefs()
            .set_device_prefs(&prefs)
            .expect("store the prefs");
    }

    fn signed_in_tokens() -> AuthResponse {
        AuthResponse {
            user_id: uuid::Uuid::nil(),
            device_id: uuid::Uuid::nil(),
            access_token: "access".to_string(),
            refresh_token: "refresh".to_string(),
            access_expires_at: Utc::now() + chrono::Duration::hours(1),
            refresh_expires_at: Utc::now() + chrono::Duration::days(30),
        }
    }

    #[test]
    fn the_settings_default_to_disabled() {
        let (_dir, engine) = engine();
        let settings = engine.settings().expect("settings");
        assert!(settings.server_url.is_empty());
        assert!(settings.email.is_empty());
    }

    #[test]
    fn a_cycle_without_a_server_url_is_refused() {
        let (_dir, engine) = engine();
        let error = block_on(engine.run_cycle()).expect_err("must fail");
        assert!(matches!(error, SyncError::NotSignedIn));
    }

    #[test]
    fn the_status_reports_the_pending_changes() {
        let (_dir, engine) = engine();
        let mut host = Host::new(
            "web-1".to_string(),
            "web-1.example.com".to_string(),
            "deploy".to_string(),
        );
        engine
            .store
            .repos()
            .hosts()
            .save(&mut host)
            .expect("save the host");

        let status = engine.status().expect("status");
        assert_eq!(status.pending, 1);
        assert_eq!(status.conflicts, 0);
        assert!(!status.signed_in);
    }

    #[test]
    fn a_cycle_pushes_the_local_changes_and_clears_the_queue() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, tokens) = engine_with(transport.clone());
        configure(&store);
        tokens.set(&signed_in_tokens()).expect("store the tokens");

        let mut host = Host::new(
            "web-1".to_string(),
            "web-1.example.com".to_string(),
            "deploy".to_string(),
        );
        store
            .repos()
            .hosts()
            .save(&mut host)
            .expect("save the host");

        let outcome = block_on(engine.run_cycle()).expect("the cycle must succeed");
        assert_eq!(outcome.pushed, 0, "the fake server accepts nothing");
        assert_eq!(outcome.pulled, 0);

        // The mutation was handed to the server.
        let pushed = transport.pushed.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(pushed.len(), 1);
        assert_eq!(pushed[0].mutations.len(), 1);
        assert_eq!(pushed[0].mutations[0].id, host.id.to_string());
        assert_eq!(pushed[0].mutations[0].kind, RecordKind::Host);

        // The pull started at the stored cursor.
        let since = transport
            .pull_since
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        assert_eq!(since.len(), 1);
        assert_eq!(since[0], 0);
    }

    /// The UI reloads hosts/prefs when a cycle applied remote changes: the
    /// hook fires once, with the number of applied records, and not at all
    /// for a cycle that applied nothing.
    #[test]
    fn a_cycle_that_applies_remote_changes_notifies_the_hook() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, tokens) = engine_with(transport.clone());
        configure(&store);
        tokens.set(&signed_in_tokens()).expect("store the tokens");
        let seen: Arc<Mutex<Vec<usize>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = seen.clone();
        engine.set_applied_hook(Arc::new(move |applied| {
            sink.lock().unwrap_or_else(|e| e.into_inner()).push(applied);
        }));

        // Nothing to pull: no notification.
        block_on(engine.run_cycle()).expect("an empty cycle succeeds");
        assert!(seen.lock().unwrap_or_else(|e| e.into_inner()).is_empty());

        let mut remote = Host::new(
            "web-3".to_string(),
            "web-3.example.com".to_string(),
            "deploy".to_string(),
        );
        remote.id = uuid::Uuid::new_v4().into();
        let wire = termru_core::sync::WireRecord {
            id: remote.id.to_string(),
            kind: RecordKind::Host,
            rev: 7,
            updated_at: Utc::now(),
            deleted: false,
            payload: Some(serde_json::to_value(&remote).expect("serialize the host")),
        };
        {
            let mut page = transport
                .pull_page
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            page.records = vec![wire];
            page.next_rev = 7;
        }
        block_on(engine.run_cycle()).expect("the cycle must succeed");
        assert_eq!(*seen.lock().unwrap_or_else(|e| e.into_inner()), vec![1]);
    }

    #[test]
    fn a_cycle_applies_the_records_the_server_sends() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, tokens) = engine_with(transport.clone());
        configure(&store);
        tokens.set(&signed_in_tokens()).expect("store the tokens");

        // The server holds a host this device does not know yet.
        let mut remote = Host::new(
            "web-2".to_string(),
            "web-2.example.com".to_string(),
            "deploy".to_string(),
        );
        remote.id = uuid::Uuid::new_v4().into();
        let wire = termru_core::sync::WireRecord {
            id: remote.id.to_string(),
            kind: RecordKind::Host,
            rev: 4,
            updated_at: Utc::now(),
            deleted: false,
            payload: Some(serde_json::to_value(&remote).expect("serialize the host")),
        };
        {
            let mut page = transport
                .pull_page
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            page.records = vec![wire];
            page.next_rev = 4;
        }

        let outcome = block_on(engine.run_cycle()).expect("the cycle must succeed");
        assert_eq!(outcome.pulled, 1);
        assert_eq!(outcome.applied, 1);
        assert_eq!(outcome.cursor, 4);

        // The record is in the local database now.
        let stored = store
            .repos()
            .hosts()
            .list()
            .expect("list the hosts")
            .into_iter()
            .find(|host| host.id == remote.id)
            .expect("the host was applied");
        assert_eq!(stored.name, "web-2");
        assert_eq!(stored.server_rev, Some(4));
    }

    #[test]
    fn a_failed_cycle_keeps_the_queue_and_the_local_copies() {
        // A transport that always fails.
        struct FailingTransport;
        #[async_trait]
        impl SyncTransport for FailingTransport {
            async fn register(
                &self,
                _email: &str,
                _password: &str,
                _device_id: &str,
                _device_name: &str,
            ) -> Result<AuthResponse, SyncError> {
                Err(SyncError::Network("connection refused".to_string()))
            }

            async fn sign_in(
                &self,
                _email: &str,
                _password: &str,
                _device_id: &str,
                _device_name: &str,
            ) -> Result<AuthResponse, SyncError> {
                Err(SyncError::Network("connection refused".to_string()))
            }

            async fn refresh(&self, _refresh_token: &str) -> Result<AuthResponse, SyncError> {
                Err(SyncError::Network("connection refused".to_string()))
            }

            async fn pull(
                &self,
                _access_token: &str,
                _since: i64,
                _limit: i64,
            ) -> Result<PullResponse, SyncError> {
                Err(SyncError::Network("connection refused".to_string()))
            }

            async fn push(
                &self,
                _access_token: &str,
                _request: PushRequest,
            ) -> Result<PushResponse, SyncError> {
                Err(SyncError::Network("connection refused".to_string()))
            }
        }

        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(Store::open(&dir.path().join("sync.sqlite")).expect("store"));
        let tokens = Arc::new(MemoryTokens::new());
        tokens.set(&signed_in_tokens()).expect("store the tokens");
        let engine = SyncEngine::with_transport(store.clone(), Arc::new(FailingTransport), tokens);

        let mut prefs = store.repos().prefs().device_prefs().expect("prefs");
        prefs.sync_url = "https://sync.example.com".to_string();
        store
            .repos()
            .prefs()
            .set_device_prefs(&prefs)
            .expect("store the prefs");

        let mut host = Host::new(
            "web-1".to_string(),
            "web-1.example.com".to_string(),
            "deploy".to_string(),
        );
        store
            .repos()
            .hosts()
            .save(&mut host)
            .expect("save the host");

        let error = block_on(engine.run_cycle()).expect_err("the cycle must fail");
        assert!(matches!(error, SyncError::Network(_)));

        // The local change is still queued: a later cycle pushes it.
        let pending = store.repos().sync().pending().expect("pending");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].record_id, host.id.to_string());
        let stored = store
            .repos()
            .hosts()
            .get(host.id)
            .expect("get")
            .expect("the host is still there");
        assert_eq!(stored.name, "web-1");
    }

    #[test]
    fn the_cursor_never_moves_backwards() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, tokens) = engine_with(transport.clone());
        configure(&store);
        tokens.set(&signed_in_tokens()).expect("store the tokens");

        store
            .repos()
            .sync()
            .record_sync_outcome(Some(12), None)
            .expect("set the cursor");

        let outcome = block_on(engine.run_cycle()).expect("the cycle must succeed");
        assert_eq!(outcome.cursor, 12);
    }

    #[test]
    fn a_conflict_is_surfaced_and_can_be_resolved() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, tokens) = engine_with(transport.clone());
        configure(&store);
        tokens.set(&signed_in_tokens()).expect("store the tokens");

        // A local host that the server also changed.
        let mut local = Host::new(
            "web-1".to_string(),
            "web-1.example.com".to_string(),
            "deploy".to_string(),
        );
        store
            .repos()
            .hosts()
            .save(&mut local)
            .expect("save the host");
        store
            .repos()
            .sync()
            .acknowledge(&local.id.to_string(), RecordKind::Host, 3)
            .expect("acknowledge");

        local.name = "local-name".to_string();
        local.server_rev = Some(3);
        store
            .repos()
            .hosts()
            .save(&mut local)
            .expect("save the host");

        let mut remote = local.clone();
        remote.name = "remote-name".to_string();
        let wire = termru_core::sync::WireRecord {
            id: local.id.to_string(),
            kind: RecordKind::Host,
            rev: 4,
            updated_at: Utc::now(),
            deleted: false,
            payload: Some(serde_json::to_value(&remote).expect("serialize the host")),
        };
        {
            let mut page = transport
                .pull_page
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            page.records = vec![wire];
            page.next_rev = 4;
        }

        block_on(engine.run_cycle()).expect("the cycle must succeed");

        let conflicts = engine.conflicts().expect("conflicts");
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].record_id, local.id.to_string());
        assert_eq!(conflicts[0].server_rev, 4);
        assert!(conflicts[0].local.is_some());
        assert!(conflicts[0].remote.is_some());

        // Keeping the local copy queues it again against the server revision.
        engine
            .resolve_conflict(&local.id.to_string(), true)
            .expect("resolve");
        assert!(engine.conflicts().expect("conflicts").is_empty());
        let push = store.repos().sync().build_push().expect("build the push");
        assert_eq!(push.len(), 1);
        assert_eq!(push[0].base_rev, Some(4));
    }

    #[test]
    fn signing_in_stores_the_tokens_and_the_settings() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, _store, engine, tokens) = engine_with(transport.clone());

        block_on(engine.sign_in(
            "https://sync.example.com",
            "user@example.com",
            "a long passphrase",
            "my laptop",
        ))
        .expect("sign in");

        assert!(tokens.get().is_some());
        let settings = engine.settings().expect("settings");
        assert_eq!(settings.server_url, "https://sync.example.com");
        assert_eq!(settings.email, "user@example.com");
        assert_eq!(settings.device_name, "my laptop");
        assert!(!settings.device_id.is_empty());
    }

    #[test]
    fn signing_in_accepts_a_plain_http_server() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, _store, engine, _tokens) = engine_with(transport);
        block_on(engine.sign_in(
            "http://192.168.1.10:8787",
            "user",
            "a long passphrase",
            "laptop",
        ))
        .expect("sign in");

        let settings = engine.settings().expect("settings");
        assert_eq!(settings.server_url, "http://192.168.1.10:8787");
        assert_eq!(settings.email, "user");
    }

    #[test]
    fn an_expired_access_token_is_refreshed_before_the_cycle() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, tokens) = engine_with(transport.clone());
        configure(&store);

        // A token pair that has already run out.
        let mut expired = signed_in_tokens();
        expired.access_expires_at = Utc::now() - chrono::Duration::minutes(1);
        tokens.set(&expired).expect("store the tokens");

        block_on(engine.run_cycle()).expect("the cycle must succeed");
        assert_eq!(
            *transport
                .refreshes
                .lock()
                .unwrap_or_else(|e| e.into_inner()),
            1,
            "the token must be refreshed before the cycle"
        );
    }

    #[test]
    fn a_refused_request_refreshes_the_token_and_retries_once() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, tokens) = engine_with(transport.clone());
        configure(&store);
        tokens.set(&signed_in_tokens()).expect("store the tokens");

        // The first pull is refused, the second one works.
        *transport
            .refuse_next_pull
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = true;

        block_on(engine.run_cycle()).expect("the cycle must succeed");
        assert_eq!(
            *transport
                .refreshes
                .lock()
                .unwrap_or_else(|e| e.into_inner()),
            1
        );
        let pulls = transport
            .pull_since
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        assert_eq!(pulls.len(), 1, "the cycle is retried exactly once");
    }

    #[test]
    fn a_refused_request_without_a_valid_refresh_token_fails() {
        struct AlwaysRefusing;
        #[async_trait]
        impl SyncTransport for AlwaysRefusing {
            async fn register(
                &self,
                _email: &str,
                _password: &str,
                _device_id: &str,
                _device_name: &str,
            ) -> Result<AuthResponse, SyncError> {
                Err(SyncError::Unauthorized("no".to_string()))
            }

            async fn sign_in(
                &self,
                _email: &str,
                _password: &str,
                _device_id: &str,
                _device_name: &str,
            ) -> Result<AuthResponse, SyncError> {
                Err(SyncError::Unauthorized("no".to_string()))
            }

            async fn refresh(&self, _refresh_token: &str) -> Result<AuthResponse, SyncError> {
                Err(SyncError::Unauthorized("no".to_string()))
            }

            async fn pull(
                &self,
                _access_token: &str,
                _since: i64,
                _limit: i64,
            ) -> Result<PullResponse, SyncError> {
                Err(SyncError::Unauthorized("token expired".to_string()))
            }

            async fn push(
                &self,
                _access_token: &str,
                _request: PushRequest,
            ) -> Result<PushResponse, SyncError> {
                Err(SyncError::Unauthorized("token expired".to_string()))
            }
        }

        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(Store::open(&dir.path().join("sync.sqlite")).expect("store"));
        let tokens = Arc::new(MemoryTokens::new());
        tokens.set(&signed_in_tokens()).expect("store the tokens");
        let engine = SyncEngine::with_transport(store.clone(), Arc::new(AlwaysRefusing), tokens);
        let mut prefs = store.repos().prefs().device_prefs().expect("prefs");
        prefs.sync_url = "https://sync.example.com".to_string();
        store
            .repos()
            .prefs()
            .set_device_prefs(&prefs)
            .expect("store the prefs");

        let error = block_on(engine.run_cycle()).expect_err("the cycle must fail");
        assert!(matches!(error, SyncError::Unauthorized(_)));
    }

    #[tokio::test]
    async fn the_background_scheduler_stops_on_request() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, _tokens) = engine_with(transport);
        configure(&store);

        // A long interval: the task must not run a cycle before it is asked
        // to stop.
        let scheduler =
            crate::sync::scheduler::spawn(Arc::new(engine), std::time::Duration::from_secs(3600));
        scheduler.shutdown();
    }

    #[test]
    fn signing_out_forgets_the_tokens() {
        let transport = Arc::new(FakeTransport::new());
        let (_dir, store, engine, tokens) = engine_with(transport.clone());
        configure(&store);
        tokens.set(&signed_in_tokens()).expect("store the tokens");

        engine.sign_out().expect("sign out");
        assert!(tokens.get().is_none());
        assert!(engine.settings().expect("settings").server_url.is_empty());
    }

    /// A transport whose account calls can be observed and refused.
    struct AccountTransport {
        deleted_with: Mutex<Vec<String>>,
        refuse_password: bool,
        devices: Vec<DeviceView>,
        renamed: Mutex<Vec<(uuid::Uuid, String)>>,
        revoked: Mutex<Vec<uuid::Uuid>>,
    }

    impl AccountTransport {
        fn new(refuse_password: bool) -> Self {
            Self {
                deleted_with: Mutex::new(Vec::new()),
                refuse_password,
                devices: vec![DeviceView {
                    id: uuid::Uuid::nil(),
                    name: "Pixel 9".to_string(),
                    created_at: Utc::now(),
                    revoked_at: None,
                    last_seen_at: Some(Utc::now()),
                    current: true,
                }],
                renamed: Mutex::new(Vec::new()),
                revoked: Mutex::new(Vec::new()),
            }
        }
    }

    #[async_trait]
    impl SyncTransport for AccountTransport {
        async fn register(
            &self,
            _email: &str,
            _password: &str,
            _device_id: &str,
            _device_name: &str,
        ) -> Result<AuthResponse, SyncError> {
            Err(SyncError::Server("unused".to_string()))
        }

        async fn sign_in(
            &self,
            _email: &str,
            _password: &str,
            _device_id: &str,
            _device_name: &str,
        ) -> Result<AuthResponse, SyncError> {
            Err(SyncError::Server("unused".to_string()))
        }

        async fn refresh(&self, _refresh_token: &str) -> Result<AuthResponse, SyncError> {
            Err(SyncError::Server("unused".to_string()))
        }

        async fn pull(
            &self,
            _access_token: &str,
            _since: i64,
            _limit: i64,
        ) -> Result<PullResponse, SyncError> {
            Err(SyncError::Server("unused".to_string()))
        }

        async fn push(
            &self,
            _access_token: &str,
            _request: PushRequest,
        ) -> Result<PushResponse, SyncError> {
            Err(SyncError::Server("unused".to_string()))
        }

        async fn devices(&self, _access_token: &str) -> Result<Vec<DeviceView>, SyncError> {
            Ok(self.devices.clone())
        }

        async fn rename_device(
            &self,
            _access_token: &str,
            device_id: uuid::Uuid,
            name: &str,
        ) -> Result<(), SyncError> {
            self.renamed
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push((device_id, name.to_string()));
            Ok(())
        }

        async fn revoke_device(
            &self,
            _access_token: &str,
            device_id: uuid::Uuid,
        ) -> Result<(), SyncError> {
            self.revoked
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(device_id);
            Ok(())
        }

        async fn delete_account(
            &self,
            _access_token: &str,
            password: &str,
        ) -> Result<(), SyncError> {
            if self.refuse_password {
                return Err(SyncError::Server("the password is not correct".to_string()));
            }
            self.deleted_with
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push(password.to_string());
            Ok(())
        }
    }

    fn account_engine(
        transport: Arc<AccountTransport>,
    ) -> (tempfile::TempDir, Arc<Store>, SyncEngine, Arc<MemoryTokens>) {
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(Store::open(&dir.path().join("sync.sqlite")).expect("store"));
        let tokens = Arc::new(MemoryTokens::new());
        let engine = SyncEngine::with_transport(store.clone(), transport, tokens.clone());
        configure(&store);
        tokens.set(&signed_in_tokens()).expect("store the tokens");
        (dir, store, engine, tokens)
    }

    #[test]
    fn deleting_the_account_forgets_the_server_and_keeps_the_hosts() {
        let transport = Arc::new(AccountTransport::new(false));
        let (_dir, store, engine, tokens) = account_engine(transport.clone());
        let mut host = Host::new(
            "web-1".to_string(),
            "web-1.example.com".to_string(),
            "deploy".to_string(),
        );
        store
            .repos()
            .hosts()
            .save(&mut host)
            .expect("save the host");
        store
            .repos()
            .sync()
            .acknowledge(&host.id.to_string(), termru_core::sync::RecordKind::Host, 4)
            .expect("acknowledge");

        block_on(engine.delete_account("correct horse")).expect("delete the account");

        assert_eq!(
            transport
                .deleted_with
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_slice(),
            ["correct horse".to_string()]
        );
        assert!(tokens.get().is_none(), "the tokens are gone");
        let settings = engine.settings().expect("settings");
        assert!(settings.server_url.is_empty());
        assert!(settings.email.is_empty());
        let status = engine.status().expect("status");
        assert!(!status.signed_in);
        // The host is still here, and waits to go to the next account.
        assert!(store.repos().hosts().get(host.id).expect("get").is_some());
        assert_eq!(status.pending, 1);
        assert_eq!(status.cursor, 0);
    }

    #[test]
    fn a_refused_password_keeps_the_account_the_tokens_and_the_settings() {
        let transport = Arc::new(AccountTransport::new(true));
        let (_dir, _store, engine, tokens) = account_engine(transport.clone());

        let error = block_on(engine.delete_account("wrong")).expect_err("must be refused");
        assert!(error.to_string().contains("the password is not correct"));
        assert!(tokens.get().is_some());
        assert!(!engine.settings().expect("settings").server_url.is_empty());
    }

    #[test]
    fn deleting_the_account_needs_a_signed_in_device() {
        let transport = Arc::new(AccountTransport::new(false));
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(Store::open(&dir.path().join("sync.sqlite")).expect("store"));
        let tokens = Arc::new(MemoryTokens::new());
        let engine = SyncEngine::with_transport(store, transport, tokens);

        let error = block_on(engine.delete_account("whatever")).expect_err("must fail");
        assert!(matches!(error, SyncError::NotSignedIn));
    }

    #[test]
    fn the_devices_can_be_listed_renamed_and_revoked() {
        let transport = Arc::new(AccountTransport::new(false));
        let (_dir, _store, engine, _tokens) = account_engine(transport.clone());
        let other = uuid::Uuid::new_v4();

        let devices = block_on(engine.devices()).expect("devices");
        assert_eq!(devices.len(), 1);
        assert!(devices[0].current);

        block_on(engine.rename_device(other, "Tablet")).expect("rename");
        block_on(engine.revoke_device(other)).expect("revoke");
        assert_eq!(
            transport
                .renamed
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_slice(),
            [(other, "Tablet".to_string())]
        );
        assert_eq!(
            transport
                .revoked
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .as_slice(),
            [other]
        );
    }

    #[test]
    fn saved_password_moves_between_devices_and_remote_deletion_propagates() {
        let transport = Arc::new(FakeTransport::new());
        transport.vault.lock().unwrap().enabled = true;

        let first_dir = tempfile::tempdir().expect("first temp dir");
        let first_store =
            Arc::new(Store::open(&first_dir.path().join("sync.sqlite")).expect("first store"));
        let mut host = Host::new("web".into(), "web.test".into(), "deploy".into());
        first_store.repos().hosts().save(&mut host).expect("host");
        let first_credentials = Arc::new(MemoryVaultCredentials::default());
        first_credentials
            .set_password(&host.id.to_string(), "saved-value")
            .expect("local secret");
        let first = SyncEngine::with_vault_credential_store(
            first_store,
            transport.clone(),
            Arc::new(MemoryTokens::new()),
            first_credentials,
        );
        block_on(first.sign_in("https://sync.example", "user@example.test", "four", "first"))
            .expect("first device signs in with the existing four-character account password");
        block_on(first.run_cycle()).expect("first device uploads its saved password");
        let encrypted = transport
            .vault
            .lock()
            .unwrap()
            .payload
            .clone()
            .expect("vault payload");
        assert!(!encrypted.to_string().contains("saved-value"));
        let stored: EncryptedVault = serde_json::from_value(encrypted).expect("encrypted envelope");
        let salt: [u8; 16] = STANDARD_NO_PAD
            .decode(&stored.salt)
            .expect("salt")
            .try_into()
            .expect("salt length");
        let key = derive_key("four", &salt).expect("vault key");
        let unknown = PasswordTarget {
            host_id: uuid::Uuid::new_v4().to_string(),
            address: "offline.example.test".into(),
            username: "remote-only".into(),
            port: 22,
        };
        let with_unseen = encrypt_with_key(
            &key,
            salt,
            &[
                (target_for_host(&host), "saved-value".into()),
                (unknown, "preserved-until-host-arrives".into()),
            ],
        )
        .expect("preserved remote entry");
        let remote_with_unseen = serde_json::to_value(with_unseen).expect("serialize envelope");
        *transport.vault.lock().unwrap() = VaultView {
            enabled: true,
            revision: Some(2),
            payload: Some(remote_with_unseen.clone()),
        };

        let second_dir = tempfile::tempdir().expect("second temp dir");
        let second_store =
            Arc::new(Store::open(&second_dir.path().join("sync.sqlite")).expect("second store"));
        let mut second_host = host.clone();
        second_host.server_rev = None;
        second_host.dirty = false;
        second_store
            .repos()
            .hosts()
            .save(&mut second_host)
            .expect("host on second device");
        let second_credentials = Arc::new(MemoryVaultCredentials::default());
        let second = SyncEngine::with_vault_credential_store(
            second_store,
            transport.clone(),
            Arc::new(MemoryTokens::new()),
            second_credentials.clone(),
        );
        block_on(second.sign_in(
            "https://sync.example",
            "user@example.test",
            "four",
            "second",
        ))
        .expect("second device signs in");
        block_on(second.run_cycle()).expect("second device restores without a password prompt");
        assert_eq!(
            second_credentials
                .get_password(&host.id.to_string())
                .as_deref(),
            Some("saved-value")
        );
        assert_eq!(
            transport.vault.lock().unwrap().payload,
            Some(remote_with_unseen)
        );

        let scope = vault_scope("https://sync.example", "user@example.test").expect("scope");
        let key_material = second_credentials
            .get_key(&scope)
            .expect("derived vault key");
        let bytes: [u8; 48] = STANDARD_NO_PAD
            .decode(key_material)
            .expect("key encoding")
            .try_into()
            .expect("key bytes");
        let key: [u8; 32] = bytes[16..].try_into().expect("key");
        let salt: [u8; 16] = bytes[..16].try_into().expect("salt");
        let empty = encrypt_with_key(&key, salt, &[]).expect("empty remote vault");
        *transport.vault.lock().unwrap() = VaultView {
            enabled: true,
            revision: Some(3),
            payload: Some(serde_json::to_value(empty).expect("serialize")),
        };
        block_on(second.run_cycle()).expect("remote deletion syncs");
        assert!(
            second_credentials
                .get_password(&host.id.to_string())
                .is_none()
        );
    }

    #[test]
    fn disabled_vault_is_skipped_and_wrong_key_never_overwrites_remote() {
        let transport = Arc::new(FakeTransport::new());
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(Store::open(&dir.path().join("sync.sqlite")).expect("store"));
        let mut host = Host::new("web".into(), "web.test".into(), "deploy".into());
        store.repos().hosts().save(&mut host).expect("host");
        let credentials = Arc::new(MemoryVaultCredentials::default());
        credentials
            .set_password(&host.id.to_string(), "local-value")
            .expect("password");
        let engine = SyncEngine::with_vault_credential_store(
            store.clone(),
            transport.clone(),
            Arc::new(MemoryTokens::new()),
            credentials.clone(),
        );
        block_on(engine.sign_in(
            "https://sync.example",
            "user@example.test",
            "four",
            "device",
        ))
        .expect("sign in while server backup is disabled");
        block_on(engine.run_cycle()).expect("disabled server does not break ordinary sync");
        assert_eq!(*transport.vault_puts.lock().unwrap(), 0);

        let salt = account_vault_salt("https://sync.example", "user@example.test").expect("salt");
        let correct_key = derive_key("four", &salt).expect("right key");
        let encrypted = encrypt_with_key(
            &correct_key,
            salt,
            &[(target_for_host(&host), "remote-value".into())],
        )
        .expect("encrypt");
        *transport.vault.lock().unwrap() = VaultView {
            enabled: true,
            revision: Some(8),
            payload: Some(serde_json::to_value(encrypted).expect("serialize")),
        };
        let wrong_key = derive_key("wrong", &salt).expect("wrong key");
        let mut wrong_material = salt.to_vec();
        wrong_material.extend_from_slice(&wrong_key);
        credentials
            .set_key(
                &vault_scope("https://sync.example", "user@example.test").unwrap(),
                &STANDARD_NO_PAD.encode(wrong_material),
            )
            .expect("wrong key stored");
        let before = transport.vault.lock().unwrap().payload.clone();
        let error =
            block_on(engine.run_cycle()).expect_err("wrong key must refuse restore and upload");
        assert!(error.to_string().contains("could not be unlocked"));
        assert_eq!(transport.vault.lock().unwrap().payload, before);
        assert_eq!(*transport.vault_puts.lock().unwrap(), 0);
        assert_eq!(
            credentials.get_password(&host.id.to_string()).as_deref(),
            Some("local-value")
        );
    }

    #[test]
    fn changed_host_target_does_not_rebind_its_unchanged_saved_password() {
        let transport = Arc::new(FakeTransport::new());
        let dir = tempfile::tempdir().expect("temp dir");
        let store = Arc::new(Store::open(&dir.path().join("sync.sqlite")).expect("store"));
        let mut original = Host::new("web".into(), "old.web.test".into(), "deploy".into());
        store.repos().hosts().save(&mut original).expect("host");
        let mut changed = original.clone();
        changed.address = "new.web.test".into();
        store
            .repos()
            .hosts()
            .save(&mut changed)
            .expect("changed host");

        let salt = account_vault_salt("https://sync.example", "user@example.test").expect("salt");
        let key = derive_key("four", &salt).expect("key");
        let remote = encrypt_with_key(
            &key,
            salt,
            &[(target_for_host(&original), "unchanged-password".into())],
        )
        .expect("encrypted remote password");
        *transport.vault.lock().unwrap() = VaultView {
            enabled: true,
            revision: Some(1),
            payload: Some(serde_json::to_value(remote).expect("serialize")),
        };

        let credentials = Arc::new(MemoryVaultCredentials::default());
        credentials
            .set_password(&changed.id.to_string(), "unchanged-password")
            .expect("local password");
        let engine = SyncEngine::with_vault_credential_store(
            store,
            transport.clone(),
            Arc::new(MemoryTokens::new()),
            credentials.clone(),
        );
        block_on(engine.sign_in(
            "https://sync.example",
            "user@example.test",
            "four",
            "device",
        ))
        .expect("sign in");
        let scope = vault_scope("https://sync.example", "user@example.test").expect("scope");
        credentials
            .set_baseline(
                &scope,
                &changed.id.to_string(),
                &vault_fingerprint(&key, &target_for_host(&original), "unchanged-password"),
            )
            .expect("baseline");

        block_on(engine.run_cycle()).expect("target change sync");
        assert!(credentials.get_password(&changed.id.to_string()).is_none());
        let uploaded: EncryptedVault = serde_json::from_value(
            transport
                .vault
                .lock()
                .unwrap()
                .payload
                .clone()
                .expect("ciphertext"),
        )
        .expect("vault envelope");
        assert!(
            decrypt_with_key(&key, &uploaded)
                .expect("decrypt")
                .is_empty()
        );
    }

    /// Runs a future on a current-thread runtime: the engine's async parts
    /// only await a transport that never blocks.
    fn block_on<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime")
            .block_on(future)
    }
}
