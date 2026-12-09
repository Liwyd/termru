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

use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use termru_core::sync::{PushMutation, PushRequest, RecordKind};
use termru_store::Store;

use crate::app_error::CommandError;
use crate::sync::client::{AuthResponse, DeviceView, HttpTransport, SyncError, SyncTransport};
use crate::sync::tokens::{KeyringTokens, TokenStorage};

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
    /// The transport for the currently configured server URL (`None` until
    /// the first cycle).
    transport: Mutex<Option<TransportSource>>,
    /// Called with the number of remote changes a cycle applied locally, so
    /// the UI can reload what it shows. Set once at startup.
    on_applied: Mutex<Option<AppliedHook>>,
}

/// Callback invoked after a cycle that applied remote changes.
pub type AppliedHook = Arc<dyn Fn(usize) + Send + Sync>;

impl SyncEngine {
    /// Creates an engine for the given store.
    pub fn new(store: Arc<Store>) -> Self {
        Self {
            store,
            tokens: Arc::new(KeyringTokens::default()),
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

        self.save_settings(&server_url, email, device_name, &device_id)?;
        Ok(response)
    }

    /// Forgets the tokens and the settings.
    pub fn sign_out(&self) -> Result<(), CommandError> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;
    use termru_core::Host;
    use termru_core::sync::{PullResponse, PushResponse};

    use crate::sync::tokens::MemoryTokens;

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
        let engine = SyncEngine::new(store);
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
