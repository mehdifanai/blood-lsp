# Changelog

All notable changes to `blood-lsp` are documented in this file.

## [0.9.1] — 2026-12-31

### Changed
- Removed committed `docs/blood_lsp.wasm` from git history going forward and ignored `.blood-db/` and `*.wasm` in `.gitignore` so no compiled binaries live in the source tree.
- Rebuilt and verified `blood_lsp.wasm` fresh from source during GitHub Pages deployment (`_site/blood_lsp.wasm`), CI (`$RUNNER_TEMP/blood_lsp_ci.wasm`), and Release builds.
- Unified `.github/workflows/release.yml` into a SHA-pinned two-job release pipeline publishing `linux-x64`, `macos-arm64`, `blood_lsp.wasm`, and per-platform `SHA256SUMS` files directly to GitHub Releases.
- Added standard status badges (`Release`, `Blood 0.0.28`, `CI`, `Blood Scan`, `WASM 0 host imports`, `MIT`) to `README.md` and updated build/prose references to `blood_lsp.wasm`.

## [0.9.0] — 2026-12-31

### Added
- **Strict LSP 3.17 `Content-Length` Streaming Framer**: `encode_lsp_frame`, `encode_lsp_frame_into`, `parse_lsp_frame`, and `LspStreamBuffer` with case-insensitive headers, optional `Content-Type`, 16 MiB frame limit, partial chunk assembly, pipelined multi-frame draining, and trap-free header validation.
- **Exact UTF-16 ↔ UTF-8 Document Sync Engine**: `TextDocument`, `utf16_pos_to_utf8_offset`, `utf8_offset_to_utf16_pos`, `count_utf16_units`, `apply_single_change`, and `apply_content_changes` handling ASCII, BMP, astral surrogate pairs (`>= U+10000`), and `\r\n` / `\n` / `\r` line endings.
- **Typed LSP 3.17 Protocol Engine & Built-In Analyzer**: `LspServer` supporting `initialize` (`textDocumentSync: 2`, `positionEncoding: "utf-16"`, hover, completion, definition, documentSymbol), `initialized`, `textDocument/didOpen`, `textDocument/didChange`, `textDocument/didClose`, `textDocument/publishDiagnostics`, `textDocument/hover`, `textDocument/completion`, `textDocument/documentSymbol`, `textDocument/definition`, `$/cancelRequest`, `shutdown`, and `exit`.
- **Algebraic-Effect Capabilities**: `service LspTransport`, `service AnalyzerCap`, and `service WorkspaceFsCap` with `StdioLspTransport`, `InMemoryLspTransport`, `BloodSnippetAnalyzerCap`, and fail-closed `DeniedWorkspaceFsCap`.
- **Runnable Native Stdio Server (`examples/lsp_server.blood`)** and **Zero-Import WebAssembly Bridge (`wasm_bridge.blood` → `docs/blood_lsp.wasm`)** exporting `lsp_dispatch` and `lsp_apply_edits` with 0 host imports.
- **29 Unit & `pkg/verify` Property Tests** (`tests.blood`) plus built-in `blood bench` microbenchmarks and Node.js/Python peer benchmarks (`bench/`).
- **Interactive GitHub Pages WASM Playground (`docs/`)**: Live `Content-Length` Wire Inspector, Live UTF-16 Incremental Edit Debugger, in-browser WASM benchmark runner, and bespoke Blood-crimson brand SVGs.
