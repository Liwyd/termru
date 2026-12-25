//! Transport to the Termru cloud server.
//!
//! The transport is a trait so that the sync engine can be tested without a
//! network. The production implementation speaks HTTP(S) to the server of
//! `docs/architecture/0005-sync-protocol.md`.

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use termru_core::sync::{PullResponse, PushRequest, PushResponse};
use uuid::Uuid;

/// How long a request may take before it is aborted.
const REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// The response of the authentication endpoints.
#[derive(Clone, Serialize, Deserialize)]
pub struct AuthResponse {
    /// The authenticated account.
    pub user_id: Uuid,
    /// The device the tokens belong to.
    pub device_id: Uuid,
    /// The bearer token for API calls.
    pub access_token: String,
    /// The token used to obtain a new pair.
    pub refresh_token: String,
    /// When the access token expires.
    pub access_expires_at: DateTime<Utc>,
    /// When the refresh token expires.
    pub refresh_expires_at: DateTime<Utc>,
}

/// The tokens are secrets: never print them.
impl std::fmt::Debug for AuthResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AuthResponse")
            .field("user_id", &self.user_id)
            .field("device_id", &self.device_id)
            .field("access_token", &"[redacted]")
            .field("refresh_token", &"[redacted]")
            .field("access_expires_at", &self.access_expires_at)
            .field("refresh_expires_at", &self.refresh_expires_at)
            .finish()
    }
}

/// A device of the account, as the server lists it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceView {
    /// The id of the device.
    pub id: Uuid,
    /// The name the device was given.
    pub name: String,
    /// When the device was first signed in.
    pub created_at: DateTime<Utc>,
    /// When the device was revoked (`None` while it works).
    pub revoked_at: Option<DateTime<Utc>>,
    /// When the device last talked to the server.
    pub last_seen_at: Option<DateTime<Utc>>,
    /// True for the device the request came from.
    pub current: bool,
}

/// The account's end-to-end encrypted saved-password vault. Payload is opaque
/// JSON ciphertext; the server cannot inspect its contents.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct VaultView {
    pub enabled: bool,
    pub revision: Option<i64>,
    pub payload: Option<serde_json::Value>,
}

/// New revision assigned to an uploaded vault.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct VaultPutResponse {
    pub revision: i64,
}

/// Everything that can go wrong while talking to the sync server.
#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    /// The server could not be reached.
    #[error("the sync server could not be reached: {0}")]
    Network(String),

    /// The server answered with an error.
    #[error("the sync server refused the request: {0}")]
    Server(String),

    /// The credentials were rejected.
    #[error("the sync server rejected the credentials: {0}")]
    Unauthorized(String),

    /// The account already exists (the client then signs in instead).
    #[error("{0}")]
    Conflict(String),

    /// The answer could not be understood.
    #[error("the sync server sent an unexpected answer: {0}")]
    Protocol(String),

    /// The configured server URL is not usable.
    #[error("the sync server URL is not valid: {0}")]
    InvalidUrl(String),

    /// The app is not signed in.
    #[error("not signed in to the sync server")]
    NotSignedIn,

    /// The local store refused an operation.
    #[error("{0}")]
    Store(String),
}

impl From<termru_store::StoreError> for SyncError {
    fn from(value: termru_store::StoreError) -> Self {
        Self::Store(value.to_string())
    }
}

/// The operations the sync engine needs from the server.
#[async_trait]
pub trait SyncTransport: Send + Sync {
    /// Creates an account and returns the token pair.
    async fn register(
        &self,
        email: &str,
        password: &str,
        device_id: &str,
        device_name: &str,
    ) -> Result<AuthResponse, SyncError>;

    /// Signs in and returns the token pair.
    async fn sign_in(
        &self,
        email: &str,
        password: &str,
        device_id: &str,
        device_name: &str,
    ) -> Result<AuthResponse, SyncError>;

    /// Exchanges a refresh token for a new token pair.
    async fn refresh(&self, refresh_token: &str) -> Result<AuthResponse, SyncError>;

    /// Fetches the records that changed after `since`.
    async fn pull(
        &self,
        access_token: &str,
        since: i64,
        limit: i64,
    ) -> Result<PullResponse, SyncError>;

    /// Sends a batch of mutations.
    async fn push(
        &self,
        access_token: &str,
        request: PushRequest,
    ) -> Result<PushResponse, SyncError>;

    /// Lists the devices of the account.
    async fn devices(&self, _access_token: &str) -> Result<Vec<DeviceView>, SyncError> {
        Err(SyncError::Server(
            "this transport cannot list devices".to_string(),
        ))
    }

    /// Renames a device of the account.
    async fn rename_device(
        &self,
        _access_token: &str,
        _device_id: Uuid,
        _name: &str,
    ) -> Result<(), SyncError> {
        Err(SyncError::Server(
            "this transport cannot rename devices".to_string(),
        ))
    }

    /// Revokes a device of the account: its tokens stop working at once.
    async fn revoke_device(&self, _access_token: &str, _device_id: Uuid) -> Result<(), SyncError> {
        Err(SyncError::Server(
            "this transport cannot revoke devices".to_string(),
        ))
    }

    /// Deletes the account and everything the server holds for it. The
    /// password is checked again by the server.
    async fn delete_account(&self, _access_token: &str, _password: &str) -> Result<(), SyncError> {
        Err(SyncError::Server(
            "this transport cannot delete accounts".to_string(),
        ))
    }

    /// Fetches the encrypted saved-password vault.
    async fn get_vault(&self, _access_token: &str) -> Result<VaultView, SyncError> {
        Err(SyncError::Server(
            "this transport cannot fetch a password vault".into(),
        ))
    }

    /// Replaces the encrypted vault if its revision still matches.
    async fn put_vault(
        &self,
        _access_token: &str,
        _base_revision: Option<i64>,
        _payload: serde_json::Value,
    ) -> Result<VaultPutResponse, SyncError> {
        Err(SyncError::Server(
            "this transport cannot update a password vault".into(),
        ))
    }
}

/// Checks that a server URL is usable.
///
/// Both https and plain http are accepted. Plain http sends the access token
/// unencrypted, so the app warns about it; a self-hosted server on a trusted
/// network may not have TLS.
pub fn validate_server_url(url: &str) -> Result<String, SyncError> {
    let trimmed = url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(SyncError::InvalidUrl("the URL is empty".to_string()));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|error| SyncError::InvalidUrl(format!("not a valid URL ({error})")))?;
    match parsed.scheme() {
        "https" | "http" => {}
        other => {
            return Err(SyncError::InvalidUrl(format!(
                "unsupported URL scheme '{other}'"
            )));
        }
    }
    if parsed.host_str().is_none_or(str::is_empty) {
        return Err(SyncError::InvalidUrl("the URL has no host".to_string()));
    }
    Ok(trimmed.to_string())
}

/// The HTTP implementation of [`SyncTransport`].
pub struct HttpTransport {
    client: reqwest::Client,
    base_url: String,
}

impl HttpTransport {
    /// Creates a transport for the given server URL.
    pub fn new(base_url: &str) -> Result<Self, SyncError> {
        let base_url = validate_server_url(base_url)?;
        let client = reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .user_agent(concat!("termru-desktop/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| SyncError::Network(error.to_string()))?;
        Ok(Self { client, base_url })
    }

    /// The server URL this transport talks to.
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// Sends a request and returns the response of a successful status. Any
    /// other status becomes the matching [`SyncError`].
    async fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        token: Option<&str>,
        body: Option<&impl Serialize>,
    ) -> Result<reqwest::Response, SyncError> {
        let url = format!("{}{path}", self.base_url);
        let mut request = self.client.request(method, &url);
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        if let Some(body) = body {
            request = request.json(body);
        }

        let response = request
            .send()
            .await
            .map_err(|error| SyncError::Network(error.to_string()))?;

        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }

        let body = response.text().await.unwrap_or_default();
        let message = error_message(&body).unwrap_or_else(|| {
            if body.trim().is_empty() {
                format!("HTTP {}", status.as_u16())
            } else {
                body.trim().to_string()
            }
        });

        match status {
            reqwest::StatusCode::UNAUTHORIZED => Err(SyncError::Unauthorized(message)),
            reqwest::StatusCode::CONFLICT => Err(SyncError::Conflict(message)),
            reqwest::StatusCode::NOT_FOUND => {
                Err(SyncError::Server(format!("HTTP 404: {message}")))
            }
            _ => Err(SyncError::Server(message)),
        }
    }

    /// A request whose answer is a JSON document.
    async fn send<T: DeserializeOwned>(
        &self,
        method: reqwest::Method,
        path: &str,
        token: Option<&str>,
        body: Option<&impl Serialize>,
    ) -> Result<T, SyncError> {
        self.call(method, path, token, body)
            .await?
            .json::<T>()
            .await
            .map_err(|error| SyncError::Protocol(error.to_string()))
    }

    /// A request whose success answer has no body (`204`).
    async fn send_empty(
        &self,
        method: reqwest::Method,
        path: &str,
        token: Option<&str>,
        body: Option<&impl Serialize>,
    ) -> Result<(), SyncError> {
        self.call(method, path, token, body).await?;
        Ok(())
    }
}

/// Extracts the message of the server's error body.
fn error_message(body: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    value
        .get("error")?
        .get("message")?
        .as_str()
        .map(str::to_string)
}

/// The body of the sign-in request.
#[derive(Serialize)]
struct Credentials<'a> {
    email: &'a str,
    password: &'a str,
    device_id: &'a str,
    device_name: &'a str,
}

/// The body of the refresh request.
#[derive(Serialize)]
struct RefreshBody<'a> {
    refresh_token: &'a str,
}

/// The body of the rename request.
#[derive(Serialize)]
struct RenameBody<'a> {
    name: &'a str,
}

/// The body of the account deletion request.
#[derive(Serialize)]
struct DeleteAccountBody<'a> {
    password: &'a str,
}

#[derive(Serialize)]
struct VaultPutBody {
    base_revision: Option<i64>,
    payload: serde_json::Value,
}

#[async_trait]
impl SyncTransport for HttpTransport {
    async fn register(
        &self,
        email: &str,
        password: &str,
        device_id: &str,
        device_name: &str,
    ) -> Result<AuthResponse, SyncError> {
        let body = Credentials {
            email,
            password,
            device_id,
            device_name,
        };
        self.send(
            reqwest::Method::POST,
            "/v1/auth/register",
            None,
            Some(&body),
        )
        .await
    }

    async fn sign_in(
        &self,
        email: &str,
        password: &str,
        device_id: &str,
        device_name: &str,
    ) -> Result<AuthResponse, SyncError> {
        let body = Credentials {
            email,
            password,
            device_id,
            device_name,
        };
        self.send(reqwest::Method::POST, "/v1/auth/login", None, Some(&body))
            .await
    }

    async fn refresh(&self, refresh_token: &str) -> Result<AuthResponse, SyncError> {
        let body = RefreshBody { refresh_token };
        self.send(reqwest::Method::POST, "/v1/auth/refresh", None, Some(&body))
            .await
    }

    async fn pull(
        &self,
        access_token: &str,
        since: i64,
        limit: i64,
    ) -> Result<PullResponse, SyncError> {
        let path = format!("/v1/sync/changes?since={since}&limit={limit}");
        self.send(reqwest::Method::GET, &path, Some(access_token), None::<&()>)
            .await
    }

    async fn push(
        &self,
        access_token: &str,
        request: PushRequest,
    ) -> Result<PushResponse, SyncError> {
        self.send(
            reqwest::Method::POST,
            "/v1/sync/changes",
            Some(access_token),
            Some(&request),
        )
        .await
    }

    async fn devices(&self, access_token: &str) -> Result<Vec<DeviceView>, SyncError> {
        self.send(
            reqwest::Method::GET,
            "/v1/devices",
            Some(access_token),
            None::<&()>,
        )
        .await
    }

    async fn rename_device(
        &self,
        access_token: &str,
        device_id: Uuid,
        name: &str,
    ) -> Result<(), SyncError> {
        let path = format!("/v1/devices/{device_id}");
        self.send_empty(
            reqwest::Method::PATCH,
            &path,
            Some(access_token),
            Some(&RenameBody { name }),
        )
        .await
    }

    async fn revoke_device(&self, access_token: &str, device_id: Uuid) -> Result<(), SyncError> {
        let path = format!("/v1/devices/{device_id}");
        self.send_empty(
            reqwest::Method::DELETE,
            &path,
            Some(access_token),
            None::<&()>,
        )
        .await
    }

    async fn delete_account(&self, access_token: &str, password: &str) -> Result<(), SyncError> {
        self.send_empty(
            reqwest::Method::DELETE,
            "/v1/account",
            Some(access_token),
            Some(&DeleteAccountBody { password }),
        )
        .await
    }

    async fn get_vault(&self, access_token: &str) -> Result<VaultView, SyncError> {
        self.send(
            reqwest::Method::GET,
            "/v1/vault",
            Some(access_token),
            None::<&()>,
        )
        .await
    }

    async fn put_vault(
        &self,
        access_token: &str,
        base_revision: Option<i64>,
        payload: serde_json::Value,
    ) -> Result<VaultPutResponse, SyncError> {
        self.send(
            reqwest::Method::PUT,
            "/v1/vault",
            Some(access_token),
            Some(&VaultPutBody {
                base_revision,
                payload,
            }),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn https_urls_are_accepted() {
        assert_eq!(
            validate_server_url("https://sync.example.com/").expect("valid"),
            "https://sync.example.com"
        );
        assert_eq!(
            validate_server_url("  https://sync.example.com  ").expect("valid"),
            "https://sync.example.com"
        );
    }

    #[test]
    fn plain_http_is_accepted_for_any_host() {
        assert_eq!(
            validate_server_url("http://localhost:8787").expect("valid"),
            "http://localhost:8787"
        );
        assert_eq!(
            validate_server_url("http://192.168.1.10:8787/").expect("valid"),
            "http://192.168.1.10:8787"
        );
        assert_eq!(
            validate_server_url("http://sync.example.com").expect("valid"),
            "http://sync.example.com"
        );
    }

    #[test]
    fn broken_urls_are_refused() {
        assert!(validate_server_url("").is_err());
        assert!(validate_server_url("not a url").is_err());
        assert!(validate_server_url("ftp://sync.example.com").is_err());
        assert!(validate_server_url("https://").is_err());
    }

    #[test]
    fn the_error_message_of_the_server_is_extracted() {
        let body = r#"{"error":{"code":"conflict","message":"stale base_rev"}}"#;
        assert_eq!(error_message(body), Some("stale base_rev".to_string()));
        assert_eq!(error_message("not json"), None);
        assert_eq!(error_message(r#"{"error":{}}"#), None);
    }

    #[test]
    fn the_device_list_of_the_server_is_understood() {
        let body = r#"[
            {"id":"6f1c2e3a-0b7d-4c55-9d0e-0a1b2c3d4e5f","name":"Pixel 9",
             "created_at":"2026-12-01T09:00:00Z","revoked_at":null,
             "last_seen_at":"2026-12-06T09:38:00Z","current":true},
            {"id":"7a1c2e3a-0b7d-4c55-9d0e-0a1b2c3d4e5f","name":"Old laptop",
             "created_at":"2026-11-01T09:00:00Z","revoked_at":"2026-11-20T09:00:00Z",
             "last_seen_at":null,"current":false}
        ]"#;
        let devices: Vec<DeviceView> = serde_json::from_str(body).expect("a device list");
        assert_eq!(devices.len(), 2);
        assert!(devices[0].current);
        assert!(devices[0].last_seen_at.is_some());
        assert!(devices[1].revoked_at.is_some());
        assert!(devices[1].last_seen_at.is_none());
    }

    #[test]
    fn the_account_deletion_body_carries_only_the_password() {
        let body = serde_json::to_value(DeleteAccountBody {
            password: "hunter2",
        })
        .expect("json");
        assert_eq!(body, serde_json::json!({ "password": "hunter2" }));
    }

    #[test]
    fn the_token_debug_output_is_redacted() {
        let response = AuthResponse {
            user_id: Uuid::nil(),
            device_id: Uuid::nil(),
            access_token: "access-secret".to_string(),
            refresh_token: "refresh-secret".to_string(),
            access_expires_at: Utc::now(),
            refresh_expires_at: Utc::now(),
        };
        let debug = format!("{response:?}");
        assert!(!debug.contains("access-secret"));
        assert!(!debug.contains("refresh-secret"));
        assert!(debug.contains("[redacted]"));
    }
}
