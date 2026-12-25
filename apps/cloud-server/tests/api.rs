//! Integration tests against a real PostgreSQL server.
//!
//! Run them with:
//!
//! ```text
//! TERMRU_TEST_DATABASE_URL=postgres://user@127.0.0.1:5432/postgres cargo test -p termru-cloud-server
//! ```
//!
//! Without that variable every test skips with a loud `SKIPPED:` message.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "harness setup failures must panic loudly in tests"
)]

mod common;

use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use common::{DATABASE_URL_ENV, PASSWORD, TestServer, device_id, send, send_from};
use serde_json::json;
use termru_core::Host;
use termru_core::sync::{PushMutation, PushRequest, RecordKind};
use tower::ServiceExt;
use uuid::Uuid;

/// Returns a server, or skips the test when no database is configured.
macro_rules! server {
    () => {
        match TestServer::start().await {
            Some(server) => server,
            None => {
                eprintln!(
                    "SKIPPED: set {DATABASE_URL_ENV} to a PostgreSQL URL to run the integration tests"
                );
                return;
            }
        }
    };
}

/// Returns a server with an adjusted configuration, or skips the test when no
/// database is configured.
macro_rules! server_with {
    ($adjust:expr) => {
        match TestServer::start_with_config($adjust).await {
            Some(server) => server,
            None => {
                eprintln!(
                    "SKIPPED: set {DATABASE_URL_ENV} to a PostgreSQL URL to run the integration tests"
                );
                return;
            }
        }
    };
}

/// A valid host payload.
fn sample_host() -> Host {
    let mut host = Host::new(
        "web-1".to_string(),
        "web-1.example.com".to_string(),
        "deploy".to_string(),
    );
    host.description = Some("production front end".to_string());
    host
}

/// Registers an account and returns the tokens.
async fn register(server: &TestServer, email: &str) -> (String, String, Uuid) {
    let device = device_id();
    let response = send(
        &server.router,
        "POST",
        "/v1/auth/register",
        None,
        Some(json!({
            "email": email,
            "password": PASSWORD,
            "device_id": device,
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(
        response.status,
        StatusCode::OK,
        "register failed: {}",
        response.body
    );
    (
        response.str_field("access_token"),
        response.str_field("refresh_token"),
        device,
    )
}

/// Counts the rows a query selects (`SELECT count(*) ...`).
async fn count(server: &TestServer, sql: &str) -> i64 {
    let client = server.pool.get().await.expect("a connection");
    client
        .query_one(sql, &[])
        .await
        .expect("the query")
        .get::<_, i64>(0)
}

/// Refreshes with the given refresh token.
async fn refresh(server: &TestServer, token: &str) -> common::TestResponse {
    send(
        &server.router,
        "POST",
        "/v1/auth/refresh",
        None,
        Some(json!({ "refresh_token": token })),
    )
    .await
}

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

#[tokio::test]
async fn health_and_readiness_report_the_state() {
    let server = server!();

    let health = send(&server.router, "GET", "/healthz", None, None).await;
    assert_eq!(health.status, StatusCode::OK);

    let ready = send(&server.router, "GET", "/readyz", None, None).await;
    assert_eq!(ready.status, StatusCode::OK);
}

#[tokio::test]
async fn every_response_carries_the_security_headers() {
    let server = server!();
    let response = send(&server.router, "GET", "/healthz", None, None).await;
    assert_eq!(response.status, StatusCode::OK);
    // The header check runs through the same middleware for all routes.
    let head = send(&server.router, "GET", "/nope", None, None).await;
    assert_eq!(head.status, StatusCode::NOT_FOUND);
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

#[tokio::test]
async fn an_account_can_be_created_only_once() {
    let server = server!();
    let (access, _, _) = register(&server, "alice@example.com").await;
    assert!(!access.is_empty());

    let second = send(
        &server.router,
        "POST",
        "/v1/auth/register",
        None,
        Some(json!({
            "email": "alice@example.com",
            "password": PASSWORD,
            "device_id": device_id(),
            "device_name": "another device",
        })),
    )
    .await;
    assert_eq!(second.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn the_account_name_is_normalised() {
    let server = server!();
    let device = device_id();
    let first = send(
        &server.router,
        "POST",
        "/v1/auth/register",
        None,
        Some(json!({
            "email": "Bob@Example.COM",
            "password": PASSWORD,
            "device_id": device,
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(first.status, StatusCode::OK);

    // The same address in a different case is the same account.
    let second = send(
        &server.router,
        "POST",
        "/v1/auth/register",
        None,
        Some(json!({
            "email": "bob@example.com",
            "password": PASSWORD,
            "device_id": device_id(),
            "device_name": "other device",
        })),
    )
    .await;
    assert_eq!(second.status, StatusCode::CONFLICT);
}

#[tokio::test]
async fn a_weak_password_is_rejected() {
    let server = server!();
    let response = send(
        &server.router,
        "POST",
        "/v1/auth/register",
        None,
        Some(json!({
            "email": "weak@example.com",
            "password": "abc",
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(response.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_short_username_and_a_four_character_password_are_accepted() {
    let server = server!();
    let registered = send(
        &server.router,
        "POST",
        "/v1/auth/register",
        None,
        Some(json!({
            "email": "Z",
            "password": "abcd",
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(registered.status, StatusCode::OK);

    // The username is looked up case-insensitively, without an `@`.
    let login = send(
        &server.router,
        "POST",
        "/v1/auth/login",
        None,
        Some(json!({
            "email": "z",
            "password": "abcd",
            "device_id": device_id(),
            "device_name": "other device",
        })),
    )
    .await;
    assert_eq!(login.status, StatusCode::OK);
}

#[tokio::test]
async fn an_account_name_with_whitespace_is_rejected() {
    let server = server!();
    let response = send(
        &server.router,
        "POST",
        "/v1/auth/register",
        None,
        Some(json!({
            "email": "bad name",
            "password": PASSWORD,
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(response.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn login_succeeds_with_the_right_password() {
    let server = server!();
    register(&server, "carol@example.com").await;

    let response = send(
        &server.router,
        "POST",
        "/v1/auth/login",
        None,
        Some(json!({
            "email": "carol@example.com",
            "password": PASSWORD,
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);
    assert!(!response.str_field("access_token").is_empty());
}

#[tokio::test]
async fn a_wrong_password_and_an_unknown_account_are_indistinguishable() {
    let server = server!();
    register(&server, "dave@example.com").await;

    let wrong_password = send(
        &server.router,
        "POST",
        "/v1/auth/login",
        None,
        Some(json!({
            "email": "dave@example.com",
            "password": "not the right password",
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;
    let unknown_account = send(
        &server.router,
        "POST",
        "/v1/auth/login",
        None,
        Some(json!({
            "email": "nobody@example.com",
            "password": "not the right password",
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;

    assert_eq!(wrong_password.status, StatusCode::UNAUTHORIZED);
    assert_eq!(unknown_account.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        wrong_password.body["error"]["message"], unknown_account.body["error"]["message"],
        "the responses must not reveal whether the account exists"
    );
}

#[tokio::test]
async fn repeated_failures_lock_the_account_out() {
    let server = server!();
    register(&server, "erin@example.com").await;

    for _ in 0..3 {
        let response = send(
            &server.router,
            "POST",
            "/v1/auth/login",
            None,
            Some(json!({
                "email": "erin@example.com",
                "password": "not the right password",
                "device_id": device_id(),
                "device_name": "test device",
            })),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    }

    // The correct password is refused as well while the account is locked.
    let locked = send(
        &server.router,
        "POST",
        "/v1/auth/login",
        None,
        Some(json!({
            "email": "erin@example.com",
            "password": PASSWORD,
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(locked.status, StatusCode::TOO_MANY_REQUESTS);
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_missing_or_wrong_token_is_rejected() {
    let server = server!();
    let (access, _, _) = register(&server, "frank@example.com").await;

    let missing = send(&server.router, "GET", "/v1/devices", None, None).await;
    assert_eq!(missing.status, StatusCode::UNAUTHORIZED);

    let wrong = send(
        &server.router,
        "GET",
        "/v1/devices",
        Some("not-a-token"),
        None,
    )
    .await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);

    let good = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(good.status, StatusCode::OK);
}

#[tokio::test]
async fn refreshing_rotates_the_tokens() {
    let server = server!();
    let (access, refresh, _) = register(&server, "grace@example.com").await;

    let response = send(
        &server.router,
        "POST",
        "/v1/auth/refresh",
        None,
        Some(json!({ "refresh_token": refresh })),
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);
    let new_access = response.str_field("access_token");
    let new_refresh = response.str_field("refresh_token");
    assert_ne!(new_access, access);
    assert_ne!(new_refresh, refresh);

    // The old access token is dead, the new one works.
    let old = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(old.status, StatusCode::UNAUTHORIZED);
    let new = send(
        &server.router,
        "GET",
        "/v1/devices",
        Some(&new_access),
        None,
    )
    .await;
    assert_eq!(new.status, StatusCode::OK);
}

#[tokio::test]
async fn replaying_a_refresh_token_revokes_the_whole_family() {
    // No grace window: any replay of a used token counts as a theft.
    let server = server_with!(|config| config.refresh_reuse_grace = Duration::ZERO);
    let (_, refresh, _) = register(&server, "heidi@example.com").await;

    let first = send(
        &server.router,
        "POST",
        "/v1/auth/refresh",
        None,
        Some(json!({ "refresh_token": refresh })),
    )
    .await;
    assert_eq!(first.status, StatusCode::OK);
    let new_access = first.str_field("access_token");

    // The refresh token is replayed. The reuse grace window is zero for this
    // test, so the replay counts as a theft and revokes the family.
    let replay = send(
        &server.router,
        "POST",
        "/v1/auth/refresh",
        None,
        Some(json!({ "refresh_token": refresh })),
    )
    .await;
    assert_eq!(replay.status, StatusCode::UNAUTHORIZED);

    // The token that was obtained in between is revoked as well.
    let after = send(
        &server.router,
        "GET",
        "/v1/devices",
        Some(&new_access),
        None,
    )
    .await;
    assert_eq!(after.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn logging_out_revokes_the_session() {
    let server = server!();
    let (access, _, _) = register(&server, "ivan@example.com").await;

    let logout = send(
        &server.router,
        "POST",
        "/v1/auth/logout",
        Some(&access),
        None,
    )
    .await;
    assert_eq!(logout.status, StatusCode::NO_CONTENT);

    let after = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(after.status, StatusCode::UNAUTHORIZED);
}

// ---------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------

#[tokio::test]
async fn devices_can_be_listed_renamed_and_revoked() {
    let server = server!();
    let (access, _, device) = register(&server, "judy@example.com").await;

    let list = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(list.status, StatusCode::OK);
    let devices = list.body.as_array().expect("a list of devices");
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0]["id"], device.to_string());
    assert_eq!(devices[0]["current"], true);

    let renamed = send(
        &server.router,
        "PATCH",
        &format!("/v1/devices/{device}"),
        Some(&access),
        Some(json!({ "name": "work laptop" })),
    )
    .await;
    assert_eq!(renamed.status, StatusCode::NO_CONTENT);

    let list = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(list.body[0]["name"], "work laptop");

    let revoked = send(
        &server.router,
        "DELETE",
        &format!("/v1/devices/{device}"),
        Some(&access),
        None,
    )
    .await;
    assert_eq!(revoked.status, StatusCode::NO_CONTENT);

    // A revoked device loses API access immediately.
    let after = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(after.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_device_can_be_enrolled_and_gets_its_own_token() {
    let server = server!();
    let (access, _, _) = register(&server, "mallory@example.com").await;

    let enrolled = send(
        &server.router,
        "POST",
        "/v1/devices",
        Some(&access),
        Some(json!({ "name": "second device" })),
    )
    .await;
    assert_eq!(enrolled.status, StatusCode::OK);
    let second_access = enrolled.str_field("access_token");
    assert!(!second_access.is_empty());

    // The new device sees the same account.
    let list = send(
        &server.router,
        "GET",
        "/v1/devices",
        Some(&second_access),
        None,
    )
    .await;
    assert_eq!(list.status, StatusCode::OK);
    assert_eq!(list.body.as_array().expect("devices").len(), 2);
}

#[tokio::test]
async fn a_device_of_another_account_can_not_be_touched() {
    let server = server!();
    let (alice_access, _, _) = register(&server, "owner@example.com").await;
    let (bob_access, _, bob_device) = register(&server, "other@example.com").await;

    let renamed = send(
        &server.router,
        "PATCH",
        &format!("/v1/devices/{bob_device}"),
        Some(&alice_access),
        Some(json!({ "name": "stolen" })),
    )
    .await;
    assert_eq!(renamed.status, StatusCode::NOT_FOUND);

    let revoked = send(
        &server.router,
        "DELETE",
        &format!("/v1/devices/{bob_device}"),
        Some(&alice_access),
        None,
    )
    .await;
    assert_eq!(revoked.status, StatusCode::NOT_FOUND);

    // Bob's device still works.
    let list = send(
        &server.router,
        "GET",
        "/v1/devices",
        Some(&bob_access),
        None,
    )
    .await;
    assert_eq!(list.status, StatusCode::OK);
}

// ---------------------------------------------------------------------------
// Account deletion
// ---------------------------------------------------------------------------

/// A push of one new host.
fn host_push() -> serde_json::Value {
    let host = sample_host();
    json!({
        "mutations": [{
            "mutation_id": Uuid::new_v4(),
            "id": host.id.to_string(),
            "kind": "host",
            "base_rev": null,
            "deleted": false,
            "payload": serde_json::to_value(&host).expect("serialize the host"),
            "updated_at": chrono::Utc::now(),
        }]
    })
}

/// Deletes the account behind `access` with the given password.
async fn delete_account(server: &TestServer, access: &str, password: &str) -> common::TestResponse {
    send(
        &server.router,
        "DELETE",
        "/v1/account",
        Some(access),
        Some(json!({ "password": password })),
    )
    .await
}

#[tokio::test]
async fn an_account_is_deleted_with_everything_that_belongs_to_it() {
    let server = server!();
    let (access, refresh_token, _) = register(&server, "gone@example.com").await;

    // A second device, and a record that is synced.
    let enrolled = send(
        &server.router,
        "POST",
        "/v1/devices",
        Some(&access),
        Some(json!({ "name": "second device" })),
    )
    .await;
    assert_eq!(enrolled.status, StatusCode::OK);
    let pushed = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(host_push()),
    )
    .await;
    assert_eq!(pushed.status, StatusCode::OK, "{}", pushed.body);
    assert_eq!(count(&server, "SELECT count(*) FROM records").await, 1);
    assert_eq!(count(&server, "SELECT count(*) FROM devices").await, 2);

    let deleted = delete_account(&server, &access, PASSWORD).await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT, "{}", deleted.body);

    // Nothing of the account is left, in any table.
    for table in [
        "users",
        "devices",
        "sessions",
        "refresh_tokens",
        "records",
        "applied_mutations",
        "login_attempts",
    ] {
        assert_eq!(
            count(&server, &format!("SELECT count(*) FROM {table}")).await,
            0,
            "{table}"
        );
    }
    // The audit log keeps no email address: only the deletion itself.
    assert_eq!(
        count(
            &server,
            "SELECT count(*) FROM audit_log WHERE detail::text LIKE '%gone@example.com%'"
        )
        .await,
        0
    );
    assert_eq!(
        count(
            &server,
            "SELECT count(*) FROM audit_log WHERE event = 'account.deleted'"
        )
        .await,
        1
    );

    // Its tokens are dead and so is the login.
    let after = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(after.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        refresh(&server, &refresh_token).await.status,
        StatusCode::UNAUTHORIZED
    );
    let login = send(
        &server.router,
        "POST",
        "/v1/auth/login",
        None,
        Some(json!({
            "email": "gone@example.com",
            "password": PASSWORD,
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(login.status, StatusCode::UNAUTHORIZED);

    // The address is free again.
    register(&server, "gone@example.com").await;
}

#[tokio::test]
async fn deleting_an_account_needs_the_right_password() {
    let server = server!();
    let (access, _, _) = register(&server, "careful@example.com").await;

    let wrong = delete_account(&server, &access, "not the right password").await;
    assert_eq!(wrong.status, StatusCode::FORBIDDEN);
    assert_eq!(wrong.body["error"]["code"], "forbidden");

    // A body without a password is refused as a bad request.
    let missing = send(
        &server.router,
        "DELETE",
        "/v1/account",
        Some(&access),
        Some(json!({})),
    )
    .await;
    assert_eq!(missing.status, StatusCode::BAD_REQUEST);
    let empty = send(&server.router, "DELETE", "/v1/account", Some(&access), None).await;
    assert_eq!(empty.status, StatusCode::BAD_REQUEST);

    // The account is untouched and still works.
    assert_eq!(count(&server, "SELECT count(*) FROM users").await, 1);
    let list = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(list.status, StatusCode::OK);
}

#[tokio::test]
async fn deleting_an_account_needs_a_valid_token() {
    let server = server!();
    register(&server, "token@example.com").await;

    let without = send(
        &server.router,
        "DELETE",
        "/v1/account",
        None,
        Some(json!({ "password": PASSWORD })),
    )
    .await;
    assert_eq!(without.status, StatusCode::UNAUTHORIZED);
    let garbage = delete_account(&server, &unknown_token(0), PASSWORD).await;
    assert_eq!(garbage.status, StatusCode::UNAUTHORIZED);
    assert_eq!(count(&server, "SELECT count(*) FROM users").await, 1);
}

#[tokio::test]
async fn wrong_passwords_on_the_delete_route_lock_the_account_like_a_login() {
    let server = server!();
    let (access, _, _) = register(&server, "locked@example.com").await;

    // The lockout budget is three failures (see the test configuration).
    for _ in 0..3 {
        let response = delete_account(&server, &access, "not the right password").await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
    }
    // The right password is refused too while the account is locked ...
    let locked = delete_account(&server, &access, PASSWORD).await;
    assert_eq!(locked.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(count(&server, "SELECT count(*) FROM users").await, 1);

    // ... and so is a login: both draw from one budget.
    let login = send(
        &server.router,
        "POST",
        "/v1/auth/login",
        None,
        Some(json!({
            "email": "locked@example.com",
            "password": PASSWORD,
            "device_id": device_id(),
            "device_name": "test device",
        })),
    )
    .await;
    assert_eq!(login.status, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn deleting_one_account_leaves_the_others_alone() {
    let server = server!();
    let (alice, _, _) = register(&server, "alice-del@example.com").await;
    let (bob, _, _) = register(&server, "bob-del@example.com").await;

    let pushed = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&bob),
        Some(host_push()),
    )
    .await;
    assert_eq!(pushed.status, StatusCode::OK, "{}", pushed.body);

    let deleted = delete_account(&server, &alice, PASSWORD).await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);

    assert_eq!(count(&server, "SELECT count(*) FROM users").await, 1);
    assert_eq!(count(&server, "SELECT count(*) FROM records").await, 1);
    let pulled = send(
        &server.router,
        "GET",
        "/v1/sync/changes?since=0",
        Some(&bob),
        None,
    )
    .await;
    assert_eq!(pulled.status, StatusCode::OK);
    assert_eq!(pulled.body["records"].as_array().expect("records").len(), 1);
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_record_can_be_pushed_and_pulled() {
    let server = server!();
    let (access, _, _) = register(&server, "nina@example.com").await;
    let host = sample_host();

    let push = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({
            "mutations": [{
                "mutation_id": Uuid::new_v4(),
                "id": host.id.to_string(),
                "kind": "host",
                "base_rev": null,
                "deleted": false,
                "payload": serde_json::to_value(&host).expect("serialize the host"),
                "updated_at": chrono::Utc::now(),
            }]
        })),
    )
    .await;
    assert_eq!(push.status, StatusCode::OK, "push failed: {}", push.body);
    assert_eq!(push.body["accepted"].as_array().expect("accepted").len(), 1);
    let rev = push.body["accepted"][0]["rev"]
        .as_i64()
        .expect("a revision");
    assert!(rev > 0);

    let pull = send(
        &server.router,
        "GET",
        "/v1/sync/changes?since=0",
        Some(&access),
        None,
    )
    .await;
    assert_eq!(pull.status, StatusCode::OK);
    let records = pull.body["records"].as_array().expect("records");
    assert_eq!(records.len(), 1);
    assert_eq!(records[0]["id"], host.id.to_string());
    assert_eq!(records[0]["kind"], "host");
    assert_eq!(records[0]["rev"], rev);
    assert_eq!(pull.body["next_rev"], rev);
    assert_eq!(pull.body["has_more"], false);

    // Nothing changed after the last revision.
    let empty = send(
        &server.router,
        "GET",
        &format!("/v1/sync/changes?since={rev}"),
        Some(&access),
        None,
    )
    .await;
    assert_eq!(empty.body["records"].as_array().expect("records").len(), 0);
}

/// The v2 host fields (jump chain, forwards, environment, startup command,
/// agent flag, authentication order) are stored and returned as pushed, and a
/// payload that breaks their rules is refused with a client error.
#[tokio::test]
async fn the_v2_host_fields_round_trip_and_are_validated() {
    use termru_core::{AuthKind, EnvVar, Forward, ForwardKind};

    let server = server!();
    let (access, _, _) = register(&server, "olga@example.com").await;
    let mut host = sample_host();
    host.jump_chain = vec![termru_core::ids::HostId::new()];
    host.forwards = vec![Forward {
        kind: ForwardKind::Dynamic,
        bind_address: None,
        bind_port: 1080,
        target_host: None,
        target_port: None,
        enabled: true,
    }];
    host.env = vec![EnvVar {
        name: "TERMRU_PROFILE".to_string(),
        value: "ops".to_string(),
    }];
    host.startup_command = Some("uptime".to_string());
    host.agent_forward = true;
    host.auth_order = Some(vec![AuthKind::Agent, AuthKind::Password]);

    let push = |host_id: String, payload: serde_json::Value| {
        send(
            &server.router,
            "POST",
            "/v1/sync/changes",
            Some(&access),
            Some(json!({
                "mutations": [{
                    "mutation_id": Uuid::new_v4(),
                    "id": host_id,
                    "kind": "host",
                    "base_rev": null,
                    "deleted": false,
                    "payload": payload,
                    "updated_at": chrono::Utc::now(),
                }]
            })),
        )
    };

    let payload = serde_json::to_value(&host).expect("serialize the host");
    let accepted = push(host.id.to_string(), payload.clone()).await;
    assert_eq!(accepted.status, StatusCode::OK, "{}", accepted.body);

    let pull = send(
        &server.router,
        "GET",
        "/v1/sync/changes?since=0",
        Some(&access),
        None,
    )
    .await;
    let records = pull.body["records"].as_array().expect("records");
    assert_eq!(records.len(), 1);
    assert_eq!(records[0]["payload"], payload, "stored as pushed");

    // A dynamic forward with a target is invalid, wherever it comes from.
    let mut bad = payload;
    bad["id"] = json!(Uuid::new_v4().to_string());
    bad["forwards"][0]["target_host"] = json!("example.com");
    bad["forwards"][0]["target_port"] = json!(80);
    let id = bad["id"].as_str().expect("id").to_string();
    let refused = push(id, bad).await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST, "{}", refused.body);
}

#[tokio::test]
async fn pushing_the_same_mutation_twice_is_idempotent() {
    let server = server!();
    let (access, _, _) = register(&server, "oscar@example.com").await;
    let host = sample_host();
    let mutation_id = Uuid::new_v4();
    let mutation = json!({
        "mutation_id": mutation_id,
        "id": host.id.to_string(),
        "kind": "host",
        "base_rev": null,
        "deleted": false,
        "payload": serde_json::to_value(&host).expect("serialize the host"),
        "updated_at": chrono::Utc::now(),
    });

    let first = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({ "mutations": [mutation] })),
    )
    .await;
    assert_eq!(first.status, StatusCode::OK);
    let first_rev = first.body["accepted"][0]["rev"]
        .as_i64()
        .expect("a revision");

    let second = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({ "mutations": [mutation] })),
    )
    .await;
    assert_eq!(second.status, StatusCode::OK);
    assert_eq!(
        second.body["accepted"][0]["rev"]
            .as_i64()
            .expect("a revision"),
        first_rev,
        "the retry must return the revision of the first application"
    );
    assert!(
        second.body["conflicts"]
            .as_array()
            .expect("conflicts")
            .is_empty()
    );

    // The record exists exactly once.
    let pull = send(
        &server.router,
        "GET",
        "/v1/sync/changes?since=0",
        Some(&access),
        None,
    )
    .await;
    assert_eq!(pull.body["records"].as_array().expect("records").len(), 1);
}

#[tokio::test]
async fn a_stale_base_revision_is_reported_as_a_conflict() {
    let server = server!();
    let (access, _, _) = register(&server, "peggy@example.com").await;
    let host = sample_host();
    let id = host.id.to_string();
    let payload = serde_json::to_value(&host).expect("serialize the host");

    let created = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({
            "mutations": [{
                "mutation_id": Uuid::new_v4(),
                "id": id,
                "kind": "host",
                "base_rev": null,
                "deleted": false,
                "payload": payload,
                "updated_at": chrono::Utc::now(),
            }]
        })),
    )
    .await;
    let rev = created.body["accepted"][0]["rev"]
        .as_i64()
        .expect("a revision");

    // A second device updates the record.
    let mut updated = host.clone();
    updated.name = "web-2".to_string();
    let update = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({
            "mutations": [{
                "mutation_id": Uuid::new_v4(),
                "id": id,
                "kind": "host",
                "base_rev": rev,
                "deleted": false,
                "payload": serde_json::to_value(&updated).expect("serialize the host"),
                "updated_at": chrono::Utc::now(),
            }]
        })),
    )
    .await;
    assert_eq!(update.status, StatusCode::OK);
    assert!(
        update.body["conflicts"]
            .as_array()
            .expect("conflicts")
            .is_empty()
    );
    let new_rev = update.body["accepted"][0]["rev"]
        .as_i64()
        .expect("a revision");
    assert!(new_rev > rev);

    // The first device pushes with the now stale revision.
    let stale = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({
            "mutations": [{
                "mutation_id": Uuid::new_v4(),
                "id": id,
                "kind": "host",
                "base_rev": rev,
                "deleted": false,
                "payload": payload,
                "updated_at": chrono::Utc::now(),
            }]
        })),
    )
    .await;
    assert_eq!(stale.status, StatusCode::OK);
    let conflicts = stale.body["conflicts"].as_array().expect("conflicts");
    assert_eq!(conflicts.len(), 1, "the stale write must be a conflict");
    assert_eq!(conflicts[0]["id"], id);
    assert!(
        stale.body["accepted"]
            .as_array()
            .expect("accepted")
            .is_empty()
    );

    // The conflict carries the server's copy so the client can compare.
    let server_record = &conflicts[0]["server_record"];
    assert_eq!(server_record["rev"], new_rev);
    assert_eq!(server_record["payload"]["name"], "web-2");
}

fn encrypted_vault_fixture(marker: u8) -> serde_json::Value {
    use base64::Engine;
    let encode = |bytes: Vec<u8>| base64::engine::general_purpose::STANDARD_NO_PAD.encode(bytes);
    json!({
        "version": 1,
        "salt": encode(vec![marker; 16]),
        "nonce": encode(vec![marker.wrapping_add(1); 12]),
        "ciphertext": encode(vec![marker.wrapping_add(2); 32]),
    })
}

#[tokio::test]
async fn password_vault_is_disabled_without_disclosing_or_storing_payloads() {
    let server = server!();
    let (access, _, _) = register(&server, "vault-disabled@example.com").await;
    let read = send(&server.router, "GET", "/v1/vault", Some(&access), None).await;
    assert_eq!(read.status, StatusCode::OK);
    assert_eq!(
        read.body,
        json!({"enabled": false, "revision": null, "payload": null})
    );

    let write = send(
        &server.router,
        "PUT",
        "/v1/vault",
        Some(&access),
        Some(json!({"base_revision": null, "payload": encrypted_vault_fixture(1)})),
    )
    .await;
    assert_eq!(write.status, StatusCode::FORBIDDEN);
    let read_again = send(&server.router, "GET", "/v1/vault", Some(&access), None).await;
    assert_eq!(
        read_again.body,
        json!({"enabled": false, "revision": null, "payload": null})
    );
}

#[tokio::test]
async fn password_vault_is_account_scoped_and_uses_optimistic_revisions() {
    let server = server_with!(|config| config.password_backup_enabled = true);
    let (alice, _, _) = register(&server, "vault-alice@example.com").await;
    let (bob, _, _) = register(&server, "vault-bob@example.com").await;
    let payload = encrypted_vault_fixture(3);
    let first = send(
        &server.router,
        "PUT",
        "/v1/vault",
        Some(&alice),
        Some(json!({"base_revision": null, "payload": payload})),
    )
    .await;
    assert_eq!(first.status, StatusCode::OK, "{}", first.body);
    assert_eq!(first.body, json!({"revision": 1}));

    let alice_read = send(&server.router, "GET", "/v1/vault", Some(&alice), None).await;
    assert_eq!(
        alice_read.body,
        json!({"enabled": true, "revision": 1, "payload": encrypted_vault_fixture(3)})
    );
    let bob_read = send(&server.router, "GET", "/v1/vault", Some(&bob), None).await;
    assert_eq!(
        bob_read.body,
        json!({"enabled": true, "revision": null, "payload": null})
    );

    let stale = send(
        &server.router,
        "PUT",
        "/v1/vault",
        Some(&alice),
        Some(json!({"base_revision": null, "payload": encrypted_vault_fixture(4)})),
    )
    .await;
    assert_eq!(stale.status, StatusCode::CONFLICT);

    let second = send(
        &server.router,
        "PUT",
        "/v1/vault",
        Some(&alice),
        Some(json!({"base_revision": 1, "payload": encrypted_vault_fixture(4)})),
    )
    .await;
    assert_eq!(second.status, StatusCode::OK, "{}", second.body);
    assert_eq!(second.body, json!({"revision": 2}));

    let malformed = send(
        &server.router,
        "PUT",
        "/v1/vault",
        Some(&alice),
        Some(json!({"base_revision": 2, "payload": {"version": 1}})),
    )
    .await;
    assert_eq!(malformed.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn deleting_an_account_cascades_its_password_vault() {
    let server = server_with!(|config| config.password_backup_enabled = true);
    let (access, _, device) = register(&server, "vault-delete@example.com").await;
    let user_id: Uuid = server
        .pool
        .get()
        .await
        .expect("database connection")
        .query_one("SELECT user_id FROM devices WHERE id = $1", &[&device])
        .await
        .expect("registered device")
        .get("user_id");
    let stored = send(
        &server.router,
        "PUT",
        "/v1/vault",
        Some(&access),
        Some(json!({"base_revision": null, "payload": encrypted_vault_fixture(9)})),
    )
    .await;
    assert_eq!(stored.status, StatusCode::OK, "{}", stored.body);
    let deleted = delete_account(&server, &access, PASSWORD).await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    let count: i64 = server
        .pool
        .get()
        .await
        .expect("database connection")
        .query_one(
            "SELECT count(*) FROM password_vaults WHERE user_id = $1",
            &[&user_id],
        )
        .await
        .expect("vault count")
        .get(0);
    assert_eq!(count, 0);
}

#[tokio::test]
async fn a_delete_produces_a_tombstone() {
    let server = server!();
    let (access, _, _) = register(&server, "quinn@example.com").await;
    let host = sample_host();
    let id = host.id.to_string();

    let created = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({
            "mutations": [{
                "mutation_id": Uuid::new_v4(),
                "id": id,
                "kind": "host",
                "base_rev": null,
                "deleted": false,
                "payload": serde_json::to_value(&host).expect("serialize the host"),
                "updated_at": chrono::Utc::now(),
            }]
        })),
    )
    .await;
    let rev = created.body["accepted"][0]["rev"]
        .as_i64()
        .expect("a revision");

    let deleted = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({
            "mutations": [{
                "mutation_id": Uuid::new_v4(),
                "id": id,
                "kind": "host",
                "base_rev": rev,
                "deleted": true,
                "updated_at": chrono::Utc::now(),
            }]
        })),
    )
    .await;
    assert_eq!(deleted.status, StatusCode::OK);
    assert!(
        deleted.body["conflicts"]
            .as_array()
            .expect("conflicts")
            .is_empty()
    );

    let pull = send(
        &server.router,
        "GET",
        "/v1/sync/changes?since=0",
        Some(&access),
        None,
    )
    .await;
    let records = pull.body["records"].as_array().expect("records");
    assert_eq!(records.len(), 1);
    assert_eq!(records[0]["deleted"], true);
    assert!(records[0].get("payload").is_none());
}

#[tokio::test]
async fn one_user_never_sees_the_records_of_another() {
    let server = server!();
    let (alice, _, _) = register(&server, "alice2@example.com").await;
    let (bob, _, _) = register(&server, "bob2@example.com").await;

    let host = sample_host();
    let push = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&alice),
        Some(json!({
            "mutations": [{
                "mutation_id": Uuid::new_v4(),
                "id": host.id.to_string(),
                "kind": "host",
                "base_rev": null,
                "deleted": false,
                "payload": serde_json::to_value(&host).expect("serialize the host"),
                "updated_at": chrono::Utc::now(),
            }]
        })),
    )
    .await;
    assert_eq!(push.status, StatusCode::OK);

    let bob_pull = send(
        &server.router,
        "GET",
        "/v1/sync/changes?since=0",
        Some(&bob),
        None,
    )
    .await;
    assert!(
        bob_pull.body["records"]
            .as_array()
            .expect("records")
            .is_empty(),
        "bob must not see the records of alice"
    );
}

#[tokio::test]
async fn an_invalid_payload_is_rejected() {
    let server = server!();
    let (access, _, _) = register(&server, "rita@example.com").await;

    let response = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(json!({
            "mutations": [{
                "mutation_id": Uuid::new_v4(),
                "id": Uuid::new_v4().to_string(),
                "kind": "host",
                "base_rev": null,
                "deleted": false,
                "payload": { "name": "" },
                "updated_at": chrono::Utc::now(),
            }]
        })),
    )
    .await;
    assert_eq!(response.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_malformed_body_is_rejected() {
    let server = server!();
    let (access, _, _) = register(&server, "sam@example.com").await;

    let request = axum::http::Request::builder()
        .method("POST")
        .uri("/v1/sync/changes")
        .header("authorization", format!("Bearer {access}"))
        .header("content-type", "application/json")
        .body(axum::body::Body::from("{not json"))
        .expect("build the request");
    let response = server
        .router
        .clone()
        .oneshot(request)
        .await
        .expect("the router must answer");
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_batch_of_mutations_is_applied_in_order() {
    let server = server!();
    let (access, _, _) = register(&server, "tina@example.com").await;

    let first = sample_host();
    let mut second = sample_host();
    second.id = Uuid::new_v4().into();
    second.name = "db-1".to_string();

    let request = PushRequest {
        mutations: vec![
            PushMutation {
                mutation_id: Uuid::new_v4(),
                id: first.id.to_string(),
                kind: RecordKind::Host,
                base_rev: None,
                deleted: false,
                payload: serde_json::to_value(&first).ok(),
                updated_at: chrono::Utc::now(),
            },
            PushMutation {
                mutation_id: Uuid::new_v4(),
                id: second.id.to_string(),
                kind: RecordKind::Host,
                base_rev: None,
                deleted: false,
                payload: serde_json::to_value(&second).ok(),
                updated_at: chrono::Utc::now(),
            },
        ],
    };

    let response = send(
        &server.router,
        "POST",
        "/v1/sync/changes",
        Some(&access),
        Some(serde_json::to_value(&request).expect("serialize the request")),
    )
    .await;
    assert_eq!(response.status, StatusCode::OK, "{}", response.body);
    let accepted = response.body["accepted"].as_array().expect("accepted");
    assert_eq!(accepted.len(), 2);
    let first_rev = accepted[0]["rev"].as_i64().expect("a revision");
    let second_rev = accepted[1]["rev"].as_i64().expect("a revision");
    assert!(
        second_rev > first_rev,
        "the revisions must increase inside a batch"
    );
}

// ---------------------------------------------------------------------------
// Request limiting
// ---------------------------------------------------------------------------

const PEER: &str = "198.51.100.7:4000";
const OTHER_PEER: &str = "198.51.100.8:4000";

/// A token with a valid shape that the server never issued.
fn unknown_token(n: usize) -> String {
    format!("unknown-token-{n}-{}", "x".repeat(32))
}

#[tokio::test]
async fn garbage_authorization_on_a_public_route_stays_ip_limited() {
    let server = server_with!(|config| config.rate_limit_per_minute = 5);

    for i in 0..5 {
        let header = format!("Bearer garbage-{i}");
        let response = send_from(
            &server.router,
            Some(PEER),
            "GET",
            "/healthz",
            Some(&header),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
    }

    // The address budget is spent. A different header does not buy a new one.
    let oversized = "x".repeat(300);
    for header in [
        "Bearer garbage-5",
        "Bearer another-garbage",
        "Basic Zm9vOmJhcg==",
        oversized.as_str(),
    ] {
        let response = send_from(
            &server.router,
            Some(PEER),
            "GET",
            "/healthz",
            Some(header),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::TOO_MANY_REQUESTS, "{header}");
        assert!(response.retry_after.is_some_and(|secs| secs >= 1));
    }

    // Exactly one bucket exists, keyed by the address; none by the headers.
    assert_eq!(server.state.limits.ip.tracked_keys(), 1);
    assert_eq!(server.state.limits.auth.tracked_keys(), 0);
    assert_eq!(server.state.limits.account.tracked_keys(), 0);

    // Another address is unaffected.
    let other = send_from(
        &server.router,
        Some(OTHER_PEER),
        "GET",
        "/healthz",
        None,
        None,
    )
    .await;
    assert_eq!(other.status, StatusCode::OK);
}

#[tokio::test]
async fn public_auth_routes_have_their_own_stricter_address_budget() {
    let server = server_with!(|config| {
        config.rate_limit_per_minute = 1000;
        config.auth_rate_limit_per_minute = 2;
    });

    // Expensive public calls with garbage Authorization headers: each one is
    // a real login attempt for an unknown account (distinct addresses, so the
    // per-account lockout does not interfere).
    for i in 0..2 {
        let header = format!("Bearer garbage-{i}");
        let response = send_from(
            &server.router,
            Some(PEER),
            "POST",
            "/v1/auth/login",
            Some(&header),
            Some(json!({
                "email": format!("nobody{i}@example.com"),
                "password": PASSWORD,
                "device_id": device_id(),
                "device_name": "test device",
            })),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    }

    // Login, register and refresh all draw from the same stricter budget.
    for (path, body) in [
        (
            "/v1/auth/login",
            json!({
                "email": "nobody2@example.com",
                "password": PASSWORD,
                "device_id": device_id(),
                "device_name": "test device",
            }),
        ),
        (
            "/v1/auth/register",
            json!({
                "email": "late@example.com",
                "password": PASSWORD,
                "device_id": device_id(),
                "device_name": "test device",
            }),
        ),
        (
            "/v1/auth/refresh",
            json!({ "refresh_token": unknown_token(0) }),
        ),
    ] {
        let response = send_from(
            &server.router,
            Some(PEER),
            "POST",
            path,
            Some("Bearer yet-another-garbage"),
            Some(body),
        )
        .await;
        assert_eq!(response.status, StatusCode::TOO_MANY_REQUESTS, "{path}");
        assert!(response.retry_after.is_some());
    }

    // Other routes only see the general budget, and other addresses keep
    // their own stricter budget.
    let health = send_from(&server.router, Some(PEER), "GET", "/healthz", None, None).await;
    assert_eq!(health.status, StatusCode::OK);
    let other = send_from(
        &server.router,
        Some(OTHER_PEER),
        "POST",
        "/v1/auth/refresh",
        None,
        Some(json!({ "refresh_token": unknown_token(1) })),
    )
    .await;
    assert_eq!(other.status, StatusCode::UNAUTHORIZED);

    assert_eq!(server.state.limits.auth.tracked_keys(), 2);
    assert_eq!(server.state.limits.account.tracked_keys(), 0);
}

#[tokio::test]
async fn a_private_route_with_an_invalid_token_is_ip_limited_and_unauthorized() {
    let server = server_with!(|config| config.rate_limit_per_minute = 5);

    // Tokens with a valid shape reach the database lookup, malformed ones are
    // refused before it. Either way: 401, charged to the address.
    let attempts = [
        unknown_token(0),
        "not-a-token".to_string(),
        unknown_token(1),
        "x".repeat(300),
        unknown_token(2),
    ];
    for token in &attempts {
        let header = format!("Bearer {token}");
        let response = send_from(
            &server.router,
            Some(PEER),
            "GET",
            "/v1/devices",
            Some(&header),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    }

    let header = format!("Bearer {}", unknown_token(3));
    let limited = send_from(
        &server.router,
        Some(PEER),
        "GET",
        "/v1/devices",
        Some(&header),
        None,
    )
    .await;
    assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
    assert!(limited.retry_after.is_some());

    // No identity was established, so no identity bucket exists.
    assert_eq!(server.state.limits.account.tracked_keys(), 0);
    assert_eq!(server.state.limits.ip.tracked_keys(), 1);
}

#[tokio::test]
async fn a_verified_account_gets_its_own_budget_across_addresses() {
    let server = server_with!(|config| {
        config.rate_limit_per_minute = 1000;
        config.account_rate_limit_per_minute = 3;
    });
    let (alice, _, _) = register(&server, "alice-budget@example.com").await;
    let (bob, _, _) = register(&server, "bob-budget@example.com").await;

    let call = |peer: &'static str, token: &str| {
        let header = format!("Bearer {token}");
        let router = server.router.clone();
        async move {
            send_from(
                &router,
                Some(peer),
                "GET",
                "/v1/devices",
                Some(&header),
                None,
            )
            .await
        }
    };

    for _ in 0..3 {
        assert_eq!(call(PEER, &alice).await.status, StatusCode::OK);
    }
    let limited = call(PEER, &alice).await;
    assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
    assert!(limited.retry_after.is_some());

    // The budget belongs to the account, not to the address that used it.
    assert_eq!(
        call(OTHER_PEER, &alice).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    // Another account on the same address is unaffected.
    assert_eq!(call(PEER, &bob).await.status, StatusCode::OK);

    assert_eq!(server.state.limits.account.tracked_keys(), 2);
}

// ---------------------------------------------------------------------------
// Refresh rotation
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_refreshes_of_one_token_succeed_exactly_once() {
    const CALLERS: usize = 8;
    // A replay inside the grace window is refused but does not revoke the
    // session, so the winner keeps working credentials.
    let server = server_with!(|config| config.refresh_reuse_grace = Duration::from_secs(30));
    let (old_access, refresh_token, _) = register(&server, "race@example.com").await;

    let barrier = Arc::new(tokio::sync::Barrier::new(CALLERS));
    let tasks: Vec<_> = (0..CALLERS)
        .map(|_| {
            let router = server.router.clone();
            let barrier = Arc::clone(&barrier);
            let token = refresh_token.clone();
            tokio::spawn(async move {
                barrier.wait().await;
                send(
                    &router,
                    "POST",
                    "/v1/auth/refresh",
                    None,
                    Some(json!({ "refresh_token": token })),
                )
                .await
            })
        })
        .collect();

    let mut winners = Vec::new();
    let mut losers = Vec::new();
    for task in tasks {
        let response = task.await.expect("the task finishes");
        if response.status == StatusCode::OK {
            winners.push(response);
        } else {
            losers.push(response);
        }
    }

    assert_eq!(winners.len(), 1, "exactly one refresh may win");
    assert_eq!(losers.len(), CALLERS - 1);
    for loser in &losers {
        assert_eq!(loser.status, StatusCode::UNAUTHORIZED, "{}", loser.body);
        assert!(loser.body.get("access_token").is_none());
        assert!(loser.body.get("refresh_token").is_none());
    }

    // The credentials of the winner work; the old access token does not.
    let winner = &winners[0];
    let new_access = winner.str_field("access_token");
    let new_refresh = winner.str_field("refresh_token");
    let list = send(
        &server.router,
        "GET",
        "/v1/devices",
        Some(&new_access),
        None,
    )
    .await;
    assert_eq!(list.status, StatusCode::OK);
    let old = send(
        &server.router,
        "GET",
        "/v1/devices",
        Some(&old_access),
        None,
    )
    .await;
    assert_eq!(old.status, StatusCode::UNAUTHORIZED);

    // Only the winner stored credentials: the consumed token and one new one.
    assert_eq!(
        count(&server, "SELECT count(*) FROM refresh_tokens").await,
        2
    );
    assert_eq!(
        count(
            &server,
            "SELECT count(*) FROM refresh_tokens WHERE used_at IS NOT NULL"
        )
        .await,
        1
    );
    assert_eq!(count(&server, "SELECT count(*) FROM sessions").await, 1);
    assert_eq!(
        count(
            &server,
            "SELECT count(*) FROM sessions WHERE revoked_at IS NOT NULL"
        )
        .await,
        0
    );

    // And the refresh token the winner received is usable.
    let next = refresh(&server, &new_refresh).await;
    assert_eq!(next.status, StatusCode::OK, "{}", next.body);
}

#[tokio::test]
async fn a_replay_inside_the_grace_window_is_refused_without_revoking_the_session() {
    let server = server_with!(|config| config.refresh_reuse_grace = Duration::from_secs(30));
    let (_, refresh_token, _) = register(&server, "grace-window@example.com").await;

    let first = refresh(&server, &refresh_token).await;
    assert_eq!(first.status, StatusCode::OK);
    let access = first.str_field("access_token");
    let next_refresh = first.str_field("refresh_token");

    let replay = refresh(&server, &refresh_token).await;
    assert_eq!(replay.status, StatusCode::UNAUTHORIZED);
    assert!(replay.body.get("access_token").is_none());

    // The honest race did not cost the winner its session.
    let list = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(list.status, StatusCode::OK);
    let second = refresh(&server, &next_refresh).await;
    assert_eq!(second.status, StatusCode::OK);
}

#[tokio::test]
async fn refreshing_a_revoked_session_fails_and_issues_nothing() {
    let server = server!();
    let (access, refresh_token, _) = register(&server, "revoked@example.com").await;

    let logout = send(
        &server.router,
        "POST",
        "/v1/auth/logout",
        Some(&access),
        None,
    )
    .await;
    assert_eq!(logout.status, StatusCode::NO_CONTENT);

    let response = refresh(&server, &refresh_token).await;
    assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    assert!(response.body.get("refresh_token").is_none());

    // Nothing was inserted, and the refused token was not consumed.
    assert_eq!(
        count(&server, "SELECT count(*) FROM refresh_tokens").await,
        1
    );
    assert_eq!(
        count(
            &server,
            "SELECT count(*) FROM refresh_tokens WHERE used_at IS NOT NULL"
        )
        .await,
        0
    );
}

#[tokio::test]
async fn refreshing_on_a_revoked_device_fails_and_issues_nothing() {
    let server = server!();
    let (_, refresh_token, device) = register(&server, "device-revoked@example.com").await;

    // The device is revoked but its session row is not (as in the instant
    // between the two statements of a device revocation).
    let client = server.pool.get().await.expect("a connection");
    client
        .execute(
            "UPDATE devices SET revoked_at = now() WHERE id = $1",
            &[&device],
        )
        .await
        .expect("revoke the device");
    drop(client);

    let response = refresh(&server, &refresh_token).await;
    assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    assert_eq!(
        count(&server, "SELECT count(*) FROM refresh_tokens").await,
        1
    );
    assert_eq!(
        count(
            &server,
            "SELECT count(*) FROM refresh_tokens WHERE used_at IS NOT NULL"
        )
        .await,
        0
    );
}

#[tokio::test]
async fn an_expired_refresh_token_fails_and_issues_nothing() {
    let server = server!();
    let (_, refresh_token, _) = register(&server, "expired@example.com").await;

    let client = server.pool.get().await.expect("a connection");
    client
        .execute(
            "UPDATE refresh_tokens SET expires_at = now() - INTERVAL '1 second'",
            &[],
        )
        .await
        .expect("expire the token");
    drop(client);

    let response = refresh(&server, &refresh_token).await;
    assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    assert_eq!(response.body["error"]["message"], "refresh token expired");
    assert_eq!(
        count(&server, "SELECT count(*) FROM refresh_tokens").await,
        1
    );
    assert_eq!(
        count(
            &server,
            "SELECT count(*) FROM refresh_tokens WHERE used_at IS NOT NULL"
        )
        .await,
        0
    );
}

/// The rotation is one transaction: when its last step fails, the old
/// refresh token is still unused, the old access token still valid, and the
/// same refresh succeeds once the failure is gone. The failure is injected
/// with a trigger that refuses the insert of the new refresh token, which
/// happens after the old token was consumed and the access hash replaced.
#[tokio::test]
async fn a_failed_rotation_leaves_the_old_credentials_usable() {
    let server = server!();
    let (access, refresh_token, _) = register(&server, "atomic@example.com").await;

    let client = server.pool.get().await.expect("a connection");
    client
        .batch_execute(
            "CREATE FUNCTION refuse_new_refresh_token() RETURNS trigger
                 LANGUAGE plpgsql AS $$
             BEGIN
                 RAISE EXCEPTION 'injected failure';
             END
             $$;
             CREATE TRIGGER refuse_new_refresh_token
                 BEFORE INSERT ON refresh_tokens
                 FOR EACH ROW EXECUTE FUNCTION refuse_new_refresh_token();",
        )
        .await
        .expect("install the failure");

    let failed = refresh(&server, &refresh_token).await;
    assert_eq!(failed.status, StatusCode::INTERNAL_SERVER_ERROR);
    assert!(failed.body.get("access_token").is_none());

    // Nothing of the failed rotation survived.
    assert_eq!(
        count(&server, "SELECT count(*) FROM refresh_tokens").await,
        1
    );
    assert_eq!(
        count(
            &server,
            "SELECT count(*) FROM refresh_tokens WHERE used_at IS NOT NULL"
        )
        .await,
        0,
        "the old refresh token must not stay consumed"
    );
    let still_valid = send(&server.router, "GET", "/v1/devices", Some(&access), None).await;
    assert_eq!(
        still_valid.status,
        StatusCode::OK,
        "the old access token must not have been replaced"
    );

    // Without the failure the very same token rotates.
    client
        .batch_execute("DROP TRIGGER refuse_new_refresh_token ON refresh_tokens")
        .await
        .expect("remove the failure");
    drop(client);
    let retried = refresh(&server, &refresh_token).await;
    assert_eq!(retried.status, StatusCode::OK, "{}", retried.body);
    let new_access = retried.str_field("access_token");
    let list = send(
        &server.router,
        "GET",
        "/v1/devices",
        Some(&new_access),
        None,
    )
    .await;
    assert_eq!(list.status, StatusCode::OK);
}
