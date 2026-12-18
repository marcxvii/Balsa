import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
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
  Compartment,
  EditorState,
  RangeSetBuilder,
  type Extension,
} from "@codemirror/state";
import {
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
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import type { Diagnostic, DiffResult, PackageScript } from "../types";

export const readOnlyCompartment = new Compartment();
export const scriptGutterCompartment = new Compartment();

export function readOnlyExtension(editable: boolean): Extension {
  return [EditorState.readOnly.of(!editable), EditorView.editable.of(editable)];
}

const highlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword, tags.modifier, tags.definitionKeyword], color: "var(--syn-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.escape], color: "var(--syn-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--syn-number)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "var(--syn-comment)", fontStyle: "italic" },
  { tag: [tags.variableName, tags.self], color: "var(--syn-variable)" },
  { tag: [tags.definition(tags.variableName), tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--syn-function)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--syn-property)" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--syn-type)" },
  { tag: [tags.tagName, tags.angleBracket], color: "var(--syn-tag)" },
  { tag: [tags.attributeValue], color: "var(--syn-string)" },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: "var(--syn-punct)" },
  { tag: [tags.meta, tags.processingInstruction], color: "var(--syn-meta)" },
  { tag: tags.heading, color: "var(--syn-keyword)", fontWeight: "600" },
  { tag: [tags.link, tags.url], color: "var(--syn-function)", textDecoration: "underline" },
  { tag: tags.invalid, color: "var(--danger)" },
]);

const baseEditorTheme = EditorView.theme({
  "&": {
    backgroundColor: "var(--bg-editor)",
    color: "var(--text-primary)",
    height: "100%",
    fontSize: "13px",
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
    boxShadow: "0 10px 30px rgba(0, 0, 0, 0.35)",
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
});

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
  onDocChange?: (doc: string) => void;
  onUpdate?: (state: EditorState) => void;
  onCursor?: (line: number, column: number) => void;
}

export function createFileState(opts: {
  doc: string;
  path: string;
  editMode: boolean;
  callbacks: EditorCallbacks;
}): EditorState {
  return EditorState.create({
    doc: opts.doc,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      dropCursor(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      indentUnit.of("  "),
      syntaxHighlighting(highlightStyle),
      baseEditorTheme,
      lintGutter(),
      readOnlyCompartment.of(readOnlyExtension(opts.editMode)),
      scriptGutterCompartment.of([]),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
      languageForPath(opts.path),
      jsxAutoClose(opts.path),
      EditorView.updateListener.of((update) => {
        opts.callbacks.onUpdate?.(update.state);
        if (update.docChanged) opts.callbacks.onDocChange?.(update.state.doc.toString());
        if (update.selectionSet || update.docChanged) {
          const head = update.state.selection.main.head;
          const line = update.state.doc.lineAt(head);
          opts.callbacks.onCursor?.(line.number, head - line.from + 1);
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
  return {
    mode,
    chunkCount: () => merge.chunks.length,
    gotoChunk(index: number) {
      const cs = merge.chunks;
      if (cs.length === 0) return;
      const c = cs[((index % cs.length) + cs.length) % cs.length];
      const pos = Math.min(c.fromB, merge.b.state.doc.length);
      merge.b.dispatch({
        selection: { anchor: pos },
        effects: EditorView.scrollIntoView(pos, { y: "center" }),
      });
    },
    destroy: () => merge.destroy(),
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

// ---------- Per-tab EditorState cache ----------

interface CacheEntry {
  state: EditorState;
  rev: number;
}

const editorCache = new Map<string, CacheEntry>();

export function getCachedEditorState(tabId: string, rev: number): EditorState | null {
  const entry = editorCache.get(tabId);
  if (entry && entry.rev === rev) return entry.state;
  return null;
}

export function setCachedEditorState(tabId: string, state: EditorState, rev: number): void {
  editorCache.set(tabId, { state, rev });
}

export function dropEditorCache(tabId: string): void {
  editorCache.delete(tabId);
}

export function clearEditorCache(): void {
  editorCache.clear();
}
