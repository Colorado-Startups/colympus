//! Safe 23-app AI client MCP auto-wirer aligned with `@colorado-startups/ai-application-connectors`.
//!
//! Safety guarantees:
//! - Only the 23 allowlisted client IDs and their fixed home-relative config paths are writable.
//! - Caller-supplied filesystem paths are never accepted over Tauri IPC.
//! - Symlinks at config paths and immediate parent directories are refused unconditionally.
//! - Existing config files are backed up to `<file>.bak.<timestamp>` and updated atomically at `0600`.
//! - Changing an existing wired endpoint URL requires BOTH `confirm_endpoint_change == true` AND
//!   explicit Wax Seal SHA-256 approval showing `previousMcpUrl` and `mcpUrl`.
//! - Portal-only and workspace-relative clients return
//!   manual handoff instructions without touching disk.

use std::{
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use character_kit_core::files::write_atomic;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};
use tauri_plugin_character_kit::PluginState;

use crate::hermes::{
    is_mcp_servers_key, reject_symlinks, split_yaml_top_level_header, upsert_hermes_yaml,
    validate_hermes_mcp_url, validate_teammate_slug,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AiConfigFormat {
    Json,
    Toml,
    Yaml,
    Portal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiRemoteConfigKind {
    McpServersYaml,
    ExtensionsYaml,
    McpServers,
    NestedMcpServers,
    RemoteMcpObject,
    StreamableHttpMcpServers,
    ContextServers,
    StreamableMcpServers,
    HttpUrlMcpServers,
    ServerUrlMcpServers,
    HttpServers,
    HttpMcpServers,
    TomlMcpServers,
    TomlMcpServersArray,
    Portal,
}

#[derive(Debug, Clone, Copy)]
pub struct AiClientTarget {
    pub id: &'static str,
    pub name: &'static str,
    pub format: AiConfigFormat,
    pub kind: AiRemoteConfigKind,
    pub darwin_rel: Option<&'static str>,
    pub linux_rel: Option<&'static str>,
    pub win_rel: Option<&'static str>,
    pub portal_label: Option<&'static str>,
}

pub use crate::ai_clients_generated::AI_CLIENT_TARGETS;

fn require_main_window_label(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err(String::from(
            "AI client config commands may only be invoked from the main window",
        ));
    }
    Ok(())
}

pub fn find_client_target(client_id: &str) -> Option<&'static AiClientTarget> {
    let clean = client_id.trim().to_ascii_lowercase();
    AI_CLIENT_TARGETS.iter().find(|c| c.id == clean)
}

pub fn resolve_target_path(target: &AiClientTarget, home: &Path) -> Option<PathBuf> {
    let rel = if cfg!(target_os = "macos") {
        target.darwin_rel
    } else if cfg!(target_os = "windows") {
        target.win_rel
    } else {
        target.linux_rel
    }?;
    // Honor XDG_CONFIG_HOME / XDG_DATA_HOME on Linux when set to an absolute path.
    if cfg!(not(any(target_os = "macos", target_os = "windows"))) {
        if let Some(rest) = rel.strip_prefix(".config/")
            && let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from)
            && xdg.is_absolute()
        {
            let mut p = xdg;
            for seg in rest.split('/') {
                p.push(seg);
            }
            return Some(p);
        }
        if let Some(rest) = rel.strip_prefix(".local/share/")
            && let Some(xdg) = std::env::var_os("XDG_DATA_HOME").map(PathBuf::from)
            && xdg.is_absolute()
        {
            let mut p = xdg;
            for seg in rest.split('/') {
                p.push(seg);
            }
            return Some(p);
        }
    }
    let mut path = home.to_path_buf();
    for seg in rel.split('/') {
        path.push(seg);
    }
    Some(path)
}

fn json_root_and_entry(kind: AiRemoteConfigKind, url: &str, is_local: bool) -> (&'static [&'static str], Value) {
    match kind {
        AiRemoteConfigKind::NestedMcpServers => (
            &["mcp", "servers"],
            if is_local {
                json!({ "url": url, "transport": "streamable-http" })
            } else {
                json!({ "url": url, "transport": "streamable-http", "auth": "oauth" })
            },
        ),
        AiRemoteConfigKind::RemoteMcpObject => (
            &["mcp"],
            json!({ "type": "remote", "url": url, "enabled": true }),
        ),
        AiRemoteConfigKind::StreamableHttpMcpServers => (
            &["mcpServers"],
            json!({ "type": "streamableHttp", "url": url, "disabled": false }),
        ),
        AiRemoteConfigKind::ContextServers => (
            &["context_servers"],
            json!({ "source": "custom", "url": url }),
        ),
        AiRemoteConfigKind::StreamableMcpServers => (
            &["mcpServers"],
            json!({ "type": "streamable", "url": url }),
        ),
        AiRemoteConfigKind::HttpUrlMcpServers => (
            &["mcpServers"],
            json!({ "httpUrl": url }),
        ),
        AiRemoteConfigKind::ServerUrlMcpServers => (
            &["mcpServers"],
            json!({ "serverUrl": url }),
        ),
        AiRemoteConfigKind::HttpServers => (
            &["servers"],
            json!({ "type": "http", "url": url }),
        ),
        AiRemoteConfigKind::HttpMcpServers => (
            &["mcpServers"],
            json!({ "type": "http", "url": url }),
        ),
        _ => {
            if is_local {
                (&["mcpServers"], json!({ "url": url }))
            } else {
                (&["mcpServers"], json!({ "url": url, "type": "http" }))
            }
        }
    }
}

fn unquote_toml_or_yaml(raw: &str) -> String {
    let t = raw.trim();
    if t.len() >= 2 && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\''))) {
        t[1..t.len() - 1].to_owned()
    } else {
        t.to_owned()
    }
}

/// Strips JSONC `//` line comments, `/* ... */` block comments, and trailing commas outside strings.
pub fn parse_jsonc(raw: &str) -> Result<Value, String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    let mut in_str = false;
    let mut esc = false;
    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            out.push(b);
            if esc {
                esc = false;
            } else if b == b'\\' {
                esc = true;
            } else if b == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        if b == b'"' {
            in_str = true;
            out.push(b);
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            continue;
        }
        out.push(b);
        i += 1;
    }
    // Remove trailing commas immediately before '}' or ']' outside strings.
    let mut clean = Vec::with_capacity(out.len());
    let mut j = 0usize;
    in_str = false;
    esc = false;
    while j < out.len() {
        let b = out[j];
        if in_str {
            clean.push(b);
            if esc {
                esc = false;
            } else if b == b'\\' {
                esc = true;
            } else if b == b'"' {
                in_str = false;
            }
            j += 1;
            continue;
        }
        if b == b'"' {
            in_str = true;
            clean.push(b);
            j += 1;
            continue;
        }
        if b == b',' {
            let mut k = j + 1;
            while k < out.len() && matches!(out[k], b' ' | b'\t' | b'\r' | b'\n') {
                k += 1;
            }
            if k < out.len() && matches!(out[k], b'}' | b']') {
                j += 1;
                continue;
            }
        }
        clean.push(b);
        j += 1;
    }
    let text = std::str::from_utf8(&clean).map_err(|e| format!("Invalid UTF-8 in JSONC: {e}"))?;
    serde_json::from_str(text).map_err(|e| format!("Existing JSON config is invalid: {e}"))
}

/// Extracts a previously wired MCP URL for `slug` from existing config text, if present.
pub fn extract_existing_endpoint_url(
    target: &AiClientTarget,
    existing: &str,
    slug: &str,
) -> Option<String> {
    match target.format {
        AiConfigFormat::Portal => None,
        AiConfigFormat::Json => {
            let root: Value = parse_jsonc(existing).ok()?;
            let (root_path, _) = json_root_and_entry(target.kind, "", false);
            let mut cursor = &root;
            for key in root_path {
                cursor = cursor.get(*key)?;
            }
            let entry = cursor.get(slug)?;
            for field in ["url", "serverUrl", "httpUrl"] {
                if let Some(u) = entry.get(field).and_then(Value::as_str) {
                    let clean = u.trim();
                    if !clean.is_empty() {
                        return Some(clean.to_owned());
                    }
                }
            }
            None
        }
        AiConfigFormat::Yaml => {
            let marker = format!("{slug}:");
            let mut in_section = false;
            let mut in_entry = false;
            let mut entry_indent = 0usize;
            for line in existing.lines() {
                let trimmed = line.trim();
                let indent = line.bytes().take_while(|b| *b == b' ').count();
                if let Some((key, _, _)) = split_yaml_top_level_header(line) {
                    in_section = match target.kind {
                        AiRemoteConfigKind::ExtensionsYaml => {
                            matches!(key, "extensions" | "\"extensions\"" | "'extensions'")
                        }
                        _ => is_mcp_servers_key(key),
                    };
                    in_entry = false;
                    continue;
                }
                if !in_section {
                    continue;
                }
                if !in_entry && (trimmed == marker || trimmed.starts_with(&format!("{marker} "))) {
                    in_entry = true;
                    entry_indent = indent;
                    continue;
                }
                if in_entry {
                    if !trimmed.is_empty() && !trimmed.starts_with('#') && indent <= entry_indent {
                        in_entry = trimmed == marker || trimmed.starts_with(&format!("{marker} "));
                        entry_indent = indent;
                        continue;
                    }
                    if let Some(rest) = trimmed
                        .strip_prefix("url:")
                        .or_else(|| trimmed.strip_prefix("uri:"))
                    {
                        let u = unquote_toml_or_yaml(rest);
                        if !u.is_empty() {
                            return Some(u);
                        }
                    }
                }
            }
            None
        }
        AiConfigFormat::Toml => {
            let section_header = format!("[mcp_servers.{slug}]");
            if target.kind == AiRemoteConfigKind::TomlMcpServersArray {
                let mut block_name: Option<String> = None;
                let mut block_url: Option<String> = None;
                let mut in_vibe_entry = false;
                for line in existing.lines() {
                    let trimmed = line.trim();
                    if trimmed == "[[mcp_servers]]" {
                        if block_name.as_deref() == Some(slug) && block_url.is_some() {
                            return block_url;
                        }
                        in_vibe_entry = true;
                        block_name = None;
                        block_url = None;
                        continue;
                    }
                    if trimmed.starts_with('[') {
                        if in_vibe_entry && block_name.as_deref() == Some(slug) && block_url.is_some() {
                            return block_url;
                        }
                        in_vibe_entry = false;
                        block_name = None;
                        block_url = None;
                        continue;
                    }
                    if in_vibe_entry {
                        if let Some(rest) = trimmed.strip_prefix("name =") {
                            let val = unquote_toml_or_yaml(rest);
                            if !val.is_empty() {
                                block_name = Some(val);
                            }
                        } else if let Some(rest) = trimmed.strip_prefix("url =") {
                            let val = unquote_toml_or_yaml(rest);
                            if !val.is_empty() {
                                block_url = Some(val);
                            }
                        }
                    }
                }
                if in_vibe_entry && block_name.as_deref() == Some(slug) {
                    return block_url;
                }
                return None;
            }
            let mut in_section = false;
            for line in existing.lines() {
                let trimmed = line.trim();
                if trimmed == section_header {
                    in_section = true;
                    continue;
                }
                if trimmed.starts_with('[') {
                    in_section = false;
                    continue;
                }
                if in_section
                    && let Some(rest) = trimmed.strip_prefix("url =")
                {
                    let u = unquote_toml_or_yaml(rest);
                    if !u.is_empty() {
                        return Some(u);
                    }
                }
            }
            None
        }
    }
}

fn upsert_extensions_yaml(existing: Option<&str>, slug: &str, url: &str) -> Result<String, String> {
    let raw = existing.unwrap_or("");
    let normalized = raw.replace("\r\n", "\n");
    let mut lines: Vec<String> = if normalized.is_empty() {
        Vec::new()
    } else {
        normalized.split('\n').map(ToOwned::to_owned).collect()
    };
    let ext_idx = lines.iter().position(|l| l.trim() == "extensions:");
    let entry = vec![
        format!("  {slug}:"),
        String::from("    enabled: true"),
        format!("    name: \"{slug}\""),
        String::from("    type: streamable_http"),
        format!("    uri: \"{url}\""),
    ];
    let Some(start) = ext_idx else {
        if lines.last().is_some_and(|l| !l.trim().is_empty()) {
            lines.push(String::new());
        }
        lines.push(String::from("extensions:"));
        lines.extend(entry);
        return Ok(format!("{}\n", lines.join("\n").trim_end()));
    };
    let mut end = lines.len();
    for (offset, line) in lines[start + 1..].iter().enumerate() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && !trimmed.starts_with('#') && !line.starts_with(' ') {
            end = start + 1 + offset;
            break;
        }
    }
    let mut cleaned: Vec<String> = Vec::new();
    let mut skip = false;
    for line in &lines[start + 1..end] {
        let trimmed = line.trim();
        let indent = line.bytes().take_while(|b| *b == b' ').count();
        if indent == 2 && trimmed == format!("{slug}:") {
            skip = true;
            continue;
        }
        if skip && indent <= 2 && !trimmed.is_empty() {
            skip = false;
        }
        if !skip {
            cleaned.push(line.clone());
        }
    }
    cleaned.extend(entry);
    let mut out = Vec::new();
    out.extend_from_slice(&lines[..=start]);
    out.extend(cleaned);
    out.extend_from_slice(&lines[end..]);
    Ok(format!("{}\n", out.join("\n").trim_end()))
}

fn upsert_toml_config(
    kind: AiRemoteConfigKind,
    existing: Option<&str>,
    slug: &str,
    url: &str,
) -> String {
    let raw = existing.unwrap_or("").replace("\r\n", "\n");
    let escaped_url = url.replace('\\', "\\\\").replace('"', "\\\"");
    if kind == AiRemoteConfigKind::TomlMcpServersArray {
        let mut kept = Vec::new();
        let mut block: Vec<String> = Vec::new();
        let mut in_vibe = false;
        let flush = |block: &mut Vec<String>, kept: &mut Vec<String>| {
            if block.is_empty() {
                return;
            }
            let matches_slug = block.iter().any(|l| {
                l.trim()
                    .strip_prefix("name =")
                    .is_some_and(|v| unquote_toml_or_yaml(v) == slug)
            });
            if !matches_slug {
                kept.append(block);
            } else {
                block.clear();
            }
        };
        for line in raw.lines() {
            let t = line.trim();
            if t == "[[mcp_servers]]" {
                flush(&mut block, &mut kept);
                in_vibe = true;
                block.push(line.to_owned());
            } else if t.starts_with('[') && in_vibe {
                flush(&mut block, &mut kept);
                in_vibe = false;
                kept.push(line.to_owned());
            } else if in_vibe {
                block.push(line.to_owned());
            } else {
                kept.push(line.to_owned());
            }
        }
        flush(&mut block, &mut kept);
        if kept.last().is_some_and(|l| !l.trim().is_empty()) {
            kept.push(String::new());
        }
        kept.push(String::from("[[mcp_servers]]"));
        kept.push(format!("name = \"{slug}\""));
        kept.push(String::from("transport = \"streamable-http\""));
        kept.push(format!("url = \"{escaped_url}\""));
        return format!("{}\n", kept.join("\n").trim_end());
    }

    let target_header = format!("[mcp_servers.{slug}]");
    let mut kept = Vec::new();
    let mut skipping = false;
    for line in raw.lines() {
        let t = line.trim();
        if t == target_header || t.starts_with(&format!("[mcp_servers.{slug}.")) {
            skipping = true;
            continue;
        }
        if t.starts_with('[') {
            skipping = false;
        }
        if !skipping {
            kept.push(line.to_owned());
        }
    }
    if kept.last().is_some_and(|l| !l.trim().is_empty()) {
        kept.push(String::new());
    }
    kept.push(target_header);
    kept.push(format!("url = \"{escaped_url}\""));
    format!("{}\n", kept.join("\n").trim_end())
}

pub fn render_next_client_config(
    target: &AiClientTarget,
    existing: Option<&str>,
    slug: &str,
    url: &str,
    is_local: bool,
) -> Result<String, String> {
    match target.format {
        AiConfigFormat::Portal => Err(format!(
            "{} uses manual portal handoff; no local config file is written",
            target.name
        )),
        AiConfigFormat::Yaml => match target.kind {
            AiRemoteConfigKind::McpServersYaml => upsert_hermes_yaml(existing, slug, url),
            AiRemoteConfigKind::ExtensionsYaml => upsert_extensions_yaml(existing, slug, url),
            _ => Err(String::from("Unsupported YAML client format")),
        },
        AiConfigFormat::Toml => Ok(upsert_toml_config(target.kind, existing, slug, url)),
        AiConfigFormat::Json => {
            let mut root: Value = match existing.filter(|s| !s.trim().is_empty()) {
                Some(raw) => parse_jsonc(raw)?,
                None => json!({}),
            };
            let root_obj = root
                .as_object_mut()
                .ok_or_else(|| String::from("Existing JSON config root must be an object"))?;
            let (root_path, entry) = json_root_and_entry(target.kind, url, is_local);
            let mut cursor = root_obj;
            for key in root_path {
                let next = cursor
                    .entry((*key).to_owned())
                    .or_insert_with(|| json!({}));
                cursor = next.as_object_mut().ok_or_else(|| {
                    format!("Existing JSON key '{key}' must be an object")
                })?;
            }
            cursor.insert(slug.to_owned(), entry);
            serde_json::to_string_pretty(&root)
                .map(|s| format!("{s}\n"))
                .map_err(|e| e.to_string())
        }
    }
}

fn next_backup_path(config_path: &Path) -> PathBuf {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let file_name = config_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config");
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

pub fn wire_client_config_at(
    target: &AiClientTarget,
    config_path: &Path,
    slug: &str,
    mcp_url: &str,
    confirm_endpoint_change: bool,
) -> Result<Value, String> {
    wire_client_config_at_expected(target, config_path, slug, mcp_url, confirm_endpoint_change, None)
}

/// Core testable writer enforcing symlink refusal, endpoint-change confirmation, TOCTOU check, `.bak`, and `0600`.
pub fn wire_client_config_at_expected(
    target: &AiClientTarget,
    config_path: &Path,
    slug: &str,
    mcp_url: &str,
    confirm_endpoint_change: bool,
    expected_previous_url: Option<Option<&str>>,
) -> Result<Value, String> {
    let safe_slug = validate_teammate_slug(slug)?;
    let (safe_url, is_local) = validate_hermes_mcp_url(mcp_url)?;
    reject_symlinks(config_path)?;
    let existing = match fs::read_to_string(config_path) {
        Ok(s) => Some(s),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("Failed reading {}: {err}", config_path.display())),
    };
    let previous_url = existing
        .as_deref()
        .and_then(|raw| extract_existing_endpoint_url(target, raw, &safe_slug));
    if let Some(expected) = expected_previous_url
        && previous_url.as_deref() != expected
    {
        return Err(String::from(
            "Config file changed during approval; please re-confirm the endpoint update",
        ));
    }
    let endpoint_changed = previous_url
        .as_deref()
        .is_some_and(|prev| prev != safe_url);
    if endpoint_changed && !confirm_endpoint_change {
        return Err(format!(
            "Endpoint changed from {} to {safe_url}; fresh confirmation required",
            previous_url.as_deref().unwrap_or("")
        ));
    }

    let next_content = render_next_client_config(
        target,
        existing.as_deref(),
        &safe_slug,
        &safe_url,
        is_local,
    )?;
    if existing.as_deref() == Some(next_content.as_str()) {
        return Ok(json!({
            "mode": "auto_file",
            "clientId": target.id,
            "changed": false,
            "endpointChanged": false,
            "previousMcpUrl": previous_url,
            "mcpUrl": safe_url,
            "filePath": config_path.display().to_string(),
            "backupPath": Value::Null,
        }));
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
    Ok(json!({
        "mode": "auto_file",
        "clientId": target.id,
        "changed": true,
        "endpointChanged": endpoint_changed,
        "previousMcpUrl": previous_url,
        "mcpUrl": safe_url,
        "filePath": config_path.display().to_string(),
        "backupPath": backup_path.map(|p| p.display().to_string()),
    }))
}

#[tauri::command]
pub fn detect_ai_clients<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    slug: Option<String>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let check_slug = match slug.as_deref() {
        Some(s) if !s.trim().is_empty() => Some(validate_teammate_slug(s)?),
        _ => None,
    };
    let mut clients = Vec::with_capacity(AI_CLIENT_TARGETS.len());
    for target in AI_CLIENT_TARGETS {
        if target.format == AiConfigFormat::Portal {
            clients.push(json!({
                "id": target.id,
                "name": target.name,
                "format": target.format,
                "installed": false,
                "writable": false,
                "manualHandoff": true,
                "portalLabel": target.portal_label,
                "configPath": Value::Null,
                "configuredUrl": Value::Null,
            }));
            continue;
        }
        let Some(path) = resolve_target_path(target, &home) else {
            continue;
        };
        let symlink_refused = reject_symlinks(&path).is_err();
        let exists = !symlink_refused && path.is_file();
        let dir_exists = !symlink_refused
            && path.parent().is_some_and(|p| p.is_dir());
        let configured_url = if exists && let Some(s) = check_slug.as_deref() {
            fs::read_to_string(&path)
                .ok()
                .and_then(|raw| extract_existing_endpoint_url(target, &raw, s))
        } else {
            None
        };
        clients.push(json!({
            "id": target.id,
            "name": target.name,
            "format": target.format,
            "installed": exists || dir_exists,
            "writable": !symlink_refused,
            "manualHandoff": false,
            "symlinkRefused": symlink_refused,
            "configPath": path.display().to_string(),
            "configuredUrl": configured_url,
        }));
    }
    Ok(json!({
        "count": clients.len(),
        "clients": clients,
    }))
}

#[tauri::command]
pub async fn wire_ai_client_config<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, PluginState>,
    client_id: String,
    slug: String,
    mcp_url: String,
    confirm_endpoint_change: bool,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let target = find_client_target(&client_id)
        .ok_or_else(|| format!("Unknown AI client ID: {client_id}"))?;
    let safe_slug = validate_teammate_slug(&slug)?;
    let (safe_url, is_local) = validate_hermes_mcp_url(&mcp_url)?;

    if target.format == AiConfigFormat::Portal {
        return Ok(json!({
            "mode": "manual_handoff",
            "clientId": target.id,
            "name": target.name,
            "portalLabel": target.portal_label,
            "mcpUrl": safe_url,
            "requiresFreshConfirmation": true,
            "changed": false,
        }));
    }

    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let config_path = resolve_target_path(target, &home)
        .ok_or_else(|| format!("Client {} has no local config path on this OS", target.name))?;
    reject_symlinks(&config_path)?;
    let existing = match fs::read_to_string(&config_path) {
        Ok(s) => Some(s),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("Failed reading {}: {err}", config_path.display())),
    };
    let previous_url = existing
        .as_deref()
        .and_then(|raw| extract_existing_endpoint_url(target, raw, &safe_slug));
    let endpoint_changed = previous_url
        .as_deref()
        .is_some_and(|prev| prev != safe_url);
    if endpoint_changed && !confirm_endpoint_change {
        return Err(format!(
            "Endpoint changed from {} to {safe_url}; fresh confirmation required",
            previous_url.as_deref().unwrap_or("")
        ));
    }

    let summary = json!({
        "action": format!("Update {} MCP configuration", target.name),
        "clientId": target.id,
        "tier": if is_local { "tier0_local" } else { "tier1_cloudflare" },
        "targetPath": config_path.display().to_string(),
        "teammate": safe_slug,
        "previousMcpUrl": previous_url,
        "mcpUrl": safe_url,
        "endpointChanged": endpoint_changed,
        "freshConfirmationReceived": confirm_endpoint_change,
        "backupBeforeWrite": existing.is_some(),
        "fileMode": "0600",
    });
    state
        .request_approval(
            &app,
            &format!("Approve {} MCP Config Update", target.name),
            &summary,
        )
        .await?;

    wire_client_config_at_expected(
        target,
        &config_path,
        &safe_slug,
        &safe_url,
        confirm_endpoint_change,
        Some(previous_url.as_deref()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("colympus-aiconnect-{tag}-{nanos}"))
    }

    fn target_by_kind(kind: AiRemoteConfigKind) -> &'static AiClientTarget {
        AI_CLIENT_TARGETS
            .iter()
            .find(|c| c.kind == kind)
            .expect("target kind must exist in generated registry")
    }

    #[test]
    fn registry_contains_all_33_clients_with_hermes_first() {
        assert_eq!(AI_CLIENT_TARGETS.len(), 33);
        assert_eq!(AI_CLIENT_TARGETS[0].id, "hermes");
        assert!(find_client_target(" HERMES ").is_some());
        assert!(find_client_target("nonexistent").is_none());
        let unique_ids: std::collections::HashSet<&str> = AI_CLIENT_TARGETS
            .iter()
            .map(|c| {
                assert!(!c.id.is_empty());
                c.id
            })
            .collect();
        assert_eq!(unique_ids.len(), 33);
        assert_eq!(
            AI_CLIENT_TARGETS
                .iter()
                .filter(|c| c.format == AiConfigFormat::Portal)
                .count(),
            11
        );
    }

    #[test]
    fn wires_json_toml_yaml_and_enforces_fresh_confirmation_on_endpoint_change() {
        let dir = temp_dir("formats");
        let url_a = "https://legallas-a.workers.dev/mcp";
        let url_b = "https://legallas-b.workers.dev/mcp";

        // JSON (serverUrl)
        let ag_target = target_by_kind(AiRemoteConfigKind::ServerUrlMcpServers);
        let ag_path = dir.join("ag.json");
        let r1 = wire_client_config_at(ag_target, &ag_path, "legallas", url_a, false).unwrap();
        assert_eq!(r1["changed"], true);
        assert_eq!(r1["endpointChanged"], false);

        // Changing endpoint WITHOUT fresh confirmation MUST fail closed and leave file unchanged.
        let before_fail = fs::read_to_string(&ag_path).unwrap();
        assert!(wire_client_config_at(ag_target, &ag_path, "legallas", url_b, false).is_err());
        assert_eq!(fs::read_to_string(&ag_path).unwrap(), before_fail);

        // Changing endpoint WITH fresh confirmation succeeds and writes .bak backup at 0600.
        let r2 = wire_client_config_at(ag_target, &ag_path, "legallas", url_b, true).unwrap();
        assert_eq!(r2["changed"], true);
        assert_eq!(r2["endpointChanged"], true);
        assert_eq!(r2["previousMcpUrl"], url_a);
        assert!(r2["backupPath"].is_string());
        let updated: Value = serde_json::from_str(&fs::read_to_string(&ag_path).unwrap()).unwrap();
        assert_eq!(updated["mcpServers"]["legallas"]["serverUrl"], url_b);

        // TOML table
        let toml_target = target_by_kind(AiRemoteConfigKind::TomlMcpServers);
        let toml_path = dir.join("config.toml");
        wire_client_config_at(toml_target, &toml_path, "legallas", url_a, false).unwrap();
        assert!(wire_client_config_at(toml_target, &toml_path, "legallas", url_b, false).is_err());
        wire_client_config_at(toml_target, &toml_path, "legallas", url_b, true).unwrap();
        assert!(fs::read_to_string(&toml_path).unwrap().contains(url_b));

        // YAML extensions
        let ext_yaml = target_by_kind(AiRemoteConfigKind::ExtensionsYaml);
        let ext_path = dir.join("extensions.yaml");
        wire_client_config_at(ext_yaml, &ext_path, "legallas", url_a, false).unwrap();
        assert!(wire_client_config_at(ext_yaml, &ext_path, "legallas", url_b, false).is_err());
        wire_client_config_at(ext_yaml, &ext_path, "legallas", url_b, true).unwrap();
        assert!(fs::read_to_string(&ext_path).unwrap().contains(url_b));

        // Nested mcp.servers.<slug> with auth: "oauth".
        let oc_target = target_by_kind(AiRemoteConfigKind::NestedMcpServers);
        let oc_path = dir.join("openclaw.json");
        wire_client_config_at(oc_target, &oc_path, "legallas", url_a, false).unwrap();
        let oc_json: Value = serde_json::from_str(&fs::read_to_string(&oc_path).unwrap()).unwrap();
        assert_eq!(oc_json["mcp"]["servers"]["legallas"]["url"], url_a);
        assert_eq!(oc_json["mcp"]["servers"]["legallas"]["auth"], "oauth");
        assert!(wire_client_config_at(oc_target, &oc_path, "legallas", url_b, false).is_err());
        wire_client_config_at(oc_target, &oc_path, "legallas", url_b, true).unwrap();
        let oc_json2: Value = serde_json::from_str(&fs::read_to_string(&oc_path).unwrap()).unwrap();
        assert_eq!(oc_json2["mcp"]["servers"]["legallas"]["url"], url_b);

        // TOML array handles url before name.
        let vibe_target = target_by_kind(AiRemoteConfigKind::TomlMcpServersArray);
        let vibe_sample = format!("[[mcp_servers]]\nurl = \"{url_a}\"\nname = \"legallas\"\n");
        assert_eq!(
            extract_existing_endpoint_url(vibe_target, &vibe_sample, "legallas").as_deref(),
            Some(url_a)
        );

        // JSONC context_servers with comments and trailing commas round-trips cleanly.
        let zed_target = target_by_kind(AiRemoteConfigKind::ContextServers);
        let zed_path = dir.join("zed.json");
        fs::write(
            &zed_path,
            format!(
                "{{\n  // Default comment\n  \"context_servers\": {{\n    \"legallas\": {{ \"source\": \"custom\", \"url\": \"{url_a}\", }},\n  }},\n}}\n"
            ),
        )
        .unwrap();
        assert!(wire_client_config_at(zed_target, &zed_path, "legallas", url_b, false).is_err());
        wire_client_config_at(zed_target, &zed_path, "legallas", url_b, true).unwrap();
        let zed_json: Value = serde_json::from_str(&fs::read_to_string(&zed_path).unwrap()).unwrap();
        assert_eq!(zed_json["context_servers"]["legallas"]["url"], url_b);

        // Quoted Hermes YAML section keys ("mcp_servers": and 'mcp_servers':) trigger endpoint-change guard.
        let hermes_target = target_by_kind(AiRemoteConfigKind::McpServersYaml);
        for quoted_hdr in ["\"mcp_servers\":", "'mcp_servers':"] {
            let q_path = dir.join("hermes-quoted.yaml");
            fs::write(
                &q_path,
                format!("{quoted_hdr}\n  legallas:\n    url: \"{url_a}\"\n    auth: oauth\n"),
            )
            .unwrap();
            assert!(wire_client_config_at(hermes_target, &q_path, "legallas", url_b, false).is_err());
            let ok = wire_client_config_at(hermes_target, &q_path, "legallas", url_b, true).unwrap();
            assert_eq!(ok["endpointChanged"], true);
            assert_eq!(ok["previousMcpUrl"], url_a);
        }

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&ag_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        fs::remove_dir_all(&dir).unwrap();
    }
}
