fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new()
                .commands(&["wire_hermes_config", "legallas_bundle_status"]),
        ),
    )
    .expect("failed to run tauri-build");
}
