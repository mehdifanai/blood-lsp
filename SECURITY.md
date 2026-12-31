# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| `0.9.x` | Yes |

## Security Invariants

- **Framing safety**: `parse_lsp_frame` enforces a hard `16 MiB` frame cap (`MAX_FRAME_BYTES`) and `16 KiB` header cap (`MAX_HEADER_BYTES`), rejecting negative, overflowing, duplicate-conflicting, or malformed `Content-Length` headers without trapping.
- **Least-privilege capabilities**: `WorkspaceFsCap` defaults to `DeniedWorkspaceFsCap`, and `blood_lsp.wasm` (built fresh in CI/Pages and published on Releases) compiles with `0` host imports.
- **No `unsafe` / no shell execution**: Pure Blood `0.0.28` standard library only.

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories on `mehdifanai/blood-lsp` rather than opening a public issue. Include a minimal reproduction input (e.g., crafted LSP `Content-Length` frame or UTF-16 edit payload) and observed behavior.
