//! Open-source Linux desktop shell for Colympus (AlwaysUnlocked at $0).

mod ai_clients_generated;
pub mod ai_connect;
pub mod folder_sync;
pub mod hermes;
pub mod pq_room;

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
pub const LEGALLAS_ROOM_SECRET_KEYS: &[&str] = &[
    "RESEND_API_KEY",
    "OAUTH_STATE_SECRET",
    "GOOGLE_OAUTH_CLIENT_ID",
    "GOOGLE_OAUTH_CLIENT_SECRET",
    "MICROSOFT_OAUTH_CLIENT_ID",
    "MICROSOFT_OAUTH_CLIENT_SECRET",
    "APPLE_CLIENT_ID",
    "APPLE_TEAM_ID",
    "APPLE_KEY_ID",
    "APPLE_PRIVATE_KEY",
    "GITHUB_OAUTH_CLIENT_ID",
    "GITHUB_OAUTH_CLIENT_SECRET",
    "LINKEDIN_OAUTH_CLIENT_ID",
    "LINKEDIN_OAUTH_CLIENT_SECRET",
];
pub const LEGALLAS_BUNDLE_KEYS: &[&str] = &["legallas_web", "legallas_mcp", "legallas_backup"];

/// Attaches the Cloudflare PKCE OAuth provider only when a non-empty public client ID is provided.
pub fn configure_cf_provider_from_env(config: &mut PluginConfig, client_id: Option<&str>) {
    if let Some(clean) = client_id.map(str::trim).filter(|s| !s.is_empty()) {
        config.cf_provider = Some(character_kit_core::oauth::Provider::cloudflare(clean));
    }
}

/// Attaches the Hugging Face PKCE OAuth provider only when a non-empty public client ID is provided.
pub fn configure_hf_provider_from_env(config: &mut PluginConfig, client_id: Option<&str>) {
    if let Some(clean) = client_id.map(str::trim).filter(|s| !s.is_empty()) {
        config.hf_provider = Some(character_kit_core::oauth::Provider::huggingface(clean));
    }
}

/// Loads optional verified LG-3 Worker bundle JSON files (`web.bundle.json`, `mcp.bundle.json`,
/// optional `backup.bundle.json`) from a configured local directory without hardcoding artifacts.
/// Only files passing `character_kit_core::bundle::Bundle::from_json` are accepted.
pub fn configure_legallas_bundles_from_dir(
    config: &mut PluginConfig,
    dir: Option<&std::path::Path>,
) {
    let Some(base_dir) = dir else {
        return;
    };
    for (bundle_key, filename) in [
        ("legallas_web", "web.bundle.json"),
        ("legallas_mcp", "mcp.bundle.json"),
        ("legallas_backup", "backup.bundle.json"),
    ] {
        let path = base_dir.join(filename);
        if let Ok(raw) = std::fs::read_to_string(&path)
            && !raw.trim().is_empty()
            && character_kit_core::bundle::Bundle::from_json(&raw).is_ok()
        {
            config.bundles.insert(bundle_key.to_owned(), raw);
        }
    }
}

pub mod legallas_bundles {
    use tauri::{Runtime, State, WebviewWindow};
    use tauri_plugin_character_kit::PluginState;

    /// Reports which optional LG-3 Worker bundles are loaded into native `PluginConfig.bundles` (booleans only).
    #[tauri::command]
    pub fn legallas_bundle_status<R: Runtime>(
        window: WebviewWindow<R>,
        state: State<'_, PluginState>,
    ) -> Result<serde_json::Value, String> {
        if window.label() != "main" {
            return Err(String::from(
                "legallas_bundle_status may only be invoked from the main window",
            ));
        }
        Ok(serde_json::json!({
            "web": state.config.bundles.contains_key("legallas_web"),
            "mcp": state.config.bundles.contains_key("legallas_mcp"),
            "backup": state.config.bundles.contains_key("legallas_backup"),
        }))
    }
}

/// Builds the OSS Linux `PluginConfig` with all characters unlocked and write-only secrets.
pub fn build_plugin_config() -> PluginConfig {
    let mut config = PluginConfig::new("Colympus", APP_IDENTIFIER);
    config.entitlements_mode = EntitlementsMode::AlwaysUnlocked;
    config.writable_secrets = BYOK_KEY_NAMES
        .iter()
        .chain(LEGALLAS_ROOM_SECRET_KEYS.iter())
        .map(|s| (*s).to_owned())
        .collect();
    config.readable_secrets = Vec::new();
    config.allowed_save_extensions = vec![
        String::from("zip"),
        String::from("json"),
        String::from("md"),
    ];
    let cf_client_id = std::env::var("COLYMPUS_CLOUDFLARE_OAUTH_CLIENT_ID")
        .ok()
        .or_else(|| option_env!("COLYMPUS_CLOUDFLARE_OAUTH_CLIENT_ID").map(str::to_owned));
    configure_cf_provider_from_env(&mut config, cf_client_id.as_deref());
    let hf_client_id = std::env::var("COLYMPUS_HF_OAUTH_CLIENT_ID")
        .ok()
        .or_else(|| option_env!("COLYMPUS_HF_OAUTH_CLIENT_ID").map(str::to_owned));
    configure_hf_provider_from_env(&mut config, hf_client_id.as_deref());
    let bundle_dir = std::env::var_os("COLYMPUS_LEGALLAS_BUNDLE_DIR").map(std::path::PathBuf::from);
    configure_legallas_bundles_from_dir(&mut config, bundle_dir.as_deref());
    config.approval_path = String::from("approve.html");
    config.user_agent = String::from("colympus-oss/1.3.0");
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
        .invoke_handler(tauri::generate_handler![
            hermes::wire_hermes_config,
            legallas_bundles::legallas_bundle_status,
            pq_room::legallas_configure_pq_room,
            pq_room::legallas_pq_room_status,
            pq_room::legallas_clear_pq_room,
            folder_sync::legallas_sync_pick_folder,
            folder_sync::legallas_sync_configure,
            folder_sync::legallas_sync_set_token,
            folder_sync::legallas_sync_has_token,
            folder_sync::legallas_sync_delete_token,
            folder_sync::legallas_sync_migrate_token,
            folder_sync::legallas_sync_status,
            folder_sync::legallas_sync_run,
            folder_sync::legallas_sync_list_logs,
            ai_connect::detect_ai_clients,
            ai_connect::wire_ai_client_config
        ])
        .setup(|app| {
            pq_room::hydrate_pq_room_on_startup(app.handle());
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

    app.run(|_, _| {});
}

#[cfg(test)]
mod tests {
    use super::*;
    use character_kit_core::secrets::MemoryStore;
    use std::sync::Arc;
    use tauri_plugin_character_kit::PluginState;

    #[test]
    fn oss_plugin_config_unlocks_all_and_keeps_secrets_write_only() {
        let cfg = build_plugin_config();
        assert_eq!(cfg.entitlements_mode, EntitlementsMode::AlwaysUnlocked);
        assert!(cfg.readable_secrets.is_empty());
        assert!(cfg.allowed_save_extensions.iter().any(|ext| ext == "md"));
        assert_eq!(cfg.writable_secrets.len(), 18);
        for generated in [
            "PQ_SIGNING_SEED_V2",
            "PQ_KEM_PRIVATE_SEED_V1",
            "PASSWORD_PEPPER",
            "PQ_VERIFY_KEYS_V2",
        ] {
            assert!(!cfg.writable_secrets.iter().any(|k| k == generated));
            assert!(!cfg.readable_secrets.iter().any(|k| k == generated));
        }
        assert_eq!(LEGALLAS_BUNDLE_KEYS.len(), 3);
        let state = PluginState::with_shared_store(cfg, Arc::new(MemoryStore::new())).unwrap();
        let snap = state.current_entitlements().unwrap();
        assert!(snap.full_team);
    }

    #[test]
    fn cf_provider_is_configured_only_for_non_empty_client_id() {
        let mut cfg = PluginConfig::new("Colympus", APP_IDENTIFIER);
        configure_cf_provider_from_env(&mut cfg, None);
        assert!(cfg.cf_provider.is_none());
        configure_cf_provider_from_env(&mut cfg, Some("   "));
        assert!(cfg.cf_provider.is_none());
        configure_cf_provider_from_env(&mut cfg, Some("example-public-client-id"));
        let provider = cfg.cf_provider.expect("cf_provider must be set for non-empty ID");
        assert_eq!(provider.client_id, "example-public-client-id");
    }

    #[test]
    fn hf_provider_is_configured_only_for_non_empty_client_id() {
        let mut cfg = PluginConfig::new("Colympus", APP_IDENTIFIER);
        configure_hf_provider_from_env(&mut cfg, None);
        assert!(cfg.hf_provider.is_none());
        configure_hf_provider_from_env(&mut cfg, Some("   "));
        assert!(cfg.hf_provider.is_none());
        configure_hf_provider_from_env(&mut cfg, Some("example-hf-public-client-id"));
        let provider = cfg.hf_provider.expect("hf_provider must be set for non-empty ID");
        assert_eq!(provider.client_id, "example-hf-public-client-id");
    }

    #[test]
    fn bundles_loader_ignores_missing_or_invalid_files_and_accepts_valid_bundles() {
        let mut cfg = PluginConfig::new("Colympus", APP_IDENTIFIER);
        configure_legallas_bundles_from_dir(&mut cfg, None);
        assert!(cfg.bundles.is_empty());

        let tmp = std::env::temp_dir().join(format!(
            "colympus-bundles-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        // Invalid stub JSON must be rejected at load time.
        std::fs::write(tmp.join("web.bundle.json"), "{}").unwrap();
        std::fs::write(tmp.join("mcp.bundle.json"), "not-json").unwrap();
        configure_legallas_bundles_from_dir(&mut cfg, Some(&tmp));
        assert!(cfg.bundles.is_empty());

        let sample_js = b"export default { fetch() { return new Response('ok'); } };";
        let mut valid_bundle = character_kit_core::bundle::Bundle {
            main_module: String::from("index.mjs"),
            modules: vec![character_kit_core::bundle::Module {
                name: String::from("index.mjs"),
                content_type: String::from("application/javascript+module"),
                content_base64: String::from(
                    "ZXhwb3J0IGRlZmF1bHQgeyBmZXRjaCgpIHsgcmV0dXJuIG5ldyBSZXNwb25zZSgnb2snKTsgfSB9Ow==",
                ),
                sha256: character_kit_core::bundle::sha256_hex(sample_js),
            }],
            metadata: serde_json::json!({
                "main_module": "index.mjs",
                "compatibility_date": "2026-01-01"
            }),
            migrations: Vec::new(),
            manifest_sha256: String::new(),
        };
        valid_bundle.manifest_sha256 = valid_bundle.expected_manifest_sha256();
        let valid_json = serde_json::to_string(&valid_bundle).unwrap();
        std::fs::write(tmp.join("web.bundle.json"), &valid_json).unwrap();
        std::fs::write(tmp.join("mcp.bundle.json"), &valid_json).unwrap();
        configure_legallas_bundles_from_dir(&mut cfg, Some(&tmp));
        assert_eq!(cfg.bundles.len(), 2);
        assert!(cfg.bundles.contains_key("legallas_web"));
        assert!(cfg.bundles.contains_key("legallas_mcp"));
        assert!(!cfg.bundles.contains_key("legallas_backup"));
        std::fs::remove_dir_all(&tmp).unwrap();
    }
}
