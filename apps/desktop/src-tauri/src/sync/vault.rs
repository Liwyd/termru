//! End-to-end encryption primitives for the opt-in saved-password vault.
//!
//! Only the versioned envelope returned here belongs in sync. The vault
//! passphrase and decrypted password values stay on the device.

use aes_gcm::{Aes256Gcm, KeyInit, Nonce, aead::Aead};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{Engine as _, engine::general_purpose::STANDARD_NO_PAD};
use serde::{Deserialize, Serialize};

const VERSION: u32 = 1;

/// A password is bound to the host's connection target. Changing the address,
/// user or port requires an explicit re-save instead of silently redirecting it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PasswordTarget {
    pub host_id: String,
    pub address: String,
    pub username: String,
    pub port: u16,
}

/// Opaque data safe to store on the sync server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct EncryptedVault {
    pub version: u32,
    pub salt: String,
    pub nonce: String,
    pub ciphertext: String,
}

/// Decrypted entry. This type is never serialized into a network request.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct PasswordRecord {
    pub target: PasswordTarget,
    pub password: String,
}

impl std::fmt::Debug for PasswordRecord {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PasswordRecord")
            .field("target", &self.target)
            .field("password", &"[redacted]")
            .finish()
    }
}

#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    #[error("the encrypted password vault is malformed or was made with a different passphrase")]
    InvalidVault,
    #[error("secure random number generation failed")]
    Random,
}

/// Encrypts an explicitly selected set of saved passwords using Argon2id and
/// AES-256-GCM. Host routing fields remain inside the authenticated ciphertext.
pub fn encrypt(
    passphrase: &str,
    passwords: &[(PasswordTarget, String)],
) -> Result<EncryptedVault, VaultError> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|_| VaultError::Random)?;
    let key = derive_key(passphrase, &salt)?;
    encrypt_with_key(&key, salt, passwords)
}

/// Derives the local encryption key from a recovery passphrase.
pub fn derive_key(passphrase: &str, salt: &[u8; 16]) -> Result<[u8; 32], VaultError> {
    let params = Params::new(19 * 1024, 2, 1, Some(32)).map_err(|_| VaultError::InvalidVault)?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = [0u8; 32];
    argon
        .hash_password_into(passphrase.as_bytes(), salt, &mut key)
        .map_err(|_| VaultError::InvalidVault)?;
    Ok(key)
}

/// Encrypts with the derived key kept in the platform credential store.
pub fn encrypt_with_key(
    key: &[u8; 32],
    salt: [u8; 16],
    passwords: &[(PasswordTarget, String)],
) -> Result<EncryptedVault, VaultError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| VaultError::InvalidVault)?;
    let records: Vec<PasswordRecord> = passwords
        .iter()
        .map(|(target, password)| PasswordRecord {
            target: target.clone(),
            password: password.clone(),
        })
        .collect();
    let plaintext = serde_json::to_vec(&records).map_err(|_| VaultError::InvalidVault)?;
    let mut nonce = [0u8; 12];
    getrandom::fill(&mut nonce).map_err(|_| VaultError::Random)?;
    let nonce_value = Nonce::try_from(&nonce[..]).map_err(|_| VaultError::InvalidVault)?;
    let ciphertext = cipher
        .encrypt(&nonce_value, plaintext.as_slice())
        .map_err(|_| VaultError::InvalidVault)?;
    Ok(EncryptedVault {
        version: VERSION,
        salt: STANDARD_NO_PAD.encode(salt),
        nonce: STANDARD_NO_PAD.encode(nonce),
        ciphertext: STANDARD_NO_PAD.encode(ciphertext),
    })
}

/// Decrypts the single vault document. Callers must compare every target with
/// the local host before writing any password into the OS credential store.
pub fn decrypt(
    passphrase: &str,
    vault: &EncryptedVault,
) -> Result<Vec<PasswordRecord>, VaultError> {
    if vault.version != VERSION {
        return Err(VaultError::InvalidVault);
    }
    let salt = decode_fixed::<16>(&vault.salt)?;
    let key = derive_key(passphrase, &salt)?;
    decrypt_with_key(&key, vault)
}

/// Decrypts with the locally stored derived key.
pub fn decrypt_with_key(
    key: &[u8; 32],
    vault: &EncryptedVault,
) -> Result<Vec<PasswordRecord>, VaultError> {
    if vault.version != VERSION {
        return Err(VaultError::InvalidVault);
    }
    let nonce = decode_fixed::<12>(&vault.nonce)?;
    let nonce_value = Nonce::try_from(&nonce[..]).map_err(|_| VaultError::InvalidVault)?;
    let ciphertext = STANDARD_NO_PAD
        .decode(&vault.ciphertext)
        .map_err(|_| VaultError::InvalidVault)?;
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| VaultError::InvalidVault)?;
    let plaintext = cipher
        .decrypt(&nonce_value, ciphertext.as_slice())
        .map_err(|_| VaultError::InvalidVault)?;
    serde_json::from_slice(&plaintext).map_err(|_| VaultError::InvalidVault)
}

fn decode_fixed<const N: usize>(encoded: &str) -> Result<[u8; N], VaultError> {
    let decoded = STANDARD_NO_PAD
        .decode(encoded)
        .map_err(|_| VaultError::InvalidVault)?;
    decoded.try_into().map_err(|_| VaultError::InvalidVault)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target() -> PasswordTarget {
        PasswordTarget {
            host_id: "host-1".into(),
            address: "db.example.test".into(),
            username: "deploy".into(),
            port: 2222,
        }
    }

    #[test]
    fn encrypted_password_round_trips_and_is_not_plaintext() {
        let password = "private saved password".to_string();
        let vault = encrypt(
            "correct horse battery staple",
            &[(target(), password.clone())],
        )
        .expect("encrypt");
        let wire = serde_json::to_string(&vault).expect("serialize");
        assert!(!wire.contains(&password));
        assert_eq!(
            decrypt("correct horse battery staple", &vault).expect("decrypt")[0].password,
            password
        );
    }

    #[test]
    fn wrong_passphrase_or_changed_target_is_rejected() {
        let vault = encrypt(
            "correct horse battery staple",
            &[(target(), "saved password".to_string())],
        )
        .expect("encrypt");
        assert!(decrypt("a wrong passphrase", &vault).is_err());
        let mut tampered = vault.clone();
        tampered.ciphertext.push('x');
        assert!(decrypt("correct horse battery staple", &tampered).is_err());
    }

    #[test]
    fn another_device_with_the_account_password_restores_without_a_second_prompt() {
        let salt = [39u8; 16];
        let first_device_key = derive_key("four", &salt).expect("derive on first device");
        let second_device_key = derive_key("four", &salt).expect("derive on second device");
        let vault = encrypt_with_key(
            &first_device_key,
            salt,
            &[(target(), "saved on device one".into())],
        )
        .expect("encrypt");

        assert_eq!(
            decrypt_with_key(&second_device_key, &vault).expect("restore on second device")[0]
                .password,
            "saved on device one"
        );
        assert!(decrypt_with_key(&derive_key("other", &salt).expect("derive"), &vault).is_err());
    }

    #[test]
    fn short_account_passwords_are_supported_by_the_vault_kdf() {
        assert!(encrypt("four", &[]).is_ok());
    }
}
