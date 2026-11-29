use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::error::Error;

const LICENSES_FILE: &str = "THIRD_PARTY_LICENSES.txt";

/// Reveals the bundled third-party licenses file in the system file manager.
#[tauri::command]
#[specta::specta]
pub async fn reveal_third_party_licenses(app: AppHandle) -> Result<(), Error> {
    let path = app
        .path()
        .resource_dir()
        .map_err(|_| Error::ResourceMissing("Could not locate the app resource directory."))?
        .join(LICENSES_FILE);
    if !path.is_file() {
        return Err(Error::ResourceMissing(
            "Third-party license notices are not bundled in this build.",
        ));
    }
    tokio::task::spawn_blocking(move || app.opener().reveal_item_in_dir(&path))
        .await
        .map_err(|_| Error::OpenFailed("Could not open the file manager."))?
        .map_err(|_| {
            Error::OpenFailed(
                "Could not open the file manager to show the third-party licenses file.",
            )
        })
}
