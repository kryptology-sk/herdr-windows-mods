// Modified from the "agents" mod shipped with Herdr App 0.1.16 (Apache-2.0) by Kryptology s. r. o., 2026.
// Includes part of Herdr App pull request #1212 by dkremsa. Changes are listed in ORIGIN.md.
//
// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// What an agent runs inside its own process is listed too: Claude Code reports each
// background subagent and shell as an OSC 7501 record, which terminals() carries as
// `records`. Each record gets a row under its agent, and a subagent started by another
// subagent sits under that one.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { checking, agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, exec } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
// Records are flat: who started a subagent is only in the file Claude Code keeps per subagent
// (`parentAgentId` in agent-<id>.meta.json, beside the session's transcript). Undocumented, so
// when it's missing or changes the rows still show, all directly under the agent.
// $1 is the agent's pid. Prints `path:json` for every subagent of that pid's session.
const META = `for s in "$HOME"/.claude*/sessions/"$1".json; do [ -f "$s" ] || continue
sid=$(sed -n 's/.*"sessionId":"\\([^"]*\\)".*/\\1/p' "$s" | head -1); [ -n "$sid" ] || continue
grep -H . "$(dirname "$(dirname "$s")")"/projects/*/"$sid"/subagents/agent-*.meta.json 2>/dev/null
done; true`;
// Doplnok pre Windows nad opravou #1212 — na Windows nie je `sh` v PATH, to isté cez PowerShell.
// Posledný argument je pid agenta. Vypíše `agent-<id>.meta.json:json` ako META.
const META_WIN = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) Get-ChildItem -LiteralPath $HOME -Directory -Force -Filter '.claude*' -ErrorAction SilentlyContinue | ForEach-Object { $d = $_.FullName; $s = Join-Path $d ('sessions/' + $p + '.json'); if (Test-Path -LiteralPath $s) { $sid = (Get-Content -LiteralPath $s -Raw -Encoding UTF8 | ConvertFrom-Json).sessionId; if ($sid) { Get-ChildItem -Path (Join-Path $d ('projects/*/' + $sid + '/subagents/agent-*.meta.json')) -ErrorAction SilentlyContinue | ForEach-Object { $_.Name + ':' + (Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json | ConvertTo-Json -Compress) } } } } } `;
// Claude Code's subagent ids; a background shell's record has a short id and no file.
const SUBAGENT = /^a[0-9a-f]{12,}$/;
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Embedded for execution through Herdr on the remote Linux host.
const CODEX_SSH_PY = String.raw`
import base64, hashlib, json, os, re, secrets, socket, stat, struct, time

# Only the already-running Codex server on this machine. No CLI startup, no TCP.
home = os.environ.get("CODEX_HOME") or os.path.expanduser("~/.codex")
path = os.path.join(home, "app-server-control", "app-server-control.sock")
if not os.path.isabs(path) or not os.path.exists(path):
    print("null")
    raise SystemExit
info = os.stat(path)
if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
    raise SystemExit(1)

# Small RFC 6455 client for the local JSON-RPC endpoint. No extensions negotiated.
deadline = time.monotonic() + 4
sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
sock.settimeout(2)
sock.connect(path)
if hasattr(socket, "SO_PEERCRED"):
    _, uid, _ = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if uid != os.getuid():
        raise SystemExit(1)
stream = sock.makefile("rb")
nonce = base64.b64encode(secrets.token_bytes(16))
sock.sendall(b"GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\n"
             b"Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\n"
             b"Sec-WebSocket-Key: " + nonce + b"\r\n\r\n")
accept = base64.b64encode(hashlib.sha1(nonce + b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest())
if not stream.readline(4096).startswith(b"HTTP/1.1 101 "):
    raise ValueError("upgrade")
headers = {}
for _ in range(32):
    line = stream.readline(4096)
    if line == b"\r\n":
        break
    key, value = line.split(b":", 1)
    headers[key.lower()] = value.strip()
else:
    raise ValueError("headers")
if headers.get(b"sec-websocket-accept") != accept:
    raise ValueError("handshake")

def send(payload, kind=1):
    mask = secrets.token_bytes(4)
    size = len(payload)
    length = bytes([128 | size]) if size < 126 else struct.pack("!BH", 254, size)
    sock.sendall(bytes([128 | kind]) + length + mask +
                 bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

def receive():
    data = bytearray()
    while time.monotonic() < deadline:
        first, length = stream.read(2)
        kind = first & 15
        if first & 112 or length & 128 or kind not in (0, 1, 9, 10):
            raise ValueError("frame")
        if length >= 126:
            length = int.from_bytes(stream.read(2 if length == 126 else 8), "big")
        if kind >= 8 and (length > 125 or not first & 128):
            raise ValueError("control")
        if len(data) + length > 2**20:
            raise ValueError("size")
        part = stream.read(length)
        if len(part) != length:
            raise EOFError
        if kind == 9:
            send(part, 10)
        elif kind != 10:
            data.extend(part)
            if first & 128:
                return json.loads(data)
    raise TimeoutError

def request(i, method, params):
    send(json.dumps(dict(id=i, method=method, params=params)).encode())
    while time.monotonic() < deadline:
        msg = receive()
        if msg.get("id") == i and "method" not in msg:
            return msg.get("result")
    raise TimeoutError

if not request(1, "initialize", {"clientInfo": {"name": "herdr_agents_panel", "version": "1.0"}}):
    raise ValueError("initialize")
send(b'{"method":"initialized"}')
loaded = request(2, "thread/loaded/list", {"limit": 100})
rows = []
for i, ident in enumerate(loaded["data"][:100], 3):
    if not isinstance(ident, str) or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", ident):
        continue
    result = request(i, "thread/read", {"threadId": ident, "includeTurns": False})
    t = (result or {}).get("thread") or {}
    if (t.get("id") != ident or t.get("source") not in ("cli", "vscode")
            or t.get("threadSource") not in (None, "user") or t.get("ephemeral")
            or t.get("parentThreadId") or t.get("attachedToThreadId")):
        continue
    cwd = t.get("cwd")
    if not isinstance(cwd, str) or not os.path.isabs(cwd) or not os.path.isdir(cwd):
        continue
    status = t.get("status") or {}
    kind = status.get("type")
    if kind not in ("active", "idle", "systemError"):
        continue
    waiting = any(x in ("waitingOnApproval", "waitingOnUserInput") for x in status.get("activeFlags") or [])
    state = "blocked" if waiting or kind == "systemError" else "working" if kind == "active" else "idle"
    # Never substitute the prompt preview for a missing name.
    name = " ".join((t.get("name") or "").split())[:160]
    rows.append(dict(id=ident, cwd=cwd, name=name, status=state, updated=t.get("updatedAt")))
send(b"", 8)
print(json.dumps(rows))
`;

const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const remotePath = (p) => typeof p === "string" && p.startsWith("/") && !/[\x00-\x1f\x7f]/.test(p);
const machineOf = (addr) => addr.includes("/") ? addr.split("/")[0] : null;
const folderPath = (p) => (p || "").replace(/\/+$/, "") || "/";

// Only loaded user threads have a live status. Missing server = no extra rows.
async function readCodex(machine) {
  const r = await exec("python3", ["-I", "-B", "-S", "-c", CODEX_SSH_PY], { on: machine, timeout: 7000 });
  const rows = JSON.parse(r.stdout);
  if (rows === null) return null;
  if (!Array.isArray(rows)) throw new Error("Codex response");
  const valid = new Map();
  for (const x of rows.slice(0, 100)) {
    if (!x || typeof x.id !== "string" || !THREAD_ID.test(x.id) || !remotePath(x.cwd) ||
        typeof x.name !== "string" || !["working", "idle", "blocked"].includes(x.status)) continue;
    const name = x.name.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 160);
    valid.set(x.id, { id: x.id, cwd: x.cwd, name, status: x.status, machine,
      updated: Number.isSafeInteger(x.updated) ? x.updated : 0 });
  }
  return [...valid.values()];
}

// A resume id refers to one thread on one machine. A plain Codex terminal
// sometimes only offers its title ("chat | folder"). Match that conservatively.
function represented(rows, list, all) {
  const live = new Map(all.filter(t => t.state === "live").map(t => [t.address, t]));
  const found = new Map();
  for (const a of list) {
    const machine = machineOf(a.address);
    if (!machine || !(a.app === "codex" || a.program?.key === "codex")) continue;
    const t = live.get(a.address);
    const argv = t?.foreground?.argv?.length ? t.foreground.argv : t?.argv ?? [];
    const id = Array.isArray(argv) && argv.includes("resume") && argv.find(v => typeof v === "string" && THREAD_ID.test(v));
    const here = rows.filter(r => r.machine === machine);
    let match = id && here.find(r => r.id === id);
    if (!match && !id && t) {
      const title = clean(a.title || t.title);
      const cwd = t.foreground?.cwd || t.cwd;
      const candidates = here.filter(r => r.name && cwd && folderPath(cwd) === folderPath(r.cwd) &&
        (title === r.name || title === r.name + " | " + folderPath(r.cwd).split("/").pop()));
      if (candidates.length === 1) match = candidates[0];
    }
    if (match) found.set(match.address, a);
  }
  return found;
}

// Prefer the most specific open space on the right machine. An unrelated
// workspace must not capture a click just because it has the same folder name.
function threadSpace(row, open) {
  const folder = folderPath(row.cwd);
  let best = null, length = 0;
  for (const s of open) {
    if (s.machine !== row.machine || !remotePath(s.folder)) continue;
    const root = folderPath(s.folder);
    if (folder !== root && !folder.startsWith(root === "/" ? "/" : root + "/")) continue;
    if (root.length > length || (s.active && root.length === length)) {
      best = s;
      length = root.length;
    }
  }
  return best;
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    cx.timer.every(30000, (cx) => cx.notify());
    // "<agent address>#<record id>" -> { up, name }: read once per subagent, never polled.
    this.meta = new Map();
    this.tries = new Map();
    this.loading = new Set();
    this.recs = new Map();
    this.codex = new Map();
    if (!checking() && props()?.codexSsh !== false) {
      this.refreshCodex(cx);
      cx.timer.every(10000, cx => this.refreshCodex(cx));
    }
  }

  // One bounded, read-only request per connected machine with an open space.
  // Never run the reader inside herdr-app check or in the sort popup.
  refreshCodex(cx) {
    if (window()?.visible === false) return;
    const machines = new Set(spaces().map(s => s.machine).filter(Boolean));
    for (const key of this.codex.keys()) if (!machines.has(key)) this.codex.delete(key);
    for (const machine of machines) {
      let source = this.codex.get(machine);
      if (!source) {
        source = { rows: [], pending: false, next: 0 };
        this.codex.set(machine, source);
      }
      if (source.pending || source.next > Date.now()) continue;
      source.pending = true;
      cx.spawn(async (cx) => {
        let rows;
        try { rows = await readCodex(machine); } catch { rows = null; }
        if (this.codex.get(machine) !== source) return;
        source.pending = false;
        source.next = rows ? 0 : Date.now() + 50000;
        const next = rows ?? [];
        if (next.length === source.rows.length && next.every((r, i) => {
          const prev = source.rows[i];
          return r.id === prev.id && r.status === prev.status && r.name === prev.name &&
            r.cwd === prev.cwd && r.updated === prev.updated;
        })) return;
        const before = new Map(source.rows.map(r => [r.id, r]));
        source.rows = next.map(r => {
          const prev = before.get(r.id);
          const since = prev?.status === r.status ? prev.since : Date.now();
          return { ...r, address: "codex-ssh:" + machine + "/" + r.id, since,
            opening: prev?.opening ?? 0, ssh: true };
        });
        cx.notify();
      });
    }
  }

  remoteRows(list, all, open) {
    const rows = [...this.codex.values()].flatMap(source => source.rows);
    if (!rows.length) return [];
    const hidden = represented(rows, list, all);
    const extra = [];
    for (const r of rows) {
      if (hidden.has(r.address) || !open.some(s => s.machine === r.machine)) continue;
      const space = threadSpace(r, open);
      r.space = space?.id ?? ("codex-ssh:" + r.machine);
      r.space_name = space?.name || "Codex · " + r.machine;
      r.seq = r.updated;
      extra.push(r);
    }
    return extra.sort((a, b) => b.updated - a.updated);
  }

  openCodex(row, cx) {
    const source = this.codex.get(row.machine);
    const current = source?.rows.find(r => r.id === row.id);
    if (!current || !THREAD_ID.test(current.id) || !remotePath(current.cwd)) return;
    const open = spaces();
    if (!open.some(s => s.machine === current.machine)) return;
    const existing = represented(source.rows, agents(), terminals()).get(current.address);
    if (existing) {
      run("pane.focus", { pane: existing.pane });
      return;
    }
    if (current.opening > Date.now()) return;
    current.opening = Date.now() + 5000;
    const target = threadSpace(current, open);
    const argv = ["codex", "resume", "--remote", "unix://", current.id];
    if (target) {
      run("tab.new", { space: target.id, folder: current.cwd, argv });
      run("space.select", { id: target.id });
    } else {
      run("space.new", { machine: current.machine, folder: current.cwd, argv });
    }
    cx.notify();
  }

  codexRow(t, a, collapsed, byPriority) {
    const name = a.name || "Codex · " + a.id.slice(-8);
    const hint = "Codex · SSH · " + name + "\n" + a.machine + " · " + a.cwd;
    const badge = div().flex_none().px(4).rounded(4).bg(t.raised).text_size(10).font_medium().text_color(t.accent).child("SSH");
    return h_flex().id(a.address).h(collapsed ? 26 : 30).px(collapsed ? 3 : 8)
      .rounded(8).flex_none().items_center().gap(collapsed ? 2 : 7)
      .cursor_pointer().tooltip(hint)
      .hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.openCodex(a, cx))
      .child(collapsed ? div().flex_1().text_size(11).text_color(t.accent).child("C") : badge)
      .when(!collapsed, el => el
        .child(div().min_w(0).flex_1().truncate().text_color(a.status === "idle" ? t.muted : t.foreground).child(name))
        .child(div().max_w(65).truncate().text_size(10).text_color(t.dim).child(a.machine)))
      .child(this.status(t, a, collapsed || byPriority));
  }

  // Looks up the subagents of `address` that render() met for the first time. The file can
  // land a moment after the record does: look again, each time later.
  lookup(cx, address, job) {
    if (this.loading.has(address)) return;
    this.loading.add(address);
    cx.spawn(async (cx) => {
      for (let n = await this.loadMeta(address, job); n; n = await this.loadMeta(address, job)) {
        cx.notify();
        await cx.sleep(Math.min(500 * 2 ** (n - 1), 8000));
      }
      this.loading.delete(address);
      cx.notify();
    });
  }

  // How many looks the least lucky of `ids` has had, 0 when none needs another.
  async loadMeta(address, { pid, ids }) {
    const machine = address.includes("/") ? address.split("/")[0] : null;
    let out = "";
    const local = !machine && window()?.platform === "windows";
    if (pid && local) {
      try { out = (await exec("powershell", ["-NoProfile", "-Command", META_WIN + String(Number(pid))], { timeout: 8000 })).stdout ?? ""; } catch {}
    } else if (pid) {
      try { out = (await exec("sh", ["-c", META, "sh", String(pid)], { on: machine, timeout: 8000 })).stdout ?? ""; } catch {}
    }
    for (const line of out.split("\n")) {
      const m = /agent-([0-9a-z]+)\.meta\.json:(\{.*\})\s*$/.exec(line);
      if (!m) continue;
      try {
        const j = JSON.parse(m[2]);
        this.meta.set(`${address}#${m[1]}`, { up: j.parentAgentId ?? null, name: j.description ?? null });
      } catch {}
    }
    let again = 0;
    for (const id of ids) {
      const key = `${address}#${id}`;
      if (this.meta.has(key)) continue;
      const n = (this.tries.get(key) ?? 0) + 1;
      this.tries.set(key, n);
      // Give up: the row stays, directly under its agent.
      if (n >= 6) this.meta.set(key, {});
      else again = Math.max(again, n);
    }
    return again;
  }

  // Each agent's records as rows shaped like terminals, so the tree, the fold count and the
  // priority sections treat them as they treat `hc run` sub-agents.
  records(all, cx) {
    const out = new Map();
    for (const t of all) {
      if (t.state !== "live" || !t.records || typeof t.records !== "object") continue;
      const ids = Object.keys(t.records);
      if (!ids.length) continue;
      const meta = (id) => this.meta.get(`${t.address}#${id}`);
      const node = (id, more) => ({ rec: true, owner: t.address, id, address: `${t.address}#${id}`, ...more });
      const nodes = new Map(ids.map((id) => {
        const r = t.records[id] ?? {};
        // Only work and a wait for the user count: a program may keep a finished or failed
        // run's record, and that must not hold its agent under Needs you.
        const status = r.state === "working" || r.state === "blocked" ? r.state : "idle";
        // The owner's icon for a subagent; a shell goes without.
        return [id, node(id, { name: r.title || meta(id)?.name || id, status, program: SUBAGENT.test(id) ? t.program : null })];
      }));
      for (const start of [...nodes.values()]) {
        let cur = start;
        for (let hop = 0; hop < 8; hop++) {
          const up = meta(cur.id)?.up;
          if (!up) break;
          cur.up = up;
          if (nodes.has(up)) break;
          // Claude Code can drop a subagent from the records while it waits on its own
          // subagent: keep it as an idle row so the child stays under it.
          cur = node(up, { ghost: true, name: meta(up)?.name || "subagent", status: "idle", program: t.program });
          nodes.set(up, cur);
        }
      }
      out.set(t.address, [...nodes.values()]);
      const unknown = ids.filter((id) => SUBAGENT.test(id) && !this.meta.has(`${t.address}#${id}`));
      if (unknown.length) this.lookup(cx, t.address, { pid: t.foreground?.pid, ids: unknown });
    }
    return out;
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return a.ssh ? a.since : this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr` and its records, depth first, each with the tree lines in
  // front of it. `rec`: the record row whose own subagents are wanted.
  tree(all, addr, lead = [], rec = null) {
    const kids = rec
      ? (this.recs.get(rec.owner) ?? []).filter((n) => n.up === rec.id)
      : [...all.filter((k) => k.parent === addr && k.state === "live"), ...(this.recs.get(addr) ?? []).filter((n) => !n.up)];
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"], k.rec ? k : null),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => (k.rec ? run("pane.focus", { terminal: k.owner }) : this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : k.ghost ? t.dim : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const sort = sortOf();
    let list = agents();
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.recs = this.records(all, cx);
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const open = spaces();
    const extra = this.remoteRows(list, all, open);
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    if (extra.length) list = [...list, ...extra];
    const byPriority = sort.id === "priority";
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => RANK[kidStatus(s.t, this.listed)] ?? 0))]));
    const rankOf = (a) => urgency.get(a.address);
    // The header's totals, in sight while the list scrolls under it: the agents in each
    // section, and what works or waits under them. That is sub-agents and background
    // commands alike: a record doesn't say whether a command is another agent's run
    // (`codex exec`) or a build. A pinned sub-agent with a row of its own counts as that row.
    const totals = { 4: 0, 3: 0, 2: 0, 1: 0 };
    for (const a of list) totals[rankOf(a) || RANK.idle] += 1;
    const own = new Set(list.map((a) => a.address));
    const busySubs = collapsed ? 0 : list.flatMap((a) => this.tree(all, a.address))
      .filter(({ t: k }) => !own.has(k.address) && ["working", "blocked"].includes(kidStatus(k, this.listed))).length;
    const total = (id, tip, mark, n) => h_flex().id(`sum-${id}`).flex_none().gap(3).items_center().text_size(11).text_color(t.muted).tooltip(tip).child(mark).child(String(n));
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.filter(a => !a.ssh).map(a => a.address));

    let nativeIndex = 0;
    const withKids = (a) => {
      if (a.ssh) return [this.codexRow(t, a, collapsed, byPriority)];
      const subs = collapsed ? [] : this.tree(all, a.address);
      const r = row(a, nativeIndex++, subs);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const tabs = new Map(open.flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      if (a.ssh) return [a.address, a.name];
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .px(8)
          .flex_none()
          .items_center()
          .gap(4)
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      // Its own turn ended but something it started still works or needs the user: say that.
      const under = a.status === "idle" ? subs.map((s) => kidStatus(s.t, this.listed)) : [];
      const busy = under.includes("blocked") ? "blocked" : under.includes("working") ? "working" : null;
      const idle = a.status === "idle" && !a.focused && !busy;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).child(name))
          .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(this.hovered === a.address, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, busy ? { status: busy } : a, byPriority && !isPinned));
    };

    // App-server threads can join a space even when its native rows came first.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    const byId = new Map();
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (!byId.has(id)) {
        const group = { id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [] };
        byId.set(id, group);
        groups.push(group);
      }
      byId.get(id).members.push(a);
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(h_flex().flex_1().min_w(0).gap(7).items_center().overflow_hidden()
              .child(div().flex_none().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
              .children([4, 3, 2, 1].filter((r) => totals[r]).map((r) => total(r, SECTION[r], this.status(t, { status: SECTION_STATUS[r] ?? "idle" }, true), totals[r])))
              .when(busySubs > 0, (el) => el.child(total("subs", "Sub-agents and background commands, working or waiting", div().text_color(t.dim).child("sub"), busySubs))))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "agents-tree", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
