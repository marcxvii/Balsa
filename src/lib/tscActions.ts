import { api } from "./api";
import { getState } from "./store";

let tscTimer: number | undefined;
let tscSeq = 0;

export function shouldRerunTscForPath(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  const base = p.split("/").pop() ?? "";
  if (/\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(base)) return true;
  if (/^(tsconfig|jsconfig).*\.json$/i.test(base)) return true;
  if (base === "package.json") return true;
  if (/^\.umirc\./i.test(base)) return true;
  if (/^(vite|umi|config)\.config\./i.test(base) && p.includes("config/")) return true;
  if (p.startsWith("src/.umi/") || p.includes("/.umi/")) return true;
  return false;
}

export async function runTscCheck(): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return;
  window.clearTimeout(tscTimer);
  tscSeq += 1;
  const seq = tscSeq;
  getState().patch({ tsChecking: true, tsError: null });
  try {
    const res = await api.tscCheck(root);
    if (seq !== tscSeq || getState().projectRoot !== root) return;
    if (res.status === "cancelled") {
      getState().patch({ tsChecking: false });
      return;
    }
    getState().patch({ tsResult: res, tsChecking: false, tsError: null });
  } catch (e) {
    if (seq !== tscSeq || getState().projectRoot !== root) return;
    getState().patch({ tsChecking: false, tsError: String(e) });
    getState().toast(`TS 检查失败: ${e}`, "error");
  }
}

export function scheduleTscCheck(delay = 2500): void {
  window.clearTimeout(tscTimer);
  tscTimer = window.setTimeout(() => {
    void runTscCheck();
  }, delay);
}

export function cancelTsc(): void {
  window.clearTimeout(tscTimer);
  tscSeq += 1;
  void api.tscCancel().catch(() => undefined);
  getState().patch({ tsChecking: false });
}
