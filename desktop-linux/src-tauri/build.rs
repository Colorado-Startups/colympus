fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "wire_hermes_config",
                "legallas_bundle_status",
                "legallas_configure_pq_room",
                "legallas_pq_room_status",
                "legallas_clear_pq_room",
                "legallas_sync_pick_folder",
                "legallas_sync_configure",
                "legallas_sync_set_token",
                "legallas_sync_has_token",
                "legallas_sync_delete_token",
                "legallas_sync_migrate_token",
                "legallas_sync_status",
                "legallas_sync_run",
                "legallas_sync_list_logs",
                "detect_ai_clients",
                "wire_ai_client_config",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}
