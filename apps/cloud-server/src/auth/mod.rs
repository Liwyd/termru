//! Authentication: sessions, tokens and the bearer-token extractor.

pub mod password;
pub mod tokens;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;
use chrono::{DateTime, Utc};
use deadpool_postgres::Client;
use uuid::Uuid;

use crate::config::Config;
use crate::error::{ApiError, ApiResult};
use crate::state::AppState;

/// The tokens handed to a client after a successful authentication.
#[derive(Debug, Clone)]
pub struct IssuedTokens {
    /// The bearer token for API calls.
    pub access_token: String,
    /// The token used to obtain a new pair.
    pub refresh_token: String,
    /// When the access token stops working.
    pub access_expires_at: DateTime<Utc>,
    /// When the refresh token stops working.
    pub refresh_expires_at: DateTime<Utc>,
}

/// The identity behind an authenticated request.
#[derive(Debug, Clone, Copy)]
pub struct AuthContext {
    /// The authenticated user.
    pub user_id: Uuid,
    /// The device the request came from.
    pub device_id: Uuid,
    /// The session the request came from.
    pub session_id: Uuid,
}

impl FromRequestParts<AppState> for AuthContext {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = crate::security::bearer_token(&parts.headers)
            .ok_or_else(|| ApiError::Unauthorized("missing bearer token".to_string()))?;
        tokens::validate_token_shape(token)?;

        let hash = tokens::hash_token(token);
        let now = state.clock.now();
        let client = state.pool.get().await?;

        let row = client
            .query_opt(
                "SELECT s.id, s.user_id, s.device_id
                   FROM sessions s
                   JOIN devices d ON d.id = s.device_id
                  WHERE s.access_hash = $1
                    AND s.revoked_at IS NULL
                    AND s.access_expires_at > $2
                    AND d.revoked_at IS NULL",
                &[&hash, &now],
            )
            .await?;

        let Some(row) = row else {
            return Err(ApiError::Unauthorized(
                "invalid or expired access token".to_string(),
            ));
        };

        let context = AuthContext {
            session_id: row.get("id"),
            user_id: row.get("user_id"),
            device_id: row.get("device_id"),
        };

        // The token is verified: from here on the caller is a known account
        // and is limited as such. The bucket is keyed by the verified user id
        // and never by anything the client sent, so unverified credentials
        // can neither pick nor create one.
        let decision = state.limits.account.check(&context.user_id.to_string());
        if let Some(rejection) = decision.rejection() {
            tracing::warn!(
                user_id = %context.user_id,
                "request rejected by the account rate limiter"
            );
            return Err(rejection);
        }

        // Keep the device's "last seen" marker fresh without writing on
        // every single request.
        let _ = client
            .execute(
                "UPDATE devices
                    SET last_seen_at = $2
                  WHERE id = $1
                    AND (last_seen_at IS NULL OR last_seen_at < $2 - INTERVAL '60 seconds')",
                &[&context.device_id, &now],
            )
            .await;

        Ok(context)
    }
}

/// Creates a session and issues the first token pair.
pub async fn issue_session(
    client: &Client,
    user_id: Uuid,
    device_id: Uuid,
    config: &Config,
    now: DateTime<Utc>,
) -> ApiResult<IssuedTokens> {
    let session_id = Uuid::new_v4();
    let family_id = Uuid::new_v4();
    let access_token = tokens::generate_token();
    let refresh_token = tokens::generate_token();
    let access_expires_at =
        now + chrono::Duration::from_std(config.access_token_ttl).unwrap_or_default();
    let refresh_expires_at =
        now + chrono::Duration::from_std(config.refresh_token_ttl).unwrap_or_default();

    client
        .execute(
            "INSERT INTO sessions (id, user_id, device_id, family_id, access_hash, access_expires_at)
             VALUES ($1, $2, $3, $4, $5, $6)",
            &[
                &session_id,
                &user_id,
                &device_id,
                &family_id,
                &tokens::hash_token(&access_token),
                &access_expires_at,
            ],
        )
        .await?;

    client
        .execute(
            "INSERT INTO refresh_tokens (hash, session_id, family_id, user_id, expires_at)
             VALUES ($1, $2, $3, $4, $5)",
            &[
                &tokens::hash_token(&refresh_token),
                &session_id,
                &family_id,
                &user_id,
                &refresh_expires_at,
            ],
        )
        .await?;

    Ok(IssuedTokens {
        access_token,
        refresh_token,
        access_expires_at,
        refresh_expires_at,
    })
}

/// The result of a successful rotation.
#[derive(Debug, Clone)]
pub struct Rotation {
    /// The owner of the session.
    pub user_id: Uuid,
    /// The new token pair.
    pub tokens: IssuedTokens,
}

/// Exchanges a refresh token for a new token pair.
///
/// The rotation is one database transaction: the old token is consumed, the
/// access hash of the session is replaced and the new refresh token is stored
/// together or not at all. A failure at any step leaves the old token usable
/// and the old access token valid.
///
/// The old token is consumed with a single conditional `UPDATE`, so when
/// several requests present the same token at the same moment exactly one of
/// them wins; the others wait for the row lock, find the token used and are
/// refused. A token is only consumed while its session is active: not
/// revoked, not expired and on a device that was not revoked.
///
/// A refused request is classified afterwards:
///
/// * an unknown, expired or inactive-session token is an invalid token;
/// * a token that was used moments ago (within the reuse grace window) lost a
///   benign race, for example two tabs refreshing together. It is refused but
///   the session stays valid, so the winner keeps working credentials;
/// * a token that is replayed later is treated as a theft: the whole token
///   family is revoked.
pub async fn rotate_session(
    client: &mut Client,
    presented_refresh: &str,
    config: &Config,
    now: DateTime<Utc>,
) -> ApiResult<Rotation> {
    tokens::validate_token_shape(presented_refresh)?;
    let hash = tokens::hash_token(presented_refresh);

    if let Some(rotation) = rotate_in_transaction(client, &hash, config, now).await? {
        return Ok(rotation);
    }
    Err(explain_refusal(client, &hash, config, now).await)
}

/// Rotates the token pair of a session inside one transaction.
///
/// Returns `None` when the presented token can not be rotated (unknown, used,
/// expired or its session is no longer active). In that case nothing was
/// written: the transaction is rolled back.
async fn rotate_in_transaction(
    client: &mut Client,
    hash: &[u8],
    config: &Config,
    now: DateTime<Utc>,
) -> ApiResult<Option<Rotation>> {
    let access_token = tokens::generate_token();
    let refresh_token = tokens::generate_token();
    let access_expires_at =
        now + chrono::Duration::from_std(config.access_token_ttl).unwrap_or_default();
    let refresh_expires_at =
        now + chrono::Duration::from_std(config.refresh_token_ttl).unwrap_or_default();

    // Dropping the transaction without a commit rolls it back.
    let tx = client.transaction().await?;

    // Claim the old token. The conditions are part of the statement, so the
    // check and the claim can not be separated by another request: a
    // concurrent claim of the same row blocks here until the other
    // transaction ends and then no longer matches `used_at IS NULL`.
    let claimed = tx
        .query_opt(
            "UPDATE refresh_tokens rt
                SET used_at = $2
               FROM sessions s, devices d
              WHERE rt.hash = $1
                AND rt.used_at IS NULL
                AND rt.expires_at > $2
                AND s.id = rt.session_id
                AND s.revoked_at IS NULL
                AND d.id = s.device_id
                AND d.revoked_at IS NULL
          RETURNING rt.session_id, rt.user_id",
            &[&hash, &now],
        )
        .await?;
    let Some(claimed) = claimed else {
        tx.rollback().await?;
        return Ok(None);
    };
    let session_id: Uuid = claimed.get("session_id");
    let user_id: Uuid = claimed.get("user_id");

    // Replace the access token. A session that was revoked after the claim
    // matches no row, and the rotation is abandoned with the claim.
    let session = tx
        .query_opt(
            "UPDATE sessions
                SET access_hash = $2, access_expires_at = $3
              WHERE id = $1 AND revoked_at IS NULL
          RETURNING family_id",
            &[
                &session_id,
                &tokens::hash_token(&access_token),
                &access_expires_at,
            ],
        )
        .await?;
    let Some(session) = session else {
        tx.rollback().await?;
        return Ok(None);
    };
    let family_id: Uuid = session.get("family_id");

    tx.execute(
        "INSERT INTO refresh_tokens (hash, session_id, family_id, user_id, expires_at)
         VALUES ($1, $2, $3, $4, $5)",
        &[
            &tokens::hash_token(&refresh_token),
            &session_id,
            &family_id,
            &user_id,
            &refresh_expires_at,
        ],
    )
    .await?;

    tx.commit().await?;

    Ok(Some(Rotation {
        user_id,
        tokens: IssuedTokens {
            access_token,
            refresh_token,
            access_expires_at,
            refresh_expires_at,
        },
    }))
}

/// Decides how to answer a refresh token that could not be rotated, and
/// revokes the family when the refusal is a detected replay.
async fn explain_refusal(
    client: &Client,
    hash: &[u8],
    config: &Config,
    now: DateTime<Utc>,
) -> ApiError {
    match classify_refusal(client, hash, config, now).await {
        Ok(error) | Err(error) => error,
    }
}

async fn classify_refusal(
    client: &Client,
    hash: &[u8],
    config: &Config,
    now: DateTime<Utc>,
) -> ApiResult<ApiError> {
    let invalid = || ApiError::Unauthorized("invalid refresh token".to_string());

    let Some(row) = client
        .query_opt(
            "SELECT family_id, expires_at, used_at
               FROM refresh_tokens
              WHERE hash = $1",
            &[&hash],
        )
        .await?
    else {
        return Ok(invalid());
    };

    let family_id: Uuid = row.get("family_id");
    let expires_at: DateTime<Utc> = row.get("expires_at");
    let used_at: Option<DateTime<Utc>> = row.get("used_at");

    if expires_at <= now {
        return Ok(ApiError::Unauthorized("refresh token expired".to_string()));
    }

    let Some(used_at) = used_at else {
        // Never used, so the session behind it is no longer active.
        return Ok(invalid());
    };

    let age = now.signed_duration_since(used_at);
    let grace = chrono::Duration::from_std(config.refresh_reuse_grace).unwrap_or_default();
    if age <= grace {
        // Benign race: another request rotated this token a moment ago and
        // holds the live credentials. Refuse without revoking anything.
        return Ok(invalid());
    }

    // Replay of an already used token: assume the token was stolen and
    // revoke every session of the family.
    revoke_family(client, family_id, "token_reuse_detected").await?;
    Ok(ApiError::Unauthorized(
        "refresh token reuse detected; the session family was revoked".to_string(),
    ))
}

/// Revokes every session of a token family.
pub async fn revoke_family(client: &Client, family_id: Uuid, reason: &str) -> ApiResult<()> {
    client
        .execute(
            "UPDATE sessions
                SET revoked_at = now(), revoked_reason = $2
              WHERE family_id = $1 AND revoked_at IS NULL",
            &[&family_id, &reason],
        )
        .await?;
    Ok(())
}

/// Revokes the session behind a refresh token (logout).
pub async fn revoke_session_by_refresh(
    client: &Client,
    presented_refresh: &str,
) -> ApiResult<Uuid> {
    tokens::validate_token_shape(presented_refresh)?;
    let hash = tokens::hash_token(presented_refresh);

    let row = client
        .query_opt(
            "SELECT session_id, family_id FROM refresh_tokens WHERE hash = $1",
            &[&hash],
        )
        .await?
        .ok_or_else(|| ApiError::Unauthorized("invalid refresh token".to_string()))?;

    let session_id: Uuid = row.get("session_id");
    let family_id: Uuid = row.get("family_id");
    revoke_family(client, family_id, "logout").await?;
    Ok(session_id)
}

/// Looks up the user id for an email address.
pub async fn find_user_by_email(client: &Client, email: &str) -> ApiResult<Option<(Uuid, String)>> {
    let row = client
        .query_opt(
            "SELECT id, password_hash FROM users WHERE email = $1",
            &[&email],
        )
        .await?;
    Ok(row.map(|row| (row.get("id"), row.get("password_hash"))))
}

/// Rejects a login while the identifier is locked out.
pub async fn check_login_lock(client: &Client, key: &str, now: DateTime<Utc>) -> ApiResult<()> {
    let row = client
        .query_opt(
            "SELECT locked_until FROM login_attempts WHERE key = $1",
            &[&key],
        )
        .await?;
    if let Some(row) = row
        && let Some(locked_until) = row.get::<_, Option<DateTime<Utc>>>("locked_until")
        && locked_until > now
    {
        return Err(ApiError::TooManyRequests(
            "too many failed attempts; try again later".to_string(),
        ));
    }
    Ok(())
}

/// Counts a failed login and locks the identifier when the budget is spent.
pub async fn record_login_failure(
    client: &Client,
    key: &str,
    config: &Config,
    now: DateTime<Utc>,
) -> ApiResult<()> {
    let lockout = chrono::Duration::from_std(config.login_lockout).unwrap_or_default();
    let locked_until = now + lockout;
    client
        .execute(
            "INSERT INTO login_attempts (key, failures, window_start, locked_until)
             VALUES ($1, 1, $2, NULL)
             ON CONFLICT (key) DO UPDATE
                SET failures = CASE
                      WHEN login_attempts.window_start < $2::timestamptz - INTERVAL '15 minutes' THEN 1
                      ELSE login_attempts.failures + 1
                    END,
                    window_start = CASE
                      WHEN login_attempts.window_start < $2::timestamptz - INTERVAL '15 minutes' THEN $2
                      ELSE login_attempts.window_start
                    END,
                    locked_until = CASE
                      WHEN (CASE
                              WHEN login_attempts.window_start < $2::timestamptz - INTERVAL '15 minutes' THEN 1
                              ELSE login_attempts.failures + 1
                            END) >= $3
                      THEN $4
                      ELSE login_attempts.locked_until
                    END",
            &[
                &key,
                &now,
                &(config.login_max_failures as i32),
                &locked_until,
            ],
        )
        .await?;
    Ok(())
}

/// Clears the failure counter of an identifier after a successful login.
pub async fn clear_login_failures(client: &Client, key: &str) -> ApiResult<()> {
    client
        .execute("DELETE FROM login_attempts WHERE key = $1", &[&key])
        .await?;
    Ok(())
}

/// Normalises an account identifier (an email address or a username) for
/// storage and lookup.
pub fn normalize_account_name(name: &str) -> String {
    name.trim().to_lowercase()
}

/// Rejects an account identifier that cannot be stored or looked up.
///
/// Any non-empty string of at most 254 characters is accepted, except
/// whitespace and control characters: accounts may use an email address or a
/// username, and usernames need not contain `@`.
pub fn validate_account_name(name: &str) -> ApiResult<()> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(ApiError::BadRequest(
            "the email or username is required".to_string(),
        ));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(ApiError::BadRequest(
            "the email or username must not contain whitespace or control characters".to_string(),
        ));
    }
    if normalize_account_name(trimmed).chars().count() > 254 {
        return Err(ApiError::BadRequest(
            "the email or username must have at most 254 characters".to_string(),
        ));
    }
    Ok(())
}
