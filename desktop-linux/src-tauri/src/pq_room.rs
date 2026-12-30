//! Post-quantum native authentication profile management for buyer data rooms.
//!
//! Wires `pq-auth-native` / `pq-auth-tauri` (`v0.2.0`) directly into the Colympus desktop
//! shell so existing buyer data rooms support OS Keychain session persistence across
//! restarts, RFC 8252 loopback PKCE OAuth sign-in, and native Passkey authentication.
//! Only non-secret room metadata (origin, issuer, public JWKS, RP ID, allowlisted origins)
//! is persisted to disk (`0600`). Session tokens stay strictly inside OS Keychain.

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use character_kit_core::{
    files::write_atomic,
    net::validate_public_https_url,
    pq_auth::PqAuthConfig,
    registry::is_blocked_mcp_host,
};
use pq_auth_native::{MAX_JWKS_BYTES, MlDsa65Keyring, SessionConfig, validate_account_id, validate_rp_id};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};
use tauri_plugin_character_kit::PluginState;
use url::Url;

pub const PQ_ROOM_PROFILE_SCHEMA: &str = "colorado-startups.colympus-pq-room/v1";
pub const PQ_ROOM_PROFILE_FILENAME: &str = "legallas-pq-room.json";
pub const DEFAULT_DESKTOP_CLIENT_ID: &str = "colympus-desktop";
const JWKS_FETCH_TIMEOUT: Duration = Duration::from_secs(15);

/// Non-secret buyer data room metadata persisted at `0600` to re-hydrate PQ Auth on restart.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedPqRoomProfile {
    pub schema: String,
    pub room_origin: String,
    pub issuer: String,
    pub authorize_url: String,
    pub token_url: String,
    pub client_id: String,
    pub audience: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jwks_json: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jwks_uri: Option<String>,
    pub passkey_rp_id: String,
    pub allowed_origins: Vec<String>,
}

/// Validates that the IPC caller is strictly the `main` window.
fn require_main_window_label(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err(String::from(
            "Legallas PQ room commands may only be invoked from the main window",
        ));
    }
    Ok(())
}

/// Validates a public HTTPS buyer room origin, rejecting credentials, placeholder hosts,
/// loopback/private IPs, and PRC hosts. Returns canonical `https://<host>[:port]`.
pub fn validate_buyer_room_origin(raw: &str) -> Result<String, String> {
    let clean = raw.trim();
    if clean.is_empty()
        || clean.chars().any(|c| {
            c.is_control() || matches!(c, ' ' | '\t' | '\n' | '\r' | '"' | '\'' | '\\' | '`' | '$')
        })
    {
        return Err(String::from(
            "Enter a valid https:// buyer data room origin without whitespace or quotes",
        ));
    }
    let parsed = validate_public_https_url(clean).map_err(|e| e.to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(String::from(
            "Buyer data room origin must not contain embedded credentials",
        ));
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(String::from(
            "Buyer data room origin must not contain query parameters or fragments",
        ));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| String::from("Buyer data room origin is missing a hostname"))?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if host == "example.com"
        || host.ends_with(".example.com")
        || host.ends_with(".example")
        || host.contains(".example.")
        || is_blocked_mcp_host(&host)
    {
        return Err(String::from(
            "Replace placeholder, local, or blocked domains with your live HTTPS buyer room origin",
        ));
    }
    let origin = match parsed.port() {
        Some(port) => format!("https://{host}:{port}"),
        None => format!("https://{host}"),
    };
    Ok(origin)
}

/// Validates an optional client ID string for OAuth/PKCE sign-in.
fn validate_client_id(raw: Option<&str>) -> Result<String, String> {
    let clean = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_DESKTOP_CLIENT_ID);
    if clean.len() > 128
        || !clean
            .bytes()
            .all(|b| matches!(b, b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-'))
    {
        return Err(String::from(
            "client_id must be 1 to 128 ASCII letters, digits, dots, underscores, or hyphens",
        ));
    }
    Ok(clean.to_owned())
}

/// Builds and validates a `PersistedPqRoomProfile` from user-supplied room inputs.
pub fn build_pq_room_profile(
    room_origin_raw: &str,
    mcp_origin_raw: Option<&str>,
    client_id_raw: Option<&str>,
    jwks_json_raw: Option<&str>,
    passkey_rp_id_raw: Option<&str>,
) -> Result<PersistedPqRoomProfile, String> {
    let room_origin = validate_buyer_room_origin(room_origin_raw)?;
    let parsed_room = Url::parse(&room_origin).map_err(|e| e.to_string())?;
    let default_rp_id = parsed_room
        .host_str()
        .ok_or_else(|| String::from("Buyer data room origin is missing host"))?
        .trim_end_matches('.')
        .to_ascii_lowercase();

    let mut allowed_origins = vec![room_origin.clone()];
    if let Some(raw_mcp) = mcp_origin_raw.map(str::trim).filter(|s| !s.is_empty()) {
        let mcp_origin = validate_buyer_room_origin(raw_mcp)?;
        if mcp_origin != room_origin {
            allowed_origins.push(mcp_origin);
        }
    }

    let client_id = validate_client_id(client_id_raw)?;

    let jwks_json = match jwks_json_raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            if raw.len() > MAX_JWKS_BYTES {
                return Err(String::from("Public JWKS JSON exceeds maximum allowed size"));
            }
            MlDsa65Keyring::from_jwks_json(raw)
                .map_err(|e| format!("Invalid ML-DSA-65 public JWKS: {e}"))?;
            Some(raw.to_owned())
        }
        None => None,
    };

    let passkey_rp_id = match passkey_rp_id_raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => raw.to_ascii_lowercase(),
        None => default_rp_id.clone(),
    };
    validate_rp_id(&passkey_rp_id).map_err(|e| format!("Invalid Passkey RP ID: {e}"))?;
    if passkey_rp_id != default_rp_id && !default_rp_id.ends_with(&format!(".{passkey_rp_id}")) {
        return Err(String::from(
            "Passkey RP ID must match or be a parent domain of the buyer data room host",
        ));
    }

    let profile = PersistedPqRoomProfile {
        schema: PQ_ROOM_PROFILE_SCHEMA.to_owned(),
        authorize_url: format!("{room_origin}/api/auth/oauth/authorize"),
        token_url: format!("{room_origin}/api/auth/oauth/token"),
        issuer: room_origin.clone(),
        audience: room_origin.clone(),
        jwks_uri: Some(format!("{room_origin}/.well-known/jwks.json")),
        room_origin,
        client_id,
        jwks_json,
        passkey_rp_id,
        allowed_origins,
    };
    // Validate resulting PqAuthConfig immediately.
    let _ = to_pq_auth_config(&profile)?;
    Ok(profile)
}

/// Converts a `PersistedPqRoomProfile` into a validated `character_kit_core::pq_auth::PqAuthConfig`.
pub fn to_pq_auth_config(profile: &PersistedPqRoomProfile) -> Result<PqAuthConfig, String> {
    if profile.schema != PQ_ROOM_PROFILE_SCHEMA {
        return Err(format!("Unsupported PQ room profile schema: {}", profile.schema));
    }
    let clean_origin = validate_buyer_room_origin(&profile.room_origin)?;
    if profile.allowed_origins.is_empty() {
        return Err(String::from("allowed_origins cannot be empty"));
    }
    let mut allowed = Vec::with_capacity(profile.allowed_origins.len());
    for origin in &profile.allowed_origins {
        allowed.push(validate_buyer_room_origin(origin)?);
    }
    if !allowed.iter().any(|o| o == &clean_origin) {
        return Err(String::from("allowed_origins must include room_origin"));
    }
    let mut session = SessionConfig::new(
        &profile.issuer,
        &profile.authorize_url,
        &profile.token_url,
        &profile.client_id,
        &profile.audience,
    );
    // Isolate OS Keychain session/refresh slots strictly per buyer room origin so a new room
    // can never receive a prior room's refresh_token.
    let origin_hash: String = Sha256::digest(clean_origin.as_bytes())
        .iter()
        .take(8)
        .map(|b| format!("{b:02x}"))
        .collect();
    let scoped_account = format!("room-{origin_hash}");
    validate_account_id(&scoped_account).map_err(|e| e.to_string())?;
    session.account_id = scoped_account;
    session.scopes = vec![
        String::from("openid"),
        String::from("profile"),
        String::from("email"),
        String::from("room.read"),
        String::from("room.write"),
    ];
    session.allow_http_loopback = false;

    let cfg = PqAuthConfig {
        session,
        jwks_json: profile.jwks_json.clone(),
        jwks_uri: profile.jwks_uri.clone(),
        allowed_origins: allowed,
        mobile_callback: None,
        prefers_ephemeral_session: false,
        passkey_rp_id: Some(profile.passkey_rp_id.clone()),
    };
    cfg.validate()?;
    Ok(cfg)
}

/// Refuses symlinks at the target file path and its immediate parent directory.
fn reject_symlinks(path: &Path) -> Result<(), String> {
    if let Some(parent) = path.parent()
        && let Ok(meta) = fs::symlink_metadata(parent)
        && meta.file_type().is_symlink()
    {
        return Err(format!(
            "Refusing to access PQ room profile through symlink directory: {}",
            parent.display()
        ));
    }
    if let Ok(meta) = fs::symlink_metadata(path)
        && meta.file_type().is_symlink()
    {
        return Err(format!(
            "Refusing to access PQ room profile through symlink file: {}",
            path.display()
        ));
    }
    Ok(())
}

/// Atomically persists a non-secret `PersistedPqRoomProfile` at mode `0600`.
pub fn save_pq_room_profile_at(path: &Path, profile: &PersistedPqRoomProfile) -> Result<(), String> {
    let _ = to_pq_auth_config(profile)?;
    if let Some(parent) = path.parent() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt as _;
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(parent)
                .map_err(|e| format!("Failed creating config dir: {e}"))?;
        }
        #[cfg(not(unix))]
        {
            fs::create_dir_all(parent).map_err(|e| format!("Failed creating config dir: {e}"))?;
        }
    }
    reject_symlinks(path)?;
    let encoded = serde_json::to_vec_pretty(profile).map_err(|e| e.to_string())?;
    write_atomic(path, &encoded).map_err(|e| e.to_string())
}

/// Loads and validates a persisted `PersistedPqRoomProfile`, returning `None` if absent.
pub fn load_pq_room_profile_at(path: &Path) -> Result<Option<PersistedPqRoomProfile>, String> {
    reject_symlinks(path)?;
    let raw = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Failed reading PQ room profile: {err}")),
    };
    if raw.len() > 128 * 1024 {
        return Err(String::from("Persisted PQ room profile exceeds maximum size"));
    }
    let profile: PersistedPqRoomProfile =
        serde_json::from_str(&raw).map_err(|e| format!("Invalid PQ room profile JSON: {e}"))?;
    let _ = to_pq_auth_config(&profile)?;
    Ok(Some(profile))
}

fn default_profile_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(PQ_ROOM_PROFILE_FILENAME))
}

/// Fetches the room's public-only ML-DSA-65 JWKS without following redirects.
async fn fetch_public_jwks(room_origin: &str) -> Result<String, String> {
    let jwks_url = format!("{room_origin}/.well-known/jwks.json");
    let client = reqwest::Client::builder()
        .timeout(JWKS_FETCH_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed creating JWKS HTTP client: {e}"))?;
    let mut resp = client
        .get(&jwks_url)
        .send()
        .await
        .map_err(|e| format!("Failed fetching JWKS: {}", e.without_url()))?;
    if !resp.status().is_success() {
        return Err(format!("JWKS endpoint returned HTTP {}", resp.status().as_u16()));
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Failed reading JWKS body: {}", e.without_url()))?
    {
        if buf.len().saturating_add(chunk.len()) > MAX_JWKS_BYTES {
            return Err(String::from("Public JWKS response exceeds maximum allowed size"));
        }
        buf.extend_from_slice(&chunk);
    }
    let text = String::from_utf8(buf).map_err(|_| String::from("JWKS response is not valid UTF-8"))?;
    MlDsa65Keyring::from_jwks_json(&text)
        .map_err(|e| format!("Room JWKS failed ML-DSA-65 validation: {e}"))?;
    Ok(text)
}

/// Re-hydrates a previously configured buyer data room PQ Auth runtime on desktop startup.
/// Existing session tokens stored in OS Keychain become active immediately with no re-login.
pub fn hydrate_pq_room_on_startup<R: Runtime>(app: &AppHandle<R>) {
    let Ok(path) = default_profile_path(app) else {
        return;
    };
    let Ok(Some(profile)) = load_pq_room_profile_at(&path) else {
        return;
    };
    if profile.jwks_json.is_none() {
        return;
    }
    let Ok(pq_cfg) = to_pq_auth_config(&profile) else {
        return;
    };
    let Some(state) = app.try_state::<PluginState>() else {
        return;
    };
    #[cfg(not(target_os = "ios"))]
    if let Ok(runtime) =
        tauri_plugin_character_kit::pq_auth::build_runtime_for_app(app, &state.config.service_id, &pq_cfg)
    {
        state.set_pq_auth_runtime(runtime);
    }
}

fn public_profile_json(profile: &PersistedPqRoomProfile) -> Value {
    json!({
        "schema": profile.schema,
        "roomOrigin": profile.room_origin,
        "issuer": profile.issuer,
        "authorizeUrl": profile.authorize_url,
        "tokenUrl": profile.token_url,
        "clientId": profile.client_id,
        "audience": profile.audience,
        "jwksConfigured": profile.jwks_json.is_some(),
        "passkeyRpId": profile.passkey_rp_id,
        "allowedOrigins": profile.allowed_origins,
    })
}

#[tauri::command]
pub async fn legallas_configure_pq_room<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, PluginState>,
    room_origin: String,
    mcp_origin: Option<String>,
    client_id: Option<String>,
    jwks_json: Option<String>,
    passkey_rp_id: Option<String>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let mut profile = build_pq_room_profile(
        &room_origin,
        mcp_origin.as_deref(),
        client_id.as_deref(),
        jwks_json.as_deref(),
        passkey_rp_id.as_deref(),
    )?;
    if profile.jwks_json.is_none() {
        let fetched = fetch_public_jwks(&profile.room_origin).await?;
        profile.jwks_json = Some(fetched);
    }
    let pq_cfg = to_pq_auth_config(&profile)?;
    #[cfg(not(target_os = "ios"))]
    let runtime = tauri_plugin_character_kit::pq_auth::build_runtime_for_app(
        &app,
        &state.config.service_id,
        &pq_cfg,
    )?;
    let path = default_profile_path(&app)?;
    save_pq_room_profile_at(&path, &profile)?;
    #[cfg(not(target_os = "ios"))]
    let (session_val, passkey_available) = {
        let session = runtime.pq_auth_session_status().ok();
        let passkey_avail = runtime.pq_passkey_available();
        state.set_pq_auth_runtime(runtime);
        (
            session.map(|s| serde_json::to_value(s).unwrap_or(Value::Null)).unwrap_or(Value::Null),
            passkey_avail,
        )
    };
    #[cfg(target_os = "ios")]
    let (session_val, passkey_available) = (Value::Null, false);

    Ok(json!({
        "configured": true,
        "profile": public_profile_json(&profile),
        "session": session_val,
        "passkeyAvailable": passkey_available,
    }))
}

#[tauri::command]
pub async fn legallas_pq_room_status<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, PluginState>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    let path = default_profile_path(&app)?;
    let profile = load_pq_room_profile_at(&path)?;
    let runtime = state.pq_auth_runtime();
    let (session_val, passkey_available) = if let Some(rt) = runtime.as_ref() {
        let session = rt
            .pq_auth_session_status()
            .ok()
            .map(|s| serde_json::to_value(s).unwrap_or(Value::Null))
            .unwrap_or(Value::Null);
        (session, rt.pq_passkey_available())
    } else {
        (Value::Null, false)
    };
    Ok(json!({
        "configured": profile.is_some(),
        "runtimeActive": runtime.is_some(),
        "profile": profile.as_ref().map(public_profile_json).unwrap_or(Value::Null),
        "session": session_val,
        "passkeyAvailable": passkey_available,
    }))
}

#[tauri::command]
pub async fn legallas_clear_pq_room<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    state: State<'_, PluginState>,
) -> Result<Value, String> {
    require_main_window_label(window.label())?;
    if let Some(rt) = state.pq_auth_runtime() {
        let _ = rt.pq_auth_logout();
    }
    let path = default_profile_path(&app)?;
    reject_symlinks(&path)?;
    match fs::remove_file(&path) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(format!("Failed removing PQ room profile: {err}")),
    }
    Ok(json!({ "cleared": true }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pq_auth_native::{
        AuthHttpTransport, BrowserLauncher, Clock, InMemorySecretStore, STORED_SESSION_SCHEMA_VERSION,
        SecretStore, SessionError, SessionManager, StoredSession, TokenEndpointResponse,
        TokenExchangeRequest, TokenRefreshRequest, TokenRevokeRequest,
    };
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("colympus-pq-room-{tag}-{nanos}"))
    }

    struct DummyTransport;
    impl AuthHttpTransport for DummyTransport {
        fn exchange_code(
            &self,
            _request: &TokenExchangeRequest<'_>,
        ) -> Result<TokenEndpointResponse, SessionError> {
            Err(SessionError::TransportFailed(String::from("unused")))
        }
        fn refresh_token(
            &self,
            _request: &TokenRefreshRequest<'_>,
        ) -> Result<TokenEndpointResponse, SessionError> {
            Err(SessionError::TransportFailed(String::from("unused")))
        }
        fn revoke_session(&self, _request: &TokenRevokeRequest<'_>) -> Result<(), SessionError> {
            Ok(())
        }
    }

    struct DummyBrowser;
    impl BrowserLauncher for DummyBrowser {
        fn open_authorize_url(&self, _url: &str) -> Result<(), SessionError> {
            Ok(())
        }
    }

    struct FixedClock(i64);
    impl Clock for FixedClock {
        fn now_seconds(&self) -> Result<i64, SessionError> {
            Ok(self.0)
        }
    }

    #[test]
    fn validates_buyer_room_origins_and_rejects_unsafe_inputs() {
        assert_eq!(
            validate_buyer_room_origin("https://Room.AcmeLegal.org/").unwrap(),
            "https://room.acmelegal.org"
        );
        for bad in [
            "",
            "http://room.acmelegal.org",
            "https://127.0.0.1",
            "https://localhost",
            "https://user:pass@room.acmelegal.org",
            "https://room.example.com",
            "https://room.acmelegal.org?next=/x",
            "https://room.acmelegal.org#frag",
            "https://room.deepseek.com",
        ] {
            assert!(validate_buyer_room_origin(bad).is_err(), "{bad} must be rejected");
        }
        assert!(
            build_pq_room_profile(
                "https://room.acmelegal.org",
                None,
                None,
                Some("not-valid-jwks"),
                None,
            )
            .is_err()
        );
    }

    #[test]
    fn persists_profile_atomically_with_0600_mode_and_refuses_symlinks() {
        let dir = temp_dir("persist");
        let path = dir.join("legallas-pq-room.json");
        let profile = build_pq_room_profile(
            "https://room.acmelegal.org",
            Some("https://mcp.acmelegal.org"),
            Some("colympus-desktop"),
            None,
            None,
        )
        .unwrap();
        save_pq_room_profile_at(&path, &profile).unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let loaded = load_pq_room_profile_at(&path).unwrap().expect("profile must load");
        assert_eq!(loaded, profile);
        assert_eq!(loaded.allowed_origins.len(), 2);

        // Distinct buyer room origins must derive distinct OS Keychain account IDs.
        let other = build_pq_room_profile(
            "https://other-room.acmelegal.org",
            None,
            Some("colympus-desktop"),
            None,
            None,
        )
        .unwrap();
        assert_ne!(
            to_pq_auth_config(&profile).unwrap().session.account_id,
            to_pq_auth_config(&other).unwrap().session.account_id
        );

        #[cfg(unix)]
        {
            let link_path = dir.join("symlink-room.json");
            std::os::unix::fs::symlink(&path, &link_path).unwrap();
            assert!(load_pq_room_profile_at(&link_path).is_err());
            assert!(save_pq_room_profile_at(&link_path, &profile).is_err());
        }

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn pq_auth_session_persists_across_simulated_restart() {
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
        use ml_dsa::{Keypair, MlDsa65, Seed, Signer, SigningKey};

        let store = InMemorySecretStore::new();
        let sk = SigningKey::<MlDsa65>::from_seed(&Seed::from([0x42u8; 32]));
        let pk_b64 = URL_SAFE_NO_PAD.encode(sk.verifying_key().encode().as_slice());
        let jwks = json!({
            "keys": [{
                "kty": "AKP",
                "alg": "ML-DSA-65",
                "use": "sig",
                "kid": "test-kid-1",
                "pub": pk_b64
            }]
        })
        .to_string();

        let profile = build_pq_room_profile(
            "https://room.acmelegal.org",
            None,
            None,
            Some(&jwks),
            None,
        )
        .unwrap();
        let cfg = to_pq_auth_config(&profile).unwrap();
        let keyring = cfg.build_keyring().unwrap();

        let payload = json!({
            "iss": cfg.session.issuer,
            "aud": cfg.session.audience,
            "sub": "member-owner-1",
            "email": "founder@acmelegal.org",
            "emailVerified": true,
            "displayName": "Founder Owner",
            "scopes": ["openid", "profile", "email", "room.read", "room.write"],
            "jti": "jti-restart-test-1",
            "iat": 1_800_000_000,
            "exp": 1_800_000_600
        });
        let p_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
        let signing_input = format!("v2.test-kid-1.{p_b64}");
        let sig_b64 = URL_SAFE_NO_PAD.encode(sk.sign(signing_input.as_bytes()).encode().as_slice());
        let assertion = format!("{signing_input}.{sig_b64}");

        // Persist a cryptographically signed ML-DSA-65 session record before "restart".
        let stored = StoredSession {
            schema_version: STORED_SESSION_SCHEMA_VERSION,
            issuer: cfg.session.issuer.clone(),
            audience: cfg.session.audience.clone(),
            member_id: String::from("member-owner-1"),
            email: Some(String::from("founder@acmelegal.org")),
            display_name: Some(String::from("Founder Owner")),
            email_verified: true,
            access_token: assertion,
            refresh_token: None,
            id_token: None,
            token_type: String::from("Bearer"),
            scopes: vec![
                String::from("openid"),
                String::from("profile"),
                String::from("email"),
                String::from("room.read"),
                String::from("room.write"),
            ],
            expires_at: 1_800_000_600,
        };
        store.store_session(&cfg.session.account_id, &stored).unwrap();

        // Simulate full app restart by building a fresh SessionManager against the same store.
        let restarted = SessionManager::with_clock(
            cfg.session.clone(),
            keyring,
            store,
            DummyTransport,
            DummyBrowser,
            FixedClock(1_800_000_100),
        )
        .unwrap();
        let status = restarted.session_status().unwrap();
        assert!(status.authenticated);
        assert_eq!(status.member_id.as_deref(), Some("member-owner-1"));
        assert_eq!(status.display_name.as_deref(), Some("Founder Owner"));
        assert!(status.email_verified);

        // Tampered token MUST fail closed as unauthenticated after restart.
        let tampered_store = InMemorySecretStore::new();
        let mut bad_stored = stored;
        bad_stored.access_token = String::from("v2.test-kid-1.bad.sig");
        tampered_store.store_session(&cfg.session.account_id, &bad_stored).unwrap();
        let bad_keyring = cfg.build_keyring().unwrap();
        let restarted_bad = SessionManager::with_clock(
            cfg.session,
            bad_keyring,
            tampered_store,
            DummyTransport,
            DummyBrowser,
            FixedClock(1_800_000_100),
        )
        .unwrap();
        assert!(!restarted_bad.session_status().unwrap().authenticated);
    }
}
