# blood-lsp Architecture

`blood-lsp` is structured as a layered, zero-dependency pure-Blood (`v0.0.28`) library that compiles identically to native stdio binaries and a 0-import `wasm32-unknown-unknown` module.

## Module Layout

| File | Responsibility |
|---|---|
| `package.blood` | Package manifest (`version: "0.9.0"`, `toolchain: "0.0.28"`, `caps: [.Stdio]`, WASM FFI export list, `verify` test dependency). |
| `lib.blood` | Typed LSP 3.17 data model, `Content-Length` streaming framer, UTF-16 ↔ UTF-8 document sync engine, diagnostic/symbol analyzer, JSON-RPC 2.0 dispatcher, algebraic-effect services/layers, stdio loop, and `blood bench` targets. |
| `wasm_bridge.blood` | C-ABI `@export` wrappers (`lsp_dispatch`, `lsp_apply_edits`) operating strictly on linear-memory slices with zero host imports. |
| `examples/lsp_server.blood` | Minimal native executable wiring `std.sys.Host`, `BloodSnippetAnalyzerCap`, and `DeniedWorkspaceFsCap` into `serve_stdio_lsp()`. |
| `tests.blood` | 26 deterministic unit tests + 3 seeded `pkg/verify` formal property proofs (800 randomized trials). |

## Data Flow

```text
  stdin / socket / WASM linear memory
                 │
                 ▼
       ┌───────────────────┐
       │  LspStreamBuffer  │  Strict Content-Length: N\r\n\r\n framing
       │  parse_lsp_frame  │  (16 MiB cap, partial chunks, pipelining)
       └─────────┬─────────┘
                 │ UTF-8 JSON-RPC 2.0 payload
                 ▼
       ┌───────────────────┐
       │  std.json.Cursor  │  Zero-alloc RFC 8259 validation & field lookup
       └─────────┬─────────┘
                 │
                 ▼
       ┌────────────────────────────────────┐
       │            LspServer               │
       │  • TextDocument Map (UTF-8 store)  │
       │  • UTF-16 ↔ UTF-8 offset mapper    │
       │  • Sequential incremental splicer  │
       │  • Lifecycle & cancellation state  │
       └─────────┬──────────────────────────┘
                 │ algebraic effects (`needs { AnalyzerCap }`)
                 ▼
       ┌────────────────────────────────────┐
       │   BloodSnippetAnalyzerCap (layer)  │
       │  • Unbalanced brackets (Error=1)   │
       │  • TODO / FIXME markers (Warn=2)   │
       │  • Trailing whitespace (Hint=4)    │
       │  • fn/struct/enum/service/layer    │
       │  • Hover, completion, definition   │
       └─────────┬──────────────────────────┘
                 │
                 ▼
       encode_lsp_frame_into -> stdout / WASM out slice
```

## Compile-Time Algebraic Effect Boundary

`blood-lsp` declares three explicit effect capabilities:

1. **`service LspTransport`**: `read_frame()` / `write_frame(payload)` — implemented by `StdioLspTransport` (`needs { std.sys.Stdio }`) for real pipes and `InMemoryLspTransport` for pure zero-I/O unit tests.
2. **`service AnalyzerCap`**: `analyze_diagnostics`, `extract_symbols`, `hover_symbol`, `complete_symbols` — implemented by `BloodSnippetAnalyzerCap` and easily swapped via `provide { MyAnalyzerCap } { ... }`.
3. **`service WorkspaceFsCap`**: `read_workspace_file(uri)` — bound to `DeniedWorkspaceFsCap` by default so untrusted protocol frames fail closed with `LspError.CapabilityDenied`.

## UTF-16 Surrogate-Pair Invariant

LSP 3.17 encodes `Position.character` as UTF-16 code units, whereas Blood stores canonical UTF-8 strings:
- 1-byte (`0x00..0x7F`), 2-byte (`0xC2..0xDF`), and 3-byte (`0xE0..0xEF`) UTF-8 characters advance UTF-16 column by **1**.
- 4-byte (`0xF0..0xF4`, Unicode scalar `>= U+10000`) characters advance UTF-16 column by **2** (high + low UTF-16 surrogate pair).
- If a client specifies a `character` landing strictly between the two halves of a surrogate pair, `utf16_pos_to_utf8_offset` snaps safely to the containing UTF-8 codepoint boundary so string slicing never traps.

## Zero-Import WASM ABI

Both `lsp_dispatch(in_ptr, in_len, out_ptr, out_cap) -> i32` and `lsp_apply_edits(in_ptr, in_len, out_ptr, out_cap) -> i32` follow the non-trapping length-negotiation convention:
- Return `>= 0`: exact byte count written into `out`.
- Return `< 0`: `out_cap` was too small; `-ret` is the exact required byte capacity so the host can allocate and retry cleanly.
