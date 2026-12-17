//! Open-source Linux desktop shell for Colympus (AlwaysUnlocked at $0).

use character_kit_core::entitlements::EntitlementsMode;
use tauri::{
    Manager, WindowEvent,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_character_kit::PluginConfig;

pub const APP_IDENTIFIER: &str = "org.coloradostartups.colympus.oss";
pub const BYOK_KEY_NAMES: &[&str] = &[
    "anthropic_api_key",
    "openai_api_key",
    "gemini_api_key",
    "openrouter_api_key",
];

/// Builds the OSS Linux `PluginConfig` with all characters unlocked and write-only BYOK keys.
pub fn build_plugin_config() -> PluginConfig {
    let mut config = PluginConfig::new("Colympus", APP_IDENTIFIER);
    config.entitlements_mode = EntitlementsMode::AlwaysUnlocked;
    config.writable_secrets = BYOK_KEY_NAMES.iter().map(|s| (*s).to_owned()).collect();
    config.readable_secrets = Vec::new();
    config.approval_path = String::from("approve.html");
    config.user_agent = String::from("colympus-oss/1.0.0");
    config
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let plugin = tauri_plugin_character_kit::init(build_plugin_config())
        .expect("Invalid Colympus plugin configuration");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(plugin)
        .setup(|app| {
            let open = MenuItem::with_id(app, "open", "Open Colympus", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Colympus", true, None::<&str>)?;
            let mut tray = TrayIconBuilder::with_id("colympus")
                .tooltip("Colympus Coworking Space")
                .menu(&Menu::with_items(app, &[&open, &quit])?)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == "main"
            {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("Colympus OSS could not start");

    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event
            && let Some(w) = app.get_webview_window("main")
        {
            let _ = w.show();
            let _ = w.set_focus();
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use character_kit_core::secrets::MemoryStore;
    use std::sync::Arc;
    use tauri_plugin_character_kit::PluginState;

    #[test]
    fn oss_plugin_config_unlocks_all_and_keeps_byok_keys_write_only() {
        let cfg = build_plugin_config();
        assert_eq!(cfg.entitlements_mode, EntitlementsMode::AlwaysUnlocked);
        assert!(cfg.readable_secrets.is_empty());
        assert_eq!(cfg.writable_secrets.len(), 4);
        let state = PluginState::with_shared_store(cfg, Arc::new(MemoryStore::new())).unwrap();
        let snap = state.current_entitlements().unwrap();
        assert!(snap.full_team);
    }
}
