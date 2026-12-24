//! MarginS desktop shell: Tauri 2 commands, preview worker, batch export and
//! template/state persistence.

mod commands;
mod export;
mod import;
mod preview;
mod state;
mod templates;

pub use state::AppState;

use std::io;
use tauri::Manager;

pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .with_target(false)
        .try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // Explicitly apply the embedded app icon to the main window so the
            // title bar / taskbar stay in sync with the EXE and installer icon.
            if let Some(window) = app.get_webview_window("main") {
                match tauri::image::Image::from_app_icon_resource(256) {
                    Ok(icon) => {
                        if let Err(e) = window.set_icon(icon) {
                            tracing::warn!(error = %e, "failed to set window icon");
                        }
                    }
                    Err(e) => tracing::warn!(error = %e, "failed to load embedded app icon"),
                }
            }
            let state = AppState::new(app.handle().clone()).map_err(|e| {
                Box::new(io::Error::new(io::ErrorKind::Other, e)) as Box<dyn std::error::Error>
            })?;
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_fonts,
            commands::get_app_info,
            commands::render_preview,
            commands::import_paths,
            commands::get_thumbnail,
            commands::get_photo_info,
            commands::forget_photo,
            commands::export_photos,
            commands::cancel_export,
            commands::list_templates,
            commands::get_template_preview,
            commands::save_user_template,
            commands::delete_user_template,
            commands::rename_user_template,
            commands::import_template_files,
            commands::export_template_file,
            commands::load_state_file,
            commands::save_state_file,
            commands::open_folder,
            commands::reveal_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MarginS");
}
