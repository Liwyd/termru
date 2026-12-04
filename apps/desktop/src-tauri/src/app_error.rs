use serde::Serialize;
use termru_core::error::CoreError;
use termru_ssh::{SftpError, SshError};
use termru_store::StoreError;

/// Error type returned from Tauri commands. Message-first: it is shown
/// directly in the UI, so it must be actionable and must never contain
/// secret material.
#[derive(Debug, Clone, Serialize)]
pub struct CommandError {
    pub message: String,
    /// A stable name of the failure for the commands whose caller branches
    /// on it (a file that already exists is a question, not an error).
    /// Absent for every other command, which keeps their JSON as it was.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl CommandError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
        }
    }

    pub fn with_code(code: &str, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some(code.to_string()),
        }
    }

    pub fn not_found(what: &str, id: &str) -> Self {
        Self::new(format!("no {what} with id {id}"))
    }
}

impl std::fmt::Display for CommandError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CommandError {}

impl From<CoreError> for CommandError {
    fn from(error: CoreError) -> Self {
        Self::new(error.to_string())
    }
}

impl From<StoreError> for CommandError {
    fn from(error: StoreError) -> Self {
        Self::new(error.to_string())
    }
}

impl From<SshError> for CommandError {
    fn from(error: SshError) -> Self {
        Self::new(error.to_string())
    }
}

#[cfg(not(target_os = "android"))]
impl From<termru_pty::PtyError> for CommandError {
    fn from(error: termru_pty::PtyError) -> Self {
        Self::new(error.to_string())
    }
}

impl From<SftpError> for CommandError {
    fn from(error: SftpError) -> Self {
        Self::with_code(error.code(), error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plain_error_serializes_as_it_always_did() {
        let json = serde_json::to_string(&CommandError::new("nope")).expect("json");
        assert_eq!(json, r#"{"message":"nope"}"#);
    }

    #[test]
    fn a_file_error_carries_its_code() {
        let error = CommandError::from(SftpError::Exists {
            path: "/home/ops/a.txt".into(),
            is_dir: false,
        });
        let json = serde_json::to_string(&error).expect("json");
        assert_eq!(
            json,
            r#"{"message":"/home/ops/a.txt already exists","code":"exists"}"#
        );
    }
}
