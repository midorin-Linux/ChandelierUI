use std::time::{SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::error::Error;

#[derive(Debug, Clone, Copy, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    Json,
    /// A chat transcript.
    Md,
}

impl ExportFormat {
    fn extension(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Json => "json",
            Self::Md => "md",
        }
    }

    fn file_prefix(self) -> &'static str {
        match self {
            Self::Csv | Self::Json => "chandelier-analysis",
            Self::Md => "chandelier-chat",
        }
    }
}

/// Saves `contents` as a new file in the Downloads folder and shows it in the file
/// manager. The backend picks the path, so the webview cannot write anywhere else.
/// Returns the saved file's path.
#[tauri::command]
#[specta::specta]
pub async fn export_analysis(
    app: AppHandle,
    format: ExportFormat,
    contents: String,
) -> Result<String, Error> {
    let dir = app
        .path()
        .download_dir()
        .map_err(|_| Error::ExportFailed("Could not locate the Downloads folder."))?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis());
    let path = dir.join(format!(
        "{}-{stamp}.{}",
        format.file_prefix(),
        format.extension()
    ));
    let file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .await;
    let mut file = file.map_err(|_| Error::ExportFailed("Could not create the export file."))?;
    tokio::io::AsyncWriteExt::write_all(&mut file, contents.as_bytes())
        .await
        .map_err(|_| Error::ExportFailed("Could not write the export file."))?;
    let shown = path.clone();
    // The file is saved either way; failing to open the file manager is not an error.
    let _ = tokio::task::spawn_blocking(move || app.opener().reveal_item_in_dir(&shown)).await;
    Ok(path.to_string_lossy().into_owned())
}
