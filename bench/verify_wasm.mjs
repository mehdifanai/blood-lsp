import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";

const wasmPath = path.resolve(process.argv[2] || "docs/blood_lsp.wasm");
const iterations = Number(process.argv[3] || 5000);
const wasmBytes = fs.readFileSync(wasmPath);
const gzipBytes = zlib.gzipSync(wasmBytes, { level: 9 });
const brotliBytes = zlib.brotliCompressSync(wasmBytes);

const tCompile0 = performance.now();
const mod = await WebAssembly.compile(wasmBytes);
const compileMs = performance.now() - tCompile0;
const imports = WebAssembly.Module.imports(mod);
const exportsList = WebAssembly.Module.exports(mod).map((e) => e.name);

if (imports.length !== 0) {
  throw new Error(`Expected 0 WASM host imports, got ${imports.length}: ${JSON.stringify(imports)}`);
}
for (const req of ["lsp_dispatch", "lsp_apply_edits", "memory", "blood_alloc", "blood_free"]) {
  if (!exportsList.includes(req)) {
    throw new Error(`Missing required WASM export: ${req}`);
  }
}

const tInst0 = performance.now();
const inst = await WebAssembly.instantiate(mod, {});
if (inst.exports.__wasm_call_ctors) inst.exports.__wasm_call_ctors();
const instantiateMs = performance.now() - tInst0;

const enc = new TextEncoder();
const dec = new TextDecoder();

function frameLsp(obj) {
  const body = typeof obj === "string" ? obj : JSON.stringify(obj);
  const len = enc.encode(body).length;
  return `Content-Length: ${len}\r\n\r\n${body}`;
}

function callWasm(fnName, inputText, initialCap = 8192) {
  const ex = inst.exports;
  const inBytes = enc.encode(inputText);
  const inPtr = ex.blood_alloc(inBytes.length || 1, 16) >>> 0;
  let outCap = initialCap;
  let outPtr = ex.blood_alloc(outCap, 16) >>> 0;
  try {
    new Uint8Array(ex.memory.buffer).set(inBytes, inPtr);
    let ret = ex[fnName](inPtr, inBytes.length, outPtr, outCap);
    if (ret < 0) {
      const needed = -ret;
      ex.blood_free(outPtr, outCap);
      outCap = needed + 64;
      outPtr = ex.blood_alloc(outCap, 16) >>> 0;
      ret = ex[fnName](inPtr, inBytes.length, outPtr, outCap);
    }
    if (ret <= 0) return "";
    return dec.decode(new Uint8Array(ex.memory.buffer, outPtr, ret));
  } finally {
    ex.blood_free(inPtr, inBytes.length || 1);
    ex.blood_free(outPtr, outCap);
  }
}

function parseFrames(wire) {
  const buf = Buffer.from(wire, "utf8");
  const out = [];
  let offset = 0;
  while (offset < buf.length) {
    const idx = buf.indexOf("\r\n\r\n", offset);
    if (idx === -1) throw new Error(`Missing CRLFCRLF in reply: ${wire}`);
    const header = buf.subarray(offset, idx).toString("utf8");
    const m = /content-length\s*:\s*(\d+)/i.exec(header);
    if (!m) throw new Error(`Missing Content-Length in reply header: ${header}`);
    const len = Number(m[1]);
    const bodyStart = idx + 4;
    const bodyEnd = bodyStart + len;
    out.push(JSON.parse(buf.subarray(bodyStart, bodyEnd).toString("utf8")));
    offset = bodyEnd;
  }
  return out;
}

// 1. Functional conformance checks across all LSP 3.17 presets (strict initialize lifecycle)
const initWireFrame = frameLsp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } });
const initFrames = parseFrames(callWasm("lsp_dispatch", initWireFrame));
if (initFrames.length !== 1 || initFrames[0].result?.capabilities?.textDocumentSync !== 2) {
  throw new Error(`Unexpected initialize response: ${JSON.stringify(initFrames)}`);
}

// Pre-initialize request -> -32002 ServerNotInitialized
const preInitFrames = parseFrames(
  callWasm("lsp_dispatch", frameLsp({ jsonrpc: "2.0", id: 99, method: "textDocument/hover", params: {} }))
);
if (preInitFrames[0]?.error?.code !== -32002) {
  throw new Error(`Expected -32002 before initialize: ${JSON.stringify(preInitFrames)}`);
}

// Repeat initialize -> -32600 InvalidRequest
const dupInitFrames = parseFrames(
  callWasm("lsp_dispatch", initWireFrame + frameLsp({ jsonrpc: "2.0", id: 2, method: "initialize", params: {} }))
);
if (dupInitFrames.length !== 2 || dupInitFrames[1]?.error?.code !== -32600) {
  throw new Error(`Expected -32600 on repeat initialize: ${JSON.stringify(dupInitFrames)}`);
}

const sampleSource =
  'pub service LspTransport {\n    fn read_frame() -> str\n}\npub fn greet() {   \n    // TODO: ship v0.9.0\n    let icon = "🔥"\n    let broken = (1 + 2]\n}\n';

const didOpenFrames = parseFrames(
  callWasm(
    "lsp_dispatch",
    initWireFrame +
      frameLsp({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri: "file:///demo.blood", languageId: "blood", version: 1, text: sampleSource } },
      })
  )
);
if (
  didOpenFrames.length !== 2 ||
  didOpenFrames[1].method !== "textDocument/publishDiagnostics" ||
  didOpenFrames[1].params.diagnostics.length < 3
) {
  throw new Error(`Unexpected didOpen diagnostics: ${JSON.stringify(didOpenFrames)}`);
}

const hoverFrames = parseFrames(
  callWasm(
    "lsp_dispatch",
    initWireFrame +
      frameLsp({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri: "file:///demo.blood", languageId: "blood", version: 1, text: sampleSource } },
      }) +
      frameLsp({
        jsonrpc: "2.0",
        id: 2,
        method: "textDocument/hover",
        params: { textDocument: { uri: "file:///demo.blood" }, position: { line: 0, character: 14 } },
      })
  )
);
if (!hoverFrames[2]?.result?.contents?.value?.includes("pub service LspTransport")) {
  throw new Error(`Unexpected hover result: ${JSON.stringify(hoverFrames)}`);
}

const symFrames = parseFrames(
  callWasm(
    "lsp_dispatch",
    initWireFrame +
      frameLsp({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri: "file:///demo.blood", languageId: "blood", version: 1, text: sampleSource } },
      }) +
      frameLsp({
        jsonrpc: "2.0",
        id: 3,
        method: "textDocument/documentSymbol",
        params: { textDocument: { uri: "file:///demo.blood" } },
      })
  )
);
if (!Array.isArray(symFrames[2]?.result) || symFrames[2].result.length < 3) {
  throw new Error(`Unexpected documentSymbol result: ${JSON.stringify(symFrames)}`);
}

const badFrames = parseFrames(callWasm("lsp_dispatch", "Content-Length: -5\r\n\r\n{}"));
if (badFrames[0]?.error?.code !== -32700) {
  throw new Error(`Expected -32700 on negative Content-Length: ${JSON.stringify(badFrames)}`);
}

// 2. Functional UTF-16 surrogate pair incremental edit check (`lsp_apply_edits`)
const editInput = JSON.stringify({
  text: 'pub fn greet() {\n    let badge = "🔥🚀 café 中"\n}\n',
  edits: [
    {
      range: { start: { line: 1, character: 17 }, end: { line: 1, character: 21 } },
      text: "✨🌟",
    },
  ],
});
const editReply = JSON.parse(callWasm("lsp_apply_edits", editInput));
if (!editReply.ok || !editReply.text.includes('"✨🌟 café 中"') || editReply.steps[0].removedBytes !== 8) {
  throw new Error(`Unexpected lsp_apply_edits reply: ${JSON.stringify(editReply)}`);
}

// 3. Cold-start benchmark (15 runs)
const initWire = frameLsp({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } });
const coldSamples = [];
for (let r = 0; r < 16; r++) {
  const t0 = performance.now();
  const m = await WebAssembly.compile(wasmBytes);
  const instance = await WebAssembly.instantiate(m, {});
  if (instance.exports.__wasm_call_ctors) instance.exports.__wasm_call_ctors();
  const ex = instance.exports;
  const b = enc.encode(initWire);
  const ip = ex.blood_alloc(b.length, 16) >>> 0;
  const op = ex.blood_alloc(4096, 16) >>> 0;
  new Uint8Array(ex.memory.buffer).set(b, ip);
  const n = ex.lsp_dispatch(ip, b.length, op, 4096);
  const out = dec.decode(new Uint8Array(ex.memory.buffer, op, n));
  ex.blood_free(ip, b.length);
  ex.blood_free(op, 4096);
  const dt = performance.now() - t0;
  if (!out.includes('"textDocumentSync":2')) throw new Error("Cold-start dispatch failed");
  if (r > 0) coldSamples.push(dt);
}
coldSamples.sort((a, b) => a - b);

// 4. Warm throughput benchmarks
const didOpenWire =
  initWireFrame +
  frameLsp({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: {
      textDocument: {
        uri: "file:///main.blood",
        languageId: "blood",
        version: 1,
        text: "pub service LspTransport {\n    fn read_frame() -> str\n}\npub fn main() -> u8 { // TODO: wire CLI\n    0u8\n}\n",
      },
    },
  });

function benchCall(fnName, payload, iters) {
  for (let i = 0; i < 300; i++) callWasm(fnName, payload);
  const lats = new Float64Array(iters);
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) {
    const a = performance.now();
    callWasm(fnName, payload);
    lats[i] = (performance.now() - a) * 1000;
  }
  const totalMs = performance.now() - t0;
  lats.sort();
  return {
    iterations: iters,
    ops_per_sec: Math.round(iters / (totalMs / 1000)),
    mean_us: Number(((totalMs * 1000) / iters).toFixed(2)),
    p50_us: Number(lats[Math.floor(iters * 0.5)].toFixed(2)),
    p95_us: Number(lats[Math.floor(iters * 0.95)].toFixed(2)),
  };
}

const report = {
  wasm_file: path.basename(wasmPath),
  raw_bytes: wasmBytes.length,
  raw_kib: Number((wasmBytes.length / 1024).toFixed(1)),
  gzip_bytes: gzipBytes.length,
  gzip_kib: Number((gzipBytes.length / 1024).toFixed(1)),
  brotli_bytes: brotliBytes.length,
  brotli_kib: Number((brotliBytes.length / 1024).toFixed(1)),
  host_imports: imports.length,
  exports: ["lsp_dispatch", "lsp_apply_edits"],
  compile_ms: Number(compileMs.toFixed(2)),
  instantiate_ms: Number(instantiateMs.toFixed(2)),
  cold_start_p50_ms: Number(coldSamples[Math.floor(coldSamples.length * 0.5)].toFixed(2)),
  benchmarks: {
    lsp_dispatch_initialize: benchCall("lsp_dispatch", initWire, iterations),
    lsp_dispatch_did_open: benchCall("lsp_dispatch", didOpenWire, iterations),
    lsp_apply_edits_utf16: benchCall("lsp_apply_edits", editInput, iterations),
  },
};

console.log(JSON.stringify(report, null, 2));
