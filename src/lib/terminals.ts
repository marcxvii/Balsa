import { Channel, invoke } from "@tauri-apps/api/core";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal, type ILink, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { PackageInfo, PtyInfo } from "../types";
import { api } from "./api";
import { getState, type TerminalTabMeta, type Theme } from "./store";

const FRAME_DATA = 0;
const FRAME_EXIT = 1;
const FRAME_ERROR = 2;
const SCROLLBACK_LINES = 4000;
const PENDING_OUT_LIMIT = 1024 * 1024;
const ACK_FLUSH_MS = 16;
const ACK_BATCH_BYTES = 64 * 1024;
const TERMINAL_FONT = '"JetBrains Mono", "Cascadia Mono", Consolas, "Courier New", monospace';

const TERMINAL_THEMES: Record<Theme, ITheme> = {
  light: {
    background: "#ffffff",
    foreground: "#24292f",
    cursor: "#2563eb",
    cursorAccent: "#ffffff",
    selectionBackground: "rgba(37, 99, 235, 0.22)",
    black: "#24292f",
    red: "#cf222e",
    green: "#116329",
    yellow: "#9a6700",
    blue: "#0969da",
    magenta: "#8250df",
    cyan: "#1b7c83",
    white: "#6e7781",
    brightBlack: "#57606a",
    brightRed: "#a40e26",
    brightGreen: "#1a7f37",
    brightYellow: "#7d4e00",
    brightBlue: "#218bff",
    brightMagenta: "#a475f9",
    brightCyan: "#3192aa",
    brightWhite: "#8c959f",
  },
  dark: {
    background: "#0d1117",
    foreground: "#d7dce5",
    cursor: "#7aa2f7",
    cursorAccent: "#0d1117",
    selectionBackground: "rgba(122, 162, 247, 0.3)",
    black: "#151923",
    red: "#f7768e",
    green: "#9ece6a",
    yellow: "#e0af68",
    blue: "#7aa2f7",
    magenta: "#bb9af7",
    cyan: "#7dcfff",
    white: "#c0caf5",
    brightBlack: "#565f89",
    brightRed: "#ff9aae",
    brightGreen: "#b9f27c",
    brightYellow: "#f0c27a",
    brightBlue: "#9ab8ff",
    brightMagenta: "#d0aaff",
    brightCyan: "#9be2ff",
    brightWhite: "#ffffff",
  },
  claude: {
    background: "#faf8f5",
    foreground: "#2b2724",
    cursor: "#cd6f47",
    cursorAccent: "#faf8f5",
    selectionBackground: "rgba(205, 111, 71, 0.24)",
    black: "#2b2724",
    red: "#b4453a",
    green: "#55775a",
    yellow: "#946522",
    blue: "#5b7480",
    magenta: "#96596a",
    cyan: "#5f8076",
    white: "#8a8276",
    brightBlack: "#857d73",
    brightRed: "#9b372d",
    brightGreen: "#426349",
    brightYellow: "#7c5419",
    brightBlue: "#46606d",
    brightMagenta: "#814656",
    brightCyan: "#4c6e63",
    brightWhite: "#6e665c",
  },
};

function terminalTheme(theme: Theme): ITheme {
  return TERMINAL_THEMES[theme];
}

const URL_PATTERN = /https?:\/\/[^\s<>"'`\u0000-\u001f]+/gi;

function trimUrlTail(raw: string): string {
  let url = raw.replace(/[.,;:!?'"`]+$/, "");
  for (;;) {
    const last = url[url.length - 1];
    if (last !== ")" && last !== "]" && last !== "}") break;
    const open = last === ")" ? "(" : last === "]" ? "[" : "{";
    const opens = url.split(open).length - 1;
    const closes = url.split(last).length - 1;
    if (closes <= opens) break;
    url = url.slice(0, -1).replace(/[.,;:!?'"`]+$/, "");
  }
  return url;
}

function openExternalUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  void api.openExternalUrl(url).catch((e) => {
    getState().toast(`无法打开链接: ${String(e)}`, "error");
  });
}

function attachUrlLinks(term: Terminal): void {
  term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const line = term.buffer.active.getLine(bufferLineNumber - 1);
      if (!line || line.isWrapped) {
        callback(undefined);
        return;
      }
      const text = line.translateToString(true);
      const links: ILink[] = [];
      URL_PATTERN.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = URL_PATTERN.exec(text)) !== null) {
        const url = trimUrlTail(match[0]);
        if (!url || url.length <= "https://".length) continue;
        const start = match.index;
        links.push({
          text: url,
          range: {
            start: { x: start + 1, y: bufferLineNumber },
            end: { x: start + url.length, y: bufferLineNumber },
          },
          decorations: { pointerCursor: true, underline: true },
          activate(event) {
            if (event.button !== 0) return;
            event.preventDefault();
            openExternalUrl(url);
          },
        });
      }
      callback(links.length ? links : undefined);
    },
  });
}

function quoteArg(value: string): string {
  if (/^[A-Za-z0-9_:@./-]+$/.test(value)) return value;
  return `"${value.replace(/"/g, '\\"')}"`;
}

function toBytes(buf: ArrayBuffer | Uint8Array | number[]): Uint8Array {
  if (buf instanceof Uint8Array) return buf;
  if (Array.isArray(buf)) return Uint8Array.from(buf);
  return new Uint8Array(buf);
}

function parseExitCode(payload: Uint8Array): number | null {
  if (payload.length < 4) return null;
  return new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);
}

interface PendingChunk {
  data: Uint8Array;
  credited: boolean;
}

interface LiveTerminal {
  id: string;
  title: string;
  cwd: string;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  opened: boolean;
  el: HTMLElement | null;
  ready: Promise<void>;
  resolveReady: () => void;
  readyResolved: boolean;
  exited: boolean;
  exitCode: number | null;
  disposed: boolean;
  pendingOut: PendingChunk[];
  pendingBytes: number;
  ackPending: number;
  ackTimer: number | undefined;
  resizeObs: ResizeObserver | null;
  resizeTimer: number | undefined;
  webgl: { dispose: () => void } | null;
}

class TerminalManager {
  private lives = new Map<string, LiveTerminal>();
  private seq = 0;
  private theme: Theme = "claude";

  setTheme(theme: Theme): void {
    this.theme = theme;
    for (const live of this.lives.values()) {
      if (live.disposed) continue;
      try {
        live.term.options.theme = terminalTheme(theme);
      } catch {
        // ignore
      }
    }
  }

  private markExited(id: string, exitCode: number | null): void {
    const s = getState();
    if (!s.terminals.some((t) => t.id === id && !t.exited)) return;
    getState().patch({
      terminals: s.terminals.map((t) => (t.id === id ? { ...t, exited: true, exitCode } : t)),
    });
  }

  private resolve(live: LiveTerminal): void {
    if (!live.readyResolved) {
      live.readyResolved = true;
      live.resolveReady();
    }
  }

  private queueAck(live: LiveTerminal, bytes: number): void {
    if (live.disposed || bytes <= 0) return;
    live.ackPending += bytes;
    if (live.ackPending >= ACK_BATCH_BYTES) {
      this.flushAck(live);
      return;
    }
    if (live.ackTimer === undefined) {
      live.ackTimer = window.setTimeout(() => {
        live.ackTimer = undefined;
        this.flushAck(live);
      }, ACK_FLUSH_MS);
    }
  }

  private flushAck(live: LiveTerminal): void {
    const bytes = live.ackPending;
    live.ackPending = 0;
    if (live.disposed || bytes <= 0) return;
    void invoke("pty_ack", { id: live.id, bytes }).catch(() => undefined);
  }

  private writeCredited(live: LiveTerminal, data: Uint8Array): void {
    if (live.disposed) return;
    live.term.write(data, () => this.queueAck(live, data.length));
  }

  private queuePending(live: LiveTerminal, data: Uint8Array, credited: boolean): void {
    live.pendingOut.push({ data, credited });
    live.pendingBytes += data.length;
    while (live.pendingBytes > PENDING_OUT_LIMIT && live.pendingOut.length > 1) {
      const dropped = live.pendingOut.shift();
      if (!dropped) break;
      live.pendingBytes -= dropped.data.length;
      if (dropped.credited) this.queueAck(live, dropped.data.length);
    }
  }

  private handleFrame(live: LiveTerminal, raw: ArrayBuffer | Uint8Array | number[]): void {
    if (live.disposed) return;
    const arr = toBytes(raw);
    if (arr.length === 0) return;
    const tag = arr[0];
    const payload = arr.subarray(1);
    if (tag === FRAME_DATA) {
      const data = payload.slice();
      if (!live.opened) this.queuePending(live, data, true);
      else this.writeCredited(live, data);
    } else if (tag === FRAME_EXIT) {
      const code = parseExitCode(payload);
      live.exited = true;
      live.exitCode = code;
      this.resolve(live);
      const noticeText =
        code == null
          ? "\r\n\x1b[90m[进程已退出]\x1b[0m\r\n"
          : code === 0
            ? "\r\n\x1b[90m[进程已退出，退出码 0]\x1b[0m\r\n"
            : `\r\n\x1b[31m[进程已退出，退出码 ${code}]\x1b[0m\r\n`;
      const notice = new TextEncoder().encode(noticeText);
      if (!live.opened) this.queuePending(live, notice, false);
      else live.term.write(notice);
      this.markExited(live.id, code);
    } else if (tag === FRAME_ERROR) {
      const msg = new TextDecoder().decode(payload);
      if (live.opened) live.term.write(`\r\n\x1b[31m[终端错误] ${msg}\x1b[0m\r\n`);
    }
  }

  private attachInput(live: LiveTerminal): void {
    const { term } = live;
    term.onData((data) => {
      if (live.disposed || live.exited) return;
      void invoke("pty_write", { id: live.id, data }).catch(() => undefined);
    });
    term.onResize(({ cols, rows }) => {
      if (live.disposed) return;
      window.clearTimeout(live.resizeTimer);
      live.resizeTimer = window.setTimeout(() => {
        if (live.disposed || live.exited) return;
        void invoke("pty_resize", { id: live.id, cols, rows }).catch(() => undefined);
      }, 60);
    });
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      const code = ev.code;
      if (ev.ctrlKey && ev.shiftKey && code === "KeyC") {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard.writeText(sel).catch(() => undefined);
        return false;
      }
      if (ev.metaKey && code === "KeyC" && term.hasSelection()) {
        const sel = term.getSelection();
        if (sel) void navigator.clipboard.writeText(sel).catch(() => undefined);
        return false;
      }
      if ((ev.ctrlKey || ev.metaKey) && code === "KeyV") {
        navigator.clipboard
          .readText()
          .then(async (text) => {
            if (!text || live.disposed || live.exited) return;
            const lines = text.split(/\r\n|\r|\n/).length;
            if (lines > 1 || text.length > 300) {
              const preview = text.length > 300 ? `${text.slice(0, 300)}…` : text;
              const ok = await getState().confirmAction({
                title: "粘贴多行内容到终端？",
                message: `剪贴板包含 ${lines} 行文本，粘贴到终端后可能立即逐行执行：\n\n${preview}`,
                confirmLabel: "粘贴",
                danger: false,
              });
              if (!ok || live.disposed || live.exited) return;
            }
            term.paste(text);
          })
          .catch(() => undefined);
        return false;
      }
      if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && code === "KeyF") {
        ev.preventDefault();
        ev.stopPropagation();
        window.dispatchEvent(new Event("balsa:terminal-find"));
        return false;
      }
      return true;
    });
  }

  async createSession(opts: {
    title?: string;
    cwd?: string;
    shell?: string | null;
    startCommand?: string;
    note?: string;
  }): Promise<string | null> {
    const s = getState();
    const root = s.projectRoot;
    if (!root) return null;
    this.seq += 1;
    const id = `term-${Date.now().toString(36)}-${this.seq}-${Math.random().toString(36).slice(2, 8)}`;
    const cwd = (opts.cwd || root).replace(/[\\/]+$/, "") || root;
    const title = opts.title || `终端 ${s.terminals.length + 1}`;
    const shellPath = opts.shell !== undefined ? opts.shell : s.selectedShell || null;

    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: false,
      fontFamily: TERMINAL_FONT,
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: SCROLLBACK_LINES,
      theme: terminalTheme(this.theme),
      convertEol: false,
      drawBoldTextInBrightColors: true,
      scrollOnUserInput: true,
      linkHandler: {
        activate(event, text) {
          if (event.button !== 0) return;
          event.preventDefault();
          openExternalUrl(text.trim());
        },
      },
    });
    attachUrlLinks(term);
    const fit = new FitAddon();
    term.loadAddon(fit);
    const search = new SearchAddon();
    term.loadAddon(search);

    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const live: LiveTerminal = {
      id,
      title,
      cwd,
      term,
      fit,
      search,
      opened: false,
      el: null,
      ready,
      resolveReady,
      readyResolved: false,
      exited: false,
      exitCode: null,
      disposed: false,
      pendingOut: [],
      pendingBytes: 0,
      ackPending: 0,
      ackTimer: undefined,
      resizeObs: null,
      resizeTimer: undefined,
      webgl: null,
    };
    this.lives.set(id, live);

    const meta: TerminalTabMeta = {
      id,
      title,
      cwd,
      shellLabel: "",
      exited: false,
      exitCode: null,
    };
    getState().patch({
      terminals: [...getState().terminals, meta],
      activeTerminalId: id,
      bottomVisible: true,
      bottomTab: "terminal",
    });
    this.attachInput(live);

    void (async () => {
      try {
        const channel = new Channel<ArrayBuffer>();
        channel.onmessage = (buf) => this.handleFrame(live, buf);
        const info = await invoke<PtyInfo>("pty_create", {
          id,
          cwd,
          cols: 100,
          rows: 28,
          shell: shellPath,
          onEvent: channel,
        });
        if (live.disposed) return;
        live.title = title;
        getState().patch({
          terminals: getState().terminals.map((t) =>
            t.id === id ? { ...t, shellLabel: info.shell_label } : t,
          ),
        });
        this.resolve(live);
        if (opts.startCommand) {
          window.setTimeout(() => {
            if (!live.disposed && !live.exited) void this.write(id, `${opts.startCommand}\r`);
          }, 80);
        }
        if (getState().activeTerminalId === id && getState().bottomVisible) {
          this.focus(id);
        }
        void root;
      } catch (e) {
        if (live.disposed) return;
        live.exited = true;
        this.resolve(live);
        live.term.write(`\r\n\x1b[31m[终端启动失败] ${String(e)}\x1b[0m\r\n`);
        this.markExited(id, null);
      }
    })();

    return id;
  }

  async createDefault(shell?: string | null): Promise<string | null> {
    return this.createSession({ shell: shell === undefined ? undefined : shell });
  }

  mount(id: string, el: HTMLElement): void {
    const live = this.lives.get(id);
    if (!live || live.disposed) return;
    if (live.el === el && live.opened) return;
    live.el = el;
    if (!live.opened) {
      live.term.open(el);
      live.opened = true;
      const pending = live.pendingOut;
      live.pendingOut = [];
      live.pendingBytes = 0;
      for (const chunk of pending) {
        if (chunk.credited) this.writeCredited(live, chunk.data);
        else live.term.write(chunk.data);
      }
    }
    live.resizeObs?.disconnect();
    live.resizeObs = new ResizeObserver(() => this.fit(id));
    live.resizeObs.observe(el);
    this.fit(id);
    if (getState().activeTerminalId === id) live.term.focus();
  }

  unmount(id: string, el: HTMLElement): void {
    const live = this.lives.get(id);
    if (!live || live.el !== el) return;
    live.resizeObs?.disconnect();
    live.resizeObs = null;
    live.el = null;
  }

  fit(id: string): void {
    const live = this.lives.get(id);
    if (!live || live.disposed || !live.el) return;
    const rect = live.el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 24) return;
    try {
      live.fit.fit();
    } catch {
      // ignore transient layout errors
    }
  }

  refitAll(): void {
    for (const id of this.lives.keys()) this.fit(id);
  }

  async write(id: string, data: string): Promise<void> {
    const live = this.lives.get(id);
    if (!live || live.disposed) return;
    await live.ready;
    if (live.disposed || live.exited) return;
    try {
      await invoke("pty_write", { id, data });
    } catch {
      // terminal may have exited between checks
    }
  }

  focus(id: string): void {
    const live = this.lives.get(id);
    if (!live || live.disposed) return;
    try {
      live.term.focus();
    } catch {
      // ignore
    }
  }

  activate(id: string): void {
    const live = this.lives.get(id);
    if (!live) return;
    getState().patch({
      activeTerminalId: id,
      bottomVisible: true,
      bottomTab: "terminal",
    });
    window.setTimeout(() => {
      this.fit(id);
      this.focus(id);
    }, 30);
  }

  rename(id: string, title: string): void {
    const trimmed = title.trim();
    if (!trimmed) return;
    const live = this.lives.get(id);
    if (live) live.title = trimmed;
    getState().patch({
      terminals: getState().terminals.map((t) => (t.id === id ? { ...t, title: trimmed } : t)),
    });
  }

  clear(id: string): void {
    const live = this.lives.get(id);
    if (!live || live.disposed) return;
    live.term.clear();
    live.term.focus();
  }

  findNext(id: string, query: string, caseSensitive: boolean): boolean {
    const live = this.lives.get(id);
    if (!live || live.disposed || !query) return false;
    return live.search.findNext(query, { caseSensitive });
  }

  findPrevious(id: string, query: string, caseSensitive: boolean): boolean {
    const live = this.lives.get(id);
    if (!live || live.disposed || !query) return false;
    return live.search.findPrevious(query, { caseSensitive });
  }

  clearSearch(id: string): void {
    const live = this.lives.get(id);
    if (!live || live.disposed) return;
    try {
      live.search.clearDecorations();
    } catch {
      // ignore
    }
  }

  disposeSession(id: string): void {
    const live = this.lives.get(id);
    this.lives.delete(id);
    if (live) {
      live.disposed = true;
      this.resolve(live);
      live.resizeObs?.disconnect();
      live.resizeObs = null;
      window.clearTimeout(live.resizeTimer);
      window.clearTimeout(live.ackTimer);
      live.ackTimer = undefined;
      live.ackPending = 0;
      live.pendingOut = [];
      live.pendingBytes = 0;
      try {
        live.webgl?.dispose();
      } catch {
        // ignore
      }
      live.webgl = null;
      try {
        live.term.dispose();
      } catch {
        // ignore
      }
    }
    void invoke("pty_kill", { id }).catch(() => undefined);
    const cur = getState();
    const idx = cur.terminals.findIndex((t) => t.id === id);
    const rest = cur.terminals.filter((t) => t.id !== id);
    let active = cur.activeTerminalId;
    if (active === id) {
      const next = rest[idx] ?? rest[idx - 1] ?? null;
      active = next ? next.id : null;
    }
    getState().patch({ terminals: rest, activeTerminalId: active });
  }

  disposeAll(): void {
    const lives = Array.from(this.lives.values());
    this.lives.clear();
    for (const live of lives) {
      live.disposed = true;
      this.resolve(live);
      live.resizeObs?.disconnect();
      live.resizeObs = null;
      window.clearTimeout(live.resizeTimer);
      window.clearTimeout(live.ackTimer);
      live.ackTimer = undefined;
      live.ackPending = 0;
      live.pendingOut = [];
      live.pendingBytes = 0;
      try {
        live.webgl?.dispose();
      } catch {
        // ignore
      }
      live.webgl = null;
      try {
        live.term.dispose();
      } catch {
        // ignore
      }
      void invoke("pty_kill", { id: live.id }).catch(() => undefined);
    }
    getState().patch({ terminals: [], activeTerminalId: null });
  }

  async toggleWebgl(id: string): Promise<boolean> {
    const live = this.lives.get(id);
    if (!live || live.disposed) return false;
    if (live.webgl) {
      try {
        live.webgl.dispose();
      } catch {
        // ignore
      }
      live.webgl = null;
      try {
        live.term.options.theme = terminalTheme(this.theme);
      } catch {
        // ignore
      }
      return false;
    }
    try {
      const mod = await import("@xterm/addon-webgl");
      if (live.disposed) return false;
      const addon = new mod.WebglAddon();
      live.term.loadAddon(addon);
      addon.onContextLoss(() => {
        try {
          addon.dispose();
        } catch {
          // ignore
        }
        live.webgl = null;
        getState().toast("WebGL 上下文丢失，已回退到 DOM 渲染", "info");
      });
      live.webgl = addon;
      return true;
    } catch (e) {
      getState().toast(`加载 WebGL 渲染器失败: ${e}`, "error");
      return false;
    }
  }

  async runScriptFromPackage(pkg: PackageInfo, scriptName: string): Promise<void> {
    const s = getState();
    const root = s.projectRoot;
    if (!root) return;
    const script = pkg.scripts.find((sc) => sc.name === scriptName);
    if (!script) return;
    const pm = s.pmOverrides[pkg.dir] || pkg.package_manager || "npm";
    const cwd = pkg.dir ? `${root.replace(/[\\/]+$/, "")}/${pkg.dir}` : root;
    const dirTag = pkg.is_root ? "" : ` · ${pkg.dir.split("/").pop()}`;
    const title = `${scriptName}${dirTag}`;
    const command = `${pm} run ${quoteArg(scriptName)}`;
    await this.runCommand(title, cwd, command);
  }

  async runCommand(title: string, cwd: string, command: string): Promise<void> {
    const normalizedCwd = cwd.replace(/[\\/]+$/, "");
    const existing = getState().terminals.find(
      (t) => t.title === title && t.cwd.replace(/[\\/]+$/, "") === normalizedCwd,
    );
    if (existing && this.lives.has(existing.id) && !existing.exited) {
      const live = this.lives.get(existing.id)!;
      this.activate(existing.id);
      await live.ready;
      if (!live.disposed && !live.exited) {
        await this.write(existing.id, "\x03");
        await new Promise((r) => window.setTimeout(r, 160));
        await this.write(existing.id, `${command}\r`);
      }
      return;
    }
    if (existing) {
      this.disposeSession(existing.id);
    }
    await this.createSession({ title, cwd: normalizedCwd, startCommand: command });
  }
}

export const terminalManager = new TerminalManager();
