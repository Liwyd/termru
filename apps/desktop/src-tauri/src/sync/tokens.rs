//! Storage of the sync tokens.
//!
//! The tokens are credentials: they live in the OS credential store, never in
//! the local database, never in the sync payload and never in a log.

#[cfg(not(target_os = "android"))]
use keyring::{Entry, Error as KeyringError};
#[cfg(target_os = "android")]
use keyring_core::{Entry, Error as KeyringError};

use crate::app_error::CommandError;
use crate::secrets::SERVICE;
use crate::sync::client::AuthResponse;

/// The credential-store entry that holds the tokens.
const ENTRY: &str = "sync/tokens";

/// Where the sync tokens are kept.
pub trait TokenStorage: Send + Sync {
    /// Loads the tokens. `None` means "not stored".
    fn get(&self) -> Option<AuthResponse>;

    /// Stores the tokens.
    fn set(&self, tokens: &AuthResponse) -> Result<(), CommandError>;

    /// Removes the stored tokens.
    fn delete(&self) -> Result<(), CommandError>;
}

/// Reads and writes the sync tokens in the OS credential store.
pub struct KeyringTokens {
    entry: String,
}

impl Default for KeyringTokens {
    fn default() -> Self {
        Self {
            entry: ENTRY.to_string(),
        }
    }
}

impl TokenStorage for KeyringTokens {
    fn get(&self) -> Option<AuthResponse> {
        let entry = Entry::new(SERVICE, &self.entry).ok()?;
        let json = entry.get_password().ok()?;
        serde_json::from_str(&json).ok()
    }

    fn set(&self, tokens: &AuthResponse) -> Result<(), CommandError> {
        let json = serde_json::to_string(tokens)
            .map_err(|error| CommandError::new(format!("could not encode the tokens: {error}")))?;
        let entry = Entry::new(SERVICE, &self.entry).map_err(keyring_error)?;
        entry.set_password(&json).map_err(keyring_error)
    }

    fn delete(&self) -> Result<(), CommandError> {
        let entry = Entry::new(SERVICE, &self.entry).map_err(keyring_error)?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(KeyringError::NoEntry) => Ok(()),
            Err(error) => Err(keyring_error(error)),
        }
    }
}

/// Keeps the tokens in memory. Used by the tests; never used in the app.
#[derive(Debug, Default)]
pub struct MemoryTokens {
    tokens: std::sync::Mutex<Option<AuthResponse>>,
}

impl MemoryTokens {
    /// An empty store.
    pub fn new() -> Self {
        Self::default()
    }
}

impl TokenStorage for MemoryTokens {
    fn get(&self) -> Option<AuthResponse> {
        self.tokens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn set(&self, tokens: &AuthResponse) -> Result<(), CommandError> {
        let mut guard = self
            .tokens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = Some(tokens.clone());
        Ok(())
    }

    fn delete(&self) -> Result<(), CommandError> {
        let mut guard = self
            .tokens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *guard = None;
        Ok(())
    }
}

/// Maps a keyring error into an actionable message (never leaks a token).
fn keyring_error(error: KeyringError) -> CommandError {
    match error {
        KeyringError::NoEntry => CommandError::new("no stored sync credentials"),
        KeyringError::NoStorageAccess(_) => CommandError::new(
            "no system credential store is available on this machine; \
             the sync tokens can not be stored",
        ),
        KeyringError::PlatformFailure(error) => {
            CommandError::new(format!("the system credential store failed: {error}"))
        }
        KeyringError::BadEncoding(_) => {
            CommandError::new("the credential store returned unreadable sync credentials")
        }
        other => CommandError::new(format!("credential store error: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use uuid::Uuid;

    fn tokens() -> AuthResponse {
        AuthResponse {
            user_id: Uuid::nil(),
            device_id: Uuid::nil(),
            access_token: "access-token-for-test".to_string(),
            refresh_token: "refresh-token-for-test".to_string(),
            access_expires_at: Utc::now(),
            refresh_expires_at: Utc::now(),
        }
    }

    #[test]
    fn native_token_storage_uses_an_isolated_test_entry() {
        let test_store = KeyringTokens {
            entry: format!("test/sync/tokens/{}", Uuid::new_v4()),
        };
        assert!(test_store.get().is_none());
        if !crate::secrets::SecretStore::available() {
            eprintln!("SKIPPED: no system credential store is available on this machine");
            return;
        }

        test_store.delete().expect("delete absent test credentials");
        test_store.set(&tokens()).expect("store test credentials");
        let stored = test_store.get();
        test_store.delete().expect("delete test credentials");
        assert_eq!(
            stored.expect("test credentials persisted").access_token,
            "access-token-for-test"
        );
        assert!(test_store.get().is_none());
    }

    #[test]
    fn the_memory_store_keeps_the_tokens() {
        let store = MemoryTokens::new();
        assert!(store.get().is_none());
        store.set(&tokens()).expect("store the tokens");
        assert_eq!(
            store.get().expect("the tokens").access_token,
            "access-token-for-test"
        );
        store.delete().expect("delete the tokens");
        assert!(store.get().is_none());
    }
}
