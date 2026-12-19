import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import {
  defaultKeymap,
  copyLineDown,
  deleteLine,
  history,
  historyKeymap,
  indentWithTab,
  moveLineDown,
  moveLineUp,
  redo,
  toggleBlockComment,
  toggleComment,
} from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { less } from "@codemirror/lang-less";
import { markdown } from "@codemirror/lang-markdown";
import { sass } from "@codemirror/lang-sass";
import { vue } from "@codemirror/lang-vue";
import { yaml } from "@codemirror/lang-yaml";
import {
  bracketMatching,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { lintGutter, setDiagnostics, type Diagnostic as CmLintDiagnostic } from "@codemirror/lint";
import { getChunks, MergeView, unifiedMergeView, type Chunk } from "@codemirror/merge";
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  highlightSelectionMatches,
  openSearchPanel,
  search,
  selectNextOccurrence,
  selectSelectionMatches,
} from "@codemirror/search";
import {
  Compartment,
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from "@codemirror/state";
import {
  crosshairCursor,
  Decoration,
  drawSelection,
  dropCursor,
  EditorView,
  GutterMarker,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type Command,
  type DecorationSet,
  type KeyBinding,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Diagnostic, DiffResult, PackageScript } from "../types";
import { EditorLru } from "./editorLru";

export const readOnlyCompartment = new Compartment();
export const scriptGutterCompartment = new Compartment();
export const wrapCompartment = new Compartment();

export function wrapExtension(enabled: boolean): Extension {
  return enabled ? EditorView.lineWrapping : [];
}

function gcd(a: number, b: number): number {
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

export interface IndentInfo {
  unit: string;
  label: string;
}

export function detectIndentation(doc: string): IndentInfo {
  let tabLines = 0;
  let spaceLines = 0;
  let spaceGcd = 0;
  let start = 0;
  const maxLines = 4000;
  for (let lineNo = 0; lineNo < maxLines && start <= doc.length; lineNo++) {
    let end = doc.indexOf("\n", start);
    if (end === -1) end = doc.length;
    let i = start;
    while (i < end && (doc.charCodeAt(i) === 32 || doc.charCodeAt(i) === 9)) i++;
    if (i > start && i < end) {
      if (doc.charCodeAt(start) === 9) tabLines++;
      else {
        spaceLines++;
        spaceGcd = gcd(spaceGcd, i - start);
      }
    }
    if (start === doc.length) break;
    start = end + 1;
  }
  if (tabLines > spaceLines) return { unit: "\t", label: "Tab" };
  const size = spaceGcd >= 2 && spaceGcd <= 8 ? spaceGcd : 2;
  return { unit: " ".repeat(size), label: `空格: ${size}` };
}

const flashLineEffect = StateEffect.define<number | null>();

const flashLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (!e.is(flashLineEffect)) continue;
      if (e.value == null) return Decoration.none;
      const doc = tr.state.doc;
      const line = doc.line(Math.min(doc.lines, Math.max(1, e.value)));
      return Decoration.set([Decoration.line({ class: "cm-flash-line" }).range(line.from)]);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const flashTimers = new WeakMap<EditorView, number>();

export function flashLines(view: EditorView, lineNo: number, durationMs = 1300): void {
  const prev = flashTimers.get(view);
  if (prev != null) window.clearTimeout(prev);
  view.dispatch({ effects: flashLineEffect.of(lineNo) });
  const timer = window.setTimeout(() => {
    flashTimers.delete(view);
    try {
      view.dispatch({ effects: flashLineEffect.of(null) });
    } catch {
      // view was destroyed
    }
  }, durationMs);
  flashTimers.set(view, timer);
}

export function readOnlyExtension(editable: boolean): Extension {
  return [EditorState.readOnly.of(!editable), EditorView.editable.of(editable)];
}

const highlightStyle = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
      tags.modifier,
      tags.self,
    ],
    color: "var(--syn-keyword)",
  },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.escape, tags.attributeValue], color: "var(--syn-string)" },
  { tag: [tags.number, tags.unit], color: "var(--syn-number)" },
  { tag: [tags.bool, tags.null, tags.atom, tags.color], color: "var(--syn-constant)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [tags.variableName, tags.definition(tags.variableName), tags.labelName, tags.content], color: "var(--syn-variable)" },
  {
    tag: tags.function(tags.definition(tags.variableName)),
    color: "var(--syn-function)",
    fontWeight: "600",
  },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--syn-function)" },
  {
    tag: [tags.propertyName, tags.definition(tags.propertyName), tags.special(tags.propertyName), tags.attributeName],
    color: "var(--syn-property)",
  },
  {
    tag: [tags.typeName, tags.definition(tags.typeName), tags.className, tags.definition(tags.className), tags.namespace],
    color: "var(--syn-type)",
    fontWeight: "600",
  },
  { tag: [tags.tagName, tags.standard(tags.tagName), tags.angleBracket], color: "var(--syn-tag)" },
  {
    tag: [
      tags.operator,
      tags.arithmeticOperator,
      tags.logicOperator,
      tags.bitwiseOperator,
      tags.compareOperator,
      tags.definitionOperator,
      tags.updateOperator,
    ],
    color: "var(--syn-operator)",
  },
  {
    tag: [tags.punctuation, tags.separator, tags.bracket, tags.paren, tags.brace, tags.squareBracket, tags.derefOperator],
    color: "var(--syn-punct)",
  },
  { tag: [tags.meta, tags.processingInstruction, tags.documentMeta], color: "var(--syn-meta)" },
  { tag: tags.character, color: "var(--syn-number)" },
  { tag: tags.heading, color: "var(--syn-keyword)", fontWeight: "600" },
  { tag: [tags.link, tags.url], color: "var(--syn-function)", textDecoration: "underline" },
  { tag: tags.invalid, color: "var(--danger)" },
]);

const baseEditorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--bg-editor)",
    color: "var(--text-primary)",
    height: "100%",
    fontSize: "var(--editor-font-size, 13px)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    lineHeight: "1.62",
    overflow: "auto",
  },
  ".cm-content": { caretColor: "var(--accent)", padding: "10px 0" },
  ".cm-line": { padding: "0 16px 0 8px" },
  ".cm-gutters": {
    backgroundColor: "var(--bg-editor)",
    color: "var(--text-muted)",
    border: "none",
    borderRight: "1px solid var(--border-color)",
  },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 14px", minWidth: "46px" },
  ".cm-activeLine": { backgroundColor: "var(--bg-line-highlight)" },
  ".cm-flash-line": { backgroundColor: "var(--flash-line-bg) !important" },
  ".cm-activeLineGutter": { backgroundColor: "var(--bg-line-highlight)", color: "var(--text-secondary)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--selection-bg)",
  },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)", borderLeftWidth: "2px" },
  ".cm-matchingBracket": {
    backgroundColor: "var(--bg-active)",
    outline: "1px solid var(--border-color)",
  },
  ".cm-tooltip": {
    backgroundColor: "var(--bg-elev)",
    color: "var(--text-primary)",
    border: "1px solid var(--border-color)",
    borderRadius: "8px",
    boxShadow: "var(--shadow)",
    overflow: "hidden",
  },
  ".cm-tooltip-lint": { padding: "6px 10px", maxWidth: "620px" },
  ".cm-diagnostic": { padding: "5px 0", fontFamily: "var(--font-mono)", fontSize: "12px", lineHeight: "1.5" },
  ".cm-diagnostic-error": { borderLeft: "3px solid var(--danger)", paddingLeft: "8px" },
  ".cm-diagnostic-warning": { borderLeft: "3px solid var(--warn)", paddingLeft: "8px" },
  ".cm-diagnostic-info, .cm-diagnostic-hint": { borderLeft: "3px solid var(--info)", paddingLeft: "8px" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--danger)", textUnderlineOffset: "3px" },
  ".cm-lintRange-warning": { backgroundImage: "none", textDecoration: "underline wavy var(--warn)", textUnderlineOffset: "3px" },
  ".cm-lintRange-info": { backgroundImage: "none", textDecoration: "underline wavy var(--info)", textUnderlineOffset: "3px" },
  ".cm-lint-marker": { width: "12px", height: "12px" },
  ".cm-gutter-lint": { width: "16px" },
  ".cm-gutter-lint .cm-gutterElement": { padding: "0 2px" },
  ".cm-script-gutter": { width: "26px" },
  ".cm-script-gutter .cm-gutterElement": { padding: "0 0 0 6px", display: "flex", alignItems: "center" },
  ".cm-script-run": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "18px",
    height: "18px",
    borderRadius: "5px",
    color: "var(--ok)",
    cursor: "pointer",
    background: "transparent",
  },
  ".cm-script-run:hover": { background: "var(--ok-bg)", color: "var(--ok)" },
  ".cm-changedLine": { backgroundColor: "var(--diff-add-bg) !important" },
  ".cm-deletedChunk": { backgroundColor: "var(--diff-del-bg) !important" },
  ".cm-changedLineGutter": { backgroundColor: "var(--diff-add-bg) !important", color: "var(--ok)" },
  ".cm-changedText": { background: "var(--diff-add-strong) !important" },
  "del .cm-changedText": { background: "var(--diff-del-strong) !important" },
  ".cm-mergeView": { height: "100%" },
  ".cm-mergeViewEditors": { height: "100%" },
  ".cm-merge-revert": { display: "none" },
  ".cm-panels.cm-panels-top": { borderBottom: "none" },
  ".cm-search": {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "4px 6px",
    padding: "6px 10px",
    fontFamily: "var(--font-ui)",
    fontSize: "12px",
    background: "var(--bg-panel)",
    borderBottom: "1px solid var(--border-color)",
  },
  ".cm-search br": { display: "none" },
  ".cm-search .cm-textfield": {
    height: "24px",
    padding: "0 8px",
    borderRadius: "6px",
    border: "1px solid var(--border-color)",
    background: "var(--bg-input)",
    color: "var(--text-primary)",
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    outline: "none",
  },
  ".cm-search .cm-textfield:focus": { borderColor: "var(--accent)" },
  ".cm-search .cm-button": {
    height: "24px",
    padding: "0 8px",
    borderRadius: "6px",
    border: "1px solid var(--border-color)",
    background: "var(--bg-elev)",
    backgroundImage: "none",
    color: "var(--text-primary)",
    fontSize: "11.5px",
  },
  ".cm-search .cm-button:hover": { background: "var(--bg-hover)", borderColor: "var(--border-strong)" },
  ".cm-search label": {
    display: "inline-flex",
    alignItems: "center",
    gap: "3px",
    color: "var(--text-secondary)",
    fontSize: "11.5px",
    whiteSpace: "nowrap",
  },
  ".cm-search input[type=checkbox]": { margin: "0", accentColor: "var(--accent)" },
  ".cm-search button[name=close]": {
    marginLeft: "auto",
    width: "24px",
    height: "24px",
    borderRadius: "6px",
    border: "none",
    background: "transparent",
    color: "var(--text-secondary)",
    fontSize: "15px",
    lineHeight: "1",
  },
  ".cm-search button[name=close]:hover": { background: "var(--bg-hover)", color: "var(--text-primary)" },
  ".cm-searchMatch": { backgroundColor: "var(--accent-bg)", outline: "1px solid var(--accent)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--selection-bg)" },
  ".cm-selectionMatch": { backgroundColor: "var(--accent-bg)" },
});

const zhPhrases: Record<string, string> = {
  Find: "查找",
  Replace: "替换",
  next: "下一个",
  previous: "上一个",
  all: "全选",
  "match case": "区分大小写",
  regexp: "正则",
  "by word": "全词匹配",
  replace: "替换",
  "replace all": "全部替换",
  close: "关闭",
  "current match": "当前匹配",
  "on line": "位于行",
  "replaced match on line $": "已替换第 $ 行的匹配项",
  "replaced $ matches": "已替换 $ 处匹配项",
};

const editableOnly =
  (cmd: Command): Command =>
  (view) =>
    !view.state.readOnly && cmd(view);

// Mod-g is reserved for the editor's go-to-line dialog, so searchKeymap is inlined without its Mod-g binding.
// Editing bindings follow WebStorm conventions (Ctrl+D duplicate line, Ctrl+Y delete line, Ctrl+/ comment).
const fileSearchKeymap: readonly KeyBinding[] = [
  { key: "Mod-f", run: openSearchPanel, scope: "editor search-panel" },
  { key: "F3", run: findNext, shift: findPrevious, scope: "editor search-panel", preventDefault: true },
  { key: "Escape", run: closeSearchPanel, scope: "editor search-panel" },
  { key: "Mod-Shift-l", run: selectSelectionMatches },
  { key: "Mod-d", run: editableOnly(copyLineDown), preventDefault: true },
  { key: "Alt-j", run: selectNextOccurrence, preventDefault: true },
  { key: "Mod-y", run: editableOnly(deleteLine), preventDefault: true },
  { key: "Mod-/", run: editableOnly(toggleComment), preventDefault: true },
  { key: "Mod-Shift-/", run: editableOnly(toggleBlockComment), preventDefault: true },
  { key: "Alt-Shift-ArrowUp", run: editableOnly(moveLineUp), preventDefault: true },
  { key: "Alt-Shift-ArrowDown", run: editableOnly(moveLineDown), preventDefault: true },
];

const LARGE_FILE_LIMIT = 2 * 1024 * 1024;

export function languageForPath(path: string): Extension {
  const lower = path.toLowerCase();
  const base = lower.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot + 1) : "";
  switch (ext) {
    case "ts":
    case "mts":
    case "cts":
      return javascript({ jsx: false, typescript: true });
    case "tsx":
      return javascript({ jsx: true, typescript: true });
    case "js":
    case "mjs":
    case "cjs":
      return javascript({ jsx: true, typescript: false });
    case "jsx":
      return javascript({ jsx: true, typescript: false });
    case "html":
    case "htm":
    case "svg":
    case "xml":
      return html();
    case "vue":
      return vue();
    case "css":
      return css();
    case "scss":
      return sass();
    case "sass":
      return sass({ indented: true });
    case "less":
      return less();
    case "json":
      return json();
    case "md":
    case "mdx":
    case "markdown":
      return markdown();
    case "yaml":
    case "yml":
      return yaml();
    default:
      return [];
  }
}

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);

function jsxAutoClose(path: string): Extension {
  const lower = path.toLowerCase();
  if (!/\.(tsx|jsx)$/.test(lower)) return [];
  return EditorView.inputHandler.of((view, from, to, text) => {
    if (text !== ">" || from !== to || view.state.readOnly) return false;
    const line = view.state.doc.lineAt(from);
    const before = line.text.slice(0, from - line.from);
    const after = view.state.doc.sliceString(to, Math.min(view.state.doc.length, to + 2));
    if (after.startsWith("<")) return false;
    const m = before.match(/(?:^|[\s({[,=:;?!&|>])<([A-Za-z][\w.:-]*)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?$/);
    if (!m) return false;
    const tag = m[1];
    if (VOID_TAGS.has(tag.toLowerCase())) return false;
    if (/\/\s*$/.test(before)) return false;
    const insert = `></${tag}>`;
    view.dispatch({
      changes: { from: to, insert },
      selection: { anchor: to + 1 },
      userEvent: "input.type",
    });
    return true;
  });
}

export interface EditorCallbacks {
  onDocChange?: () => void;
  onUpdate?: (state: EditorState) => void;
  onCursor?: (line: number, column: number) => void;
}

// Cached EditorStates keep their updateListener extension across tab switches, so the
// listener must resolve callbacks from the live mount instead of a stale closure.
const tabCallbacks = new Map<string, EditorCallbacks>();

export function registerTabCallbacks(tabId: string, callbacks: EditorCallbacks): () => void {
  tabCallbacks.set(tabId, callbacks);
  return () => {
    if (tabCallbacks.get(tabId) === callbacks) tabCallbacks.delete(tabId);
  };
}

export function createFileState(opts: {
  tabId: string;
  doc: string;
  path: string;
  editMode: boolean;
  wordWrap: boolean;
  callbacks: EditorCallbacks;
}): EditorState {
  const large = opts.doc.length > LARGE_FILE_LIMIT;
  const indent = detectIndentation(opts.doc);
  return EditorState.create({
    doc: opts.doc,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history({ minDepth: 200 }),
      drawSelection(),
      dropCursor(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      indentUnit.of(indent.unit),
      wrapCompartment.of(wrapExtension(opts.wordWrap)),
      syntaxHighlighting(highlightStyle),
      baseEditorTheme,
      flashLineField,
      lintGutter(),
      search({ top: true }),
      EditorState.phrases.of(zhPhrases),
      readOnlyCompartment.of(readOnlyExtension(opts.editMode)),
      scriptGutterCompartment.of([]),
      keymap.of([
        ...closeBracketsKeymap,
        ...fileSearchKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        { key: "Mod-Shift-z", run: editableOnly(redo), preventDefault: true },
        { key: "Ctrl-y", run: editableOnly(redo), preventDefault: true },
        indentWithTab,
      ]),
      large ? [] : languageForPath(opts.path),
      large ? [] : jsxAutoClose(opts.path),
      EditorView.updateListener.of((update) => {
        const cb = tabCallbacks.get(opts.tabId) ?? opts.callbacks;
        cb.onUpdate?.(update.state);
        if (update.docChanged) cb.onDocChange?.();
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          cb.onCursor?.(line.number, head - line.from + 1);
        }
      }),
    ],
  });
}

export function diffEditorExtensions(path: string): Extension[] {
  return [
    lineNumbers(),
    highlightSpecialChars(),
    drawSelection(),
    indentUnit.of("  "),
    syntaxHighlighting(highlightStyle),
    baseEditorTheme,
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    languageForPath(path),
  ];
}

export function createMergeView(parent: HTMLElement, diff: DiffResult): MergeView {
  // Use a language based on the modified path; for deleted files the extension still helps.
  const exts = () => diffEditorExtensions(diff.path);
  return new MergeView({
    a: { doc: diff.original, extensions: exts() },
    b: { doc: diff.modified, extensions: exts() },
    parent,
    highlightChanges: true,
    gutter: true,
  });
}

export type DiffViewMode = "split" | "unified";

export interface DiffViewController {
  mode: DiffViewMode;
  chunkCount(): number;
  gotoChunk(index: number): void;
  destroy(): void;
}

export function createUnifiedDiffView(parent: HTMLElement, diff: DiffResult): EditorView {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: diff.modified,
      extensions: [
        ...diffEditorExtensions(diff.path),
        unifiedMergeView({
          original: diff.original,
          highlightChanges: true,
          gutter: true,
          mergeControls: false,
          syntaxHighlightDeletions: false,
        }),
      ],
    }),
  });
}

export function createDiffController(
  parent: HTMLElement,
  diff: DiffResult,
  mode: DiffViewMode,
): DiffViewController {
  if (mode === "unified") {
    const view = createUnifiedDiffView(parent, diff);
    const chunks = (): readonly Chunk[] => getChunks(view.state)?.chunks ?? [];
    return {
      mode,
      chunkCount: () => chunks().length,
      gotoChunk(index: number) {
        const cs = chunks();
        if (cs.length === 0) return;
        const c = cs[((index % cs.length) + cs.length) % cs.length];
        const pos = Math.min(c.fromB, view.state.doc.length);
        view.dispatch({
          selection: { anchor: pos },
          effects: EditorView.scrollIntoView(pos, { y: "center" }),
        });
      },
      destroy: () => view.destroy(),
    };
  }
  const merge = createMergeView(parent, diff);
  const scrollerA = merge.a.scrollDOM;
  const scrollerB = merge.b.scrollDOM;
  const onScrollA = () => {
    if (scrollerB.scrollLeft !== scrollerA.scrollLeft) scrollerB.scrollLeft = scrollerA.scrollLeft;
  };
  const onScrollB = () => {
    if (scrollerA.scrollLeft !== scrollerB.scrollLeft) scrollerA.scrollLeft = scrollerB.scrollLeft;
  };
  scrollerA.addEventListener("scroll", onScrollA);
  scrollerB.addEventListener("scroll", onScrollB);
  return {
    mode,
    chunkCount: () => merge.chunks.length,
    gotoChunk(index: number) {
      const cs = merge.chunks;
      if (cs.length === 0) return;
      const c = cs[((index % cs.length) + cs.length) % cs.length];
      const pos = Math.min(c.fromB, merge.b.state.doc.length);
      merge.b.dispatch({ selection: { anchor: pos } });
      const coords = merge.b.coordsAtPos(pos);
      if (!coords) return;
      const rect = merge.dom.getBoundingClientRect();
      merge.dom.scrollTop += coords.top - (rect.top + rect.height / 2);
    },
    destroy: () => {
      scrollerA.removeEventListener("scroll", onScrollA);
      scrollerB.removeEventListener("scroll", onScrollB);
      merge.destroy();
    },
  };
}

export function toCmDiagnostics(state: EditorState, diags: Diagnostic[]): CmLintDiagnostic[] {
  const out: CmLintDiagnostic[] = [];
  const doc = state.doc;
  for (const d of diags) {
    if (d.line < 1 || d.line > doc.lines) continue;
    const line = doc.line(d.line);
    const col = Math.max(0, Math.min((d.column || 1) - 1, line.length));
    const from = line.from + col;
    const to = Math.min(line.to, from + 1);
    out.push({
      from,
      to: to > from ? to : from,
      severity: d.severity === "warning" ? "warning" : "error",
      message: `[${d.code}] ${d.message}`,
      source: "tsc",
    });
  }
  return out;
}

export function diagnosticsTransaction(state: EditorState, diags: Diagnostic[]) {
  return setDiagnostics(state, toCmDiagnostics(state, diags));
}

class ScriptRunMarker extends GutterMarker {
  constructor(
    readonly scriptName: string,
    readonly command: string,
    readonly line: number,
  ) {
    super();
  }
  eq(other: GutterMarker): boolean {
    return (
      other instanceof ScriptRunMarker &&
      other.scriptName === this.scriptName &&
      other.command === this.command &&
      other.line === this.line
    );
  }
  toDOM(): Node {
    const span = document.createElement("span");
    span.className = "cm-script-run";
    span.title = `运行 ${this.scriptName}：${this.command}`;
    span.setAttribute("role", "button");
    span.setAttribute("aria-label", `运行脚本 ${this.scriptName}`);
    span.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5-13-7.5z"/></svg>';
    return span;
  }
}

export function buildScriptGutter(
  scripts: PackageScript[],
  onRun: (name: string) => void,
): Extension {
  const byLine = new Map<number, PackageScript>();
  for (const s of scripts) {
    if (s.line > 0 && !byLine.has(s.line)) byLine.set(s.line, s);
  }
  const ordered = Array.from(byLine.values()).sort((a, b) => a.line - b.line);
  return gutter({
    class: "cm-script-gutter",
    markers: (view) => {
      const builder = new RangeSetBuilder<GutterMarker>();
      const doc = view.state.doc;
      for (const s of ordered) {
        if (s.line >= 1 && s.line <= doc.lines) {
          const from = doc.line(s.line).from;
          builder.add(from, from, new ScriptRunMarker(s.name, s.command, s.line));
        }
      }
      return builder.finish();
    },
    domEventHandlers: {
      click(view, line, event) {
        const target = event.target as HTMLElement | null;
        if (target && target.closest(".cm-script-run")) {
          const num = view.state.doc.lineAt(line.from).number;
          const script = byLine.get(num);
          if (script) {
            event.preventDefault();
            onRun(script.name);
            return true;
          }
        }
        return false;
      },
    },
  });
}

// ---------- Per-tab EditorState cache (LRU, dirty tabs are never evicted) ----------

const EDITOR_CACHE_LIMIT = 16;

const editorCache = new EditorLru<EditorState>(EDITOR_CACHE_LIMIT);

export function getCachedEditorState(tabId: string, rev: number): EditorState | null {
  return editorCache.get(tabId, rev);
}

export function setCachedEditorState(tabId: string, state: EditorState, rev: number): void {
  editorCache.set(tabId, state, rev);
}

export function markEditorTabDirty(tabId: string, dirty: boolean): void {
  editorCache.setDirty(tabId, dirty);
}

export function setActiveEditorTab(tabId: string | null): void {
  editorCache.setActive(tabId);
}

export function dropEditorCache(tabId: string): void {
  editorCache.drop(tabId);
  scrollPositions.delete(tabId);
  tabCallbacks.delete(tabId);
  tabReaders.delete(tabId);
}

export function clearEditorCache(): void {
  editorCache.clear();
  scrollPositions.clear();
  tabCallbacks.clear();
  tabReaders.clear();
}

const scrollPositions = new Map<string, { top: number; left: number }>();

export function saveTabScroll(tabId: string, top: number, left: number): void {
  scrollPositions.set(tabId, { top, left });
}

export function getTabScroll(tabId: string): { top: number; left: number } | null {
  return scrollPositions.get(tabId) ?? null;
}

const tabReaders = new Map<string, () => string>();

export function registerTabFlush(tabId: string, read: () => string): () => void {
  tabReaders.set(tabId, read);
  return () => {
    if (tabReaders.get(tabId) === read) tabReaders.delete(tabId);
  };
}

export function flushTab(tabId: string): string | null {
  const read = tabReaders.get(tabId);
  if (read) return read();
  const state = editorCache.read(tabId);
  return state ? state.doc.toString() : null;
}
