//! The error every command returns. It crosses IPC as `{ kind, message }`, so the
//! webview can tell what went wrong by `kind` and show `message`.

use serde::{Serialize, Serializer};
use specta::{Type, Types, datatype::DataType};

use crate::storage::StorageError;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error("{}", format_keyring_error(.0))]
    Keyring(#[from] keyring::Error),
    #[error("Could not access the system keyring: {0}")]
    KeyringTask(tokio::task::JoinError),
    #[error("{0}")]
    InvalidInput(&'static str),
    #[error("Saved provider presets are invalid: {0}")]
    InvalidPresets(serde_json::Error),
    #[error("Unknown provider preset: {0}")]
    UnknownPreset(String),
    #[error("{0}")]
    Network(&'static str),
    #[error("{0}")]
    Timeout(&'static str),
    #[error("Generation cancelled.")]
    Cancelled,
    /// The provider answered with a non-2xx status; the text names it.
    #[error("{0}")]
    HttpStatus(String),
    /// The provider answered, but not with a valid model list or completion stream.
    #[error("{0}")]
    InvalidResponse(&'static str),
    /// The provider reported an error or refusal inside a well-formed stream.
    #[error("{0}")]
    ProviderReported(&'static str),
    #[error("Could not deliver the chat response to the UI.")]
    Channel,
    #[error("{0}")]
    ResourceMissing(&'static str),
    #[error("{0}")]
    OpenFailed(&'static str),
    #[error("{0}")]
    ExportFailed(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ErrorKind {
    Database,
    NotFound,
    InvalidInput,
    Keyring,
    Preset,
    Network,
    Timeout,
    Cancelled,
    HttpStatus,
    InvalidResponse,
    ProviderError,
    Channel,
    Opener,
    Export,
}

impl Error {
    pub fn kind(&self) -> ErrorKind {
        match self {
            Self::Storage(StorageError::Sqlx(_)) => ErrorKind::Database,
            Self::Storage(StorageError::NotFound(_)) | Self::ResourceMissing(_) => {
                ErrorKind::NotFound
            }
            Self::Storage(StorageError::Invalid(_)) | Self::InvalidInput(_) => {
                ErrorKind::InvalidInput
            }
            Self::Keyring(_) | Self::KeyringTask(_) => ErrorKind::Keyring,
            Self::InvalidPresets(_) | Self::UnknownPreset(_) => ErrorKind::Preset,
            Self::Network(_) => ErrorKind::Network,
            Self::Timeout(_) => ErrorKind::Timeout,
            Self::Cancelled => ErrorKind::Cancelled,
            Self::HttpStatus(_) => ErrorKind::HttpStatus,
            Self::InvalidResponse(_) => ErrorKind::InvalidResponse,
            Self::ProviderReported(_) => ErrorKind::ProviderError,
            Self::Channel => ErrorKind::Channel,
            Self::OpenFailed(_) => ErrorKind::Opener,
            Self::ExportFailed(_) => ErrorKind::Export,
        }
    }

    fn log(&self) {
        let kind = self.kind();
        match self {
            // These messages can quote stored or submitted data (presets with base
            // URLs, session JSON with message text), which must not reach the log.
            Self::InvalidPresets(_) | Self::Storage(StorageError::Invalid(_)) => {
                tracing::warn!(?kind, "command failed")
            }
            // Log the underlying keyring error (never any secret) for troubleshooting.
            Self::Keyring(keyring::Error::NoDefaultStore) => {
                tracing::warn!(
                    ?kind,
                    error = %self,
                    store_status = ?keyring::Entry::store_status(),
                    "command failed"
                )
            }
            Self::Keyring(cause) => {
                tracing::warn!(?kind, error = %self, cause = %cause, "command failed")
            }
            _ => tracing::warn!(?kind, error = %self, "command failed"),
        }
    }
}

fn format_keyring_error(error: &keyring::Error) -> String {
    format_keyring_error_for_os(error, cfg!(target_os = "linux"))
}

pub(crate) fn format_keyring_error_for_os(error: &keyring::Error, is_linux: bool) -> String {
    match error {
        // `keyring` v4 returns `NoDefaultStore` whenever one-time store initialization
        // failed (e.g. no Secret Service daemon over D-Bus on Linux).
        keyring::Error::NoDefaultStore => {
            if is_linux {
                "Could not connect to the system keyring. On Linux, Chandelier UI requires a running Secret Service daemon (such as GNOME Keyring or KWallet).".into()
            } else {
                "Could not initialize the system keyring.".into()
            }
        }
        keyring::Error::NoStorageAccess(_) => {
            if is_linux {
                "Could not access the system keyring. Make sure your Secret Service keyring (such as GNOME Keyring or KWallet) is unlocked and allows access.".into()
            } else {
                "Could not access the system keyring. Make sure it is unlocked and allows access."
                    .into()
            }
        }
        keyring::Error::PlatformFailure(_) => {
            if is_linux {
                "The system keyring failed to respond. Make sure a Secret Service daemon (such as GNOME Keyring or KWallet) is running and unlocked.".into()
            } else {
                format!("Could not access the system keyring: {error}")
            }
        }
        keyring::Error::TooLong(_, limit) => {
            format!("The API key exceeds the system keyring's maximum length ({limit} characters).")
        }
        keyring::Error::BadEncoding(_) => {
            "The stored API key in the system keyring is not valid UTF-8. Replace or remove it in Provider settings.".into()
        }
        keyring::Error::Ambiguous(_) => {
            "Multiple matching API keys were found in the system keyring. Remove duplicate entries for Chandelier UI in your system keyring manager.".into()
        }
        _ => format!("Could not access the system keyring: {error}"),
    }
}

/// The wire shape of `Error`; its sources (`sqlx::Error`, ...) are not `Serialize`.
#[derive(Serialize, Type)]
pub(crate) struct IpcError {
    kind: ErrorKind,
    message: String,
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // Tauri serializes every command error it returns, so this is the one
        // place all of them pass through on their way to the webview.
        self.log();
        IpcError {
            kind: self.kind(),
            message: self.to_string(),
        }
        .serialize(serializer)
    }
}

/// Exported to TypeScript as `IpcError`, the shape `Serialize` produces.
impl Type for Error {
    fn definition(types: &mut Types) -> DataType {
        IpcError::definition(types)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn io_err(message: &str) -> Box<dyn std::error::Error + Send + Sync> {
        Box::new(std::io::Error::other(message))
    }

    #[test]
    fn explains_missing_secret_service_on_linux() {
        let message = format_keyring_error_for_os(&keyring::Error::NoDefaultStore, true);
        assert!(message.contains("Secret Service"), "{message}");
        assert!(message.contains("GNOME Keyring"), "{message}");
        assert!(!message.contains("No default store"), "{message}");

        let non_linux = format_keyring_error_for_os(&keyring::Error::NoDefaultStore, false);
        assert!(non_linux.contains("system keyring"), "{non_linux}");
        assert!(!non_linux.contains("No default store"), "{non_linux}");
    }

    #[test]
    fn explains_locked_or_unreachable_keyring_on_linux() {
        let locked =
            format_keyring_error_for_os(&keyring::Error::NoStorageAccess(io_err("locked")), true);
        assert!(locked.contains("Secret Service"), "{locked}");
        assert!(locked.contains("unlocked"), "{locked}");

        let platform = format_keyring_error_for_os(
            &keyring::Error::PlatformFailure(io_err("dbus offline")),
            true,
        );
        assert!(platform.contains("Secret Service"), "{platform}");
        assert!(platform.contains("running and unlocked"), "{platform}");

        let non_linux_platform = format_keyring_error_for_os(
            &keyring::Error::PlatformFailure(io_err("credman failed")),
            false,
        );
        assert!(
            non_linux_platform.contains("credman failed"),
            "{non_linux_platform}"
        );
    }

    #[test]
    fn formats_other_keyring_variants_and_preserves_error_kind() {
        let too_long = Error::from(keyring::Error::TooLong("password".into(), 2560));
        assert_eq!(too_long.kind(), ErrorKind::Keyring);
        assert!(too_long.to_string().contains("2560"), "{too_long}");

        let bad_utf8 = Error::from(keyring::Error::BadEncoding(vec![0xff]));
        assert_eq!(bad_utf8.kind(), ErrorKind::Keyring);
        assert!(bad_utf8.to_string().contains("UTF-8"), "{bad_utf8}");

        let unsupported = Error::from(keyring::Error::NotSupportedByStore("read-only".into()));
        assert_eq!(unsupported.kind(), ErrorKind::Keyring);
        assert!(
            unsupported.to_string().contains("read-only"),
            "{unsupported}"
        );
    }
}
