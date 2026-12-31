import json
import re
import sys
import time

MAX_FRAME_BYTES = 16 * 1024 * 1024


def encode_lsp_frame(payload: str) -> bytes:
    raw = payload.encode("utf-8")
    return f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii") + raw


def parse_lsp_frame(buf: bytearray):
    idx = buf.find(b"\r\n\r\n")
    if idx == -1:
        return None
    header = buf[:idx].decode("ascii")
    content_length = -1
    for line in header.split("\r\n"):
        if ":" not in line:
            raise ValueError("malformed header")
        k, v = line.split(":", 1)
        if k.strip().lower() == "content-length":
            val = v.strip()
            if not val.isdigit():
                raise ValueError("invalid content-length")
            content_length = int(val)
            if content_length > MAX_FRAME_BYTES:
                raise ValueError("frame too large")
    if content_length < 0:
        raise ValueError("missing content-length")
    body_start = idx + 4
    if len(buf) - body_start < content_length:
        return None
    payload = bytes(buf[body_start : body_start + content_length]).decode("utf-8")
    return payload, body_start + content_length


def utf16_pos_to_py_index(text: str, line_target: int, char_target: int) -> int:
    n = len(text)
    i = 0
    line = 0
    while line < line_target and i < n:
        ch = text[i]
        if ch == "\r":
            i += 2 if (i + 1 < n and text[i + 1] == "\n") else 1
            line += 1
        elif ch == "\n":
            i += 1
            line += 1
        else:
            i += 1
    if line < line_target:
        return n
    u16 = 0
    while i < n and u16 < char_target:
        ch = text[i]
        if ch == "\n" or ch == "\r":
            break
        w = 2 if ord(ch) > 0xFFFF else 1
        if u16 + w > char_target:
            break
        u16 += w
        i += 1
    return i


def apply_content_change(text: str, change: dict) -> str:
    r = change.get("range")
    if r is None:
        return change["text"]
    s = utf16_pos_to_py_index(text, r["start"]["line"], r["start"]["character"])
    e = utf16_pos_to_py_index(text, r["end"]["line"], r["end"]["character"])
    return text[:s] + change["text"] + text[e:]


def analyze_diagnostics(text: str) -> list:
    diags = []
    lines = re.split(r"\r\n|\n|\r", text)
    for ln, line in enumerate(lines):
        trimmed = line.rstrip(" \t")
        if len(trimmed) < len(line):
            diags.append(
                {
                    "range": {
                        "start": {"line": ln, "character": len(trimmed.encode("utf-16-le")) // 2},
                        "end": {"line": ln, "character": len(line.encode("utf-16-le")) // 2},
                    },
                    "severity": 4,
                    "code": "trailing-whitespace",
                    "source": "python-lsp-peer",
                    "message": f"Trailing whitespace on line {ln + 1}",
                }
            )
        idx = line.find("TODO")
        if idx != -1:
            col = len(line[:idx].encode("utf-16-le")) // 2
            diags.append(
                {
                    "range": {"start": {"line": ln, "character": col}, "end": {"line": ln, "character": col + 4}},
                    "severity": 2,
                    "code": "todo-marker",
                    "source": "python-lsp-peer",
                    "message": "Unresolved TODO marker",
                }
            )
    return diags


def run_bench(iterations: int = 20000):
    hover_payload = '{"jsonrpc":"2.0","id":1,"method":"textDocument/hover","params":{"textDocument":{"uri":"file:///main.blood"},"position":{"line":4,"character":12}}}'
    base_text = 'pub fn greet() {\n    let badge = "🔥🚀 café 中"\n    let ok = true\n}\n'
    edit = {"range": {"start": {"line": 1, "character": 17}, "end": {"line": 1, "character": 21}}, "text": "✨🌟"}
    did_open_frame = bytearray(
        encode_lsp_frame(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "method": "textDocument/didOpen",
                    "params": {
                        "textDocument": {
                            "uri": "file:///main.blood",
                            "languageId": "blood",
                            "version": 1,
                            "text": "pub service LspTransport {\n    fn read_frame() -> str\n}\npub fn main() -> u8 { // TODO: wire CLI\n    0u8\n}\n",
                        }
                    },
                },
                separators=(",", ":"),
            )
        )
    )

    acc = 0
    t0 = time.perf_counter_ns()
    for _ in range(iterations):
        b = bytearray(encode_lsp_frame(hover_payload))
        p, _ = parse_lsp_frame(b)
        acc += len(p)
    frame_ns = (time.perf_counter_ns() - t0) / iterations

    t1 = time.perf_counter_ns()
    for _ in range(iterations):
        updated = apply_content_change(base_text, edit)
        acc += len(updated)
    edit_ns = (time.perf_counter_ns() - t1) / iterations

    dispatch_iters = max(2000, iterations // 2)
    t2 = time.perf_counter_ns()
    for _ in range(dispatch_iters):
        p, _ = parse_lsp_frame(did_open_frame)
        msg = json.loads(p)
        td = msg["params"]["textDocument"]
        diags = analyze_diagnostics(td["text"])
        reply = encode_lsp_frame(
            json.dumps(
                {
                    "jsonrpc": "2.0",
                    "method": "textDocument/publishDiagnostics",
                    "params": {"uri": td["uri"], "version": td["version"], "diagnostics": diags},
                },
                separators=(",", ":"),
            )
        )
        acc += len(reply)
    dispatch_ns = (time.perf_counter_ns() - t2) / dispatch_iters

    print(
        json.dumps(
            {
                "runtime": f"Python {sys.version.split()[0]}",
                "iterations": iterations,
                "checksum": acc,
                "frame_roundtrip_ns": round(frame_ns, 1),
                "utf16_edit_ns": round(edit_ns, 1),
                "did_open_dispatch_ns": round(dispatch_ns, 1),
            },
            indent=2,
        )
    )


def run_stdio_server():
    docs = {}
    shutdown = False
    buf = bytearray()
    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer

    def write_msg(obj):
        stdout.write(encode_lsp_frame(json.dumps(obj, separators=(",", ":"))))
        stdout.flush()

    while True:
        chunk = stdin.read1(8192) if hasattr(stdin, "read1") else stdin.read(8192)
        if not chunk:
            sys.exit(0)
        buf.extend(chunk)
        while True:
            res = parse_lsp_frame(buf)
            if res is None:
                break
            payload, consumed = res
            del buf[:consumed]
            msg = json.loads(payload)
            m = msg.get("method")
            if m == "initialize":
                write_msg(
                    {
                        "jsonrpc": "2.0",
                        "id": msg["id"],
                        "result": {
                            "capabilities": {
                                "positionEncoding": "utf-16",
                                "textDocumentSync": 2,
                                "hoverProvider": True,
                                "documentSymbolProvider": True,
                            },
                            "serverInfo": {"name": "python-lsp-peer", "version": "0.9.0"},
                        },
                    }
                )
            elif m == "textDocument/didOpen":
                td = msg["params"]["textDocument"]
                docs[td["uri"]] = td["text"]
                write_msg(
                    {
                        "jsonrpc": "2.0",
                        "method": "textDocument/publishDiagnostics",
                        "params": {
                            "uri": td["uri"],
                            "version": td["version"],
                            "diagnostics": analyze_diagnostics(td["text"]),
                        },
                    }
                )
            elif m == "textDocument/didChange":
                uri = msg["params"]["textDocument"]["uri"]
                text = docs.get(uri, "")
                for c in msg["params"]["contentChanges"]:
                    text = apply_content_change(text, c)
                docs[uri] = text
                write_msg(
                    {
                        "jsonrpc": "2.0",
                        "method": "textDocument/publishDiagnostics",
                        "params": {
                            "uri": uri,
                            "version": msg["params"]["textDocument"]["version"],
                            "diagnostics": analyze_diagnostics(text),
                        },
                    }
                )
            elif m == "shutdown":
                shutdown = True
                write_msg({"jsonrpc": "2.0", "id": msg["id"], "result": None})
            elif m == "exit":
                sys.exit(0 if shutdown else 1)


if __name__ == "__main__":
    if "--stdio" in sys.argv:
        run_stdio_server()
    elif "--bench" in sys.argv:
        idx = sys.argv.index("--bench")
        iters = int(sys.argv[idx + 1]) if idx + 1 < len(sys.argv) else 20000
        run_bench(iters)
