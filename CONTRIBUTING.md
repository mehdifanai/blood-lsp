# Contributing to `blood-lsp`

Contributions are welcome via Pull Requests against `main`.

## Development Prerequisites

- [Blood](https://blood-lang.org) `v0.0.28`
- Node.js 22+ (for WASM verification and peer benchmarks)
- Python 3.11+ (optional, for Python peer benchmarks)

## Verification Before Opening a PR

```bash
blood check
blood test
blood build --release --opt 3 --lto full -o bench/lsp_server_blood examples/lsp_server.blood
blood build --release --opt z --lto full --target wasm32-unknown-unknown --emit cdylib -o docs/blood_lsp.wasm
node bench/verify_wasm.mjs docs/blood_lsp.wasm
```

## Guidelines

- Keep `lib.blood` zero-dependency and compatible with `wasm32-unknown-unknown` (`0` host imports).
- Add regression tests (and `pkg/verify` property tests where applicable) in `tests.blood` for any framing, UTF-16 offset, or protocol state-machine changes.
- Do not commit compiled native executables (`*.exe`, `*.pdb`, `/bench/lsp_server_*`).
- Keep changes focused and PR descriptions clear about the problem, fix, and test verification.
