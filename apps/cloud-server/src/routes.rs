//! HTTP routes.
//!
//! The API is intentionally small:
//!
//! | Method | Path                  | Purpose                                   |
//! |--------|-----------------------|-------------------------------------------|
//! | GET    | `/healthz`            | liveness                                  |
//! | GET    | `/readyz`             | readiness (checks the database)           |
//! | POST   | `/v1/auth/register`   | create an account and a first device      |
//! | POST   | `/v1/auth/login`      | sign in                                   |
//! | POST   | `/v1/auth/refresh`    | rotate a token pair                       |
//! | POST   | `/v1/auth/logout`     | revoke the session of the caller          |
//! | DELETE | `/v1/account`         | delete the account of the caller          |
//! | GET    | `/v1/devices`         | list the devices of the caller            |
//! | POST   | `/v1/devices`         | enroll an additional device               |
//! | PATCH  | `/v1/devices/{id}`    | rename a device                           |
//! | DELETE | `/v1/devices/{id}`    | revoke a device                           |
//! | GET    | `/v1/sync/changes`    | pull the changed records                  |
//! | POST   | `/v1/sync/changes`    | push a batch of mutations                 |

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_postgres::error::SqlState;
use uuid::Uuid;

use crate::audit::{self, AuditEvent, events};
use crate::auth::{self, AuthContext, IssuedTokens};
use crate::db;
use crate::error::{ApiError, ApiResult};
use crate::extract::{JsonBody, invalid_query};
use crate::security::{self, ClientIp};
use crate::state::AppState;
use crate::sync;

/// Builds the application router.
///
/// Request limiting is layered so that nothing a client merely claims can
/// select a bucket:
///
/// 1. [`limit_by_address`] runs first, on every request including unknown
///    paths, and charges the client address before any other work.
/// 2. [`limit_public_auth`] additionally charges the address on the public
///    authentication routes, which hash passwords and rotate credentials for
///    callers that have not proven who they are. Account deletion draws from
///    the same budget: it checks a password as well, and a stolen access token
///    must not buy more guesses than a login does.
/// 3. The account limiter runs in the [`AuthContext`] extractor, after the
///    access token was verified, and is keyed by the verified user id.
pub fn router(state: AppState) -> Router {
    let public = Router::new()
        .route("/healthz", get(healthz))
        .route("/readyz", get(readyz));

    let public_auth = Router::new()
        .route("/v1/auth/register", post(register))
        .route("/v1/auth/login", post(login))
        .route("/v1/auth/refresh", post(refresh))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            limit_public_auth,
        ));

    // Deleting the account re-checks the password. The caller is signed in,
    // but the check is as expensive as a login and as worth guessing, so it
    // shares the stricter address budget (and the failure lockout) of the
    // public authentication routes.
    let account = Router::new()
        .route("/v1/account", delete(delete_account))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            limit_public_auth,
        ));

    let private = Router::new()
        .route("/v1/auth/logout", post(logout))
        .route("/v1/devices", get(list_devices).post(enroll_device))
        .route(
            "/v1/devices/{id}",
            patch(rename_device).delete(revoke_device),
        )
        .route("/v1/sync/changes", get(pull_changes).post(push_changes));
    let private = private.route("/v1/vault", get(get_vault).put(put_vault));

    Router::new()
        .merge(public)
        .merge(public_auth)
        .merge(account)
        .merge(private)
        .layer(axum::extract::DefaultBodyLimit::max(
            state.config.max_body_bytes,
        ))
        .layer(tower_http::timeout::TimeoutLayer::with_status_code(
            axum::http::StatusCode::GATEWAY_TIMEOUT,
            state.config.request_timeout,
        ))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            limit_by_address,
        ))
        .layer(middleware::from_fn(security_headers))
        .with_state(state)
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

/// Adds the security headers to every response.
async fn security_headers(request: axum::extract::Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    crate::security::apply_security_headers(response.headers_mut());
    response
}

/// The key of the address a request came from, shared by the address limiters.
///
/// The address comes from [`security::client_address`], the same resolution
/// the handlers and the audit log use, so `X-Forwarded-For` is honoured only
/// when the operator enabled `TERMRU_TRUST_FORWARDED_FOR`. Nothing else about
/// the request, in particular no `Authorization` header, takes part.
fn address_key(state: &AppState, request: &axum::extract::Request) -> (String, String) {
    let address = security::client_address(
        request.headers(),
        request.extensions(),
        state.config.trust_forwarded_for,
    );
    let key = security::address_bucket(&address);
    (address, key)
}

/// Charges every request to the budget of its client address, before any
/// authentication, routing or body work is done.
async fn limit_by_address(
    State(state): State<AppState>,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    let (address, key) = address_key(&state, &request);
    let decision = state.limits.ip.check(&key);
    if let Some(rejection) = decision.rejection() {
        tracing::warn!(%address, "request rejected by the address rate limiter");
        return rejection.into_response();
    }

    next.run(request).await
}

/// Charges the public authentication routes to a second, stricter address
/// budget. The address budget of [`limit_by_address`] has been charged
/// already.
async fn limit_public_auth(
    State(state): State<AppState>,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    let (address, key) = address_key(&state, &request);
    let decision = state.limits.auth.check(&key);
    if let Some(rejection) = decision.rejection() {
        tracing::warn!(%address, "request rejected by the authentication rate limiter");
        return rejection.into_response();
    }

    next.run(request).await
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

/// Liveness probe: the process is up.
async fn healthz() -> impl IntoResponse {
    (StatusCode::OK, "ok")
}

/// Readiness probe: the database is reachable.
async fn readyz(State(state): State<AppState>) -> Response {
    match db::check_ready(&state.pool).await {
        Ok(()) => (StatusCode::OK, "ready").into_response(),
        Err(error) => {
            tracing::warn!(%error, "readiness check failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({"error": {"code": "service_unavailable", "message": "the database is not reachable"}})),
            )
                .into_response()
        }
    }
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct Credentials {
    email: String,
    password: String,
    /// Stable, client generated id of the installation.
    device_id: Uuid,
    /// Human readable name of the installation.
    device_name: String,
}

#[derive(Debug, Deserialize)]
struct RegisterRequest {
    email: String,
    password: String,
    device_id: Uuid,
    device_name: String,
}

#[derive(Debug, Deserialize)]
struct RefreshRequest {
    refresh_token: String,
}

#[derive(Debug, Serialize)]
struct AuthResponse {
    user_id: Uuid,
    device_id: Uuid,
    access_token: String,
    refresh_token: String,
    access_expires_at: DateTime<Utc>,
    refresh_expires_at: DateTime<Utc>,
}

impl AuthResponse {
    fn new(user_id: Uuid, device_id: Uuid, tokens: IssuedTokens) -> Self {
        Self {
            user_id,
            device_id,
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            access_expires_at: tokens.access_expires_at,
            refresh_expires_at: tokens.refresh_expires_at,
        }
    }
}

/// Creates an account and signs in the first device.
async fn register(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    JsonBody(request): JsonBody<RegisterRequest>,
) -> ApiResult<Json<AuthResponse>> {
    auth::validate_account_name(&request.email)?;
    auth::password::validate_password(&request.password)?;
    validate_device_name(&request.device_name)?;

    let email = auth::normalize_account_name(&request.email);
    let now = state.clock.now();
    let user_id = Uuid::new_v4();
    let client = state.pool.get().await?;

    let inserted = client
        .execute(
            "INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)",
            &[
                &user_id,
                &email,
                &auth::password::hash_password(&request.password)?,
            ],
        )
        .await;

    if let Err(error) = inserted {
        if error.code() == Some(&SqlState::UNIQUE_VIOLATION) {
            return Err(ApiError::Conflict(
                "an account with this email or username already exists".to_string(),
            ));
        }
        return Err(ApiError::Internal(anyhow::Error::new(error)));
    }

    upsert_device(&client, user_id, request.device_id, &request.device_name).await?;
    let tokens =
        auth::issue_session(&client, user_id, request.device_id, &state.config, now).await?;

    audit::record(
        &client,
        AuditEvent {
            user_id: Some(user_id),
            device_id: Some(request.device_id),
            event: events::REGISTER,
            detail: Some(json!({ "email": email })),
            ip: Some(ip),
        },
    )
    .await;

    Ok(Json(AuthResponse::new(user_id, request.device_id, tokens)))
}

/// Signs in and issues a token pair.
async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    JsonBody(request): JsonBody<Credentials>,
) -> ApiResult<Json<AuthResponse>> {
    auth::validate_account_name(&request.email)?;
    validate_device_name(&request.device_name)?;

    let email = auth::normalize_account_name(&request.email);
    let now = state.clock.now();
    let lock_key = format!("login:{email}");

    let client = state.pool.get().await?;
    auth::check_login_lock(&client, &lock_key, now).await?;

    let stored = auth::find_user_by_email(&client, &email).await?;
    let Some((user_id, password_hash)) = stored else {
        // Unknown account: spend the same work as a real verification so the
        // response time does not reveal whether the account exists.
        auth::password::verify_against_dummy(&request.password);
        auth::record_login_failure(&client, &lock_key, &state.config, now).await?;
        audit::record(
            &client,
            AuditEvent {
                user_id: None,
                device_id: Some(request.device_id),
                event: events::LOGIN_FAILURE,
                detail: Some(json!({ "email": email, "reason": "unknown_account" })),
                ip: Some(ip),
            },
        )
        .await;
        return Err(ApiError::Unauthorized(
            "invalid email or username, or password".to_string(),
        ));
    };

    if !auth::password::verify_password(&request.password, &password_hash) {
        auth::record_login_failure(&client, &lock_key, &state.config, now).await?;
        audit::record(
            &client,
            AuditEvent {
                user_id: Some(user_id),
                device_id: Some(request.device_id),
                event: events::LOGIN_FAILURE,
                detail: Some(json!({ "email": email, "reason": "bad_password" })),
                ip: Some(ip),
            },
        )
        .await;
        return Err(ApiError::Unauthorized(
            "invalid email or username, or password".to_string(),
        ));
    }

    auth::clear_login_failures(&client, &lock_key).await?;
    upsert_device(&client, user_id, request.device_id, &request.device_name).await?;
    let tokens =
        auth::issue_session(&client, user_id, request.device_id, &state.config, now).await?;

    audit::record(
        &client,
        AuditEvent {
            user_id: Some(user_id),
            device_id: Some(request.device_id),
            event: events::LOGIN_SUCCESS,
            detail: Some(json!({ "email": email })),
            ip: Some(ip),
        },
    )
    .await;

    Ok(Json(AuthResponse::new(user_id, request.device_id, tokens)))
}

/// Exchanges a refresh token for a new token pair.
async fn refresh(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    JsonBody(request): JsonBody<RefreshRequest>,
) -> ApiResult<Json<AuthResponse>> {
    let now = state.clock.now();
    let mut client = state.pool.get().await?;

    let auth::Rotation { user_id, tokens } =
        auth::rotate_session(&mut client, &request.refresh_token, &state.config, now).await?;

    audit::record(
        &client,
        AuditEvent {
            user_id: Some(user_id),
            device_id: None,
            event: events::TOKEN_REFRESH,
            detail: None,
            ip: Some(ip),
        },
    )
    .await;

    Ok(Json(AuthResponse {
        user_id,
        device_id: Uuid::nil(),
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        access_expires_at: tokens.access_expires_at,
        refresh_expires_at: tokens.refresh_expires_at,
    }))
}

/// Revokes the session family of the caller.
async fn logout(
    State(state): State<AppState>,
    context: AuthContext,
    ClientIp(ip): ClientIp,
) -> ApiResult<StatusCode> {
    let client = state.pool.get().await?;
    let family_id: Uuid = client
        .query_one(
            "SELECT family_id FROM sessions WHERE id = $1",
            &[&context.session_id],
        )
        .await?
        .get("family_id");

    auth::revoke_family(&client, family_id, "logout").await?;

    audit::record(
        &client,
        AuditEvent {
            user_id: Some(context.user_id),
            device_id: Some(context.device_id),
            event: events::LOGOUT,
            detail: None,
            ip: Some(ip),
        },
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct DeleteAccountRequest {
    /// The password of the account, entered again: a stolen access token alone
    /// can not delete an account.
    password: String,
}

/// Deletes the account of the caller with everything that belongs to it.
///
/// The password is checked first, against the same failure counter and
/// lockout as a login (a wrong password counts as a failed login, so the
/// endpoint can not be used to guess it). The deletion is one transaction: the
/// `users` row goes, and its devices, sessions, refresh tokens, sync records
/// and applied mutations follow through `ON DELETE CASCADE`, so either all of
/// them are gone or none is. The audit rows that hold the account's email
/// address or user id are removed with it; one `account.deleted` row (user id,
/// time, address, no email) is written afterwards.
async fn delete_account(
    State(state): State<AppState>,
    context: AuthContext,
    ClientIp(ip): ClientIp,
    JsonBody(request): JsonBody<DeleteAccountRequest>,
) -> ApiResult<StatusCode> {
    let now = state.clock.now();
    let mut client = state.pool.get().await?;

    let account = client
        .query_opt(
            "SELECT email, password_hash FROM users WHERE id = $1",
            &[&context.user_id],
        )
        .await?;
    let Some(account) = account else {
        // The account went away between the token check and now.
        return Err(ApiError::Unauthorized(
            "invalid or expired access token".to_string(),
        ));
    };
    let email: String = account.get("email");
    let password_hash: String = account.get("password_hash");

    // The same key as the login of this account: a wrong password here and a
    // wrong password there draw from one budget.
    let lock_key = format!("login:{email}");
    auth::check_login_lock(&client, &lock_key, now).await?;

    if !auth::password::verify_password(&request.password, &password_hash) {
        auth::record_login_failure(&client, &lock_key, &state.config, now).await?;
        audit::record(
            &client,
            AuditEvent {
                user_id: Some(context.user_id),
                device_id: Some(context.device_id),
                event: events::ACCOUNT_DELETE_REFUSED,
                detail: None,
                ip: Some(ip),
            },
        )
        .await;
        return Err(ApiError::Forbidden(
            "the password is not correct".to_string(),
        ));
    }

    let tx = client.transaction().await?;
    tx.execute(
        "DELETE FROM audit_log WHERE user_id = $1 OR detail ->> 'email' = $2",
        &[&context.user_id, &email],
    )
    .await?;
    tx.execute("DELETE FROM login_attempts WHERE key = $1", &[&lock_key])
        .await?;
    let removed = tx
        .execute("DELETE FROM users WHERE id = $1", &[&context.user_id])
        .await?;
    if removed == 0 {
        tx.rollback().await?;
        return Err(ApiError::Unauthorized(
            "invalid or expired access token".to_string(),
        ));
    }
    tx.commit().await?;

    audit::record(
        &client,
        AuditEvent {
            user_id: Some(context.user_id),
            device_id: None,
            event: events::ACCOUNT_DELETED,
            detail: None,
            ip: Some(ip),
        },
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
struct DeviceView {
    id: Uuid,
    name: String,
    created_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
    last_seen_at: Option<DateTime<Utc>>,
    /// True for the device the request came from.
    current: bool,
}

#[derive(Debug, Deserialize)]
struct EnrollRequest {
    name: String,
}

#[derive(Debug, Deserialize)]
struct RenameRequest {
    name: String,
}

/// Lists the devices of the caller.
async fn list_devices(
    State(state): State<AppState>,
    context: AuthContext,
) -> ApiResult<Json<Vec<DeviceView>>> {
    let client = state.pool.get().await?;
    let rows = client
        .query(
            "SELECT id, name, created_at, revoked_at, last_seen_at
               FROM devices
              WHERE user_id = $1
              ORDER BY created_at ASC",
            &[&context.user_id],
        )
        .await?;

    let devices = rows
        .iter()
        .map(|row| DeviceView {
            id: row.get("id"),
            name: row.get("name"),
            created_at: row.get("created_at"),
            revoked_at: row.get("revoked_at"),
            last_seen_at: row.get("last_seen_at"),
            current: row.get::<_, Uuid>("id") == context.device_id,
        })
        .collect();

    Ok(Json(devices))
}

/// Enrolls an additional device and returns a token pair for it.
async fn enroll_device(
    State(state): State<AppState>,
    context: AuthContext,
    ClientIp(ip): ClientIp,
    JsonBody(request): JsonBody<EnrollRequest>,
) -> ApiResult<Json<AuthResponse>> {
    validate_device_name(&request.name)?;
    let now = state.clock.now();
    let device_id = Uuid::new_v4();
    let client = state.pool.get().await?;

    client
        .execute(
            "INSERT INTO devices (id, user_id, name) VALUES ($1, $2, $3)",
            &[&device_id, &context.user_id, &request.name],
        )
        .await?;

    let tokens =
        auth::issue_session(&client, context.user_id, device_id, &state.config, now).await?;

    audit::record(
        &client,
        AuditEvent {
            user_id: Some(context.user_id),
            device_id: Some(device_id),
            event: events::DEVICE_ENROLLED,
            detail: Some(json!({ "name": request.name })),
            ip: Some(ip),
        },
    )
    .await;

    Ok(Json(AuthResponse::new(context.user_id, device_id, tokens)))
}

/// Renames a device.
async fn rename_device(
    State(state): State<AppState>,
    context: AuthContext,
    Path(device_id): Path<Uuid>,
    JsonBody(request): JsonBody<RenameRequest>,
) -> ApiResult<StatusCode> {
    validate_device_name(&request.name)?;
    let client = state.pool.get().await?;

    let updated = client
        .execute(
            "UPDATE devices SET name = $3 WHERE id = $1 AND user_id = $2",
            &[&device_id, &context.user_id, &request.name],
        )
        .await?;

    if updated == 0 {
        return Err(ApiError::NotFound("no such device".to_string()));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Revokes a device and every session that belongs to it.
async fn revoke_device(
    State(state): State<AppState>,
    context: AuthContext,
    Path(device_id): Path<Uuid>,
    ClientIp(ip): ClientIp,
) -> ApiResult<StatusCode> {
    let client = state.pool.get().await?;

    let updated = client
        .execute(
            "UPDATE devices SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
            &[&device_id, &context.user_id],
        )
        .await?;

    if updated == 0 {
        return Err(ApiError::NotFound("no such device".to_string()));
    }

    client
        .execute(
            "UPDATE sessions SET revoked_at = now(), revoked_reason = 'device_revoked'
              WHERE device_id = $1 AND revoked_at IS NULL",
            &[&device_id],
        )
        .await?;

    audit::record(
        &client,
        AuditEvent {
            user_id: Some(context.user_id),
            device_id: Some(device_id),
            event: events::DEVICE_REVOKED,
            detail: None,
            ip: Some(ip),
        },
    )
    .await;

    Ok(StatusCode::NO_CONTENT)
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct PullQuery {
    since: Option<i64>,
    limit: Option<i64>,
}

/// Returns the records that changed since the given revision.
async fn pull_changes(
    State(state): State<AppState>,
    context: AuthContext,
    Query(query): Query<PullQuery>,
) -> ApiResult<Json<termru_core::sync::PullResponse>> {
    let since = query.since.unwrap_or(0);
    if since < 0 {
        return Err(invalid_query("since"));
    }
    let limit = query.limit.unwrap_or(sync::DEFAULT_PULL_LIMIT);
    if !(1..=sync::MAX_PULL_LIMIT).contains(&limit) {
        return Err(invalid_query("limit"));
    }

    let client = state.pool.get().await?;
    let response = sync::pull(&client, context.user_id, since, limit).await?;
    Ok(Json(response))
}

/// Applies a batch of mutations.
async fn push_changes(
    State(state): State<AppState>,
    context: AuthContext,
    ClientIp(ip): ClientIp,
    JsonBody(request): JsonBody<termru_core::sync::PushRequest>,
) -> ApiResult<Json<termru_core::sync::PushResponse>> {
    let mut client = state.pool.get().await?;
    let response = sync::push(&mut client, context.user_id, request).await?;

    if !response.conflicts.is_empty() {
        audit::record(
            &client,
            AuditEvent {
                user_id: Some(context.user_id),
                device_id: Some(context.device_id),
                event: events::SYNC_CONFLICT,
                detail: Some(json!({
                    "conflicts": response
                        .conflicts
                        .iter()
                        .map(|c| json!({ "id": c.id, "kind": c.kind.as_str() }))
                        .collect::<Vec<_>>(),
                })),
                ip: Some(ip),
            },
        )
        .await;
    }

    Ok(Json(response))
}

#[derive(Debug, Deserialize)]
struct VaultPutBody {
    base_revision: Option<i64>,
    payload: serde_json::Value,
}

/// Returns the calling account's encrypted password vault, when enabled.
async fn get_vault(
    State(state): State<AppState>,
    context: AuthContext,
) -> ApiResult<Json<crate::vault::VaultResponse>> {
    if !state.config.password_backup_enabled {
        return Ok(Json(crate::vault::VaultResponse {
            enabled: false,
            revision: None,
            payload: None,
        }));
    }
    let client = state.pool.get().await?;
    let row = client
        .query_opt(
            "SELECT revision, payload FROM password_vaults WHERE user_id = $1",
            &[&context.user_id],
        )
        .await?;
    Ok(Json(match row {
        Some(row) => crate::vault::VaultResponse {
            enabled: true,
            revision: Some(row.get("revision")),
            payload: Some(row.get("payload")),
        },
        None => crate::vault::VaultResponse {
            enabled: true,
            revision: None,
            payload: None,
        },
    }))
}

/// Replaces the calling account's encrypted vault using optimistic revision control.
async fn put_vault(
    State(state): State<AppState>,
    context: AuthContext,
    JsonBody(request): JsonBody<VaultPutBody>,
) -> ApiResult<Json<crate::vault::PutVaultResponse>> {
    if !state.config.password_backup_enabled {
        return Err(ApiError::Forbidden(
            "encrypted password backup is disabled by this server operator".into(),
        ));
    }
    if request.base_revision.is_some_and(|revision| revision < 0) {
        return Err(ApiError::BadRequest(
            "base_revision must not be negative".into(),
        ));
    }
    crate::vault::validate_payload(&request.payload)?;
    let mut client = state.pool.get().await?;
    let tx = client.transaction().await?;
    // Serialise all first-write and update races for this account.
    tx.query_one(
        "SELECT id FROM users WHERE id = $1 FOR UPDATE",
        &[&context.user_id],
    )
    .await?;
    let current = tx
        .query_opt(
            "SELECT revision FROM password_vaults WHERE user_id = $1",
            &[&context.user_id],
        )
        .await?
        .map(|row| row.get::<_, i64>("revision"));
    if current != request.base_revision {
        return Err(ApiError::Conflict(
            "the encrypted password backup changed on another device".into(),
        ));
    }
    let revision = current.unwrap_or(0) + 1;
    tx.execute(
        "INSERT INTO password_vaults (user_id, revision, payload, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (user_id) DO UPDATE
           SET revision = EXCLUDED.revision, payload = EXCLUDED.payload, updated_at = now()",
        &[&context.user_id, &revision, &request.payload],
    )
    .await?;
    tx.commit().await?;
    Ok(Json(crate::vault::PutVaultResponse { revision }))
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Creates or updates the device of a login.
///
/// A device id that belongs to another account is rejected; a revoked device
/// stays revoked, so a stolen device id can not be used to regain access.
async fn upsert_device(
    client: &deadpool_postgres::Client,
    user_id: Uuid,
    device_id: Uuid,
    name: &str,
) -> ApiResult<()> {
    let existing = client
        .query_opt(
            "SELECT user_id, revoked_at FROM devices WHERE id = $1",
            &[&device_id],
        )
        .await?;

    match existing {
        Some(row) => {
            let owner: Uuid = row.get("user_id");
            if owner != user_id {
                return Err(ApiError::Forbidden(
                    "this device id is already in use".to_string(),
                ));
            }
            if row.get::<_, Option<DateTime<Utc>>>("revoked_at").is_some() {
                return Err(ApiError::Forbidden(
                    "this device was revoked; enroll a new device to continue".to_string(),
                ));
            }
            client
                .execute(
                    "UPDATE devices SET name = $2 WHERE id = $1",
                    &[&device_id, &name],
                )
                .await?;
        }
        None => {
            client
                .execute(
                    "INSERT INTO devices (id, user_id, name) VALUES ($1, $2, $3)",
                    &[&device_id, &user_id, &name],
                )
                .await?;
        }
    }
    Ok(())
}

/// Checks the device name.
fn validate_device_name(name: &str) -> ApiResult<()> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 128 {
        return Err(ApiError::BadRequest(
            "the device name must have between 1 and 128 characters".to_string(),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(ApiError::BadRequest(
            "the device name must not contain control characters".to_string(),
        ));
    }
    Ok(())
}

/// Reads a header for tests.
#[allow(dead_code)]
fn header_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get(name)?.to_str().ok().map(str::to_string)
}

#[cfg(test)]
mod tests {
    //! Request limiting through the real router. The pool is lazy and these
    //! tests only use routes that answer before they reach the database.

    use std::net::SocketAddr;

    use axum::body::Body;
    use axum::extract::ConnectInfo;
    use axum::http::Request;
    use tower::ServiceExt;

    use super::*;
    use crate::config::Config;

    fn app(mutate: impl FnOnce(&mut Config)) -> (Router, AppState) {
        let mut config = Config::for_tests();
        mutate(&mut config);
        let pool = db::create_pool(&config).expect("a lazy pool");
        let state = crate::build_state(config, pool);
        (router(state.clone()), state)
    }

    /// Sends one request. An empty `peer` sends no connection information.
    async fn call(
        router: &Router,
        method: &str,
        path: &str,
        peer: &str,
        headers: &[(&str, &str)],
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(path);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let mut request = builder
            .body(Body::from("{}"))
            .expect("a well-formed request");
        if !peer.is_empty() {
            let address: SocketAddr = peer.parse().expect("a socket address");
            request.extensions_mut().insert(ConnectInfo(address));
        }
        router
            .clone()
            .oneshot(request)
            .await
            .expect("the router answers")
    }

    fn retry_after(response: &Response) -> Option<u64> {
        response
            .headers()
            .get(axum::http::header::RETRY_AFTER)?
            .to_str()
            .ok()?
            .parse()
            .ok()
    }

    #[tokio::test]
    async fn garbage_authorization_headers_never_select_or_create_a_bucket() {
        let (router, state) = app(|c| c.rate_limit_per_minute = 5);
        let peer = "198.51.100.7:4000";

        for i in 0..5 {
            let value = format!("Bearer garbage-{i}");
            let response = call(
                &router,
                "GET",
                "/healthz",
                peer,
                &[("authorization", &value)],
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK);
        }

        // Every further header is different, and none of them buys a new
        // bucket: the address budget is spent.
        let oversized = "x".repeat(400);
        for value in [
            "Bearer garbage-5",
            "Basic Zm9vOmJhcg==",
            "",
            oversized.as_str(),
        ] {
            let response = call(
                &router,
                "GET",
                "/healthz",
                peer,
                &[("authorization", value)],
            )
            .await;
            assert_eq!(
                response.status(),
                StatusCode::TOO_MANY_REQUESTS,
                "{value:?}"
            );
            assert!(retry_after(&response).is_some_and(|secs| secs >= 1));
        }

        assert_eq!(state.limits.ip.tracked_keys(), 1);
        assert_eq!(state.limits.auth.tracked_keys(), 0);
        assert_eq!(state.limits.account.tracked_keys(), 0);
    }

    #[tokio::test]
    async fn a_private_route_with_an_invalid_token_is_unauthorized_then_address_limited() {
        let (router, state) = app(|c| c.rate_limit_per_minute = 4);
        let peer = "198.51.100.7:4000";

        for i in 0..4 {
            let value = format!("Bearer bad-{i}");
            let response = call(
                &router,
                "GET",
                "/v1/devices",
                peer,
                &[("authorization", &value)],
            )
            .await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        let response = call(
            &router,
            "GET",
            "/v1/devices",
            peer,
            &[("authorization", "Bearer bad-4")],
        )
        .await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);

        // The invalid tokens were never verified, so they cost no identity.
        assert_eq!(state.limits.account.tracked_keys(), 0);
        assert_eq!(state.limits.ip.tracked_keys(), 1);
    }

    #[tokio::test]
    async fn unknown_paths_are_charged_to_the_address_budget() {
        let (router, state) = app(|c| c.rate_limit_per_minute = 2);
        let peer = "198.51.100.7:4000";
        for _ in 0..2 {
            let response = call(&router, "GET", "/nope", peer, &[]).await;
            assert_eq!(response.status(), StatusCode::NOT_FOUND);
        }
        let response = call(&router, "GET", "/nope", peer, &[]).await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(state.limits.ip.tracked_keys(), 1);
    }

    #[tokio::test]
    async fn the_public_auth_routes_have_a_stricter_address_budget() {
        let (router, state) = app(|c| {
            c.rate_limit_per_minute = 100;
            c.auth_rate_limit_per_minute = 2;
        });
        let peer = "198.51.100.7:4000";

        // An empty JSON object is refused with 400 before any database work.
        for _ in 0..2 {
            let response = call(&router, "POST", "/v1/auth/login", peer, &[]).await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        }
        // Register, login and refresh draw from the same stricter budget.
        for path in ["/v1/auth/login", "/v1/auth/register", "/v1/auth/refresh"] {
            let response = call(&router, "POST", path, peer, &[]).await;
            assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS, "{path}");
        }

        // The other routes only see the general budget.
        let response = call(&router, "GET", "/healthz", peer, &[]).await;
        assert_eq!(response.status(), StatusCode::OK);

        // Another address has its own budget.
        let response = call(&router, "POST", "/v1/auth/login", "198.51.100.8:4000", &[]).await;
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);

        assert_eq!(state.limits.auth.tracked_keys(), 2);
        assert_eq!(state.limits.account.tracked_keys(), 0);
    }

    #[tokio::test]
    async fn account_deletion_draws_from_the_stricter_auth_budget() {
        let (router, state) = app(|c| {
            c.rate_limit_per_minute = 100;
            c.auth_rate_limit_per_minute = 2;
        });
        let peer = "198.51.100.7:4000";

        // Without a bearer token the request is refused before any database
        // work, but it has been charged to the authentication budget.
        for _ in 0..2 {
            let response = call(&router, "DELETE", "/v1/account", peer, &[]).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        let response = call(&router, "DELETE", "/v1/account", peer, &[]).await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(retry_after(&response).is_some_and(|secs| secs >= 1));

        // The budget is the one of login, register and refresh.
        let response = call(&router, "POST", "/v1/auth/login", peer, &[]).await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);

        // Nothing unverified opened an account bucket.
        assert_eq!(state.limits.auth.tracked_keys(), 1);
        assert_eq!(state.limits.account.tracked_keys(), 0);
    }

    #[tokio::test]
    async fn x_forwarded_for_is_ignored_unless_it_is_trusted() {
        // Not trusted: a spoofed header does not buy a new bucket.
        let (router, state) = app(|c| c.rate_limit_per_minute = 3);
        for i in 0..3 {
            let forged = format!("203.0.113.{i}");
            let response = call(
                &router,
                "GET",
                "/healthz",
                "10.0.0.1:1",
                &[("x-forwarded-for", &forged)],
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK);
        }
        let response = call(
            &router,
            "GET",
            "/healthz",
            "10.0.0.1:1",
            &[("x-forwarded-for", "203.0.113.99")],
        )
        .await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(state.limits.ip.tracked_keys(), 1);
    }

    #[tokio::test]
    async fn a_trusted_proxy_gives_every_forwarded_client_its_own_bucket() {
        let (router, state) = app(|c| {
            c.rate_limit_per_minute = 1;
            c.trust_forwarded_for = true;
        });
        let proxy = "10.0.0.1:1";
        for client in ["203.0.113.1", "203.0.113.2", "2001:db8:1:2::9"] {
            let response = call(
                &router,
                "GET",
                "/healthz",
                proxy,
                &[("x-forwarded-for", client)],
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK, "{client}");
        }
        let response = call(
            &router,
            "GET",
            "/healthz",
            proxy,
            &[("x-forwarded-for", "203.0.113.1, 10.0.0.1")],
        )
        .await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(state.limits.ip.tracked_keys(), 3);

        // A value that is not an address falls back to the proxy itself.
        let response = call(
            &router,
            "GET",
            "/healthz",
            proxy,
            &[("x-forwarded-for", "not-an-address")],
        )
        .await;
        assert_eq!(response.status(), StatusCode::OK);
        let response = call(
            &router,
            "GET",
            "/healthz",
            proxy,
            &[("x-forwarded-for", "another-one")],
        )
        .await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(state.limits.ip.tracked_keys(), 4);
    }

    #[tokio::test]
    async fn ipv6_clients_of_one_64_share_a_bucket() {
        let (router, state) = app(|c| c.rate_limit_per_minute = 2);
        for peer in ["[2001:db8:1:2::1]:1", "[2001:db8:1:2:ffff::7]:1"] {
            let response = call(&router, "GET", "/healthz", peer, &[]).await;
            assert_eq!(response.status(), StatusCode::OK);
        }
        let response = call(&router, "GET", "/healthz", "[2001:db8:1:2:1:2:3:4]:1", &[]).await;
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);

        let response = call(&router, "GET", "/healthz", "[2001:db8:1:3::1]:1", &[]).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(state.limits.ip.tracked_keys(), 2);
    }

    #[tokio::test]
    async fn a_flood_of_new_addresses_cannot_grow_the_state_and_new_clients_are_served() {
        let (router, state) = app(|c| {
            c.rate_limit_per_minute = 2;
            c.rate_limit_max_keys = 10;
        });

        // A client that keeps sending uses up its budget and stays limited
        // while the flood goes on: it is always the most recently used key
        // when the next new address arrives, so the flood never evicts it.
        let busy = "198.51.100.200:1";
        for _ in 0..2 {
            let response = call(&router, "GET", "/healthz", busy, &[]).await;
            assert_eq!(response.status(), StatusCode::OK);
        }
        for i in 0..100 {
            // Every flood address is new and is served: the limiter evicts
            // its least recently used key instead of refusing the request.
            let peer = format!("203.0.113.{i}:1");
            let response = call(&router, "GET", "/healthz", &peer, &[]).await;
            assert_eq!(response.status(), StatusCode::OK, "flood address {i}");

            let response = call(&router, "GET", "/healthz", busy, &[]).await;
            assert_eq!(
                response.status(),
                StatusCode::TOO_MANY_REQUESTS,
                "round {i}"
            );
            assert!(retry_after(&response).is_some());
        }
        assert_eq!(state.limits.ip.tracked_keys(), 10, "the cap holds");

        // A genuinely new client is served in the middle of the flood too.
        let response = call(&router, "GET", "/healthz", "198.51.100.201:1", &[]).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(state.limits.ip.tracked_keys(), 10);
    }
}
