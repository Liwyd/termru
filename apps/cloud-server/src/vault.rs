//! Account-scoped storage for opaque, end-to-end encrypted password vaults.

use base64::Engine;
use base64::engine::general_purpose::STANDARD_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{ApiError, ApiResult};

pub const MAX_VAULT_BYTES: usize = 256 * 1024;

/// Wire shape accepted by the server. The server validates the envelope only;
/// it never receives a key and never parses the encrypted plaintext.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EncryptedVault {
    pub version: u8,
    pub salt: String,
    pub nonce: String,
    pub ciphertext: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct VaultResponse {
    pub enabled: bool,
    pub revision: Option<i64>,
    pub payload: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct PutVaultResponse {
    pub revision: i64,
}

/// Checks envelope structure and the serialized size without decrypting it.
pub fn validate_payload(payload: &Value) -> ApiResult<()> {
    let bytes = serde_json::to_vec(payload)
        .map_err(|_| ApiError::BadRequest("the encrypted vault payload is invalid".into()))?;
    if bytes.len() > MAX_VAULT_BYTES {
        return Err(ApiError::PayloadTooLarge(format!(
            "the encrypted vault may not exceed {} KiB",
            MAX_VAULT_BYTES / 1024
        )));
    }
    let vault: EncryptedVault = serde_json::from_value(payload.clone())
        .map_err(|_| ApiError::BadRequest("the encrypted vault envelope is malformed".into()))?;
    if vault.version != 1
        || !is_canonical_base64(&vault.salt, 16)
        || !is_canonical_base64(&vault.nonce, 12)
        || !is_valid_ciphertext(&vault.ciphertext)
    {
        return Err(ApiError::BadRequest(
            "the encrypted vault envelope is malformed".into(),
        ));
    }
    Ok(())
}

fn is_canonical_base64(value: &str, exact_len: usize) -> bool {
    STANDARD_NO_PAD
        .decode(value)
        .is_ok_and(|decoded| decoded.len() == exact_len && STANDARD_NO_PAD.encode(decoded) == value)
}

fn is_valid_ciphertext(value: &str) -> bool {
    STANDARD_NO_PAD
        .decode(value)
        .is_ok_and(|decoded| decoded.len() >= 16 && STANDARD_NO_PAD.encode(decoded) == value)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> Value {
        serde_json::json!({
            "version": 1,
            "salt": STANDARD_NO_PAD.encode([1_u8; 16]),
            "nonce": STANDARD_NO_PAD.encode([2_u8; 12]),
            "ciphertext": STANDARD_NO_PAD.encode([3_u8; 32])
        })
    }

    #[test]
    fn accepts_the_supported_opaque_envelope() {
        validate_payload(&payload()).expect("valid encrypted envelope");
    }

    #[test]
    fn rejects_bad_version_lengths_padding_and_unknown_fields() {
        let mut value = payload();
        value["version"] = Value::from(2);
        assert!(validate_payload(&value).is_err());
        let mut value = payload();
        value["salt"] = Value::from("AA==");
        assert!(validate_payload(&value).is_err());
        let mut value = payload();
        value["nonce"] = Value::from(STANDARD_NO_PAD.encode([2_u8; 8]));
        assert!(validate_payload(&value).is_err());
        let mut value = payload();
        value["unexpected"] = Value::from("secret");
        assert!(validate_payload(&value).is_err());
    }

    #[test]
    fn rejects_payloads_over_256_kib() {
        let mut value = payload();
        value["ciphertext"] = Value::from(STANDARD_NO_PAD.encode(vec![4_u8; MAX_VAULT_BYTES]));
        assert!(matches!(
            validate_payload(&value),
            Err(ApiError::PayloadTooLarge(_))
        ));
    }
}
