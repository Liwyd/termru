//! Transport hardening: client address resolution and security headers.

use std::net::{IpAddr, SocketAddr};

use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::Extensions;
use axum::http::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};
use axum::http::request::Parts;

use crate::error::ApiError;
use crate::state::AppState;

/// What [`client_address`] reports when the peer address is not known.
pub const UNKNOWN_ADDRESS: &str = "unknown";

/// The address a request came from.
///
/// `X-Forwarded-For` is only honoured when the operator explicitly enabled
/// `TERMRU_TRUST_FORWARDED_FOR`; otherwise a client could spoof the header
/// and slip past the rate limiter.
#[derive(Debug, Clone)]
pub struct ClientIp(pub String);

impl ClientIp {
    /// The address as a string.
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl FromRequestParts<AppState> for ClientIp {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        Ok(Self(client_address(
            &parts.headers,
            &parts.extensions,
            state.config.trust_forwarded_for,
        )))
    }
}

/// Resolves the address a request came from.
///
/// This is the single place that decides which address a request belongs to:
/// the rate limiter, the audit log and the handlers all use it, so they agree.
///
/// With `trust_forwarded_for` the left-most `X-Forwarded-For` entry is used,
/// provided it is a valid IP address; anything else (and every request when
/// the option is off) is attributed to the address of the connection. The
/// result is therefore always an IP address in canonical text form, or
/// [`UNKNOWN_ADDRESS`], so a client can not inject arbitrary text into the
/// limiter keys or the audit log.
pub fn client_address(
    headers: &HeaderMap,
    extensions: &Extensions,
    trust_forwarded_for: bool,
) -> String {
    if trust_forwarded_for
        && let Some(value) = headers.get("x-forwarded-for")
        && let Ok(value) = value.to_str()
        // The left-most entry is the original client.
        && let Some(first) = value.split(',').next()
        && let Ok(address) = first.trim().parse::<IpAddr>()
    {
        return address.to_string();
    }

    extensions
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0.ip().to_string())
        .unwrap_or_else(|| UNKNOWN_ADDRESS.to_string())
}

/// The key an address is rate limited under.
///
/// IPv4 addresses are used as they are. An IPv6 subscriber normally owns a
/// whole `/64`, so counting single IPv6 addresses would let one client pick a
/// new bucket for every request; all addresses of a `/64` share one key
/// instead. IPv4-mapped IPv6 addresses count as the IPv4 address they carry.
/// Anything that is not an IP address shares the [`UNKNOWN_ADDRESS`] key.
pub fn address_bucket(address: &str) -> String {
    match address.parse::<IpAddr>().map(|ip| ip.to_canonical()) {
        Ok(IpAddr::V4(v4)) => v4.to_string(),
        Ok(IpAddr::V6(v6)) => {
            let [a, b, c, d, ..] = v6.segments();
            format!("{a:x}:{b:x}:{c:x}:{d:x}::/64")
        }
        Err(_) => UNKNOWN_ADDRESS.to_string(),
    }
}

/// Extracts the bearer token from the `Authorization` header.
pub fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let token = value.strip_prefix("Bearer ")?;
    let token = token.trim();
    if token.is_empty() { None } else { Some(token) }
}

/// Headers added to every response.
///
/// The API serves JSON only, so the policy can be strict: no scripts, no
/// framing, no cross-origin embedding.
pub const SECURITY_HEADERS: &[(&str, &str)] = &[
    ("x-content-type-options", "nosniff"),
    ("x-frame-options", "DENY"),
    ("referrer-policy", "no-referrer"),
    (
        "content-security-policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    ),
    ("cross-origin-opener-policy", "same-origin"),
    ("cross-origin-resource-policy", "same-origin"),
    (
        "permissions-policy",
        "geolocation=(), microphone=(), camera=()",
    ),
    ("cache-control", "no-store"),
];

/// Adds the [`SECURITY_HEADERS`] to a response.
pub fn apply_security_headers(headers: &mut HeaderMap) {
    for &(name, value) in SECURITY_HEADERS {
        headers.insert(
            HeaderName::from_static(name),
            HeaderValue::from_static(value),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bearer_token_is_extracted() {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer abc123"));
        assert_eq!(bearer_token(&headers), Some("abc123"));
    }

    #[test]
    fn missing_or_malformed_authorization_is_rejected() {
        let headers = HeaderMap::new();
        assert_eq!(bearer_token(&headers), None);

        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Basic abc"));
        assert_eq!(bearer_token(&headers), None);

        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, HeaderValue::from_static("Bearer   "));
        assert_eq!(bearer_token(&headers), None);
    }

    fn extensions_with(peer: &str) -> Extensions {
        let mut extensions = Extensions::new();
        let address: SocketAddr = peer.parse().expect("a socket address");
        extensions.insert(ConnectInfo(address));
        extensions
    }

    fn forwarded(value: &'static str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", HeaderValue::from_static(value));
        headers
    }

    #[test]
    fn the_connection_address_is_used_by_default() {
        let extensions = extensions_with("203.0.113.9:4000");
        assert_eq!(
            client_address(&HeaderMap::new(), &extensions, false),
            "203.0.113.9"
        );
        assert_eq!(
            client_address(&HeaderMap::new(), &Extensions::new(), false),
            UNKNOWN_ADDRESS
        );
    }

    #[test]
    fn x_forwarded_for_is_ignored_unless_it_is_trusted() {
        let extensions = extensions_with("10.0.0.1:4000");
        let headers = forwarded("198.51.100.4");
        assert_eq!(client_address(&headers, &extensions, false), "10.0.0.1");
        assert_eq!(client_address(&headers, &extensions, true), "198.51.100.4");
    }

    #[test]
    fn the_left_most_forwarded_address_is_the_client() {
        let extensions = extensions_with("10.0.0.1:4000");
        let headers = forwarded(" 198.51.100.4 , 192.0.2.7");
        assert_eq!(client_address(&headers, &extensions, true), "198.51.100.4");
    }

    #[test]
    fn a_forwarded_value_that_is_not_an_address_is_not_used() {
        let extensions = extensions_with("10.0.0.1:4000");
        for value in ["", "garbage", "198.51.100.4:99", "<script>", "1.2.3.4.5"] {
            let headers = forwarded(value);
            assert_eq!(
                client_address(&headers, &extensions, true),
                "10.0.0.1",
                "{value:?}"
            );
        }
    }

    #[test]
    fn ipv6_addresses_share_a_bucket_per_64() {
        assert_eq!(
            address_bucket("2001:db8:1:2:aaaa:bbbb:cccc:dddd"),
            address_bucket("2001:db8:1:2::1")
        );
        assert_ne!(
            address_bucket("2001:db8:1:2::1"),
            address_bucket("2001:db8:1:3::1")
        );
        assert_eq!(address_bucket("2001:db8:1:2::1"), "2001:db8:1:2::/64");
    }

    #[test]
    fn ipv4_and_unknown_addresses_have_stable_buckets() {
        assert_eq!(address_bucket("203.0.113.9"), "203.0.113.9");
        assert_eq!(address_bucket("::ffff:203.0.113.9"), "203.0.113.9");
        assert_eq!(address_bucket(UNKNOWN_ADDRESS), UNKNOWN_ADDRESS);
        assert_eq!(address_bucket("not an address"), UNKNOWN_ADDRESS);
    }

    #[test]
    fn security_headers_are_valid() {
        let mut headers = HeaderMap::new();
        apply_security_headers(&mut headers);
        assert_eq!(headers.get("x-content-type-options").unwrap(), "nosniff");
        assert_eq!(headers.get("x-frame-options").unwrap(), "DENY");
        assert!(headers.contains_key("content-security-policy"));
    }
}
