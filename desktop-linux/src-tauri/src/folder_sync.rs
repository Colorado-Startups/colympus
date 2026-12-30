//! Non-destructive cloud-drive folder sync (iCloud Drive, OneDrive, Google Drive, Local),
//! daily tamper-evident preservation logs, and OS Keychain scoped sync credential custody.
//!
//! Safety guarantees:
//! - Original files inside the watched folder are opened read-only and NEVER modified, moved,
//!   renamed, or deleted. Every run computes SHA-256 before and after and records the match.
//! - Daily preservation logs (`YYYY-MM-DD.jsonl`) are written OUTSIDE the watched folder with
//!   mode `0600` (dir `0700`) and SHA-256 hash chaining.
//! - Scoped sync bearer tokens (`lgsync_...`) stay strictly inside OS Keychain and native Rust
//!   memory (`Zeroizing<String>`). Only boolean presence and an 8-hex SHA-256 fingerprint prefix
//!   ever cross IPC.
//! - Symlinks at the root, any ancestor, or any traversed entry are refused unconditionally.

use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use character_kit_core::{
    files::write_atomic,
    secrets::SecretStore,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};
use tauri_plugin_character_kit::keyring_store::KeyringStore;
use tauri_plugin_dialog::DialogExt;
use zeroize::Zeroizing;

use crate::{APP_IDENTIFIER, pq_room::validate_buyer_room_origin};

pub const FOLDER_SYNC_CONFIG_SCHEMA: &str = "colorado-startups.colympus-folder-sync/v1";
pub const PRESERVATION_LOG_SCHEMA: &str = "colorado-startups.legallas-preservation-log/v1";
pub const FOLDER_SYNC_CONFIG_FILENAME: &str = "legallas-folder-sync.json";
pub const PRESERVATION_LOGS_DIR: &str = "preservation-logs";
pub const MAX_SYNC_DEPTH: usize = 20;
pub const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SCAN_TEXT_BYTES: u64 = 4 * 1024 * 1024;
const SYNC_HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const SYNC_DEVICE_NAME: &str = "colympus-desktop";
const SYNC_RECORD_BATCH: usize = 100;

/// Supported cloud-drive providers for non-destructive folder sync.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CloudDriveProvider {
    Icloud,
    Onedrive,
    GoogleDrive,
    Local,
}

impl CloudDriveProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Icloud => "icloud",
            Self::Onedrive => "onedrive",
            Self::GoogleDrive => "google_drive",
            Self::Local => "local",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "icloud" | "icloud_drive" => Some(Self::Icloud),
            "onedrive" | "one_drive" => Some(Self::Onedrive),
            "google_drive" | "googledrive" | "gdrive" => Some(Self::GoogleDrive),
            "local" => Some(Self::Local),
            _ => None,
        }
    }
}

/// Detects cloud drive provider from a filesystem path across macOS, Windows, and Linux.
pub fn detect_cloud_drive_provider(path: &Path) -> CloudDriveProvider {
    let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    if norm.contains("library/mobile documents/com~apple~clouddocs")
        || norm.contains("/iclouddrive")
        || norm.contains("/icloud drive")
        || norm.ends_with("icloud drive")
    {
        return CloudDriveProvider::Icloud;
    }
    if norm.contains("library/cloudstorage/onedrive")
        || norm.contains("/onedrive/")
        || norm.ends_with("/onedrive")
        || norm.contains("/onedrive - ")
        || norm.contains("onedrive - ")
    {
        return CloudDriveProvider::Onedrive;
    }
    if norm.contains("library/cloudstorage/googledrive")
        || norm.contains("/google drive")
        || norm.contains("/googledrive")
        || norm.contains("/my drive")
        || norm.contains("/shared drives")
    {
        return CloudDriveProvider::GoogleDrive;
    }
    CloudDriveProvider::Local
}

/// Non-secret folder sync configuration persisted at `0600` across restarts and repairs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedFolderSyncConfig {
    pub schema: String,
    pub room_key: String,
    pub room_origin: String,
    pub root_folder: String,
    pub cloud_provider: CloudDriveProvider,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_fingerprint_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sync_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_log_path: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreservationFileEntry {
    pub rel_path: String,
    pub size_bytes: u64,
    pub sha256_before: String,
    pub sha256_after: String,
    pub original_unchanged: bool,
    pub action: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreservationLogSummary {
    pub scanned: usize,
    pub uploaded: usize,
    pub skipped_unchanged: usize,
    pub skipped_placeholder: usize,
    pub skipped_too_large: usize,
    pub blocked_pii: usize,
    pub originals_verified_unchanged: usize,
    pub all_originals_sha256_unchanged: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreservationLogRun {
    pub schema: String,
    pub run_id: String,
    pub timestamp_utc: String,
    pub date_utc: String,
    pub dry_run: bool,
    pub room_origin: String,
    pub room_key: String,
    pub cloud_provider: CloudDriveProvider,
    pub root_folder: String,
    pub summary: PreservationLogSummary,
    pub entries: Vec<PreservationFileEntry>,
    pub prev_entry_sha256: Option<String>,
    pub entry_sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreservationLogVerification {
    pub path: String,
    pub date_utc: String,
    pub run_count: usize,
    pub chain_valid: bool,
    pub all_originals_unchanged: bool,
    pub total_files_verified: usize,
    pub latest_run_at: Option<String>,
}

fn require_main_window_label(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err(String::from(
            "Legallas folder sync commands may only be invoked from the main window",
        ));
    }
    Ok(())
}

/// Validates a room key used to scope OS Keychain sync credentials (`sync.{room_key}.bearer`).
pub fn validate_sync_room_key(raw: &str) -> Result<String, String> {
    let clean = raw.trim().to_ascii_lowercase();
    if clean.is_empty() || clean.len() > 48 {
        return Err(String::from("Room key must be 1 to 48 characters"));
    }
    if clean.starts_with(tauri_plugin_character_kit::config::RESERVED_SECRET_PREFIX) {
        return Err(String::from("Reserved secret key prefix is disallowed"));
    }
    let first = clean.as_bytes()[0];
    if !matches!(first, b'a'..=b'z' | b'0'..=b'9') {
        return Err(String::from("Room key must start with a lowercase letter or digit"));
    }
    if !clean
        .bytes()
        .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-'))
    {
        return Err(String::from(
            "Room key may only contain lowercase letters, digits, dots, underscores, or hyphens",
        ));
    }
    Ok(clean)
}

pub fn sync_token_keychain_slot(room_key: &str) -> Result<String, String> {
    let clean = validate_sync_room_key(room_key)?;
    Ok(format!("sync.{clean}.bearer"))
}

/// Origin-bound OS Keychain slot preventing a room's scoped sync token from ever being sent
/// to a different `room_origin`.
pub fn sync_token_origin_slot(room_key: &str, room_origin: &str) -> Result<String, String> {
    let clean_key = validate_sync_room_key(room_key)?;
    let clean_origin = validate_buyer_room_origin(room_origin)?;
    let digest = sha256_hex(clean_origin.as_bytes());
    Ok(format!("sync.{clean_key}.{}.bearer", &digest[..12]))
}

/// Validates the Legallas scoped sync bearer token format (`lgsync_[A-Za-z0-9_-]{24,240}`).
pub fn validate_sync_bearer_token(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed != raw || raw.contains('\0') {
        return Err(String::from("Sync token must not contain surrounding whitespace or NUL bytes"));
    }
    let Some(body) = raw.strip_prefix("lgsync_") else {
        return Err(String::from("Sync token must start with lgsync_"));
    };
    if !(24..=240).contains(&body.len()) {
        return Err(String::from("Sync token suffix must be 24 to 240 characters"));
    }
    if !body
        .bytes()
        .all(|b| matches!(b, b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
    {
        return Err(String::from("Sync token contains invalid characters"));
    }
    Ok(())
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn token_fingerprint_prefix(token: &str) -> String {
    let full = sha256_hex(token.as_bytes());
    full[..8].to_owned()
}

/// Stores a scoped sync bearer token in OS Keychain and returns ONLY an 8-char SHA-256 prefix.
pub fn store_sync_token(
    store: &dyn SecretStore,
    room_key: &str,
    token: &str,
) -> Result<String, String> {
    validate_sync_bearer_token(token)?;
    let slot = sync_token_keychain_slot(room_key)?;
    store
        .set(APP_IDENTIFIER, &slot, token)
        .map_err(|e| e.to_string())?;
    Ok(token_fingerprint_prefix(token))
}

pub fn has_sync_token(store: &dyn SecretStore, room_key: &str) -> Result<bool, String> {
    let slot = sync_token_keychain_slot(room_key)?;
    Ok(store
        .get(APP_IDENTIFIER, &slot)
        .map_err(|e| e.to_string())?
        .is_some_and(|v| validate_sync_bearer_token(&v).is_ok()))
}

pub fn get_sync_token_for_origin_zeroized(
    store: &dyn SecretStore,
    room_key: &str,
    room_origin: &str,
) -> Result<Option<Zeroizing<String>>, String> {
    let slot = sync_token_origin_slot(room_key, room_origin)?;
    let raw = store.get(APP_IDENTIFIER, &slot).map_err(|e| e.to_string())?;
    match raw {
        Some(v) => {
            validate_sync_bearer_token(&v)?;
            Ok(Some(Zeroizing::new(v)))
        }
        None => Ok(None),
    }
}

pub fn store_sync_token_for_origin(
    store: &dyn SecretStore,
    room_key: &str,
    room_origin: &str,
    token: &str,
) -> Result<String, String> {
    validate_sync_bearer_token(token)?;
    let slot = sync_token_origin_slot(room_key, room_origin)?;
    store
        .set(APP_IDENTIFIER, &slot, token)
        .map_err(|e| e.to_string())?;
    Ok(token_fingerprint_prefix(token))
}

pub fn has_sync_token_for_origin(
    store: &dyn SecretStore,
    room_key: &str,
    room_origin: &str,
) -> Result<bool, String> {
    let slot = sync_token_origin_slot(room_key, room_origin)?;
    Ok(store
        .get(APP_IDENTIFIER, &slot)
        .map_err(|e| e.to_string())?
        .is_some_and(|v| validate_sync_bearer_token(&v).is_ok()))
}

pub fn delete_sync_token_for_origin(
    store: &dyn SecretStore,
    room_key: &str,
    room_origin: &str,
) -> Result<(), String> {
    let slot = sync_token_origin_slot(room_key, room_origin)?;
    store.delete(APP_IDENTIFIER, &slot).map_err(|e| e.to_string())
}

pub fn get_sync_token_zeroized(
    store: &dyn SecretStore,
    room_key: &str,
) -> Result<Option<Zeroizing<String>>, String> {
    let slot = sync_token_keychain_slot(room_key)?;
    let raw = store.get(APP_IDENTIFIER, &slot).map_err(|e| e.to_string())?;
    match raw {
        Some(v) => {
            validate_sync_bearer_token(&v)?;
            Ok(Some(Zeroizing::new(v)))
        }
        None => Ok(None),
    }
}

pub fn delete_sync_token(store: &dyn SecretStore, room_key: &str) -> Result<(), String> {
    let slot = sync_token_keychain_slot(room_key)?;
    store.delete(APP_IDENTIFIER, &slot).map_err(|e| e.to_string())
}

/// Migrates/repairs a scoped sync credential between Keychain room slots natively inside Rust.
/// Never returns or logs the raw bearer token.
pub fn migrate_sync_token(
    store: &dyn SecretStore,
    from_room_key: &str,
    to_room_key: &str,
    expected_fingerprint_prefix: Option<&str>,
) -> Result<bool, String> {
    let from_slot = sync_token_keychain_slot(from_room_key)?;
    let to_slot = sync_token_keychain_slot(to_room_key)?;
    if from_slot == to_slot {
        return has_sync_token(store, to_room_key);
    }
    let Some(token) = store
        .get(APP_IDENTIFIER, &from_slot)
        .map_err(|e| e.to_string())?
        .map(Zeroizing::new)
    else {
        return Ok(false);
    };
    if validate_sync_bearer_token(&token).is_err() {
        return Ok(false);
    }
    if let Some(expected) = expected_fingerprint_prefix.map(str::trim).filter(|s| !s.is_empty()) {
        let actual = token_fingerprint_prefix(&token);
        if !actual.eq_ignore_ascii_case(expected) {
            return Ok(false);
        }
    }
    store
        .set(APP_IDENTIFIER, &to_slot, &token)
        .map_err(|e| e.to_string())?;
    Ok(true)
}

fn norm_lower_path(p: &Path) -> String {
    let mut s = p.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s
}

fn is_system_root(canon: &Path, home_canon: Option<&Path>) -> bool {
    let s = norm_lower_path(canon);
    if canon.parent().is_none()
        || (s.len() == 2 && s.ends_with(':'))
        || home_canon.is_some_and(|h| s == norm_lower_path(h))
    {
        return true;
    }
    let exact = [
        "/users",
        "/home",
        "/var",
        "/private",
        "/private/var",
        "/tmp",
        "/private/tmp",
        "c:/users",
    ];
    let prefixes = [
        "/system",
        "/library",
        "/applications",
        "/bin",
        "/sbin",
        "/usr",
        "/etc",
        "/private/etc",
        "/dev",
        "/proc",
        "/sys",
        "/boot",
        "/root",
        "/var/db",
        "/private/var/db",
        "/var/root",
        "/private/var/root",
        "c:/windows",
        "c:/program files",
        "c:/program files (x86)",
        "c:/programdata",
    ];
    exact.contains(&s.as_str())
        || prefixes
            .iter()
            .any(|p| s == *p || s.starts_with(&format!("{p}/")))
}

fn reject_symlinks_in_ancestors(path: &Path) -> Result<(), String> {
    if !path.is_absolute()
        || path.components().any(|c| matches!(c, Component::ParentDir))
    {
        return Err(String::from("Path must be absolute without '..' segments"));
    }
    let mut cur = PathBuf::new();
    for comp in path.components() {
        cur.push(comp);
        if matches!(comp, Component::Normal(_))
            && let Ok(meta) = fs::symlink_metadata(&cur)
            && meta.file_type().is_symlink()
        {
            return Err(format!("Refusing symlink in path: {}", cur.display()));
        }
    }
    Ok(())
}

/// Validates a watched folder root (non-system-root, regular directory, zero symlinks).
pub fn validate_sync_root_folder(raw: &Path, home_dir: Option<&Path>) -> Result<PathBuf, String> {
    reject_symlinks_in_ancestors(raw)?;
    let canon = fs::canonicalize(raw)
        .map_err(|e| format!("Sync folder is missing or unreadable: {e}"))?;
    let meta = fs::symlink_metadata(&canon)
        .map_err(|e| format!("Failed inspecting sync folder: {e}"))?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(String::from("Sync root must be a regular directory (not a symlink or file)"));
    }
    let home_canon = home_dir.and_then(|h| fs::canonicalize(h).ok());
    if is_system_root(&canon, home_canon.as_deref()) {
        return Err(String::from(
            "Choose a dedicated company/room subfolder, not a system directory or home root",
        ));
    }
    Ok(canon)
}

/// Returns true if a file entry is a cloud placeholder, Office lock, or temp file.
pub fn should_skip_sync_entry(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.is_empty()
        || lower == ".ds_store"
        || lower == "icon\r"
        || lower == "desktop.ini"
        || lower == "thumbs.db"
        || lower == "ehthumbs.db"
        || lower == "ehthumbs_vista.db"
        || lower.starts_with("~$")
    {
        return true;
    }
    for ext in [
        ".icloud",
        ".gdoc",
        ".gsheet",
        ".gslides",
        ".gdraw",
        ".tmp",
        ".lock",
        ".lck",
        ".swp",
        ".swo",
        ".part",
        ".crdownload",
    ] {
        if lower.ends_with(ext) {
            return true;
        }
    }
    false
}

fn is_ascii_digit(b: u8) -> bool {
    b.is_ascii_digit()
}

fn is_ssn_separator(b: u8) -> bool {
    matches!(b, b'-' | b' ' | b'.')
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'-'
}

/// Screens text content for unredacted SSNs, labelled TIN/EIN/SSN patterns, or private keys.
pub fn contains_unredacted_pii(text: &str) -> bool {
    if text.contains("PuTTY-User-Key-File-") {
        return true;
    }
    if let Some(pos) = text.find("-----BEGIN ")
        && text[pos..].contains("PRIVATE KEY-----")
    {
        return true;
    }
    let bytes = text.as_bytes();
    // Scan for standalone SSN pattern: ddd[- .]dd[- .]dddd bounded by non-alnum/hyphen.
    if bytes.len() >= 11 {
        for i in 0..=(bytes.len() - 11) {
            let before_ok = i == 0 || !is_token_char(bytes[i - 1]);
            let after_ok = i + 11 == bytes.len() || !is_token_char(bytes[i + 11]);
            if before_ok
                && after_ok
                && is_ascii_digit(bytes[i])
                && is_ascii_digit(bytes[i + 1])
                && is_ascii_digit(bytes[i + 2])
                && is_ssn_separator(bytes[i + 3])
                && is_ascii_digit(bytes[i + 4])
                && is_ascii_digit(bytes[i + 5])
                && is_ssn_separator(bytes[i + 6])
                && is_ascii_digit(bytes[i + 7])
                && is_ascii_digit(bytes[i + 8])
                && is_ascii_digit(bytes[i + 9])
                && is_ascii_digit(bytes[i + 10])
            {
                return true;
            }
        }
    }
    // Scan for labelled EIN/TIN/ITIN/SSN followed within 32 bytes by 9 digits.
    let lower = text.to_ascii_lowercase();
    let lower_bytes = lower.as_bytes();
    for label in ["social security", "soc. sec", "ssn", "taxpayer id", "ein", "itin"] {
        let label_bytes = label.as_bytes();
        let mut search_start = 0usize;
        while search_start + label_bytes.len() <= lower_bytes.len() {
            let Some(offset) = lower_bytes[search_start..]
                .windows(label_bytes.len())
                .position(|w| w == label_bytes)
            else {
                break;
            };
            let after_label = search_start + offset + label_bytes.len();
            let window_end = (after_label + 32).min(lower_bytes.len());
            let digits_count = lower_bytes[after_label..window_end]
                .iter()
                .filter(|b| b.is_ascii_digit())
                .count();
            if digits_count >= 9 {
                return true;
            }
            search_start = after_label;
        }
    }
    false
}

/// Streams SHA-256 of a regular file opened strictly read-only.
pub fn sha256_file_readonly(path: &Path) -> Result<(u64, String), String> {
    let meta = fs::symlink_metadata(path)
        .map_err(|e| format!("Failed inspecting {}: {e}", path.display()))?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err(String::from("Refusing non-regular file or symlink"));
    }
    let mut file = File::open(path).map_err(|e| format!("Failed opening read-only: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    let mut total = 0u64;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Failed reading {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total = total.saturating_add(n as u64);
    }
    let hex = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Ok((total, hex))
}

fn is_text_like_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("txt" | "md" | "markdown" | "json" | "csv" | "tsv" | "yaml" | "yml" | "xml" | "html" | "htm")
    )
}

fn content_type_for(rel_path: &str) -> &'static str {
    let ext = Path::new(rel_path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    match ext.as_deref() {
        Some("md" | "markdown") => "text/markdown; charset=utf-8",
        Some("txt") => "text/plain; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("csv") => "text/csv; charset=utf-8",
        Some("pdf") => "application/pdf",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        _ => "application/octet-stream",
    }
}

/// Generates a random RFC 4122 UUIDv4 string using OS CSPRNG (`getrandom`).
fn random_uuid_v4() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| format!("CSPRNG failed: {e}"))?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3],
        bytes[4], bytes[5],
        bytes[6], bytes[7],
        bytes[8], bytes[9],
        bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    ))
}

/// Converts UNIX epoch seconds to UTC `(YYYY-MM-DD, YYYY-MM-DDTHH:MM:SSZ)` using Howard Hinnant's algorithm.
pub fn format_utc_from_unix(secs: u64) -> (String, String) {
    let days = (secs / 86_400) as i64;
    let sod = secs % 86_400;
    let hour = sod / 3_600;
    let minute = (sod % 3_600) / 60;
    let second = sod % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    let date = format!("{y:04}-{m:02}-{d:02}");
    let iso = format!("{date}T{hour:02}:{minute:02}:{second:02}Z");
    (date, iso)
}

fn now_utc() -> (String, String) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs();
    format_utc_from_unix(secs)
}

/// Computes the canonical SHA-256 chain hash for a preservation log run entry.
pub fn compute_preservation_entry_hash(run: &PreservationLogRun) -> Result<String, String> {
    let payload = json!({
        "schema": run.schema,
        "runId": run.run_id,
        "timestampUtc": run.timestamp_utc,
        "dateUtc": run.date_utc,
        "dryRun": run.dry_run,
        "roomOrigin": run.room_origin,
        "roomKey": run.room_key,
        "cloudProvider": run.cloud_provider,
        "rootFolder": run.root_folder,
        "summary": run.summary,
        "entries": run.entries,
        "prevEntrySha256": run.prev_entry_sha256,
    });
    let canonical = serde_json::to_vec(&payload).map_err(|e| e.to_string())?;
    Ok(sha256_hex(&canonical))
}

fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    if let Ok(meta) = fs::symlink_metadata(dir)
        && meta.file_type().is_symlink()
    {
        return Err(format!("Refusing symlink directory: {}", dir.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)
            .map_err(|e| format!("Failed creating {}: {e}", dir.display()))?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(dir)
            .map_err(|e| format!("Failed creating {}: {e}", dir.display()))?;
    }
    Ok(())
}

/// Reads the last line's `entrySha256` from a daily JSONL preservation log if it exists.
fn last_chain_hash(log_path: &Path) -> Result<Option<String>, String> {
    if let Ok(meta) = fs::symlink_metadata(log_path)
        && meta.file_type().is_symlink()
    {
        return Err(String::from("Refusing symlink preservation log file"));
    }
    let raw = match fs::read_to_string(log_path) {
        Ok(s) => s,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Failed reading preservation log: {err}")),
    };
    let Some(last_line) = raw.lines().rev().find(|l| !l.trim().is_empty()) else {
        return Ok(None);
    };
    let parsed: PreservationLogRun = serde_json::from_str(last_line)
        .map_err(|e| format!("Corrupt preservation log entry: {e}"))?;
    Ok(Some(parsed.entry_sha256))
}

/// Appends a tamper-evident preservation log run OUTSIDE the watched folder (`0600`).
pub fn append_preservation_log(
    logs_dir: &Path,
    mut run: PreservationLogRun,
) -> Result<(PathBuf, PreservationLogRun), String> {
    ensure_private_dir(logs_dir)?;
    let log_path = logs_dir.join(format!("{}.jsonl", run.date_utc));
    if let Ok(meta) = fs::symlink_metadata(&log_path)
        && meta.file_type().is_symlink()
    {
        return Err(String::from("Refusing symlink preservation log file"));
    }
    let prev = last_chain_hash(&log_path)?;
    run.prev_entry_sha256 = prev;
    run.entry_sha256 = compute_preservation_entry_hash(&run)?;

    let mut line = serde_json::to_vec(&run).map_err(|e| e.to_string())?;
    line.push(b'\n');

    let mut opts = OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(&log_path)
        .map_err(|e| format!("Failed opening preservation log: {e}"))?;
    file.write_all(&line)
        .map_err(|e| format!("Failed appending preservation log: {e}"))?;
    file.sync_all()
        .map_err(|e| format!("Failed syncing preservation log: {e}"))?;
    Ok((log_path, run))
}

/// Verifies every hash link and original-file SHA-256 flag in a daily preservation log.
pub fn verify_preservation_log_file(path: &Path) -> Result<PreservationLogVerification, String> {
    if let Ok(meta) = fs::symlink_metadata(path)
        && meta.file_type().is_symlink()
    {
        return Err(String::from("Refusing symlink preservation log file"));
    }
    let raw = fs::read_to_string(path).map_err(|e| format!("Failed reading log: {e}"))?;
    let mut prev_hash: Option<String> = None;
    let mut chain_valid = true;
    let mut all_unchanged = true;
    let mut run_count = 0usize;
    let mut total_files = 0usize;
    let mut latest_run_at: Option<String> = None;
    let mut date_utc = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_owned();

    for line in raw.lines().filter(|l| !l.trim().is_empty()) {
        let Ok(entry) = serde_json::from_str::<PreservationLogRun>(line) else {
            chain_valid = false;
            continue;
        };
        let expected = compute_preservation_entry_hash(&entry).unwrap_or_default();
        if entry.prev_entry_sha256 != prev_hash || entry.entry_sha256 != expected {
            chain_valid = false;
        }
        if !entry.summary.all_originals_sha256_unchanged
            || entry.entries.iter().any(|e| {
                if matches!(e.action.as_str(), "skipped_placeholder" | "skipped_too_large") {
                    false
                } else {
                    !e.original_unchanged || e.sha256_before != e.sha256_after
                }
            })
        {
            all_unchanged = false;
        }
        prev_hash = Some(entry.entry_sha256);
        date_utc = entry.date_utc;
        latest_run_at = Some(entry.timestamp_utc);
        total_files = total_files.saturating_add(entry.summary.originals_verified_unchanged);
        run_count += 1;
    }

    Ok(PreservationLogVerification {
        path: path.display().to_string(),
        date_utc,
        run_count,
        chain_valid,
        all_originals_unchanged: all_unchanged,
        total_files_verified: total_files,
        latest_run_at,
    })
}

struct ScannedFile {
    rel_path: String,
    full_path: PathBuf,
    size_bytes: u64,
    sha256_before: String,
}

fn walk_folder_readonly(
    root: &Path,
    dir: &Path,
    depth: usize,
    files: &mut Vec<ScannedFile>,
    entries: &mut Vec<PreservationFileEntry>,
    skipped_placeholder: &mut usize,
    skipped_too_large: &mut usize,
) -> Result<(), String> {
    if depth > MAX_SYNC_DEPTH {
        return Err(format!("Folder depth exceeds maximum of {MAX_SYNC_DEPTH}"));
    }
    let read_dir = fs::read_dir(dir)
        .map_err(|e| format!("Failed reading folder {}: {e}", dir.display()))?;
    let mut children: Vec<PathBuf> = Vec::new();
    for item in read_dir {
        let item = item.map_err(|e| format!("Dir entry error: {e}"))?;
        children.push(item.path());
    }
    children.sort();

    for path in children {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default();
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() {
            // Never follow symlinks inside watched folders.
            continue;
        }
        let rel_path = path
            .strip_prefix(root)
            .map_err(|_| String::from("Path escaped sync root"))?
            .to_string_lossy()
            .replace('\\', "/");

        if should_skip_sync_entry(name) {
            *skipped_placeholder += 1;
            entries.push(PreservationFileEntry {
                rel_path,
                size_bytes: if meta.is_file() { meta.len() } else { 0 },
                sha256_before: String::new(),
                sha256_after: String::new(),
                original_unchanged: true,
                action: String::from("skipped_placeholder"),
            });
            continue;
        }

        if meta.is_dir() {
            walk_folder_readonly(
                root,
                &path,
                depth + 1,
                files,
                entries,
                skipped_placeholder,
                skipped_too_large,
            )?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        if meta.len() > MAX_FILE_BYTES {
            *skipped_too_large += 1;
            entries.push(PreservationFileEntry {
                rel_path,
                size_bytes: meta.len(),
                sha256_before: String::new(),
                sha256_after: String::new(),
                original_unchanged: true,
                action: String::from("skipped_too_large"),
            });
            continue;
        }
        let (size_bytes, sha256_before) = sha256_file_readonly(&path)?;
        files.push(ScannedFile {
            rel_path,
            full_path: path,
            size_bytes,
            sha256_before,
        });
    }
    Ok(())
}

/// Resolves a potentially non-existent path by rejecting symlinks on existing ancestors
/// and canonicalizing the nearest existing ancestor before re-attaching trailing segments.
fn resolve_path_with_missing(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute()
        || path.components().any(|c| matches!(c, Component::ParentDir))
    {
        return Err(String::from("Path must be absolute without '..' segments"));
    }
    let mut existing = PathBuf::new();
    let mut trailing: Vec<std::ffi::OsString> = Vec::new();
    let mut missing = false;
    for comp in path.components() {
        if missing {
            if let Component::Normal(seg) = comp {
                trailing.push(seg.to_os_string());
            }
            continue;
        }
        let next = existing.join(comp);
        if matches!(comp, Component::Normal(_)) {
            match fs::symlink_metadata(&next) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err(format!("Refusing symlink in path: {}", next.display()));
                    }
                    existing = next;
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    missing = true;
                    if let Component::Normal(seg) = comp {
                        trailing.push(seg.to_os_string());
                    }
                }
                Err(err) => return Err(format!("Failed inspecting {}: {err}", next.display())),
            }
        } else {
            existing = next;
        }
    }
    let mut resolved = fs::canonicalize(&existing)
        .map_err(|e| format!("Failed resolving {}: {e}", existing.display()))?;
    for seg in trailing {
        resolved.push(seg);
    }
    Ok(resolved)
}

/// Executes a strictly non-destructive dry-run or live folder sync with daily preservation logging.
pub async fn run_non_destructive_sync(
    config: &PersistedFolderSyncConfig,
    logs_dir: &Path,
    store: &dyn SecretStore,
    home_dir: Option<&Path>,
    dry_run: bool,
) -> Result<(PathBuf, PreservationLogRun), String> {
    let root = validate_sync_root_folder(Path::new(&config.root_folder), home_dir)?;
    let room_origin = validate_buyer_room_origin(&config.room_origin)?;
    // Ensure logs_dir is strictly outside the watched folder even before it exists.
    let resolved_logs = resolve_path_with_missing(logs_dir)?;
    if resolved_logs.starts_with(&root) {
        return Err(String::from(
            "Preservation logs directory must be outside the watched folder",
        ));
    }

    let mut scanned_files: Vec<ScannedFile> = Vec::new();
    let mut entries: Vec<PreservationFileEntry> = Vec::new();
    let mut skipped_placeholder = 0usize;
    let mut skipped_too_large = 0usize;
    let mut blocked_pii = 0usize;
    let mut skipped_unchanged = 0usize;
    let mut uploaded = 0usize;

    walk_folder_readonly(
        &root,
        &root,
        0,
        &mut scanned_files,
        &mut entries,
        &mut skipped_placeholder,
        &mut skipped_too_large,
    )?;

    let mut action_by_rel: HashMap<String, String> = HashMap::new();
    let mut upload_candidates: Vec<&ScannedFile> = Vec::new();
    for file in &scanned_files {
        if is_text_like_path(&file.full_path) {
            if file.size_bytes > MAX_SCAN_TEXT_BYTES {
                blocked_pii += 1;
                action_by_rel.insert(file.rel_path.clone(), String::from("blocked_pii"));
                continue;
            }
            let Ok(raw_bytes) = fs::read(&file.full_path) else {
                // Fail closed: unreadable text-like files must never be uploaded unscanned.
                blocked_pii += 1;
                action_by_rel.insert(file.rel_path.clone(), String::from("blocked_pii"));
                continue;
            };
            // Fail closed on UTF-16 BOM or invalid UTF-8 so non-UTF-8 PII cannot bypass screening.
            if raw_bytes.starts_with(&[0xFF, 0xFE]) || raw_bytes.starts_with(&[0xFE, 0xFF]) {
                blocked_pii += 1;
                action_by_rel.insert(file.rel_path.clone(), String::from("blocked_pii"));
                continue;
            }
            let Ok(text) = std::str::from_utf8(&raw_bytes) else {
                blocked_pii += 1;
                action_by_rel.insert(file.rel_path.clone(), String::from("blocked_pii"));
                continue;
            };
            if contains_unredacted_pii(text) {
                blocked_pii += 1;
                action_by_rel.insert(file.rel_path.clone(), String::from("blocked_pii"));
                continue;
            }
        }
        upload_candidates.push(file);
    }

    if !dry_run && !upload_candidates.is_empty() {
        let token = get_sync_token_for_origin_zeroized(store, &config.room_key, &room_origin)?
            .ok_or_else(|| {
                String::from(
                    "Missing scoped sync token (lgsync_...) bound to this room origin in OS Keychain",
                )
            })?;
        let client = reqwest::Client::builder()
            .timeout(SYNC_HTTP_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| format!("Failed creating sync HTTP client: {e}"))?;
        let auth_value = Zeroizing::new(format!("Bearer {}", token.as_str()));

        // Fetch existing remote hashes so unchanged files are skipped.
        let state_resp = client
            .get(format!("{room_origin}/api/sync/state"))
            .header("Authorization", auth_value.as_str())
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| format!("Sync state request failed: {}", e.without_url()))?;
        if !state_resp.status().is_success() {
            return Err(format!(
                "Sync state request returned HTTP {}",
                state_resp.status().as_u16()
            ));
        }
        let state_text = state_resp
            .text()
            .await
            .map_err(|e| format!("Failed reading sync state body: {}", e.without_url()))?;
        let state_json: Value = serde_json::from_str(&state_text)
            .map_err(|e| format!("Invalid sync state JSON: {e}"))?;
        let mut remote_hashes: HashMap<String, String> = HashMap::new();
        let mut remote_ids: HashMap<String, String> = HashMap::new();
        if let Some(rows) = state_json.get("rows").and_then(Value::as_array) {
            for row in rows {
                if let (Some(path), Some(hash)) = (
                    row.get("path").and_then(Value::as_str),
                    row.get("sha256").and_then(Value::as_str),
                ) {
                    remote_hashes.insert(path.to_owned(), hash.to_owned());
                    if let Some(id) = row.get("id").and_then(Value::as_str) {
                        remote_ids.insert(path.to_owned(), id.to_owned());
                    }
                }
            }
        }

        let mut to_upload: Vec<&ScannedFile> = Vec::new();
        for file in upload_candidates {
            if remote_hashes.get(&file.rel_path) == Some(&file.sha256_before) {
                skipped_unchanged += 1;
                action_by_rel.insert(file.rel_path.clone(), String::from("skipped_unchanged"));
            } else {
                to_upload.push(file);
            }
        }

        if !to_upload.is_empty() {
            let lease_body = serde_json::to_vec(&json!({ "device": SYNC_DEVICE_NAME, "takeover": false }))
                .map_err(|e| e.to_string())?;
            let lease_resp = client
                .post(format!("{room_origin}/api/sync/lease"))
                .header("Authorization", auth_value.as_str())
                .header("Content-Type", "application/json")
                .body(lease_body)
                .send()
                .await
                .map_err(|e| format!("Sync lease request failed: {}", e.without_url()))?;
            if !lease_resp.status().is_success() {
                return Err(format!(
                    "Sync lease request returned HTTP {}",
                    lease_resp.status().as_u16()
                ));
            }
            let lease_text = lease_resp
                .text()
                .await
                .map_err(|e| format!("Failed reading sync lease body: {}", e.without_url()))?;
            let lease_json: Value = serde_json::from_str(&lease_text)
                .map_err(|e| format!("Invalid sync lease JSON: {e}"))?;
            let lease = lease_json
                .get("lease")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| String::from("Missing lease ID in sync lease response"))?
                .to_owned();

            let sync_result: Result<(), String> = async {
                let mut adds: Vec<Value> = Vec::new();
                let mut changes: Vec<Value> = Vec::new();
                for file in &to_upload {
                    let bytes = fs::read(&file.full_path)
                        .map_err(|e| format!("Failed reading {}: {e}", file.rel_path))?;
                    // Prevent TOCTOU: abort if the source changed between PII scan and upload.
                    let current_sha = sha256_hex(&bytes);
                    if current_sha != file.sha256_before {
                        return Err(format!(
                            "Source file {} changed during sync; aborting upload for safety",
                            file.rel_path
                        ));
                    }
                    let key = random_uuid_v4()?;
                    let put_resp = client
                        .put(format!("{room_origin}/api/sync/files/{key}"))
                        .header("Authorization", auth_value.as_str())
                        .header("X-Sync-Lease", &lease)
                        .header("X-Sync-Sha256", &file.sha256_before)
                        .header("Content-Type", content_type_for(&file.rel_path))
                        .body(bytes)
                        .send()
                        .await
                        .map_err(|e| format!("Upload failed: {}", e.without_url()))?;
                    if !put_resp.status().is_success() {
                        return Err(format!(
                            "File upload returned HTTP {}",
                            put_resp.status().as_u16()
                        ));
                    }
                    let put_text = put_resp.text().await.unwrap_or_default();
                    let put_json: Option<Value> = serde_json::from_str(&put_text).ok();
                    let final_key = put_json
                        .as_ref()
                        .and_then(|v| v.get("key"))
                        .and_then(Value::as_str)
                        .unwrap_or(&key)
                        .to_owned();
                    let is_update = remote_ids.contains_key(&file.rel_path);
                    let op = json!({
                        "id": remote_ids.get(&file.rel_path).cloned().unwrap_or(random_uuid_v4()?),
                        "path": file.rel_path,
                        "size": file.size_bytes,
                        "sha256": file.sha256_before,
                        "r2_key": final_key,
                    });
                    if is_update {
                        changes.push(op);
                    } else {
                        adds.push(op);
                    }
                    uploaded += 1;
                    action_by_rel.insert(file.rel_path.clone(), String::from("uploaded"));
                }

                let (_, run_iso) = now_utc();
                let mut ops_all: Vec<(bool, Value)> = Vec::new();
                for op in adds {
                    ops_all.push((false, op));
                }
                for op in changes {
                    ops_all.push((true, op));
                }
                for chunk in ops_all.chunks(SYNC_RECORD_BATCH) {
                    let batch_adds: Vec<Value> = chunk
                        .iter()
                        .filter(|(is_upd, _)| !*is_upd)
                        .map(|(_, op)| op.clone())
                        .collect();
                    let batch_changes: Vec<Value> = chunk
                        .iter()
                        .filter(|(is_upd, _)| *is_upd)
                        .map(|(_, op)| op.clone())
                        .collect();
                    let rec_body = serde_json::to_vec(&json!({
                        "run": run_iso,
                        "removals": [],
                        "renames": [],
                        "changes": batch_changes,
                        "adds": batch_adds,
                        "pages": {},
                    }))
                    .map_err(|e| e.to_string())?;
                    let rec_resp = client
                        .post(format!("{room_origin}/api/sync/record"))
                        .header("Authorization", auth_value.as_str())
                        .header("X-Sync-Lease", &lease)
                        .header("Content-Type", "application/json")
                        .body(rec_body)
                        .send()
                        .await
                        .map_err(|e| format!("Sync record failed: {}", e.without_url()))?;
                    if !rec_resp.status().is_success() {
                        return Err(format!(
                            "Sync record returned HTTP {}",
                            rec_resp.status().as_u16()
                        ));
                    }
                }
                Ok(())
            }
            .await;

            // Always release lease even if upload or record fails.
            let _ = client
                .delete(format!("{room_origin}/api/sync/lease"))
                .header("Authorization", auth_value.as_str())
                .header("X-Sync-Lease", &lease)
                .send()
                .await;

            sync_result?;
        }
    } else {
        for file in upload_candidates {
            action_by_rel.insert(file.rel_path.clone(), String::from("dry_run_ready"));
        }
    }

    // Re-hash every original file read-only to confirm SHA-256 unchanged.
    let total_scanned = scanned_files.len();
    let mut originals_verified_unchanged = 0usize;
    let mut all_unchanged = true;
    for file in scanned_files {
        let (_, sha256_after) = sha256_file_readonly(&file.full_path)?;
        let unchanged = sha256_after == file.sha256_before;
        if unchanged {
            originals_verified_unchanged += 1;
        } else {
            all_unchanged = false;
        }
        let action = action_by_rel
            .remove(&file.rel_path)
            .unwrap_or_else(|| String::from("verified"));
        entries.push(PreservationFileEntry {
            rel_path: file.rel_path,
            size_bytes: file.size_bytes,
            sha256_before: file.sha256_before,
            sha256_after,
            original_unchanged: unchanged,
            action,
        });
    }

    let (date_utc, timestamp_utc) = now_utc();
    let run = PreservationLogRun {
        schema: PRESERVATION_LOG_SCHEMA.to_owned(),
        run_id: random_uuid_v4()?,
        timestamp_utc,
        date_utc,
        dry_run,
        room_origin,
        room_key: config.room_key.clone(),
        cloud_provider: config.cloud_provider,
        root_folder: root.display().to_string(),
        summary: PreservationLogSummary {
            scanned: total_scanned,
            uploaded,
            skipped_unchanged,
            skipped_placeholder,
            skipped_too_large,
            blocked_pii,
            originals_verified_unchanged,
            all_originals_sha256_unchanged: all_unchanged,
        },
        entries,
        prev_entry_sha256: None,
        entry_sha256: String::new(),
    };
    append_preservation_log(logs_dir, run)
}

fn default_config_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(FOLDER_SYNC_CONFIG_FILENAME))
}

/// Canonicalizes the nearest existing OS ancestor of `path` and re-appends missing trailing segments.
fn canonicalize_os_base(path: &Path) -> PathBuf {
    let mut existing = path.to_path_buf();
    let mut trailing: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        if let Some(name) = existing.file_name() {
            trailing.push(name.to_os_string());
        }
        if !existing.pop() {
            return path.to_path_buf();
        }
    }
    let mut resolved = fs::canonicalize(&existing).unwrap_or(existing);
    for seg in trailing.into_iter().rev() {
        resolved.push(seg);
    }
    resolved
}

fn default_logs_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    // Canonicalize the OS-provided app_data_dir base (even if it does not yet exist under
    // symlinked ~/.local/share on Linux) before appending app-controlled `preservation-logs`.
    Ok(canonicalize_os_base(&base).join(PRESERVATION_LOGS_DIR))
}

pub fn save_sync_config_at(path: &Path, cfg: &PersistedFolderSyncConfig) -> Result<(), String> {
    if cfg.schema != FOLDER_SYNC_CONFIG_SCHEMA {
        return Err(String::from("Invalid folder sync config schema"));
    }
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    if let Ok(meta) = fs::symlink_metadata(path)
        && meta.file_type().is_symlink()
    {
        return Err(String::from("Refusing symlink folder sync config file"));
    }
    let raw = serde_json::to_vec_pretty(cfg).map_err(|e| e.to_string())?;
    write_atomic(path, &raw).map_err(|e| e.to_string())
}

pub fn load_sync_config_at(path: &Path) -> Result<Option<PersistedFolderSyncConfig>, String> {
    if let Ok(meta) = fs::symlink_metadata(path)
        && meta.file_type().is_symlink()
    {
        return Err(String::from("Refusing symlink folder sync config file"));
    }
    let raw = match fs::read_to_string(path) {
        Ok(s) => s,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Failed reading sync config: {err}")),
    };
    let cfg: PersistedFolderSyncConfig =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid sync config JSON: {e}"))?;
    if cfg.schema != FOLDER_SYNC_CONFIG_SCHEMA {
        return Err(String::from("Unsupported folder sync config schema"));
    }
    Ok(Some(cfg))
}

#[tauri::command]
pub async fn legallas_sync_pick_folder<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |picked| {
        let _ = tx.send(picked);
    });
    let Some(picked) = rx.await.map_err(|_| String::from("Folder picker cancelled"))? else {
        return Ok(Value::Null);
    };
    let raw = picked
        .into_path()
        .map_err(|e| format!("Invalid picked folder: {e}"))?;
    let home = app.path().home_dir().ok();
    let canon = validate_sync_root_folder(&raw, home.as_deref())?;
    let provider = detect_cloud_drive_provider(&canon);
    Ok(json!({
        "path": canon.display().to_string(),
        "cloudProvider": provider.as_str(),
    }))
}

#[tauri::command]
pub fn legallas_sync_configure<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    room_key: String,
    room_origin: String,
    root_folder: String,
    cloud_provider: Option<String>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let clean_key = validate_sync_room_key(&room_key)?;
    let clean_origin = validate_buyer_room_origin(&room_origin)?;
    let home = app.path().home_dir().ok();
    let canon_root = validate_sync_root_folder(Path::new(&root_folder), home.as_deref())?;
    let detected = detect_cloud_drive_provider(&canon_root);
    let provider = cloud_provider
        .as_deref()
        .and_then(CloudDriveProvider::parse)
        .unwrap_or(detected);

    let cfg_path = default_config_path(&app)?;
    let existing = load_sync_config_at(&cfg_path)?;
    let (_, now_iso) = now_utc();
    let same_binding = existing
        .as_ref()
        .is_some_and(|e| e.room_key == clean_key && e.room_origin == clean_origin);
    let cfg = PersistedFolderSyncConfig {
        schema: FOLDER_SYNC_CONFIG_SCHEMA.to_owned(),
        room_key: clean_key.clone(),
        room_origin: clean_origin.clone(),
        root_folder: canon_root.display().to_string(),
        cloud_provider: provider,
        token_fingerprint_prefix: if same_binding {
            existing.as_ref().and_then(|e| e.token_fingerprint_prefix.clone())
        } else {
            None
        },
        last_sync_at: if same_binding {
            existing.as_ref().and_then(|e| e.last_sync_at.clone())
        } else {
            None
        },
        last_log_path: if same_binding {
            existing.as_ref().and_then(|e| e.last_log_path.clone())
        } else {
            None
        },
        updated_at: now_iso,
    };
    save_sync_config_at(&cfg_path, &cfg)?;
    let token_ready = has_sync_token_for_origin(&KeyringStore, &cfg.room_key, &cfg.room_origin)?;
    Ok(json!({
        "configured": true,
        "config": cfg,
        "tokenReady": token_ready,
    }))
}

#[tauri::command]
pub fn legallas_sync_set_token<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    room_key: String,
    token: String,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let clean_key = validate_sync_room_key(&room_key)?;
    let cfg_path = default_config_path(&app)?;
    let mut cfg = load_sync_config_at(&cfg_path)?
        .ok_or_else(|| String::from("Save sync config with your buyer room origin before storing a scoped sync token"))?;
    if cfg.room_key != clean_key {
        return Err(String::from("Room key does not match the saved sync config"));
    }
    let fp = store_sync_token_for_origin(&KeyringStore, &clean_key, &cfg.room_origin, &token)?;
    let (_, now_iso) = now_utc();
    cfg.token_fingerprint_prefix = Some(fp.clone());
    cfg.updated_at = now_iso;
    save_sync_config_at(&cfg_path, &cfg)?;
    Ok(json!({
        "saved": true,
        "roomKey": clean_key,
        "tokenFingerprintPrefix": fp,
    }))
}

#[tauri::command]
pub fn legallas_sync_has_token<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    room_key: String,
) -> Result<bool, String> {
    require_main_window_label(window.label())?;
    let cfg_path = default_config_path(&app)?;
    let Some(cfg) = load_sync_config_at(&cfg_path)? else {
        return Ok(false);
    };
    if cfg.room_key != validate_sync_room_key(&room_key)? {
        return Ok(false);
    }
    has_sync_token_for_origin(&KeyringStore, &cfg.room_key, &cfg.room_origin)
}

#[tauri::command]
pub fn legallas_sync_delete_token<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    room_key: String,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let clean_key = validate_sync_room_key(&room_key)?;
    let cfg_path = default_config_path(&app)?;
    if let Some(mut cfg) = load_sync_config_at(&cfg_path)?
        && cfg.room_key == clean_key
    {
        delete_sync_token_for_origin(&KeyringStore, &clean_key, &cfg.room_origin)?;
        let (_, now_iso) = now_utc();
        cfg.token_fingerprint_prefix = None;
        cfg.updated_at = now_iso;
        save_sync_config_at(&cfg_path, &cfg)?;
    }
    delete_sync_token(&KeyringStore, &clean_key)?;
    Ok(json!({ "deleted": true, "roomKey": clean_key }))
}

#[tauri::command]
pub fn legallas_sync_migrate_token<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    from_room_key: String,
    to_room_key: String,
    expected_fingerprint_prefix: Option<String>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let cfg_path = default_config_path(&app)?;
    let mut cfg = load_sync_config_at(&cfg_path)?
        .ok_or_else(|| String::from("Save sync config before migrating a scoped sync token"))?;
    let to_clean = validate_sync_room_key(&to_room_key)?;
    if cfg.room_key != to_clean {
        return Err(String::from("Destination room key must match the saved sync config"));
    }
    // Migrate only within the same buyer room origin (prevents cross-room token leakage).
    let from_slot = sync_token_origin_slot(&from_room_key, &cfg.room_origin)?;
    let to_slot = sync_token_origin_slot(&to_clean, &cfg.room_origin)?;
    let migrated = if from_slot == to_slot {
        has_sync_token_for_origin(&KeyringStore, &to_clean, &cfg.room_origin)?
    } else if let Some(tok) = KeyringStore
        .get(APP_IDENTIFIER, &from_slot)
        .map_err(|e| e.to_string())?
        .map(Zeroizing::new)
        && validate_sync_bearer_token(&tok).is_ok()
    {
        let fp_ok = match expected_fingerprint_prefix.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(expected) => token_fingerprint_prefix(&tok).eq_ignore_ascii_case(expected),
            None => true,
        };
        if fp_ok {
            KeyringStore
                .set(APP_IDENTIFIER, &to_slot, &tok)
                .map_err(|e| e.to_string())?;
            true
        } else {
            false
        }
    } else {
        false
    };
    if migrated && let Some(tok) = get_sync_token_for_origin_zeroized(&KeyringStore, &to_clean, &cfg.room_origin)? {
        let (_, now_iso) = now_utc();
        cfg.token_fingerprint_prefix = Some(token_fingerprint_prefix(&tok));
        cfg.updated_at = now_iso;
        save_sync_config_at(&cfg_path, &cfg)?;
    }
    Ok(json!({ "migrated": migrated }))
}

#[tauri::command]
pub fn legallas_sync_status<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let cfg_path = default_config_path(&app)?;
    let cfg = load_sync_config_at(&cfg_path)?;
    let token_ready = match cfg.as_ref() {
        Some(c) => has_sync_token_for_origin(&KeyringStore, &c.room_key, &c.room_origin).unwrap_or(false),
        None => false,
    };
    let logs_dir = default_logs_dir(&app)?;
    let latest_log = cfg
        .as_ref()
        .and_then(|c| c.last_log_path.as_deref())
        .and_then(|p| {
            let candidate = Path::new(p);
            let resolved_dir = resolve_path_with_missing(&logs_dir).ok()?;
            let resolved_file = resolve_path_with_missing(candidate).ok()?;
            if !resolved_file.starts_with(&resolved_dir) {
                return None;
            }
            verify_preservation_log_file(&resolved_file).ok()
        });
    Ok(json!({
        "configured": cfg.is_some(),
        "config": cfg,
        "tokenReady": token_ready,
        "latestLog": latest_log,
    }))
}

#[tauri::command]
pub async fn legallas_sync_run<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    dry_run: bool,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let cfg_path = default_config_path(&app)?;
    let mut cfg = load_sync_config_at(&cfg_path)?
        .ok_or_else(|| String::from("Configure a sync folder and buyer room before running sync"))?;
    let logs_dir = default_logs_dir(&app)?;
    let home = app.path().home_dir().ok();
    let (log_path, run) =
        run_non_destructive_sync(&cfg, &logs_dir, &KeyringStore, home.as_deref(), dry_run).await?;
    cfg.last_sync_at = Some(run.timestamp_utc.clone());
    cfg.last_log_path = Some(log_path.display().to_string());
    cfg.updated_at = run.timestamp_utc.clone();
    save_sync_config_at(&cfg_path, &cfg)?;
    Ok(json!({
        "logPath": log_path.display().to_string(),
        "run": run,
    }))
}

#[tauri::command]
pub fn legallas_sync_list_logs<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    limit: Option<usize>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let logs_dir = default_logs_dir(&app)?;
    let cap = limit.unwrap_or(14).clamp(1, 90);
    let mut files: Vec<PathBuf> = Vec::new();
    if let Ok(rd) = fs::read_dir(&logs_dir) {
        for item in rd.flatten() {
            let p = item.path();
            if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
                files.push(p);
            }
        }
    }
    files.sort();
    files.reverse();
    let mut out = Vec::new();
    for path in files.into_iter().take(cap) {
        if let Ok(verified) = verify_preservation_log_file(&path) {
            out.push(verified);
        }
    }
    Ok(json!({ "logs": out }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use character_kit_core::secrets::MemoryStore;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("colympus-sync-{tag}-{nanos}"))
    }

    #[test]
    fn detects_cloud_drive_providers_across_platforms() {
        assert_eq!(
            detect_cloud_drive_provider(Path::new(
                "/Users/alex/Library/Mobile Documents/com~apple~CloudDocs/AcmeLegal"
            )),
            CloudDriveProvider::Icloud
        );
        assert_eq!(
            detect_cloud_drive_provider(Path::new(
                "/Users/alex/Library/CloudStorage/OneDrive-Acme/DataRoom"
            )),
            CloudDriveProvider::Onedrive
        );
        assert_eq!(
            detect_cloud_drive_provider(Path::new(
                "C:\\Users\\alex\\OneDrive - Acme Corp\\Legal"
            )),
            CloudDriveProvider::Onedrive
        );
        assert_eq!(
            detect_cloud_drive_provider(Path::new(
                "/Users/alex/Library/CloudStorage/GoogleDrive-alex@acme.org/My Drive/Room"
            )),
            CloudDriveProvider::GoogleDrive
        );
        assert_eq!(
            detect_cloud_drive_provider(Path::new("/home/alex/Documents/Room")),
            CloudDriveProvider::Local
        );
    }

    #[test]
    fn pii_guard_handles_multibyte_utf8_boundaries_and_rejects_logs_inside_root() {
        // Multi-byte UTF-8 character straddling the 32-byte label window must not panic.
        let mut s = String::from("ein: ");
        s.push_str(&"é".repeat(20));
        s.push_str("12-3456789");
        let _ = contains_unredacted_pii(&s);

        let raw_base = temp_dir("loginside");
        fs::create_dir_all(raw_base.join("home").join("Room")).unwrap();
        let base = fs::canonicalize(&raw_base).unwrap();
        let home = base.join("home");
        let room_dir = home.join("Room");
        let nested_logs = room_dir.join("nonexistent-logs");
        let cfg = PersistedFolderSyncConfig {
            schema: FOLDER_SYNC_CONFIG_SCHEMA.to_owned(),
            room_key: String::from("acme-room"),
            room_origin: String::from("https://room.acmelegal.org"),
            root_folder: room_dir.display().to_string(),
            cloud_provider: CloudDriveProvider::Local,
            token_fingerprint_prefix: None,
            last_sync_at: None,
            last_log_path: None,
            updated_at: String::from("2026-12-29T00:00:00Z"),
        };
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let err = rt.block_on(run_non_destructive_sync(
            &cfg,
            &nested_logs,
            &MemoryStore::new(),
            Some(&home),
            true,
        ));
        assert!(err.is_err());

        // UTF-16 BOM and invalid UTF-8 text-like files must fail closed as blocked_pii.
        let utf16_path = room_dir.join("notes_utf16.txt");
        let bad_utf8_path = room_dir.join("latin1.md");
        fs::write(&utf16_path, [0xFFu8, 0xFE, b'S', 0, b'S', 0, b'N', 0]).unwrap();
        fs::write(&bad_utf8_path, [0xFFu8, 0x80, b'x']).unwrap();
        let outside_logs = base.join("outside-logs");
        let (_, run) = rt
            .block_on(run_non_destructive_sync(
                &cfg,
                &outside_logs,
                &MemoryStore::new(),
                Some(&home),
                true,
            ))
            .unwrap();
        assert_eq!(run.summary.blocked_pii, 2);
        assert!(run.summary.all_originals_sha256_unchanged);

        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn scoped_sync_token_persists_validates_and_migrates_without_exposure() {
        let store = MemoryStore::new();
        let valid_tok = "lgsync_abcdefghijklmnopqrstuvwxyz012345";
        assert!(validate_sync_bearer_token("bad_prefix_12345678901234567890123456").is_err());
        assert!(validate_sync_bearer_token("lgsync_short").is_err());
        assert!(validate_sync_room_key("__character_kit_cf_token").is_err());

        let fp = store_sync_token(&store, "acme-room", valid_tok).unwrap();
        assert_eq!(fp.len(), 8);
        assert!(!fp.contains("lgsync"));
        assert!(has_sync_token(&store, "acme-room").unwrap());

        // Mismatched fingerprint refuses repair migration.
        assert!(!migrate_sync_token(&store, "acme-room", "acme-v2", Some("deadbeef")).unwrap());
        assert!(!has_sync_token(&store, "acme-v2").unwrap());

        // Matching fingerprint migrates across room repair cleanly.
        assert!(migrate_sync_token(&store, "acme-room", "acme-v2", Some(&fp)).unwrap());
        assert!(has_sync_token(&store, "acme-v2").unwrap());

        delete_sync_token(&store, "acme-room").unwrap();
        assert!(!has_sync_token(&store, "acme-room").unwrap());
        assert!(has_sync_token(&store, "acme-v2").unwrap());

        // Origin-bound slots must isolate identical room keys across distinct room origins.
        store_sync_token_for_origin(&store, "acme-room", "https://room-a.acmelegal.org", valid_tok)
            .unwrap();
        assert!(has_sync_token_for_origin(&store, "acme-room", "https://room-a.acmelegal.org").unwrap());
        assert!(!has_sync_token_for_origin(&store, "acme-room", "https://room-b.acmelegal.org").unwrap());
    }

    #[test]
    fn non_destructive_dry_run_preserves_originals_blocks_pii_and_chains_daily_log() {
        let raw_base = temp_dir("dryrun");
        fs::create_dir_all(raw_base.join("home").join("CompanyRoom")).unwrap();
        let base = fs::canonicalize(&raw_base).unwrap();
        let home = base.join("home");
        let room_dir = home.join("CompanyRoom");
        let logs_dir = base.join("app_data").join(PRESERVATION_LOGS_DIR);

        let contract_path = room_dir.join("NDA.md");
        let pii_path = room_dir.join("payroll_ssn.txt");
        let placeholder_path = room_dir.join("draft.pdf.icloud");
        fs::write(&contract_path, "# Mutual NDA\nClean document.\n").unwrap();
        fs::write(&pii_path, "Employee SSN 123-45-6789\n").unwrap();
        fs::write(&placeholder_path, "placeholder").unwrap();

        let (_, nda_before) = sha256_file_readonly(&contract_path).unwrap();
        let (_, pii_before) = sha256_file_readonly(&pii_path).unwrap();
        let (_, ph_before) = sha256_file_readonly(&placeholder_path).unwrap();

        let cfg = PersistedFolderSyncConfig {
            schema: FOLDER_SYNC_CONFIG_SCHEMA.to_owned(),
            room_key: String::from("acme-room"),
            room_origin: String::from("https://room.acmelegal.org"),
            root_folder: room_dir.display().to_string(),
            cloud_provider: CloudDriveProvider::Local,
            token_fingerprint_prefix: None,
            last_sync_at: None,
            last_log_path: None,
            updated_at: String::from("2026-12-29T00:00:00Z"),
        };
        let store = MemoryStore::new();
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let (log_path, run1) = rt
            .block_on(run_non_destructive_sync(
                &cfg,
                &logs_dir,
                &store,
                Some(&home),
                true,
            ))
            .unwrap();
        let (_, run2) = rt
            .block_on(run_non_destructive_sync(
                &cfg,
                &logs_dir,
                &store,
                Some(&home),
                true,
            ))
            .unwrap();

        assert!(run1.summary.all_originals_sha256_unchanged);
        assert_eq!(run1.summary.blocked_pii, 1);
        assert_eq!(run1.summary.skipped_placeholder, 1);
        assert_eq!(run1.summary.uploaded, 0);
        assert_eq!(run2.prev_entry_sha256.as_deref(), Some(run1.entry_sha256.as_str()));

        // Verify SHA-256 of every original file is identical and no extra file was written inside room_dir.
        assert_eq!(sha256_file_readonly(&contract_path).unwrap().1, nda_before);
        assert_eq!(sha256_file_readonly(&pii_path).unwrap().1, pii_before);
        assert_eq!(sha256_file_readonly(&placeholder_path).unwrap().1, ph_before);
        assert_eq!(fs::read_dir(&room_dir).unwrap().count(), 3);

        // Verify preservation log chain outside watched folder.
        let verified = verify_preservation_log_file(&log_path).unwrap();
        assert!(verified.chain_valid);
        assert!(verified.all_originals_unchanged);
        assert_eq!(verified.run_count, 2);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&log_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        fs::remove_dir_all(&base).unwrap();
    }
}
