#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Install Colympus ($0 Free open-source Linux desktop app) with mandatory SHA-256 verification.

set -euo pipefail

REPO_SLUG="Colorado-Startups/colympus"
DEFAULT_VERSION="v1.1.0"
VERSION="$DEFAULT_VERSION"
ARCH=""
METHOD="appimage"
SOURCE_DIR=""
INSTALL_DIR="${HOME}/.local/bin"
DRY_RUN=0
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage: install-linux.sh [OPTIONS]

Install the Colympus open-source Linux desktop app with mandatory SHA-256 verification.

Options:
  --version <tag>       Release tag to install (default: v1.1.0)
  --arch <x64|arm64>    Target architecture (default: auto-detect via uname -m)
  --method <type>       Install method: appimage (default, user-local) or deb (apt-get/dpkg)
  --source-dir <dir>    Read SHA256SUMS-<arch>.txt and bundle from a local directory
  --install-dir <dir>   Target binary directory for appimage (default: ~/.local/bin)
  --dry-run             Print resolved plan without downloading or writing files
  --uninstall           Remove user-local Colympus AppImage, desktop entry, and icon
  --help                Show this help message
EOF
}

die() {
  printf 'colympus-install: error: %s\n' "$1" >&2
  exit 1
}

validate_version() {
  local v="$1"
  if [[ ! "$v" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][A-Za-z0-9]+)*$ ]]; then
    die "invalid version tag '$v' (expected semver tag like v1.1.0)"
  fi
}

detect_arch() {
  local machine
  machine="$(uname -m)"
  case "$machine" in
    x86_64 | amd64) printf 'x64\n' ;;
    aarch64 | arm64) printf 'arm64\n' ;;
    *) die "unsupported CPU architecture '$machine' (supported: x86_64, amd64, aarch64, arm64)" ;;
  esac
}

validate_arch() {
  case "$1" in
    x64 | arm64) ;;
    *) die "unsupported --arch '$1' (expected x64 or arm64)" ;;
  esac
}

validate_method() {
  case "$1" in
    appimage | deb) ;;
    *) die "unsupported --method '$1' (expected appimage or deb)" ;;
  esac
}

compute_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print tolower($1)}'
  else
    die "neither sha256sum nor shasum is installed"
  fi
}

resolve_asset_entry() {
  local sums_file="$1"
  local ext="$2"
  local matched_hash=""
  local matched_name=""
  local line hash name

  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" ]] && continue
    hash="${line%%[[:space:]]*}"
    name="${line#"$hash"}"
    name="${name#"${name%%[![:space:]]*}"}"
    name="${name#\*}"
    if [[ "$name" == *".$ext" ]]; then
      if [[ ! "$hash" =~ ^[0-9A-Fa-f]{64}$ ]]; then
        die "invalid SHA-256 digest in checksum file for '$name'"
      fi
      if [[ ! "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*\.(AppImage|deb)$ ]] || [[ "$name" == *".."* ]]; then
        die "unsafe asset filename '$name' in checksum file"
      fi
      if [[ -n "$matched_name" ]]; then
        die "multiple .$ext entries found in checksum file ('$matched_name', '$name')"
      fi
      matched_hash="$(printf '%s' "$hash" | tr '[:upper:]' '[:lower:]')"
      matched_name="$name"
    fi
  done <"$sums_file"

  if [[ -z "$matched_name" ]]; then
    die "no .$ext asset entry found in checksum file"
  fi
  printf '%s %s\n' "$matched_hash" "$matched_name"
}

fetch_https() {
  local url="$1"
  local dest="$2"
  curl --proto '=https' --tlsv1.2 -fsSL --retry 3 --retry-delay 2 -o "$dest" "$url"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version)
      [[ $# -ge 2 ]] || die "--version requires a value"
      VERSION="$2"
      shift 2
      ;;
    --arch)
      [[ $# -ge 2 ]] || die "--arch requires a value"
      ARCH="$2"
      shift 2
      ;;
    --method)
      [[ $# -ge 2 ]] || die "--method requires a value"
      METHOD="$2"
      shift 2
      ;;
    --source-dir)
      [[ $# -ge 2 ]] && [[ -n "$2" ]] || die "--source-dir requires a non-empty value"
      SOURCE_DIR="$2"
      shift 2
      ;;
    --install-dir)
      [[ $# -ge 2 ]] && [[ -n "$2" ]] || die "--install-dir requires a non-empty value"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    --help | -h)
      usage
      exit 0
      ;;
    *)
      die "unknown option '$1' (run with --help for usage)"
      ;;
  esac
done

DATA_HOME="${XDG_DATA_HOME:-${HOME}/.local/share}"
if [[ "$INSTALL_DIR" != /* ]]; then
  INSTALL_DIR="${PWD}/${INSTALL_DIR}"
fi
INSTALL_DIR="${INSTALL_DIR%/}"
[[ -n "$INSTALL_DIR" ]] || INSTALL_DIR="/"
DESKTOP_FILE="${DATA_HOME}/applications/colympus.desktop"
ICON_FILE="${DATA_HOME}/icons/hicolor/256x256/apps/colympus.png"
BIN_FILE="${INSTALL_DIR}/colympus"

if [[ "$UNINSTALL" -eq 1 ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    printf 'Would remove: %s\n' "$BIN_FILE" "$DESKTOP_FILE" "$ICON_FILE"
    exit 0
  fi
  rm -f "$BIN_FILE" "$DESKTOP_FILE" "$ICON_FILE"
  printf 'Uninstalled user-local Colympus files from %s and %s\n' "$INSTALL_DIR" "$DATA_HOME"
  exit 0
fi

validate_version "$VERSION"
if [[ -z "$ARCH" ]]; then
  ARCH="$(detect_arch)"
fi
validate_arch "$ARCH"
validate_method "$METHOD"

if [[ "$METHOD" == "appimage" ]]; then
  ASSET_EXT="AppImage"
else
  ASSET_EXT="deb"
fi

SUMS_NAME="SHA256SUMS-${ARCH}.txt"
RELEASE_BASE_URL="https://github.com/${REPO_SLUG}/releases/download/${VERSION}"
ICON_URL="https://raw.githubusercontent.com/${REPO_SLUG}/${VERSION}/desktop-linux/src-tauri/icons/128x128@2x.png"

if [[ -n "$SOURCE_DIR" ]]; then
  SUMS_SOURCE="${SOURCE_DIR}/${SUMS_NAME}"
else
  SUMS_SOURCE="${RELEASE_BASE_URL}/${SUMS_NAME}"
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  printf 'Version:   %s\n' "$VERSION"
  printf 'Arch:      %s\n' "$ARCH"
  printf 'Method:    %s\n' "$METHOD"
  printf 'Checksums: %s\n' "$SUMS_SOURCE"
  if [[ "$METHOD" == "appimage" ]]; then
    printf 'Binary:    %s\n' "$BIN_FILE"
    printf 'Desktop:   %s\n' "$DESKTOP_FILE"
    printf 'Icon:      %s\n' "$ICON_FILE"
  else
    printf 'Install:   sudo apt-get install <verified .deb> (resolves dependencies)\n'
  fi
  exit 0
fi

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

SUMS_PATH="${TMP_DIR}/${SUMS_NAME}"
if [[ -n "$SOURCE_DIR" ]]; then
  [[ -f "$SUMS_SOURCE" ]] || die "missing local checksum file '$SUMS_SOURCE'"
  cp "$SUMS_SOURCE" "$SUMS_PATH"
else
  command -v curl >/dev/null 2>&1 || die "curl is required to download Colympus releases"
  fetch_https "$SUMS_SOURCE" "$SUMS_PATH"
fi

read -r EXPECTED_HASH ASSET_NAME < <(resolve_asset_entry "$SUMS_PATH" "$ASSET_EXT")
ASSET_PATH="${TMP_DIR}/${ASSET_NAME}"

if [[ -n "$SOURCE_DIR" ]]; then
  LOCAL_ASSET="${SOURCE_DIR}/${ASSET_NAME}"
  [[ -f "$LOCAL_ASSET" ]] || die "missing local release artifact '$LOCAL_ASSET'"
  cp "$LOCAL_ASSET" "$ASSET_PATH"
else
  fetch_https "${RELEASE_BASE_URL}/${ASSET_NAME}" "$ASSET_PATH"
fi

ACTUAL_HASH="$(compute_sha256 "$ASSET_PATH")"
if [[ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]]; then
  die "SHA-256 mismatch for ${ASSET_NAME}: expected ${EXPECTED_HASH}, got ${ACTUAL_HASH}"
fi
printf 'Verified SHA-256 for %s: %s\n' "$ASSET_NAME" "$ACTUAL_HASH"

if [[ "$METHOD" == "deb" ]]; then
  if [[ "$(id -u)" -eq 0 ]] && command -v apt-get >/dev/null 2>&1; then
    apt-get install -y "$ASSET_PATH"
    printf 'Installed %s (%s)\n' "$ASSET_NAME" "$VERSION"
  elif command -v sudo >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
    sudo apt-get install -y "$ASSET_PATH"
    printf 'Installed %s (%s)\n' "$ASSET_NAME" "$VERSION"
  elif [[ "$(id -u)" -eq 0 ]] && command -v dpkg >/dev/null 2>&1; then
    dpkg -i "$ASSET_PATH"
    printf 'Installed %s (%s)\n' "$ASSET_NAME" "$VERSION"
  elif command -v sudo >/dev/null 2>&1 && command -v dpkg >/dev/null 2>&1; then
    sudo dpkg -i "$ASSET_PATH"
    printf 'Installed %s (%s)\n' "$ASSET_NAME" "$VERSION"
  else
    printf 'Verified %s; to install manually, download from:\n  %s/%s\n' "$ASSET_NAME" "$RELEASE_BASE_URL" "$ASSET_NAME"
    die "root or sudo with apt-get/dpkg is required for --method deb (use --method appimage for user-local install)"
  fi
  exit 0
fi

mkdir -p "$INSTALL_DIR" "${DATA_HOME}/applications"
if [[ -n "$SOURCE_DIR" ]]; then
  if [[ -f "${SOURCE_DIR}/colympus.png" ]]; then
    mkdir -p "${DATA_HOME}/icons/hicolor/256x256/apps" \
      && install -m 0644 "${SOURCE_DIR}/colympus.png" "$ICON_FILE" \
      || printf 'Warning: could not install the desktop icon; continuing.\n' >&2
  fi
else
  TMP_ICON="${TMP_DIR}/colympus.png"
  if fetch_https "$ICON_URL" "$TMP_ICON"; then
    mkdir -p "${DATA_HOME}/icons/hicolor/256x256/apps" \
      && install -m 0644 "$TMP_ICON" "$ICON_FILE" \
      || printf 'Warning: could not install the desktop icon; continuing.\n' >&2
  fi
fi

install -m 0755 "$ASSET_PATH" "$BIN_FILE"

ICON_LINE="Icon=colympus"
if [[ -f "$ICON_FILE" ]]; then
  ICON_LINE="Icon=${ICON_FILE}"
fi

# Escape Exec value per XDG Desktop Entry specification.
EXEC_BIN="${BIN_FILE//\\/\\\\}"
EXEC_BIN="${EXEC_BIN//\"/\\\"}"
EXEC_BIN="${EXEC_BIN//\$/\\\$}"
EXEC_BIN="${EXEC_BIN//\`/\\\`}"
EXEC_BIN="${EXEC_BIN//%/%%}"

cat >"$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=Colympus
Comment=Open-source coworking space for 10 Hero Agents (powered by AI)
Exec="${EXEC_BIN}"
${ICON_LINE}
Terminal=false
Categories=Office;Utility;
StartupWMClass=Colympus
EOF

printf 'Installed Colympus %s (%s) to %s\n' "$VERSION" "$ARCH" "$BIN_FILE"
printf 'Desktop launcher written to %s\n' "$DESKTOP_FILE"
case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *) printf 'Note: add %s to PATH to run colympus directly from your shell.\n' "$INSTALL_DIR" ;;
esac
printf 'Launch with: %s\n' "$BIN_FILE"
