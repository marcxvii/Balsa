import { useMemo } from "react";
import { ArrowUpDown, CornerDownRight, Loader2, Play, RefreshCw } from "lucide-react";
import { openFile } from "../lib/fileActions";
import { refreshPackages } from "../lib/packagesActions";
import { useApp } from "../lib/store";
import { terminalManager } from "../lib/terminals";
import type { PackageInfo, PackageScript } from "../types";

const PMS = ["npm", "pnpm", "yarn", "bun"];

function packageJsonPath(pkg: PackageInfo): string {
  return pkg.dir ? `${pkg.dir}/package.json` : "package.json";
}

function PackageSection({ pkg, scripts }: { pkg: PackageInfo; scripts: PackageScript[] }) {
  const override = useApp((s) => s.pmOverrides[pkg.dir] ?? "");
  const setPmOverride = useApp((s) => s.setPmOverride);
  const effective = override || pkg.package_manager || "npm";
  const pkgJson = packageJsonPath(pkg);

  return (
    <div className="border-b border-border">
      <div className="px-2.5 pb-1.5 pt-2.5">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[12.5px] font-semibold text-primary" title={pkg.dir || "."}>
            {pkg.name || "(未命名 package)"}
          </span>
          {pkg.version && <span className="shrink-0 text-[10.5px] text-muted">v{pkg.version}</span>}
          <span
            className="badge badge-muted ml-auto h-[16px] shrink-0 px-1.5 font-mono text-[10px]"
            title={pkg.dir || "."}
          >
            {pkg.rel_dir || "."}
          </span>
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          <span className="shrink-0 text-[11px] text-muted">包管理器</span>
          <select
            className="field h-6 w-[104px] shrink-0 px-1.5 text-[11.5px]"
            value={override}
            onChange={(e) => setPmOverride(pkg.dir, e.target.value || null)}
            title={
              override
                ? "已手动指定包管理器（覆盖自动检测结果）"
                : `自动检测：${pkg.package_manager}${pkg.pm_source ? `（${pkg.pm_source}）` : ""}`
            }
          >
            <option value="">自动 ({pkg.package_manager || "npm"})</option>
            {PMS.map((pm) => (
              <option key={pm} value={pm}>
                {pm}
              </option>
            ))}
          </select>
          <span className="min-w-0 truncate text-[10.5px] text-muted" title={override ? "已手动覆盖" : pkg.pm_source}>
            {override ? "手动覆盖" : pkg.pm_source || "自动检测"}
          </span>
        </div>
      </div>
      <div className="pb-1.5">
        {scripts.length === 0 ? (
          <div className="px-2.5 pb-2 text-[11.5px] text-muted">没有匹配的 scripts</div>
        ) : (
          scripts.map((s) => (
            <div key={s.name} className="group flex items-center gap-1 pl-2 pr-1.5 py-[3px] hover:bg-hover">
              <button
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-ok hover:bg-ok-bg"
                onClick={() => void terminalManager.runScriptFromPackage(pkg, s.name)}
                title={`运行 ${effective} run ${s.name}`}
              >
                <Play size={12} fill="currentColor" />
              </button>
              <button
                className="min-w-0 flex-1 text-left"
                onClick={() => void terminalManager.runScriptFromPackage(pkg, s.name)}
                title={`运行 ${effective} run ${s.name}\n${s.command}`}
              >
                <div className="truncate font-mono text-[12px] text-primary">{s.name}</div>
                <div className="truncate font-mono text-[10.5px] text-muted">{s.command}</div>
              </button>
              <button
                className="icon-btn h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100"
                title={`在 package.json 第 ${s.line} 行跳转`}
                onClick={() => void openFile(pkgJson, { line: s.line, column: 1 })}
              >
                <CornerDownRight size={12} />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function ScriptsPanel() {
  const packages = useApp((s) => s.packages);
  const loading = useApp((s) => s.packagesLoading);
  const filter = useApp((s) => s.scriptsFilter);
  const sort = useApp((s) => s.scriptsSort);
  const patch = useApp((s) => s.patch);
  const setSort = useApp((s) => s.setScriptsSort);

  const needle = filter.trim().toLowerCase();
  const visible = useMemo(() => {
    return packages
      .map((pkg) => {
        let scripts = pkg.scripts.filter(
          (s) => !needle || s.name.toLowerCase().includes(needle) || s.command.toLowerCase().includes(needle),
        );
        if (sort === "alphabetical") scripts = [...scripts].sort((a, b) => a.name.localeCompare(b.name));
        return { pkg, scripts };
      })
      .filter((item) => !needle || item.scripts.length > 0);
  }, [packages, needle, sort]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-border p-2.5">
        <input
          className="field"
          placeholder="过滤脚本名称或命令…"
          value={filter}
          onChange={(e) => patch({ scriptsFilter: e.target.value })}
          spellCheck={false}
        />
        <div className="flex items-center gap-1">
          <button
            className="btn btn-xs"
            onClick={() => setSort(sort === "definition" ? "alphabetical" : "definition")}
            title="切换脚本排序方式"
          >
            <ArrowUpDown size={11} />
            {sort === "definition" ? "按定义顺序" : "按字母顺序"}
          </button>
          <button
            className="btn btn-xs ml-auto"
            onClick={() => void refreshPackages()}
            disabled={loading}
            title="重新扫描所有 package.json"
          >
            {loading ? <Loader2 size={11} className="spin" /> : <RefreshCw size={11} />}
            刷新
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto select-none">
        {loading && packages.length === 0 ? (
          <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-muted">
            <Loader2 size={13} className="spin" />
            正在扫描 package.json…
          </div>
        ) : packages.length === 0 ? (
          <div className="px-3 py-4 text-[12px] leading-relaxed text-muted">
            当前项目中没有发现 package.json。创建或补充 package.json 后会自动刷新。
          </div>
        ) : visible.length === 0 ? (
          <div className="px-3 py-4 text-[12px] text-muted">没有匹配 「{filter.trim()}」 的脚本</div>
        ) : (
          visible.map(({ pkg, scripts }) => <PackageSection key={pkg.dir || "."} pkg={pkg} scripts={scripts} />)
        )}
      </div>
    </div>
  );
}
