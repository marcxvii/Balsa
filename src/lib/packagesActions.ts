import { api } from "./api";
import { getState } from "./store";

let pkgReqSeq = 0;

export async function refreshPackages(): Promise<void> {
  const root = getState().projectRoot;
  if (!root) return;
  const seq = ++pkgReqSeq;
  getState().patch({ packagesLoading: true });
  try {
    const packages = await api.scanPackages(root);
    if (seq !== pkgReqSeq || getState().projectRoot !== root) return;
    getState().patch({ packages, packagesLoading: false });
  } catch (e) {
    if (seq !== pkgReqSeq || getState().projectRoot !== root) return;
    getState().patch({ packagesLoading: false });
    getState().toast(`扫描 package.json 失败: ${e}`, "error");
  }
}

export function invalidatePackageRequests(): void {
  pkgReqSeq += 1;
}
