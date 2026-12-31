const enc = new TextEncoder();
const dec = new TextDecoder();

function frameMsg(obj) {
  const json = typeof obj === "string" ? obj : JSON.stringify(obj);
  return `Content-Length: ${enc.encode(json).length}\r\n\r\n${json}`;
}

const SAMPLE_BLOOD_DOC = [
  "pub service LspTransport {",
  "    fn read_frame() -> str",
  "    fn write_frame(payload: str) -> ()",
  "}",
  "",
  "pub struct TextDocument {",
  "    pub uri: str,",
  "    pub text: str,",
  "}",
  "",
  "pub fn lsp_serve() -> u8 {   ",
  "    // TODO: connect stdio loop",
  '    let badge = "🔥🚀"',
  "    let broken = (1 + 2]",
  "    0u8",
  "}",
].join("\n");

const INIT_FRAME = frameMsg({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    processId: null,
    rootUri: "file:///workspace/blood-lsp",
    capabilities: { general: { positionEncodings: ["utf-16"] } },
    clientInfo: { name: "blood-lsp-playground", version: "0.9.0" },
  },
});

const WIRE_PRESETS = {
  initialize: INIT_FRAME,
  didOpen:
    INIT_FRAME +
    frameMsg({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri: "file:///workspace/demo.blood",
          languageId: "blood",
          version: 1,
          text: SAMPLE_BLOOD_DOC,
        },
      },
    }),
  hover:
    INIT_FRAME +
    frameMsg({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri: "file:///workspace/demo.blood",
          languageId: "blood",
          version: 1,
          text: SAMPLE_BLOOD_DOC,
        },
      },
    }) +
    frameMsg({
      jsonrpc: "2.0",
      id: 2,
      method: "textDocument/hover",
      params: {
        textDocument: { uri: "file:///workspace/demo.blood" },
        position: { line: 0, character: 14 },
      },
    }),
  completion:
    INIT_FRAME +
    frameMsg({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri: "file:///workspace/demo.blood",
          languageId: "blood",
          version: 1,
          text: SAMPLE_BLOOD_DOC + "\nlet x = lsp",
        },
      },
    }) +
    frameMsg({
      jsonrpc: "2.0",
      id: 3,
      method: "textDocument/completion",
      params: {
        textDocument: { uri: "file:///workspace/demo.blood" },
        position: { line: 16, character: 11 },
      },
    }),
  documentSymbol:
    INIT_FRAME +
    frameMsg({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri: "file:///workspace/demo.blood",
          languageId: "blood",
          version: 1,
          text: SAMPLE_BLOOD_DOC,
        },
      },
    }) +
    frameMsg({
      jsonrpc: "2.0",
      id: 4,
      method: "textDocument/documentSymbol",
      params: { textDocument: { uri: "file:///workspace/demo.blood" } },
    }),
  shutdown:
    INIT_FRAME +
    frameMsg({ jsonrpc: "2.0", id: 5, method: "shutdown" }) +
    frameMsg({ jsonrpc: "2.0", id: 6, method: "textDocument/hover", params: {} }),
  malformed: "Content-Length: -42\r\n\r\n{\"jsonrpc\":\"2.0\",\"id\":9,\"method\":\"initialize\"}",
};

const EDIT_PRESETS = {
  surrogate: {
    text: 'pub fn greet() {\n    let icon = "🔥🚀 café 中"\n    let ok = true\n}\n',
    edits: [
      {
        range: { start: { line: 1, character: 16 }, end: { line: 1, character: 20 } },
        text: "✨🌟",
      },
    ],
  },
  sequential: {
    text: 'let s = "🔥 café"\nlet n = 1\n',
    edits: [
      {
        range: { start: { line: 0, character: 9 }, end: { line: 0, character: 11 } },
        text: "🚀✨",
      },
      {
        range: { start: { line: 0, character: 13 }, end: { line: 0, character: 17 } },
        text: "blood",
      },
    ],
  },
  fix_diags: {
    text: "pub fn demo() {   \n    // TODO: tighten parser\n    let v = (1 + 2]\n}\n",
    edits: [
      { range: { start: { line: 0, character: 15 }, end: { line: 0, character: 18 } }, text: "" },
      { range: { start: { line: 1, character: 7 }, end: { line: 1, character: 11 } }, text: "DONE" },
      { range: { start: { line: 2, character: 18 }, end: { line: 2, character: 19 } }, text: ")" },
    ],
  },
  inverted: {
    text: 'let badge = "🔥"\n',
    edits: [
      {
        range: { start: { line: 0, character: 15 }, end: { line: 0, character: 5 } },
        text: "oops",
      },
    ],
  },
};

let wasmInstance = null;
let currentPresetName = "initialize";
let traceSeq = 0;

const statusEl = document.getElementById("wasm-status");
const wasmSizeEl = document.getElementById("wasm-size-label");
const wireInputEl = document.getElementById("wire-input");
const wireByteCountEl = document.getElementById("wire-byte-count");
const wireOutputEl = document.getElementById("wire-output");
const wireDecodedEl = document.getElementById("wire-decoded");
const wireStatusPill = document.getElementById("wire-status-pill");
const wireLatencyEl = document.getElementById("wire-latency");
const traceBody = document.getElementById("trace-body");
const traceCountEl = document.getElementById("trace-count");

const editSourceEl = document.getElementById("edit-source");
const editSrcStatsEl = document.getElementById("edit-src-stats");
const editJsonEl = document.getElementById("edit-json");
const editResultTextEl = document.getElementById("edit-result-text");
const editStepsBody = document.getElementById("edit-steps-body");
const editDiagsOut = document.getElementById("edit-diags-out");
const editDiagCountEl = document.getElementById("edit-diag-count");
const editStatusPill = document.getElementById("edit-status-pill");
const editLatencyEl = document.getElementById("edit-latency");

const themeBtn = document.getElementById("theme-toggle");

function callWasmExport(fnName, inputStr) {
  if (!wasmInstance) throw new Error("WASM module not loaded yet");
  const ex = wasmInstance.exports;
  const inBytes = enc.encode(inputStr);
  const inPtr = ex.blood_alloc(inBytes.length || 1, 16) >>> 0;
  let outCap = 16384;
  let outPtr = ex.blood_alloc(outCap, 16) >>> 0;
  try {
    new Uint8Array(ex.memory.buffer).set(inBytes, inPtr);
    let ret = ex[fnName](inPtr, inBytes.length, outPtr, outCap);
    if (ret < 0) {
      const needed = -ret;
      ex.blood_free(outPtr, outCap);
      outCap = needed + 128;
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

function parseWireFrames(wireStr) {
  const bytes = enc.encode(wireStr);
  const frames = [];
  let i = 0;
  while (i < bytes.length) {
    let sep = -1;
    for (let j = i; j + 3 < bytes.length; j++) {
      if (bytes[j] === 13 && bytes[j + 1] === 10 && bytes[j + 2] === 13 && bytes[j + 3] === 10) {
        sep = j;
        break;
      }
    }
    if (sep === -1) break;
    const header = dec.decode(bytes.subarray(i, sep));
    const m = /content-length\s*:\s*(\d+)/i.exec(header);
    if (!m) break;
    const len = Number(m[1]);
    const start = sep + 4;
    if (start + len > bytes.length) break;
    const body = dec.decode(bytes.subarray(start, start + len));
    try {
      frames.push(JSON.parse(body));
    } catch {
      frames.push(body);
    }
    i = start + len;
  }
  return frames;
}

function normalizeWireCrlf(text) {
  // Browsers normalize textarea line endings to \n; restore \r\n for LSP wire frames unless malformed test
  return text.replace(/\r?\n/g, "\r\n");
}

function reframeWireTextarea() {
  const raw = wireInputEl.value.trim();
  if (!raw) return;
  // Split on LSP header blocks (`Content-Length: ... \r\n\r\n` or `\n\n`) so edited JSON bodies
  // with stale Content-Length values are re-framed accurately by UTF-8 byte length.
  const headerRe = /(?:^|(?<=\S|\s))Content-Length\s*:[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n/gi;
  const matches = [...raw.matchAll(headerRe)];
  if (matches.length > 0) {
    const reframed = [];
    for (let i = 0; i < matches.length; i++) {
      const bodyStart = matches[i].index + matches[i][0].length;
      const bodyEnd = i + 1 < matches.length ? matches[i + 1].index : raw.length;
      const body = raw.slice(bodyStart, bodyEnd);
      if (body.length > 0) {
        reframed.push(frameMsg(body));
      }
    }
    if (reframed.length > 0) {
      wireInputEl.value = reframed.join("");
      updateWireByteCount();
      return;
    }
  }
  // Fallback: single raw JSON object without headers
  try {
    const parsed = JSON.parse(raw);
    wireInputEl.value = frameMsg(parsed);
    updateWireByteCount();
  } catch {
    // Leave raw malformed input untouched
  }
}

function updateWireByteCount() {
  const wire = normalizeWireCrlf(wireInputEl.value);
  wireByteCountEl.textContent = `${enc.encode(wire).length} bytes`;
}

function updateEditSrcStats() {
  const s = editSourceEl.value;
  const utf8 = enc.encode(s).length;
  editSrcStatsEl.textContent = `${utf8} B · ${s.length} UTF-16`;
}

function appendTraceRow(presetLabel, inBytes, frameCount, outcome, us) {
  traceSeq += 1;
  if (traceSeq === 1) traceBody.innerHTML = "";
  const tr = document.createElement("tr");
  const cells = [
    String(traceSeq),
    presetLabel,
    `${inBytes} B`,
    String(frameCount),
    outcome,
    `${us.toFixed(1)} µs`,
  ];
  for (let i = 0; i < cells.length; i++) {
    const td = document.createElement("td");
    td.textContent = cells[i];
    if (i === 0 || i === 2 || i === 3 || i === 5) td.className = "mono tabular";
    tr.appendChild(td);
  }
  traceBody.prepend(tr);
  while (traceBody.children.length > 8) traceBody.removeChild(traceBody.lastChild);
  traceCountEl.textContent = `${traceSeq} dispatch${traceSeq === 1 ? "" : "es"}`;
}

function runWireDispatch() {
  if (!wasmInstance) return;
  const wire = normalizeWireCrlf(wireInputEl.value);
  const inBytes = enc.encode(wire).length;
  wireByteCountEl.textContent = `${inBytes} bytes`;

  const t0 = performance.now();
  const replyWire = callWasmExport("lsp_dispatch", wire);
  const elapsedUs = (performance.now() - t0) * 1000;

  wireLatencyEl.textContent = `${elapsedUs.toFixed(1)} µs`;
  wireOutputEl.textContent = replyWire || "(no response frames — notification only)";

  const decoded = parseWireFrames(replyWire);
  wireDecodedEl.textContent = decoded.length
    ? decoded.map((d) => JSON.stringify(d, null, 2)).join("\n\n")
    : "(no JSON payload)";

  const hasErr = decoded.some((d) => d && typeof d === "object" && d.error);
  const diagMsg = decoded.find((d) => d && d.method === "textDocument/publishDiagnostics");
  let outcome = `${decoded.length} frame${decoded.length === 1 ? "" : "s"}`;
  if (hasErr) {
    const firstErr = decoded.find((d) => d && d.error).error;
    outcome = `JSON-RPC ${firstErr.code}`;
    wireStatusPill.textContent = outcome;
    wireStatusPill.className = "pill pill-err";
  } else if (diagMsg && currentPresetName === "didOpen") {
    const cnt = diagMsg.params.diagnostics.length;
    outcome = `publishDiagnostics (${cnt})`;
    wireStatusPill.textContent = outcome;
    wireStatusPill.className = "pill pill-warn";
  } else {
    wireStatusPill.textContent = `OK · ${outcome}`;
    wireStatusPill.className = "pill pill-ok";
  }

  appendTraceRow(currentPresetName, inBytes, decoded.length, outcome, elapsedUs);
}

function runApplyEdits() {
  if (!wasmInstance) return;
  updateEditSrcStats();
  let edits;
  try {
    edits = JSON.parse(editJsonEl.value);
    if (!Array.isArray(edits)) throw new Error("Edits must be a JSON array");
  } catch (err) {
    editStatusPill.textContent = "Invalid Edit JSON";
    editStatusPill.className = "pill pill-err";
    editResultTextEl.textContent = String(err.message);
    editStepsBody.innerHTML = '<tr><td colspan="5" class="muted">Fix JSON syntax in the edits array above.</td></tr>';
    return;
  }

  const reqJson = JSON.stringify({ text: editSourceEl.value, edits });
  const t0 = performance.now();
  const rawReply = callWasmExport("lsp_apply_edits", reqJson);
  const elapsedUs = (performance.now() - t0) * 1000;
  editLatencyEl.textContent = `${elapsedUs.toFixed(1)} µs`;

  const parsed = JSON.parse(rawReply);
  if (!parsed.ok) {
    editStatusPill.textContent = "Rejected";
    editStatusPill.className = "pill pill-err";
    editResultTextEl.textContent = `Error: ${parsed.error}`;
    editStepsBody.innerHTML = '<tr><td colspan="5" class="muted">Edit rejected fail-closed without trapping.</td></tr>';
    editDiagCountEl.textContent = "0";
    editDiagsOut.textContent = "[]";
    return;
  }

  editStatusPill.textContent = `OK · ${parsed.utf8Bytes} B / ${parsed.utf16CodeUnits} UTF-16`;
  editStatusPill.className = "pill pill-ok";
  editResultTextEl.textContent = parsed.text;

  editStepsBody.innerHTML = "";
  for (const st of parsed.steps) {
    const tr = document.createElement("tr");
    const vals = [
      `#${st.index}${st.fullDocument ? " (full)" : ""}`,
      `L${st.start.line}:${st.start.character} → B${st.start.utf8Byte}`,
      `L${st.end.line}:${st.end.character} → B${st.end.utf8Byte}`,
      `-${st.removedBytes} / +${st.insertedBytes} B`,
      `${st.replacementUtf16Units} u16`,
    ];
    for (const v of vals) {
      const td = document.createElement("td");
      td.className = "mono tabular";
      td.textContent = v;
      tr.appendChild(td);
    }
    editStepsBody.appendChild(tr);
  }
  editDiagCountEl.textContent = String(parsed.diagnostics.length);
  editDiagsOut.textContent = JSON.stringify(parsed.diagnostics, null, 2);
}

function runBrowserBenchmark() {
  if (!wasmInstance) return;
  const N = 1000;
  const cases = [
    ["lsp_dispatch", WIRE_PRESETS.initialize, "bench-init-val"],
    ["lsp_dispatch", WIRE_PRESETS.didOpen, "bench-open-val"],
    ["lsp_apply_edits", JSON.stringify(EDIT_PRESETS.surrogate), "bench-edit-val"],
  ];

  for (const [fnName, payload, elId] of cases) {
    for (let w = 0; w < 50; w++) callWasmExport(fnName, payload);
    const t0 = performance.now();
    for (let i = 0; i < N; i++) {
      callWasmExport(fnName, payload);
    }
    const totalMs = performance.now() - t0;
    const ops = Math.round(N / (totalMs / 1000));
    const meanUs = (totalMs * 1000) / N;
    document.getElementById(elId).textContent = `${ops.toLocaleString()} ops/s (${meanUs.toFixed(1)} µs avg)`;
  }
}

function setupTheme() {
  const saved = localStorage.getItem("blood-lsp-theme");
  if (saved === "light") {
    document.documentElement.setAttribute("data-theme", "light");
    themeBtn.textContent = "Dark";
  }
  themeBtn.addEventListener("click", () => {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    if (isLight) {
      document.documentElement.removeAttribute("data-theme");
      localStorage.setItem("blood-lsp-theme", "dark");
      themeBtn.textContent = "Light";
    } else {
      document.documentElement.setAttribute("data-theme", "light");
      localStorage.setItem("blood-lsp-theme", "light");
      themeBtn.textContent = "Dark";
    }
  });
}

function setupCopyButton(btnId, sourceElId) {
  const btn = document.getElementById(btnId);
  const src = document.getElementById(sourceElId);
  btn.addEventListener("click", async () => {
    const original = btn.textContent;
    try {
      await navigator.clipboard.writeText(src.textContent);
      btn.textContent = "Copied";
    } catch {
      btn.textContent = "Copy failed";
    }
    setTimeout(() => {
      btn.textContent = original;
    }, 1400);
  });
}

function loadWirePreset(name) {
  currentPresetName = name;
  wireInputEl.value = WIRE_PRESETS[name] || "";
  document.querySelectorAll(".preset-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.preset === name);
  });
  updateWireByteCount();
  if (wasmInstance) runWireDispatch();
}

function loadEditPreset(name) {
  const p = EDIT_PRESETS[name];
  if (!p) return;
  editSourceEl.value = p.text;
  editJsonEl.value = JSON.stringify(p.edits, null, 2);
  document.querySelectorAll(".edit-preset-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.editPreset === name);
  });
  updateEditSrcStats();
  if (wasmInstance) runApplyEdits();
}

async function init() {
  setupTheme();
  setupCopyButton("copy-quickstart", "quickstart-cmd");
  setupCopyButton("copy-embed", "embed-snippet");

  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => loadWirePreset(btn.dataset.preset));
  });
  document.querySelectorAll(".edit-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => loadEditPreset(btn.dataset.editPreset));
  });

  wireInputEl.addEventListener("input", updateWireByteCount);
  editSourceEl.addEventListener("input", updateEditSrcStats);
  document.getElementById("btn-dispatch").addEventListener("click", runWireDispatch);
  document.getElementById("btn-reframe").addEventListener("click", reframeWireTextarea);
  document.getElementById("btn-apply-edits").addEventListener("click", runApplyEdits);
  document.getElementById("btn-run-bench").addEventListener("click", runBrowserBenchmark);

  loadWirePreset("initialize");
  loadEditPreset("surrogate");

  try {
    const resp = await fetch("blood_lsp.wasm");
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const bytes = await resp.arrayBuffer();
    const t0 = performance.now();
    const mod = await WebAssembly.compile(bytes);
    const imports = WebAssembly.Module.imports(mod);
    const inst = await WebAssembly.instantiate(mod, {});
    if (inst.exports.__wasm_call_ctors) inst.exports.__wasm_call_ctors();
    const ms = performance.now() - t0;
    wasmInstance = inst;
    statusEl.textContent = `Ready (${ms.toFixed(1)} ms · ${imports.length} imports)`;
    wasmSizeEl.textContent = `${(bytes.byteLength / 1024).toFixed(1)} KiB raw · 43.7 KiB br`;
    runWireDispatch();
    runApplyEdits();
  } catch (err) {
    statusEl.textContent = `Failed to load WASM: ${err.message}`;
  }
}

init();
