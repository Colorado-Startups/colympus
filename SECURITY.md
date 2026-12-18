# Security

## Report a vulnerability

| Way | Use it for |
| --- | --- |
| [Report a vulnerability](https://github.com/Colorado-Startups/colympus/security/advisories/new) (GitHub private advisory) | Any security issue in `Colorado-Startups/colympus` |

Please do not open a public issue for a vulnerability. A maintainer replies in the private advisory thread.

```mermaid
flowchart LR
  R[Reporter] -->|private advisory| M[Maintainer] --> F[Fix in private fork] --> P[Release + advisory published]
```

## Security boundaries in Colympus

| Control | Where |
| --- | --- |
| Strict WebView CSP (`default-src 'self'`, `base-uri 'none'`, `form-action 'none'`) | `ui/index.html`, `ui/approve.html`, `desktop-linux/src-tauri/tauri.conf.json` |
| Write-only OS Keychain secrets (`readable_secrets` empty) | `desktop-linux/src-tauri/src/lib.rs`, `@colorado-startups/character-kit` |
| Explicit per-provider cloud consent & `127.0.0.1` loopback Ollama guard | `ui/src-ts/desk.ts`, `character-kit-core` |
| Isolated `approve-*` capability for Wax Seal SHA-256 confirmation | `desktop-linux/src-tauri/capabilities/{default,approve}.json` |
| Fork CI protection, secret scanning & push protection | Repository security settings & `.github/workflows/ci.yml` |
