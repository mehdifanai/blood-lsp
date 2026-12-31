import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const repoRoot = path.resolve(".");
const bloodBin = process.env.BLOOD_BIN || "blood";
const nodeBin = process.execPath;
const pyBin = process.env.PYTHON_BIN || "python";

function encodeFrame(obj) {
  const s = JSON.stringify(obj);
  return `Content-Length: ${Buffer.byteLength(s, "utf8")}\r\n\r\n${s}`;
}

async function benchStdioPeer(cmd, args, runs = 7) {
  const sessionFrames =
    encodeFrame({ jsonrpc: "2.0", id: 1, method: "initialize", params: { capabilities: {} } }) +
    encodeFrame({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri: "file:///bench.blood",
          languageId: "blood",
          version: 1,
          text: 'pub fn demo() {\n    let icon = "🔥"\n    // TODO: optimize\n}\n',
        },
      },
    }) +
    encodeFrame({
      jsonrpc: "2.0",
      method: "textDocument/didChange",
      params: {
        textDocument: { uri: "file:///bench.blood", version: 2 },
        contentChanges: [
          { range: { start: { line: 1, character: 16 }, end: { line: 1, character: 18 } }, text: "🚀" },
        ],
      },
    }) +
    encodeFrame({ jsonrpc: "2.0", id: 2, method: "shutdown" }) +
    encodeFrame({ jsonrpc: "2.0", method: "exit" });

  const samples = [];
  for (let r = 0; r < runs + 1; r++) {
    const t0 = performance.now();
    const out = await new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
      const chunks = [];
      let err = "";
      p.stdout.on("data", (d) => chunks.push(d));
      p.stderr.on("data", (d) => { err += d.toString(); });
      p.on("error", reject);
      p.on("close", (code) => {
        if (code !== 0) reject(new Error(`${cmd} exited ${code}: ${err}`));
        else resolve(Buffer.concat(chunks).toString("utf8"));
      });
      p.stdin.end(sessionFrames);
    });
    const dt = performance.now() - t0;
    if (!out.includes('"textDocumentSync":2') || !out.includes("publishDiagnostics")) {
      throw new Error(`Invalid stdio session output from ${cmd}: ${out.slice(0, 200)}`);
    }
    if (r > 0) samples.push(dt);
  }
  samples.sort((a, b) => a - b);
  return {
    runs,
    p50_ms: Number(samples[Math.floor(samples.length * 0.5)].toFixed(2)),
    min_ms: Number(samples[0].toFixed(2)),
  };
}

// 1. Run `blood bench`
const bloodBenchRaw = execFileSync(bloodBin, ["bench", "--samples", "12"], {
  cwd: repoRoot,
  encoding: "utf8",
});
const bloodBench = {};
for (const line of bloodBenchRaw.split(/\r?\n/)) {
  const m = line.match(/^(blood_lsp\.bench_\w+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+\s+\w+)/);
  if (m) {
    bloodBench[m[1]] = { median_ns: Number(m[2]), p95_ns: Number(m[3]), peak_rss: m[4] };
  }
}

// 2. Run WASM verification + benchmark
const wasmReport = JSON.parse(
  execFileSync(nodeBin, ["bench/verify_wasm.mjs", "docs/blood_lsp.wasm", "5000"], {
    cwd: repoRoot,
    encoding: "utf8",
  })
);

// 3. Run Node.js & Python in-process peers
const nodePeer = JSON.parse(
  execFileSync(nodeBin, ["bench/peer_node.mjs", "--bench", "50000"], { cwd: repoRoot, encoding: "utf8" })
);
const pyPeer = JSON.parse(
  execFileSync(pyBin, ["bench/peer_py.py", "--bench", "20000"], { cwd: repoRoot, encoding: "utf8" })
);

// 4. Run stdio pipe cold-start + 5-frame LSP session across Blood native, Node.js, and Python
const bloodNativePath = path.join(repoRoot, "bench", process.platform === "win32" ? "lsp_server_blood.exe" : "lsp_server_blood");
const stdioBlood = await benchStdioPeer(bloodNativePath, [], 7);
const stdioNode = await benchStdioPeer(nodeBin, ["bench/peer_node.mjs", "--stdio"], 7);
const stdioPy = await benchStdioPeer(pyBin, ["bench/peer_py.py", "--stdio"], 7);

const summary = {
  version: "0.9.0",
  platform: process.platform === "win32" ? "Windows x64" : `${process.platform} ${process.arch}`,
  blood_toolchain: "0.0.28",
  blood_native_bench: bloodBench,
  blood_wasm: wasmReport,
  node_peer: nodePeer,
  python_peer: pyPeer,
  stdio_session_5frame_ms: {
    blood_native: stdioBlood,
    node_js: stdioNode,
    python: stdioPy,
  },
};

fs.mkdirSync(path.join(repoRoot, "bench", "results"), { recursive: true });
fs.writeFileSync(
  path.join(repoRoot, "bench", "results", "v0.9.0-windows-x64.json"),
  JSON.stringify(summary, null, 2) + "\n",
  "utf8"
);

// Generate Blood-themed SVG benchmark chart (EvilCharts / BoardUI flat precision, generic platform label only)
function renderBenchSvg(s) {
  const frameBlood = s.blood_native_bench["blood_lsp.bench_frame_roundtrip"].median_ns;
  const frameNode = s.node_peer.frame_roundtrip_ns;
  const framePy = s.python_peer.frame_roundtrip_ns;

  const editBlood = s.blood_native_bench["blood_lsp.bench_utf16_incremental_edits"].median_ns;
  const editNode = s.node_peer.utf16_edit_ns;
  const editPy = s.python_peer.utf16_edit_ns;

  const dispBlood = s.blood_native_bench["blood_lsp.bench_lsp_dispatch_did_open"].median_ns;
  const dispWasm = Number((s.blood_wasm.benchmarks.lsp_dispatch_did_open.p50_us * 1000).toFixed(0));
  const dispNode = s.node_peer.did_open_dispatch_ns;
  const dispPy = s.python_peer.did_open_dispatch_ns;

  const pipeBlood = s.stdio_session_5frame_ms.blood_native.p50_ms;
  const pipeNode = s.stdio_session_5frame_ms.node_js.p50_ms;
  const pipePy = s.stdio_session_5frame_ms.python.p50_ms;

  const barWidth = (val, maxVal, maxW = 200) => Math.max(8, Math.round((Math.log10(val + 1) / Math.log10(maxVal + 1)) * maxW));
  const linWidth = (val, maxVal, maxW = 200) => Math.max(8, Math.round((val / maxVal) * maxW));

  const fmtNs = (v) => (v >= 1000 ? `${(v / 1000).toFixed(2)} µs` : `${v.toFixed(1)} ns`);
  const ratio = (peer, base) => `${(peer / base).toFixed(1)}×`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 880 430" width="880" height="430" role="img" aria-label="blood-lsp v0.9.0 peer benchmark comparison">
  <title>blood-lsp v0.9.0 Peer Benchmarks (Windows x64)</title>
  <rect x="0" y="0" width="880" height="430" rx="10" fill="#090909" stroke="#2a2725" stroke-width="1"/>

  <!-- Header -->
  <text x="28" y="36" fill="#efede7" font-family="'Segoe UI', system-ui, sans-serif" font-size="18" font-weight="700">blood-lsp v0.9.0 — Native &amp; Zero-Import WASM vs. Node.js &amp; Python</text>
  <text x="28" y="56" fill="#a6a29a" font-family="ui-monospace, 'Cascadia Code', Consolas, monospace" font-size="11.5">Windows x64 · Blood 0.0.28 (-O3 / WASM -Oz LTO, 0 imports, ${s.blood_wasm.raw_kib} KiB raw / ${s.blood_wasm.brotli_kib} KiB br) · Lower latency is better</text>
  <line x1="28" y1="70" x2="852" y2="70" stroke="#2a2725" stroke-width="1"/>

  <!-- Panel 1: Content-Length Framing Roundtrip (ns/op, log scale) -->
  <text x="28" y="98" fill="#efede7" font-family="'Segoe UI', system-ui, sans-serif" font-size="13" font-weight="700">1. Content-Length Frame Encode + Parse</text>
  <text x="28" y="114" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="10.5">ns / roundtrip (log scale) · ${ratio(frameNode, frameBlood)} faster than Node, ${ratio(framePy, frameBlood)} than Python</text>

  <text x="28" y="142" fill="#ff4157" font-family="ui-monospace, Consolas, monospace" font-size="11.5" font-weight="700">Blood Native</text>
  <rect x="148" y="130" width="${barWidth(frameBlood, framePy)}" height="16" rx="3" fill="#ff4157"/>
  <text x="${156 + barWidth(frameBlood, framePy)}" y="142" fill="#efede7" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(frameBlood)}</text>

  <text x="28" y="168" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">Node.js V8</text>
  <rect x="148" y="156" width="${barWidth(frameNode, framePy)}" height="16" rx="3" fill="#524d47"/>
  <text x="${156 + barWidth(frameNode, framePy)}" y="168" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(frameNode)}</text>

  <text x="28" y="194" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">Python 3</text>
  <rect x="148" y="182" width="${barWidth(framePy, framePy)}" height="16" rx="3" fill="#3a3531"/>
  <text x="${156 + barWidth(framePy, framePy)}" y="194" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(framePy)}</text>

  <!-- Panel 2: UTF-16 Surrogate-Pair Incremental Edit (ns/op, log scale) -->
  <text x="460" y="98" fill="#efede7" font-family="'Segoe UI', system-ui, sans-serif" font-size="13" font-weight="700">2. UTF-16 Incremental Edit (Emoji Surrogates)</text>
  <text x="460" y="114" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="10.5">ns / edit (log scale) · Blood UTF-8↔UTF-16 vs Node native UTF-16 &amp; Py</text>

  <text x="460" y="142" fill="#ff4157" font-family="ui-monospace, Consolas, monospace" font-size="11.5" font-weight="700">Blood Native</text>
  <rect x="580" y="130" width="${barWidth(editBlood, Math.max(editBlood, editNode, editPy))}" height="16" rx="3" fill="#ff4157"/>
  <text x="${588 + barWidth(editBlood, Math.max(editBlood, editNode, editPy))}" y="142" fill="#efede7" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(editBlood)}</text>

  <text x="460" y="168" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">Node.js V8</text>
  <rect x="580" y="156" width="${barWidth(editNode, Math.max(editBlood, editNode, editPy))}" height="16" rx="3" fill="#524d47"/>
  <text x="${588 + barWidth(editNode, Math.max(editBlood, editNode, editPy))}" y="168" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(editNode)}</text>

  <text x="460" y="194" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">Python 3</text>
  <rect x="580" y="182" width="${barWidth(editPy, Math.max(editBlood, editNode, editPy))}" height="16" rx="3" fill="#3a3531"/>
  <text x="${588 + barWidth(editPy, Math.max(editBlood, editNode, editPy))}" y="194" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(editPy)}</text>

  <line x1="28" y1="224" x2="852" y2="224" stroke="#2a2725" stroke-width="1"/>

  <!-- Panel 3: Full Framed didOpen -> Analyze -> publishDiagnostics -->
  <text x="28" y="252" fill="#efede7" font-family="'Segoe UI', system-ui, sans-serif" font-size="13" font-weight="700">3. Framed didOpen → Diagnostics Dispatch</text>
  <text x="28" y="268" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="10.5">latency / message (log scale) · Native + 0-import WASM + Peers</text>

  <text x="28" y="296" fill="#ff4157" font-family="ui-monospace, Consolas, monospace" font-size="11.5" font-weight="700">Blood Native</text>
  <rect x="148" y="284" width="${barWidth(dispBlood, Math.max(dispPy, dispWasm))}" height="16" rx="3" fill="#ff4157"/>
  <text x="${156 + barWidth(dispBlood, Math.max(dispPy, dispWasm))}" y="296" fill="#efede7" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(dispBlood)}</text>

  <text x="28" y="322" fill="#6cd49c" font-family="ui-monospace, Consolas, monospace" font-size="11.5" font-weight="700">Blood WASM</text>
  <rect x="148" y="310" width="${barWidth(dispWasm, Math.max(dispPy, dispWasm))}" height="16" rx="3" fill="#6cd49c"/>
  <text x="${156 + barWidth(dispWasm, Math.max(dispPy, dispWasm))}" y="322" fill="#efede7" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(dispWasm)}</text>

  <text x="28" y="348" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">Node.js V8</text>
  <rect x="148" y="336" width="${barWidth(dispNode, Math.max(dispPy, dispWasm))}" height="16" rx="3" fill="#524d47"/>
  <text x="${156 + barWidth(dispNode, Math.max(dispPy, dispWasm))}" y="348" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(dispNode)}</text>

  <text x="28" y="374" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">Python 3</text>
  <rect x="148" y="362" width="${barWidth(dispPy, Math.max(dispPy, dispWasm))}" height="16" rx="3" fill="#3a3531"/>
  <text x="${156 + barWidth(dispPy, Math.max(dispPy, dispWasm))}" y="374" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${fmtNs(dispPy)}</text>

  <!-- Panel 4: End-to-End Stdio Cold Start + 5-Frame LSP Session (ms, linear) -->
  <text x="460" y="252" fill="#efede7" font-family="'Segoe UI', system-ui, sans-serif" font-size="13" font-weight="700">4. End-to-End Stdio Cold Start + 5-Frame Session</text>
  <text x="460" y="268" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="10.5">median wall ms (linear) · spawn → init → open → edit → shutdown → exit</text>

  <text x="460" y="296" fill="#ff4157" font-family="ui-monospace, Consolas, monospace" font-size="11.5" font-weight="700">Blood Native</text>
  <rect x="580" y="284" width="${linWidth(pipeBlood, Math.max(pipeBlood, pipeNode, pipePy))}" height="16" rx="3" fill="#ff4157"/>
  <text x="${588 + linWidth(pipeBlood, Math.max(pipeBlood, pipeNode, pipePy))}" y="296" fill="#efede7" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${pipeBlood.toFixed(1)} ms</text>

  <text x="460" y="322" fill="#6cd49c" font-family="ui-monospace, Consolas, monospace" font-size="11.5" font-weight="700">Blood WASM*</text>
  <rect x="580" y="310" width="${linWidth(s.blood_wasm.cold_start_p50_ms, Math.max(pipeBlood, pipeNode, pipePy))}" height="16" rx="3" fill="#6cd49c"/>
  <text x="${588 + linWidth(s.blood_wasm.cold_start_p50_ms, Math.max(pipeBlood, pipeNode, pipePy))}" y="322" fill="#efede7" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${s.blood_wasm.cold_start_p50_ms.toFixed(2)} ms</text>

  <text x="460" y="348" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">Node.js V8</text>
  <rect x="580" y="336" width="${linWidth(pipeNode, Math.max(pipeBlood, pipeNode, pipePy))}" height="16" rx="3" fill="#524d47"/>
  <text x="${588 + linWidth(pipeNode, Math.max(pipeBlood, pipeNode, pipePy))}" y="348" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${pipeNode.toFixed(1)} ms</text>

  <text x="460" y="374" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">Python 3</text>
  <rect x="580" y="362" width="${linWidth(pipePy, Math.max(pipeBlood, pipeNode, pipePy))}" height="16" rx="3" fill="#3a3531"/>
  <text x="${588 + linWidth(pipePy, Math.max(pipeBlood, pipeNode, pipePy))}" y="374" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="11.5">${pipePy.toFixed(1)} ms</text>

  <line x1="28" y1="398" x2="852" y2="398" stroke="#2a2725" stroke-width="1"/>
  <text x="28" y="416" fill="#a6a29a" font-family="ui-monospace, Consolas, monospace" font-size="10">*Blood WASM cold start measures compile + instantiate + first initialize frame in-process (0 host imports). Full methodology in bench/README.md.</text>
</svg>
`;
  return svg;
}

fs.mkdirSync(path.join(repoRoot, "docs", "assets"), { recursive: true });
fs.writeFileSync(path.join(repoRoot, "docs", "assets", "benchmarks.svg"), renderBenchSvg(summary), "utf8");
console.log(JSON.stringify(summary, null, 2));
