// SPDX-License-Identifier: Apache-2.0
// Pure browser-safe contracts for non-destructive cloud-drive folder sync, scoped sync tokens,
// PII screening, and tamper-evident daily preservation log verification.
// Zero node:* imports, zero raw secrets persisted in JS state.

export type CloudDriveProvider = 'icloud' | 'onedrive' | 'google_drive' | 'local';

export const CLOUD_DRIVE_LABELS: Readonly<Record<CloudDriveProvider, string>> = Object.freeze({
  icloud: 'iCloud Drive',
  onedrive: 'OneDrive',
  google_drive: 'Google Drive',
  local: 'Local Folder',
});

export interface FolderSyncConfigSnapshot {
  readonly schema: string;
  readonly roomKey: string;
  readonly roomOrigin: string;
  readonly rootFolder: string;
  readonly cloudProvider: CloudDriveProvider;
  readonly tokenFingerprintPrefix?: string | null;
  readonly lastSyncAt?: string | null;
  readonly lastLogPath?: string | null;
  readonly updatedAt: string;
}

export interface PreservationFileEntry {
  readonly relPath: string;
  readonly sizeBytes: number;
  readonly sha256Before: string;
  readonly sha256After: string;
  readonly originalUnchanged: boolean;
  readonly action: string;
}

export interface PreservationLogSummary {
  readonly scanned: number;
  readonly uploaded: number;
  readonly skippedUnchanged: number;
  readonly skippedPlaceholder: number;
  readonly skippedTooLarge: number;
  readonly blockedPii: number;
  readonly originalsVerifiedUnchanged: number;
  readonly allOriginalsSha256Unchanged: boolean;
}

export interface PreservationLogRun {
  readonly schema: string;
  readonly runId: string;
  readonly timestampUtc: string;
  readonly dateUtc: string;
  readonly dryRun: boolean;
  readonly roomOrigin: string;
  readonly roomKey: string;
  readonly cloudProvider: CloudDriveProvider;
  readonly rootFolder: string;
  readonly summary: PreservationLogSummary;
  readonly entries: readonly PreservationFileEntry[];
  readonly prevEntrySha256: string | null;
  readonly entrySha256: string;
}

export interface PreservationLogVerification {
  readonly path: string;
  readonly dateUtc: string;
  readonly runCount: number;
  readonly chainValid: boolean;
  readonly allOriginalsUnchanged: boolean;
  readonly totalFilesVerified: number;
  readonly latestRunAt: string | null;
}

export interface FolderSyncStatusSnapshot {
  readonly configured: boolean;
  readonly config: FolderSyncConfigSnapshot | null;
  readonly tokenReady: boolean;
  readonly latestLog: PreservationLogVerification | null;
}

const SYNC_ROOM_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;
const SYNC_BEARER_RE = /^lgsync_[A-Za-z0-9_-]{24,240}$/;
const SKIP_EXACT: ReadonlySet<string> = new Set([
  '.ds_store',
  'icon\r',
  'desktop.ini',
  'thumbs.db',
  'ehthumbs.db',
  'ehthumbs_vista.db',
]);
const SKIP_EXTS: readonly string[] = [
  '.icloud',
  '.gdoc',
  '.gsheet',
  '.gslides',
  '.gdraw',
  '.tmp',
  '.lock',
  '.lck',
  '.swp',
  '.swo',
  '.part',
  '.crdownload',
];
const SSN_RE = /(?<![A-Za-z0-9-])\d{3}[-\s.]\d{2}[-\s.]\d{4}(?![A-Za-z0-9-])/;
const LABELLED_NINE_RE = /(?:social[\s-]+security|soc\.?\s?sec\.?|s\.?s\.?n\.?|taxpayer[\s-]+id|e\.?i\.?n\.?|i?tin)\D{0,24}(?<!\d)(?:\d{2}[\s.-]?\d{7}|\d{3}[\s.-]?\d{2}[\s.-]?\d{4})(?!\d)/i;
const PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|PuTTY-User-Key-File-/;

/** Detects iCloud Drive, OneDrive, Google Drive, or Local from a filesystem path. */
export function detectCloudDriveProvider(rawPath: string): CloudDriveProvider {
  const norm = rawPath.replaceAll('\\', '/').toLowerCase();
  if (
    norm.includes('library/mobile documents/com~apple~clouddocs') ||
    norm.includes('/iclouddrive') ||
    norm.includes('/icloud drive') ||
    norm.endsWith('icloud drive')
  ) {
    return 'icloud';
  }
  if (
    norm.includes('library/cloudstorage/onedrive') ||
    norm.includes('/onedrive/') ||
    norm.endsWith('/onedrive') ||
    norm.includes('/onedrive - ') ||
    norm.includes('onedrive - ')
  ) {
    return 'onedrive';
  }
  if (
    norm.includes('library/cloudstorage/googledrive') ||
    norm.includes('/google drive') ||
    norm.includes('/googledrive') ||
    norm.includes('/my drive') ||
    norm.includes('/shared drives')
  ) {
    return 'google_drive';
  }
  return 'local';
}

/** Validates a room key used for OS Keychain scoped sync credential slots. */
export function validateSyncRoomKey(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (clean.startsWith('__character_kit_')) {
    throw new TypeError('Reserved key prefix is disallowed.');
  }
  if (!SYNC_ROOM_KEY_RE.test(clean)) {
    throw new TypeError(
      'Room key must be 1 to 48 lowercase letters, digits, dots, underscores, or hyphens.',
    );
  }
  return clean;
}

/** Checks scoped sync bearer token format without logging or returning the value. */
export function isValidSyncTokenFormat(raw: string): boolean {
  return SYNC_BEARER_RE.test(raw);
}

/** Returns true for cloud placeholder, OS metadata, or temp lock filenames. */
export function shouldSkipSyncEntry(name: string): boolean {
  const lower = name.toLowerCase();
  if (!lower || SKIP_EXACT.has(lower) || lower.startsWith('~$')) {
    return true;
  }
  return SKIP_EXTS.some((ext) => lower.endsWith(ext));
}

/** Screens text locally for unredacted SSNs, labelled TIN/EIN/SSN patterns, or private keys. */
export function containsUnredactedPii(text: string): boolean {
  return PRIVATE_KEY_RE.test(text) || SSN_RE.test(text) || LABELLED_NINE_RE.test(text);
}

/** Verifies chain linkage and original-file SHA-256 preservation across a sequence of daily log runs. */
export function verifyPreservationLogChain(runs: readonly PreservationLogRun[]): {
  readonly chainValid: boolean;
  readonly allOriginalsUnchanged: boolean;
  readonly totalFilesVerified: number;
  readonly brokenIndex: number | null;
} {
  let prevHash: string | null = null;
  let chainValid = true;
  let allOriginalsUnchanged = true;
  let totalFilesVerified = 0;
  let brokenIndex: number | null = null;

  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i]!;
    if (run.prevEntrySha256 !== prevHash || !/^[a-f0-9]{64}$/.test(run.entrySha256)) {
      chainValid = false;
      if (brokenIndex === null) brokenIndex = i;
    }
    if (!run.summary.allOriginalsSha256Unchanged) {
      allOriginalsUnchanged = false;
    }
    for (const entry of run.entries) {
      if (entry.action !== 'skipped_placeholder' && entry.action !== 'skipped_too_large') {
        if (!entry.originalUnchanged || entry.sha256Before !== entry.sha256After) {
          allOriginalsUnchanged = false;
        }
      }
    }
    totalFilesVerified += run.summary.originalsVerifiedUnchanged;
    prevHash = run.entrySha256;
  }

  return {
    chainValid,
    allOriginalsUnchanged,
    totalFilesVerified,
    brokenIndex,
  };
}
