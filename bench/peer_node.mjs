import { performance } from "node:perf_hooks";

const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const enc = new TextEncoder();

export function encodeLspFrame(payloadStr) {
  const byteLen = Buffer.byteLength(payloadStr, "utf8");
  return `Content-Length: ${byteLen}\r\n\r\n${payloadStr}`;
}

export function parseLspFrame(buf) {
  const idx = buf.indexOf("\r\n\r\n");
  if (idx === -1) return null;
  const header = buf.subarray(0, idx).toString("utf8");
  let contentLength = -1;
  for (const line of header.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon <= 0) throw new Error("malformed header");
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key === "content-length") {
      if (!/^\d+$/.test(val)) throw new Error("invalid content-length");
      contentLength = Number(val);
      if (contentLength > MAX_FRAME_BYTES) throw new Error("frame too large");
    }
  }
  if (contentLength < 0) throw new Error("missing content-length");
  const bodyStart = idx + 4;
  if (buf.length - bodyStart < contentLength) return null;
  return {
    payload: buf.subarray(bodyStart, bodyStart + contentLength).toString("utf8"),
    consumed: bodyStart + contentLength,
  };
}

// JS strings are natively UTF-16 code units, matching LSP 3.17 directly.
export function utf16PosToJsIndex(text, pos) {
  let line = 0;
  let i = 0;
  const n = text.length;
  while (line < pos.line && i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 13) {
      i += i + 1 < n && text.charCodeAt(i + 1) === 10 ? 2 : 1;
      line++;
    } else if (ch === 10) {
      i++;
      line++;
    } else {
      i++;
    }
  }
  if (line < pos.line) return n;
  let col = 0;
  while (i < n && col < pos.character) {
    const ch = text.charCodeAt(i);
    if (ch === 10 || ch === 13) break;
    i++;
    col++;
  }
  return i;
}

export function applyContentChange(text, change) {
  if (!change.range) return change.text;
  const start = utf16PosToJsIndex(text, change.range.start);
  const end = utf16PosToJsIndex(text, change.range.end);
  return text.slice(0, start) + change.text + text.slice(end);
}

function analyzeDiagnostics(text) {
  const diags = [];
  const lines = text.split(/\r\n|\n|\r/);
  for (let ln = 0; ln < lines.length; ln++) {
    const s = lines[ln];
    const trimmed = s.replace(/[ \t]+$/, "");
    if (trimmed.length < s.length) {
      diags.push({
        range: { start: { line: ln, character: trimmed.length }, end: { line: ln, character: s.length } },
        severity: 4,
        code: "trailing-whitespace",
        source: "node-lsp-peer",
        message: `Trailing whitespace on line ${ln + 1}`,
      });
    }
    const todoIdx = s.indexOf("TODO");
    if (todoIdx !== -1) {
      diags.push({
        range: { start: { line: ln, character: todoIdx }, end: { line: ln, character: todoIdx + 4 } },
        severity: 2,
        code: "todo-marker",
        source: "node-lsp-peer",
        message: "Unresolved TODO marker",
      });
    }
  }
  return diags;
}

function runBench(iterations = 50000) {
  const hoverPayload =
    '{"jsonrpc":"2.0","id":1,"method":"textDocument/hover","params":{"textDocument":{"uri":"file:///main.blood"},"position":{"line":4,"character":12}}}';
  const baseText = 'pub fn greet() {\n    let badge = "🔥🚀 café 中"\n    let ok = true\n}\n';
  const edit = {
    range: { start: { line: 1, character: 17 }, end: { line: 1, character: 21 } },
    text: "✨🌟",
  };
  const didOpenFrame = Buffer.from(
    encodeLspFrame(
      JSON.stringify({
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
      })
    ),
    "utf8"
  );

  // Warmup
  for (let i = 0; i < 2000; i++) {
    parseLspFrame(Buffer.from(encodeLspFrame(hoverPayload), "utf8"));
    applyContentChange(baseText, edit);
    const f = parseLspFrame(didOpenFrame);
    const msg = JSON.parse(f.payload);
    encodeLspFrame(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: {
          uri: msg.params.textDocument.uri,
          version: msg.params.textDocument.version,
          diagnostics: analyzeDiagnostics(msg.params.textDocument.text),
        },
      })
    );
  }

  let acc = 0;
  const t0 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const b = Buffer.from(encodeLspFrame(hoverPayload), "utf8");
    const r = parseLspFrame(b);
    acc += r.payload.length;
  }
  const frameNs = ((performance.now() - t0) * 1e6) / iterations;

  const t1 = performance.now();
  for (let i = 0; i < iterations; i++) {
    const updated = applyContentChange(baseText, edit);
    acc += updated.length;
  }
  const editNs = ((performance.now() - t1) * 1e6) / iterations;

  const dispatchIters = Math.max(5000, Math.floor(iterations / 2));
  const t2 = performance.now();
  for (let i = 0; i < dispatchIters; i++) {
    const f = parseLspFrame(didOpenFrame);
    const msg = JSON.parse(f.payload);
    const diags = analyzeDiagnostics(msg.params.textDocument.text);
    const reply = encodeLspFrame(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "textDocument/publishDiagnostics",
        params: { uri: msg.params.textDocument.uri, version: msg.params.textDocument.version, diagnostics: diags },
      })
    );
    acc += enc.encode(reply).length;
  }
  const dispatchNs = ((performance.now() - t2) * 1e6) / dispatchIters;

  console.log(
    JSON.stringify(
      {
        runtime: `Node.js ${process.version}`,
        iterations,
        checksum: acc,
        frame_roundtrip_ns: Number(frameNs.toFixed(1)),
        utf16_edit_ns: Number(editNs.toFixed(1)),
        did_open_dispatch_ns: Number(dispatchNs.toFixed(1)),
      },
      null,
      2
    )
  );
}

function runStdioServer() {
  const docs = new Map();
  let shutdown = false;
  let buf = Buffer.alloc(0);

  function writeMsg(obj) {
    process.stdout.write(encodeLspFrame(JSON.stringify(obj)));
  }

  process.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      let frame;
      try {
        frame = parseLspFrame(buf);
      } catch (err) {
        writeMsg({ jsonrpc: "2.0", id: null, error: { code: -32700, message: String(err.message) } });
        process.exit(1);
      }
      if (!frame) break;
      buf = buf.subarray(frame.consumed);
      const msg = JSON.parse(frame.payload);
      if (msg.method === "initialize") {
        writeMsg({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            capabilities: { positionEncoding: "utf-16", textDocumentSync: 2, hoverProvider: true, documentSymbolProvider: true },
            serverInfo: { name: "node-lsp-peer", version: "0.9.0" },
          },
        });
      } else if (msg.method === "textDocument/didOpen") {
        const td = msg.params.textDocument;
        docs.set(td.uri, td.text);
        writeMsg({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri: td.uri, version: td.version, diagnostics: analyzeDiagnostics(td.text) },
        });
      } else if (msg.method === "textDocument/didChange") {
        const uri = msg.params.textDocument.uri;
        let text = docs.get(uri) || "";
        for (const c of msg.params.contentChanges) text = applyContentChange(text, c);
        docs.set(uri, text);
        writeMsg({
          jsonrpc: "2.0",
          method: "textDocument/publishDiagnostics",
          params: { uri, version: msg.params.textDocument.version, diagnostics: analyzeDiagnostics(text) },
        });
      } else if (msg.method === "shutdown") {
        shutdown = true;
        writeMsg({ jsonrpc: "2.0", id: msg.id, result: null });
      } else if (msg.method === "exit") {
        process.exit(shutdown ? 0 : 1);
      }
    }
  });
}

if (process.argv.includes("--stdio")) {
  runStdioServer();
} else if (process.argv.includes("--bench")) {
  const iters = Number(process.argv[process.argv.indexOf("--bench") + 1] || 50000);
  runBench(iters);
}
