# blood-lsp v0.9.0 Benchmarks

Fair, reproducible peer benchmarks comparing **blood-lsp** (native `-O3` Blood binary + zero-import `wasm32-unknown-unknown` `-Oz` LTO module) against pure **Node.js (V8)** and **Python 3** implementations of the same LSP 3.17 `Content-Length` framing, UTF-16 incremental document sync, and diagnostic dispatch workloads.

## Environment

- **Platform:** Windows x64
- **Blood toolchain:** `blood 0.0.28` (`-O3` for native / `blood bench`; `--opt z --lto full` for WASM)
- **Peers:** Node.js v24.24.0 (`bench/peer_node.mjs`), Python 3.15.3 (`bench/peer_py.py`)
- **Raw dataset:** [`bench/results/v0.9.0-windows-x64.json`](results/v0.9.0-windows-x64.json)

## Results Summary

### 1. In-Process Microbenchmarks (Lower is Better)

| Workload | Blood Native (`-O3`) | Blood WASM (`-Oz`, 0 imports) | Node.js (V8) | Python 3 |
|---|---:|---:|---:|---:|
| `Content-Length` encode + parse roundtrip | **44.6 ns** (`4.3 MiB` RSS) | — | 731.9 ns (`16.4×` slower) | 811.7 ns (`18.2×` slower) |
| UTF-16 incremental edit (emoji surrogates `🔥🚀`) | **161.6 ns** (`4.3 MiB` RSS) | 3.70 µs p50 (full JSON + diagnostics) | 136.9 ns (native UTF-16 string) | 2,780.1 ns (`17.2×` slower) |
| Framed `didOpen` → parse → analyze → `publishDiagnostics` | **1.16 µs** (`4.4 MiB` RSS) | 4.80 µs p50 (`193,849 ops/s`, init+open) | 2.48 µs (`2.1×` slower) | 7.03 µs (`6.1×` slower) |

> **Scope note on UTF-16 edits:** V8 stores JavaScript strings internally as UTF-16 code units, so `peer_node.mjs` slices UTF-16 offsets directly without UTF-8 translation (`136.9 ns`). Blood stores canonical UTF-8 strings and translates LSP UTF-16 code units to exact UTF-8 byte offsets while enforcing char boundaries and producing an `AppliedEditStep` telemetry struct (`161.6 ns`, `17.2×` faster than Python 3).

### 2. End-to-End Stdio Cold Start + 5-Frame LSP Session

Spawns the server process over OS stdin/stdout pipes and sends `initialize` → `textDocument/didOpen` → `textDocument/didChange` (UTF-16 emoji edit) → `shutdown` → `exit` (7 measured runs after 1 warmup run):

| Runtime | Median Wall Time (`p50`) | Min Wall Time | Relative to Blood Native |
|---|---:|---:|---:|
| **Blood Native (`lsp_server_blood`)** | **4.93 ms** | **4.62 ms** | **1.0×** |
| **Blood WASM (`blood_lsp.wasm`, in-process cold start)** | **0.23 ms** | — | compile + instantiate + first `initialize` |
| Node.js (`bench/peer_node.mjs --stdio`) | 29.90 ms | 29.21 ms | 6.1× slower |
| Python 3 (`bench/peer_py.py --stdio`) | 33.62 ms | 32.24 ms | 6.8× slower |

### 3. Zero-Import WASM Footprint (`blood_lsp.wasm`, built fresh in CI/Pages & published on Releases)

| Metric | Value |
|---|---:|
| Raw `.wasm` | **125,871 B** (**122.9 KiB**) |
| Gzip (`-9`) | **54,184 B** (**52.9 KiB**) |
| Brotli | **44,749 B** (**43.7 KiB**) |
| Host Imports | **0** (`WebAssembly.Module.imports(mod).length === 0`) |
| Exported Functions | `lsp_dispatch`, `lsp_apply_edits` |
| `lsp_dispatch` (`initialize`) | **367,707 ops/sec** (`2.1 µs` p50) |
| `lsp_dispatch` (`initialize` + `didOpen` + diagnostics) | **193,849 ops/sec** (`4.8 µs` p50) |
| `lsp_apply_edits` (UTF-16 + diagnostics JSON) | **245,149 ops/sec** (`3.7 µs` p50) |

## Reproducing

```bash
# 1. Native microbenchmarks via Blood's built-in bencher
blood bench --samples 12

# 2. Build release native stdio server & zero-import WASM module
blood build --release --opt 3 --lto full -o bench/lsp_server_blood examples/lsp_server.blood
blood build --release --opt z --lto full --target wasm32-unknown-unknown --emit cdylib -o blood_lsp.wasm

# 3. Run full peer benchmark & regenerate docs/assets/benchmarks.svg
node bench/run_all.mjs
```
