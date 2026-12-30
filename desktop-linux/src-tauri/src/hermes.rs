//! Safe Linux-only Hermes (`~/.hermes/config.yaml`) MCP auto-wirer guarded by Wax Seal approval.

use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use character_kit_core::{files::write_atomic, net::validate_public_https_url};
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};
use tauri_plugin_character_kit::PluginState;

pub const ALLOWED_TEAMMATE_SLUGS: &[&str] = &[
    "assistwen",
    "calendriel",
    "gameia",
    "guildalf",
    "leaderbeard",
    "legallas",
    "linken",
    "perkules",
    "knowstor",
    "webseidon",
    "magelin",
    "vidionys",
    "foloki",
    "songstrider",
    "vocalrie",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HermesWireOutcome {
    pub changed: bool,
    pub file_path: PathBuf,
    pub backup_path: Option<PathBuf>,
}

/// Validates that the IPC caller is strictly the `main` window (blocking `approve-*` windows).
pub fn require_main_window_label(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err(String::from("wire_hermes_config may only be invoked from the main window"));
    }
    Ok(())
}

/// Validates a Colympus teammate slug against the fixed 10-teammate allowlist.
pub fn validate_teammate_slug(raw_slug: &str) -> Result<String, String> {
    let clean = raw_slug.trim().to_ascii_lowercase();
    if ALLOWED_TEAMMATE_SLUGS.contains(&clean.as_str()) {
        Ok(clean)
    } else {
        Err(format!("Unknown Colympus teammate slug: {raw_slug}"))
    }
}

/// Validates a public HTTPS MCP endpoint, rejecting whitespace, quotes, and placeholder domains.
pub fn validate_mcp_url(raw_url: &str) -> Result<String, String> {
    let clean = raw_url.trim();
    if clean.is_empty()
        || clean.chars().any(|c| {
            c.is_control() || matches!(c, ' ' | '\t' | '\n' | '\r' | '"' | '\'' | '\\' | '`' | '$')
        })
    {
        return Err(String::from("Enter a valid https:// endpoint without whitespace or quotes"));
    }
    let parsed = validate_public_https_url(clean).map_err(|e| e.to_string())?;
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host == "example.com" || host.ends_with(".example") || host.contains(".example.") {
        return Err(String::from("Replace the placeholder domain with your live Worker /mcp URL"));
    }
    Ok(parsed.to_string())
}

/// Validates a Tier 0 local loopback MCP URL (`http://127.0.0.1:<port>/...` only).
pub fn validate_local_loopback_mcp_url(raw_url: &str) -> Result<String, String> {
    let clean = raw_url.trim();
    if clean.is_empty()
        || clean.chars().any(|c| {
            c.is_control()
                || matches!(
                    c,
                    ' ' | '\t' | '\n' | '\r' | '"' | '\'' | '\\' | '`' | '$' | '@' | ';' | '|' | '<' | '>' | '{' | '}'
                )
        })
    {
        return Err(String::from(
            "Enter a valid http://127.0.0.1:<port>/... URL without credentials or unsafe characters",
        ));
    }
    let Some(after_scheme) = clean.strip_prefix("http://127.0.0.1:") else {
        return Err(String::from(
            "Tier 0 local MCP URL must use http://127.0.0.1:<port>/... (no LAN, localhost, 0.0.0.0, or IPv6)",
        ));
    };
    let split_idx = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let port_str = &after_scheme[..split_idx];
    if port_str.is_empty() || port_str.len() > 5 || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err(String::from(
            "Tier 0 local MCP URL must specify a numeric port between 1 and 65535",
        ));
    }
    let port: u16 = port_str
        .parse()
        .map_err(|_| String::from("Tier 0 local MCP URL port must be between 1 and 65535"))?;
    if port == 0 {
        return Err(String::from("Tier 0 local MCP URL port must be between 1 and 65535"));
    }
    let tail = &after_scheme[split_idx..];
    if tail.is_empty() {
        Ok(format!("http://127.0.0.1:{port}/"))
    } else if tail.starts_with('/') {
        Ok(format!("http://127.0.0.1:{port}{tail}"))
    } else {
        Ok(format!("http://127.0.0.1:{port}/{tail}"))
    }
}

/// Validates either a Tier 0 loopback URL (`is_local_tier0 = true`) or a Tier 1 public HTTPS URL (`false`).
pub fn validate_hermes_mcp_url(raw_url: &str) -> Result<(String, bool), String> {
    let clean = raw_url.trim();
    if clean.starts_with("http://") {
        let local = validate_local_loopback_mcp_url(clean)?;
        Ok((local, true))
    } else {
        let remote = validate_mcp_url(clean)?;
        Ok((remote, false))
    }
}

fn escape_yaml_double_quoted(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
        .replace('\t', "\\t")
}

pub(crate) fn split_yaml_top_level_header(line: &str) -> Option<(&str, &str, &str)> {
    if line.is_empty()
        || line.starts_with(' ')
        || line.starts_with('\t')
        || line.starts_with('#')
    {
        return None;
    }
    let colon_idx = line.find(':')?;
    if colon_idx == 0 {
        return None;
    }
    let key = line[..colon_idx].trim();
    let rest_raw = &line[colon_idx + 1..];
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let mut comment_idx = None;
    let bytes = rest_raw.as_bytes();
    for (i, ch) in rest_raw.char_indices() {
        if in_double {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
        } else if in_single {
            if ch == '\'' {
                in_single = false;
            }
        } else if ch == '"' {
            in_double = true;
        } else if ch == '\'' {
            in_single = true;
        } else if ch == '#' && (i == 0 || matches!(bytes[i - 1], b' ' | b'\t')) {
            comment_idx = Some(i);
            break;
        }
    }
    let (value_raw, comment_raw) = match comment_idx {
        Some(idx) => (&rest_raw[..idx], rest_raw[idx..].trim_end()),
        None => (rest_raw, ""),
    };
    Some((key, value_raw.trim(), comment_raw))
}

fn leading_spaces(line: &str) -> usize {
    line.bytes().take_while(|b| *b == b' ').count()
}

fn detect_child_indent(lines: &[String], root_idx: usize) -> String {
    for line in &lines[root_idx + 1..] {
        if split_yaml_top_level_header(line).is_some() {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = leading_spaces(line);
        if indent > 0 {
            return " ".repeat(indent);
        }
    }
    String::from("  ")
}

fn find_section_insert_index(lines: &[String], root_idx: usize) -> usize {
    let mut last_content_idx = root_idx;
    for (offset, line) in lines[root_idx + 1..].iter().enumerate() {
        let idx = root_idx + 1 + offset;
        if split_yaml_top_level_header(line).is_some() {
            return last_content_idx + 1;
        }
        if !line.trim().is_empty() && (leading_spaces(line) > 0 || !line.starts_with('#')) {
            last_content_idx = idx;
        }
    }
    last_content_idx + 1
}

pub(crate) fn is_mcp_servers_key(key: &str) -> bool {
    matches!(key, "mcp_servers" | "\"mcp_servers\"" | "'mcp_servers'")
}

fn remove_mcp_server_entry(raw: &str, slug: &str) -> Vec<String> {
    let normalized = raw.replace("\r\n", "\n");
    let start_marker = format!("# character-kit:begin {slug}");
    let end_marker = format!("# character-kit:end {slug}");
    let target_prefix = format!("{slug}:");

    let mut out: Vec<String> = Vec::new();
    let mut buffered: Vec<String> = Vec::new();
    let mut marker_buffered: Vec<String> = Vec::new();
    let mut in_section = false;
    let mut section_child_indent: Option<usize> = None;
    let mut skipping = false;
    let mut skipping_markers = false;

    for line in normalized.split('\n') {
        let trimmed = line.trim();
        let indent_len = leading_spaces(line);
        if skipping_markers {
            if let Some((key, _, _)) = split_yaml_top_level_header(line) {
                skipping_markers = false;
                out.append(&mut marker_buffered);
                if skipping {
                    skipping = false;
                    out.append(&mut buffered);
                }
                in_section = is_mcp_servers_key(key);
                section_child_indent = None;
                out.push(line.to_owned());
                continue;
            }
            if trimmed == end_marker {
                skipping_markers = false;
                marker_buffered.clear();
            } else {
                marker_buffered.push(line.to_owned());
            }
            continue;
        }
        if in_section && trimmed == start_marker && indent_len > 0 {
            if skipping {
                skipping = false;
                out.append(&mut buffered);
            }
            skipping_markers = true;
            marker_buffered.clear();
            marker_buffered.push(line.to_owned());
            continue;
        }

        if let Some((key, _, _)) = split_yaml_top_level_header(line) {
            in_section = is_mcp_servers_key(key);
            section_child_indent = None;
            if skipping {
                skipping = false;
                out.append(&mut buffered);
            }
            out.push(line.to_owned());
            continue;
        }

        if in_section {
            if section_child_indent.is_none()
                && !trimmed.is_empty()
                && !trimmed.starts_with('#')
                && indent_len > 0
            {
                section_child_indent = Some(indent_len);
            }
            let child_indent = section_child_indent.unwrap_or(2);
            if trimmed.is_empty()
                || (trimmed.starts_with('#')
                    && (section_child_indent.is_none() || indent_len <= child_indent))
            {
                if skipping {
                    buffered.push(line.to_owned());
                } else {
                    out.push(line.to_owned());
                }
                continue;
            }
            if indent_len == child_indent
                && (trimmed == target_prefix || trimmed.starts_with(&format!("{target_prefix} ")))
            {
                buffered.clear();
                skipping = true;
                continue;
            }
            if indent_len == child_indent && skipping {
                skipping = false;
                out.append(&mut buffered);
            }
        }

        if skipping {
            buffered.clear();
            continue;
        }
        out.push(line.to_owned());
    }

    if skipping {
        out.append(&mut buffered);
    }
    if skipping_markers {
        out.append(&mut marker_buffered);
    }
    out
}

fn entry_lines(slug: &str, url: &str, child_indent: &str, is_local_tier0: bool) -> Vec<String> {
    let field_indent = format!("{child_indent}  ");
    let escaped = escape_yaml_double_quoted(url);
    let mut lines = vec![
        format!("{child_indent}# character-kit:begin {slug}"),
        format!("{child_indent}{slug}:"),
        format!("{field_indent}url: \"{escaped}\""),
    ];
    if !is_local_tier0 {
        lines.push(format!("{field_indent}auth: oauth"));
    }
    lines.push(format!("{child_indent}# character-kit:end {slug}"));
    lines
}

fn remove_managed_legacy_resourzeus_entry(raw: &str) -> Vec<String> {
    let normalized = raw.replace("\r\n", "\n");
    let start_marker = "# character-kit:begin resourzeus";
    let end_marker = "# character-kit:end resourzeus";
    let mut out: Vec<String> = Vec::new();
    let mut marker_buffered: Vec<String> = Vec::new();
    let mut in_section = false;
    let mut skipping_markers = false;

    for line in normalized.split('\n') {
        let trimmed = line.trim();
        let indent_len = leading_spaces(line);
        if skipping_markers {
            if let Some((key, _, _)) = split_yaml_top_level_header(line) {
                skipping_markers = false;
                out.append(&mut marker_buffered);
                in_section = is_mcp_servers_key(key);
                out.push(line.to_owned());
                continue;
            }
            marker_buffered.push(line.to_owned());
            if trimmed == end_marker {
                let is_official_legacy = marker_buffered.iter().any(|l| {
                    let t = l.trim();
                    matches!(
                        t,
                        "url: \"https://resourzeus.coloradostartups.org/mcp\""
                            | "url: \"https://resourzeus.coloradostartups.org/mcp/\""
                            | "url: 'https://resourzeus.coloradostartups.org/mcp'"
                            | "url: 'https://resourzeus.coloradostartups.org/mcp/'"
                            | "url: https://resourzeus.coloradostartups.org/mcp"
                            | "url: https://resourzeus.coloradostartups.org/mcp/"
                    )
                });
                if !is_official_legacy {
                    out.append(&mut marker_buffered);
                } else {
                    marker_buffered.clear();
                }
                skipping_markers = false;
            }
            continue;
        }
        if let Some((key, _, _)) = split_yaml_top_level_header(line) {
            in_section = is_mcp_servers_key(key);
            out.push(line.to_owned());
            continue;
        }
        if in_section && trimmed == start_marker && indent_len > 0 {
            skipping_markers = true;
            marker_buffered.clear();
            marker_buffered.push(line.to_owned());
            continue;
        }
        out.push(line.to_owned());
    }
    if skipping_markers {
        out.append(&mut marker_buffered);
    }
    out
}

/// Inserts or updates a teammate entry inside Hermes `mcp_servers:` while preserving existing YAML.
pub fn upsert_hermes_yaml(existing: Option<&str>, slug: &str, url: &str) -> Result<String, String> {
    let safe_slug = validate_teammate_slug(slug)?;
    let (safe_url, is_local_tier0) = validate_hermes_mcp_url(url)?;

    let Some(raw) = existing.filter(|s| !s.trim().is_empty()) else {
        let mut lines = vec![String::from("mcp_servers:")];
        lines.extend(entry_lines(&safe_slug, &safe_url, "  ", is_local_tier0));
        lines.push(String::new());
        return Ok(lines.join("\n"));
    };

    let normalized_root = raw.replace("\r\n", "\n");
    if let Some(first) = normalized_root
        .split('\n')
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        && (first.starts_with('{')
            || first.starts_with('[')
            || first.starts_with("- ")
            || first == "-")
    {
        return Err(String::from(
            "Unsupported YAML root format in Hermes config; expected a block mapping.",
        ));
    }

    let mut clean_lines = remove_mcp_server_entry(raw, &safe_slug);
    if safe_slug == "knowstor" {
        let intermediate = clean_lines.join("\n");
        clean_lines = remove_managed_legacy_resourzeus_entry(&intermediate);
    }
    let root_idx = clean_lines.iter().position(|line| {
        matches!(split_yaml_top_level_header(line), Some((key, _, _)) if is_mcp_servers_key(key))
    });

    let Some(idx) = root_idx else {
        if clean_lines.last().is_some_and(|l| !l.is_empty()) {
            clean_lines.push(String::new());
        }
        clean_lines.push(String::from("mcp_servers:"));
        clean_lines.extend(entry_lines(&safe_slug, &safe_url, "  ", is_local_tier0));
        let joined = clean_lines.join("\n");
        return Ok(format!("{}\n", joined.trim_end()));
    };

    let header_comment = match split_yaml_top_level_header(&clean_lines[idx]) {
        Some((_, value_part, comment_part)) => {
            if !value_part.is_empty()
                && value_part != "{}"
                && value_part != "null"
                && value_part != "~"
            {
                return Err(String::from(
                    "Unsupported inline YAML value for mcp_servers; convert it to a block mapping before connecting.",
                ));
            }
            comment_part.to_owned()
        }
        None => String::new(),
    };

    let child_indent = detect_child_indent(&clean_lines, idx);
    let block = entry_lines(&safe_slug, &safe_url, &child_indent, is_local_tier0);
    clean_lines[idx] = if header_comment.is_empty() {
        String::from("mcp_servers:")
    } else {
        format!("mcp_servers: {header_comment}")
    };
    let insert_idx = find_section_insert_index(&clean_lines, idx);
    clean_lines.splice(insert_idx..insert_idx, block);
    let joined = clean_lines.join("\n");
    Ok(format!("{}\n", joined.trim_end()))
}

/// Refuses symbolic links at `config_path` and its immediate parent directory (`.hermes`).
pub fn reject_symlinks(config_path: &Path) -> Result<(), String> {
    if let Some(parent) = config_path.parent()
        && let Ok(meta) = fs::symlink_metadata(parent)
        && meta.file_type().is_symlink()
    {
        return Err(format!(
            "Refusing to write through symbolic link directory: {}",
            parent.display()
        ));
    }
    if let Ok(meta) = fs::symlink_metadata(config_path)
        && meta.file_type().is_symlink()
    {
        return Err(format!(
            "Refusing to write through symbolic link file: {}",
            config_path.display()
        ));
    }
    Ok(())
}

fn next_backup_path(config_path: &Path) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let file_name = config_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config.yaml");
    let parent = config_path.parent().unwrap_or_else(|| Path::new("."));
    let candidate = parent.join(format!("{file_name}.bak.{stamp}"));
    if fs::symlink_metadata(&candidate).is_err() {
        return candidate;
    }
    let mut seq = 1u32;
    loop {
        let retry = parent.join(format!("{file_name}.bak.{stamp}-{seq}"));
        if fs::symlink_metadata(&retry).is_err() {
            return retry;
        }
        seq += 1;
    }
}

fn preview_hermes_config(
    config_path: &Path,
    slug: &str,
    mcp_url: &str,
) -> Result<(Option<String>, String), String> {
    reject_symlinks(config_path)?;
    let existing = match fs::read_to_string(config_path) {
        Ok(content) => Some(content),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("Failed reading {}: {err}", config_path.display())),
    };
    let next_content = upsert_hermes_yaml(existing.as_deref(), slug, mcp_url)?;
    Ok((existing, next_content))
}

/// Atomically updates `config_path` (mode `0600`) after backing up any pre-existing file.
pub fn write_hermes_config_at(
    config_path: &Path,
    slug: &str,
    mcp_url: &str,
) -> Result<HermesWireOutcome, String> {
    let (existing, next_content) = preview_hermes_config(config_path, slug, mcp_url)?;
    if existing.as_deref() == Some(next_content.as_str()) {
        return Ok(HermesWireOutcome {
            changed: false,
            file_path: config_path.to_path_buf(),
            backup_path: None,
        });
    }

    if let Some(parent) = config_path.parent() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt as _;
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(parent)
                .map_err(|e| format!("Failed creating {}: {e}", parent.display()))?;
        }
        #[cfg(not(unix))]
        {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating {}: {e}", parent.display()))?;
        }
    }

    reject_symlinks(config_path)?;

    let backup_path = if let Some(raw) = existing.as_deref() {
        let backup = next_backup_path(config_path);
        write_atomic(&backup, raw.as_bytes()).map_err(|e| e.to_string())?;
        Some(backup)
    } else {
        None
    };

    write_atomic(config_path, next_content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(HermesWireOutcome {
        changed: true,
        file_path: config_path.to_path_buf(),
        backup_path,
    })
}

fn default_hermes_config_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    Ok(home.join(".hermes").join("config.yaml"))
}

#[tauri::command]
pub async fn wire_hermes_config<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, PluginState>,
    slug: String,
    mcp_url: String,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let safe_slug = validate_teammate_slug(&slug)?;
    let (safe_url, is_local_tier0) = validate_hermes_mcp_url(&mcp_url)?;
    let config_path = default_hermes_config_path(&app)?;

    let (existing, next_content) = preview_hermes_config(&config_path, &safe_slug, &safe_url)?;
    if existing.as_deref() == Some(next_content.as_str()) {
        return Ok(json!({
            "changed": false,
            "filePath": config_path.display().to_string(),
            "backupPath": Value::Null,
        }));
    }

    let summary = json!({
        "action": "Update Hermes MCP configuration",
        "tier": if is_local_tier0 { "tier0_local" } else { "tier1_cloudflare" },
        "targetPath": config_path.display().to_string(),
        "teammate": safe_slug,
        "mcpUrl": safe_url,
        "backupBeforeWrite": existing.is_some(),
        "fileMode": "0600",
    });
    state
        .request_approval(&app, "Approve Hermes MCP Config Update", &summary)
        .await?;

    let outcome = write_hermes_config_at(&config_path, &safe_slug, &safe_url)?;
    Ok(json!({
        "changed": outcome.changed,
        "filePath": outcome.file_path.display().to_string(),
        "backupPath": outcome.backup_path.map(|p| p.display().to_string()),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("colympus-hermes-{tag}-{nanos}"))
    }

    #[test]
    fn creates_new_config_with_0600_mode_and_is_idempotent() {
        let dir = temp_dir("create");
        let cfg = dir.join(".hermes").join("config.yaml");

        let first = write_hermes_config_at(
            &cfg,
            "legallas",
            "https://legallas.coloradostartups.workers.dev/mcp",
        )
        .unwrap();
        assert!(first.changed);
        assert!(first.backup_path.is_none());

        let content = fs::read_to_string(&cfg).unwrap();
        assert!(content.contains("mcp_servers:"));
        assert!(content.contains("# character-kit:begin legallas"));
        assert!(content.contains("url: \"https://legallas.coloradostartups.workers.dev/mcp\""));
        assert!(content.contains("auth: oauth"));
        assert!(content.contains("# character-kit:end legallas"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&cfg).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let second = write_hermes_config_at(
            &cfg,
            "legallas",
            "https://legallas.coloradostartups.workers.dev/mcp",
        )
        .unwrap();
        assert!(!second.changed);
        assert!(second.backup_path.is_none());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn updates_existing_config_preserving_keys_comments_and_creating_backup() {
        let dir = temp_dir("update");
        let hermes_dir = dir.join(".hermes");
        fs::create_dir_all(&hermes_dir).unwrap();
        let cfg = hermes_dir.join("config.yaml");
        let original = concat!(
            "# Top comment\n",
            "model: llama3.2\n",
            "mcp_servers:\n",
            "    other:\n",
            "        url: \"https://other.workers.dev/mcp\"\n",
            "        auth: oauth\n",
            "    # character-kit:begin legallas\n",
            "    legallas:\n",
            "        url: \"https://old.workers.dev/mcp\"\n",
            "        auth: oauth\n",
            "    # character-kit:end legallas\n",
            "telemetry: false\n"
        );
        fs::write(&cfg, original).unwrap();

        let res = write_hermes_config_at(
            &cfg,
            "legallas",
            "https://legallas.coloradostartups.workers.dev/mcp",
        )
        .unwrap();
        assert!(res.changed);
        let backup = res.backup_path.expect("backup must be created on overwrite");
        assert_eq!(fs::read_to_string(&backup).unwrap(), original);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&backup).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let updated = fs::read_to_string(&cfg).unwrap();
        assert!(updated.contains("# Top comment"));
        assert!(updated.contains("model: llama3.2"));
        assert!(updated.contains("https://other.workers.dev/mcp"));
        assert!(updated.contains("https://legallas.coloradostartups.workers.dev/mcp"));
        assert!(!updated.contains("https://old.workers.dev/mcp"));
        assert!(updated.contains("telemetry: false"));

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn rejects_invalid_slugs_urls_window_labels_and_symlinks() {
        assert!(validate_teammate_slug("unknown-bot").is_err());
        assert!(validate_teammate_slug("../legallas").is_err());
        assert!(validate_teammate_slug("Legallas").is_ok());

        for bad in [
            "",
            "http://legallas.workers.dev/mcp",
            "https://user:pass@legallas.workers.dev/mcp",
            "https://127.0.0.1/mcp",
            "https://example.com/mcp",
            "https://example.com./mcp",
            "https://demo.example.org/mcp",
            "https://legallas.workers.dev/mcp\"evil",
        ] {
            assert!(validate_mcp_url(bad).is_err(), "{bad} must be rejected");
        }

        let orphaned = concat!(
            "model: keep\n",
            "mcp_servers:\n",
            "  # character-kit:begin legallas\n",
            "  stale:\n",
            "    url: \"https://stale.workers.dev/mcp\"\n",
            "telemetry: false\n"
        );
        let merged = upsert_hermes_yaml(
            Some(orphaned),
            "legallas",
            "https://legallas.coloradostartups.workers.dev/mcp",
        )
        .unwrap();
        assert!(merged.contains("model: keep"));
        assert!(merged.contains("telemetry: false"));
        assert!(merged.contains("https://stale.workers.dev/mcp"));
        assert!(merged.contains("https://legallas.coloradostartups.workers.dev/mcp"));

        let outside_marker = concat!(
            "other_section:\n",
            "  # character-kit:begin legallas\n",
            "  keep_me: true\n",
            "  # character-kit:end legallas\n",
            "mcp_servers:\n",
            "  existing:\n",
            "    url: \"https://existing.workers.dev/mcp\"\n"
        );
        let outside_merged = upsert_hermes_yaml(
            Some(outside_marker),
            "legallas",
            "https://legallas.coloradostartups.workers.dev/mcp",
        )
        .unwrap();
        assert!(outside_merged.contains("keep_me: true"));
        assert!(outside_merged.contains("https://existing.workers.dev/mcp"));

        let unmarkered_then_orphan = concat!(
            "mcp_servers:\n",
            "  legallas:\n",
            "    url: \"https://old.workers.dev/mcp\"\n",
            "  # character-kit:begin legallas\n",
            "  other:\n",
            "    url: \"https://other.workers.dev/mcp\"\n",
            "telemetry:\n",
            "  enabled: false\n"
        );
        let preserved_next = upsert_hermes_yaml(
            Some(unmarkered_then_orphan),
            "legallas",
            "https://legallas.coloradostartups.workers.dev/mcp",
        )
        .unwrap();
        assert!(preserved_next.contains("enabled: false"));
        assert!(preserved_next.contains("https://other.workers.dev/mcp"));
        assert!(!preserved_next.contains("https://old.workers.dev/mcp"));

        for bad_root in ["{}", "{ model: \"x\" }", "- item\n", "[\n  1\n]"] {
            let err = upsert_hermes_yaml(
                Some(bad_root),
                "legallas",
                "https://legallas.coloradostartups.workers.dev/mcp",
            )
            .unwrap_err();
            assert!(!err.contains("item"));
            assert!(!err.contains("model"));
        }

        let inline_err = upsert_hermes_yaml(
            Some("mcp_servers: { secret_token: \"abc\" }\n"),
            "legallas",
            "https://legallas.coloradostartups.workers.dev/mcp",
        )
        .unwrap_err();
        assert!(!inline_err.contains("secret_token"));
        assert!(!inline_err.contains("abc"));

        for quoted in ["\"mcp_servers\":\n", "'mcp_servers':\n"] {
            let updated_q = upsert_hermes_yaml(
                Some(&format!("{quoted}  other:\n    url: \"https://other.workers.dev/mcp\"\n")),
                "legallas",
                "https://legallas.coloradostartups.workers.dev/mcp",
            )
            .unwrap();
            assert_eq!(updated_q.matches("mcp_servers:").count(), 1);
            assert!(updated_q.contains("https://other.workers.dev/mcp"));
            assert!(updated_q.contains("https://legallas.coloradostartups.workers.dev/mcp"));
        }

        assert!(require_main_window_label("main").is_ok());
        assert!(require_main_window_label("approve-1").is_err());

        let legacy_hermes = "mcp_servers:\n  # character-kit:begin resourzeus\n  resourzeus:\n    url: \"https://resourzeus.coloradostartups.org/mcp\"\n    auth: oauth\n  # character-kit:end resourzeus\n  other:\n    url: \"https://other.workers.dev/mcp\"\n";
        let migrated = upsert_hermes_yaml(
            Some(legacy_hermes),
            "knowstor",
            "https://knowstor.coloradostartups.org/mcp",
        )
        .unwrap();
        assert!(!migrated.contains("resourzeus:"));
        assert!(migrated.contains("knowstor:"));
        assert!(migrated.contains("https://other.workers.dev/mcp"));

        let custom_legacy = "mcp_servers:\n  resourzeus:\n    url: \"https://team.example.org/mcp\"\n    auth: oauth\n";
        let preserved = upsert_hermes_yaml(
            Some(custom_legacy),
            "knowstor",
            "https://knowstor.coloradostartups.org/mcp",
        )
        .unwrap();
        assert!(preserved.contains("resourzeus:"));
        assert!(preserved.contains("https://team.example.org/mcp"));
        assert!(preserved.contains("knowstor:"));

        #[cfg(unix)]
        {
            let dir = temp_dir("symlink");
            let real_dir = dir.join("real");
            fs::create_dir_all(&real_dir).unwrap();
            let real_file = real_dir.join("config.yaml");
            fs::write(&real_file, "model: keep\n").unwrap();

            let hermes_dir = dir.join(".hermes");
            fs::create_dir_all(&hermes_dir).unwrap();
            let sym_cfg = hermes_dir.join("config.yaml");
            std::os::unix::fs::symlink(&real_file, &sym_cfg).unwrap();
            assert!(
                write_hermes_config_at(
                    &sym_cfg,
                    "legallas",
                    "https://legallas.coloradostartups.workers.dev/mcp"
                )
                .is_err()
            );

            let sym_parent = dir.join("sym-hermes");
            std::os::unix::fs::symlink(&real_dir, &sym_parent).unwrap();
            let sym_parent_cfg = sym_parent.join("config.yaml");
            assert!(
                write_hermes_config_at(
                    &sym_parent_cfg,
                    "legallas",
                    "https://legallas.coloradostartups.workers.dev/mcp"
                )
                .is_err()
            );

            fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn supports_tier0_loopback_without_oauth_and_rejects_non_loopback_http() {
        assert_eq!(
            validate_local_loopback_mcp_url("http://127.0.0.1:8787/mcp").unwrap(),
            "http://127.0.0.1:8787/mcp"
        );
        assert_eq!(
            validate_local_loopback_mcp_url("http://127.0.0.1:8787").unwrap(),
            "http://127.0.0.1:8787/"
        );
        assert_eq!(
            validate_hermes_mcp_url("http://127.0.0.1:8787/mcp").unwrap(),
            (String::from("http://127.0.0.1:8787/mcp"), true)
        );
        assert_eq!(
            validate_hermes_mcp_url("https://legallas.coloradostartups.workers.dev/mcp").unwrap(),
            (String::from("https://legallas.coloradostartups.workers.dev/mcp"), false)
        );

        for bad in [
            "http://0.0.0.0:8787/mcp",
            "http://localhost:8787/mcp",
            "http://192.168.1.5:8787/mcp",
            "http://[::1]:8787/mcp",
            "http://127.0.0.1/mcp",
            "http://127.0.0.1:0/mcp",
            "http://127.0.0.1:99999/mcp",
            "https://127.0.0.1:8787/mcp",
            "http://user:pass@127.0.0.1:8787/mcp",
        ] {
            assert!(validate_hermes_mcp_url(bad).is_err(), "{bad} must be rejected");
        }

        let dir = temp_dir("tier0");
        let cfg = dir.join(".hermes").join("config.yaml");
        let outcome = write_hermes_config_at(&cfg, "legallas", "http://127.0.0.1:8787/mcp").unwrap();
        assert!(outcome.changed);
        let text = fs::read_to_string(&cfg).unwrap();
        assert!(text.contains("url: \"http://127.0.0.1:8787/mcp\""));
        assert!(!text.contains("auth: oauth"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&cfg).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let replaced = write_hermes_config_at(
            &cfg,
            "legallas",
            "https://legallas.coloradostartups.workers.dev/mcp",
        )
        .unwrap();
        assert!(replaced.changed);
        assert!(replaced.backup_path.is_some());
        let upgraded = fs::read_to_string(&cfg).unwrap();
        assert!(upgraded.contains("auth: oauth"));
        assert!(!upgraded.contains("127.0.0.1:8787"));

        fs::remove_dir_all(&dir).unwrap();
    }
}
