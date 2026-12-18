import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  FolderCog,
  FolderOpen,
  FolderTree,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_TEMPLATES,
  PathMode,
  type PathPlan,
} from '../../core/pathBuilder';

export type DirectoryPermissionState = 'none' | 'prompt' | 'granted' | 'unsupported';

interface DirectorySidebarProps {
  storageMode: 'directory' | 'zip';
  onStorageModeChange: (mode: 'directory' | 'zip') => void;
  dirName: string | null;
  dirPermission: DirectoryPermissionState;
  onPickDirectory: () => void;
  onResumePermission: () => void;
  pathMode: PathMode;
  customTemplate: string;
  templateError: string | null;
  onPathModeChange: (mode: PathMode) => void;
  onCustomTemplateChange: (tpl: string) => void;
  concurrency: number;
  onConcurrencyChange: (n: number) => void;
  previewPlan: PathPlan | null;
  isBusy: boolean;
  canReorganize: boolean;
  onReorganize: () => void;
  onCleanupDuplicates: () => void;
  maintenanceNote: string | null;
}

const TEMPLATE_TOKENS = [
  '{年度}',
  '{年度標籤}',
  '{考試名稱}',
  '{考試簡稱}',
  '{類科}',
  '{科目}',
  '{等別}',
  '{題型類別}',
  '{題型}',
];

export function DirectorySidebar(props: DirectorySidebarProps) {
  const {
    storageMode,
    onStorageModeChange,
    dirName,
    dirPermission,
    onPickDirectory,
    onResumePermission,
    pathMode,
    customTemplate,
    templateError,
    onPathModeChange,
    onCustomTemplateChange,
    concurrency,
    onConcurrencyChange,
    previewPlan,
    isBusy,
    canReorganize,
    onReorganize,
    onCleanupDuplicates,
    maintenanceNote,
  } = props;

  const insertToken = (token: string) => {
    const suffix = '_{題型}.pdf';
    if (customTemplate.endsWith(suffix)) {
      const head = customTemplate.slice(0, -suffix.length);
      onCustomTemplateChange(`${head}_${token}${suffix}`);
    } else {
      onCustomTemplateChange(`${customTemplate}${token}`);
    }
  };

  return (
    <aside className="flex w-full shrink-0 flex-col gap-5 border-b border-slate-200 bg-white p-5 lg:w-[350px] lg:border-r lg:border-b-0">
      {/* 儲存目的地卡片 */}
      <section aria-labelledby="storage-heading" className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="storage-heading" className="flex items-center gap-2 text-sm font-bold text-slate-800">
            <HardDrive className="h-4 w-4 text-teal-600" aria-hidden="true" />
            本機儲存方式
          </h2>
          <span className="rounded-full bg-teal-50 px-2.5 py-0.5 text-[11px] font-semibold text-teal-700 ring-1 ring-teal-200">
            零伺服器直寫
          </span>
        </div>

        <div className="mb-3 grid grid-cols-2 gap-1.5 rounded-lg bg-slate-200/70 p-1 text-xs font-semibold">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onStorageModeChange('directory')}
            className={`flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 transition-colors ${
              storageMode === 'directory'
                ? 'bg-white text-teal-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
            資料夾直寫
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onStorageModeChange('zip')}
            className={`flex items-center justify-center gap-1.5 rounded-md px-2.5 py-2 transition-colors ${
              storageMode === 'zip'
                ? 'bg-white text-teal-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
            打包 ZIP
          </button>
        </div>

        {storageMode === 'directory' ? (
          <div className="space-y-2.5">
            {dirPermission === 'unsupported' ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">
                目前瀏覽器不支援 File System Access API，請改用「打包 ZIP」模式。
              </div>
            ) : (
              <>
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                  <div className="text-[11px] font-medium text-slate-500">目前連結題庫資料夾</div>
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-slate-800" title={dirName ?? ''}>
                      {dirName ?? '尚未選擇資料夾'}
                    </span>
                    {dirPermission === 'granted' && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        已授權
                      </span>
                    )}
                    {dirPermission === 'prompt' && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-amber-700">
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        待恢復權限
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex gap-2">
                  {dirPermission === 'prompt' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={onResumePermission}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-teal-600 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-700 disabled:opacity-50"
                    >
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      恢復存取
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={onPickDirectory}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50"
                  >
                    <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    {dirName ? '更換資料夾' : '選擇本機資料夾'}
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  授權後直接靜默寫入分類 PDF（不跳另存視窗），支援增量續傳與一鍵原地重組目錄。
                </p>
              </>
            )}
          </div>
        ) : (
          <p className="text-xs leading-relaxed text-slate-600">
            免授權本機資料夾：下載完成後將於瀏覽器記憶體組裝為單一
            <code className="mx-1 rounded bg-slate-200 px-1 py-0.5 text-[11px]">國考題庫_時間.zip</code>
            供一次存檔。
          </p>
        )}
      </section>

      {/* 歸檔結構與模板 */}
      <section aria-labelledby="template-heading" className="space-y-3">
        <h2 id="template-heading" className="flex items-center gap-2 text-sm font-bold text-slate-800">
          <FolderTree className="h-4 w-4 text-teal-600" aria-hidden="true" />
          歸檔目錄與檔名模板
        </h2>

        <div className="grid grid-cols-2 gap-1.5">
          {[PathMode.A, PathMode.B, PathMode.C, PathMode.D].map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={isBusy}
              onClick={() => onPathModeChange(mode)}
              className={`rounded-lg border px-2.5 py-2 text-left text-xs font-semibold transition-colors ${
                pathMode === mode
                  ? 'border-teal-600 bg-teal-50 text-teal-800'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {mode}
            </button>
          ))}
        </div>

        {pathMode === PathMode.D ? (
          <div className="space-y-2">
            <label htmlFor="custom-tpl-input" className="block text-xs font-medium text-slate-600">
              自訂相對路徑模板（須以 <code className="font-mono">{'{題型}.pdf'}</code> 結尾）
            </label>
            <input
              id="custom-tpl-input"
              type="text"
              disabled={isBusy}
              value={customTemplate}
              onChange={(e) => onCustomTemplateChange(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-800"
              placeholder="{科目}/{年度}_{考試名稱}_{類科}_{題型}.pdf"
            />
            <div className="flex flex-wrap gap-1">
              {TEMPLATE_TOKENS.map((tok) => (
                <button
                  key={tok}
                  type="button"
                  disabled={isBusy}
                  onClick={() => insertToken(tok)}
                  className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 hover:border-teal-400 hover:bg-teal-50 hover:text-teal-800"
                >
                  {tok}
                </button>
              ))}
            </div>
            {templateError && (
              <p className="text-xs font-medium text-red-600" role="alert">
                {templateError}
              </p>
            )}
          </div>
        ) : (
          <div className="rounded-lg bg-slate-100 px-2.5 py-2 font-mono text-[11px] break-all text-slate-700">
            {pathMode === PathMode.A && DEFAULT_TEMPLATES.A}
            {pathMode === PathMode.B && DEFAULT_TEMPLATES.B}
            {pathMode === PathMode.C && DEFAULT_TEMPLATES.C}
          </div>
        )}

        {/* 即時樹狀目錄預覽 */}
        <div className="rounded-xl border border-slate-200 bg-slate-900 p-3 text-slate-100">
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold text-teal-300">
            <span>即時歸檔結構預覽</span>
            <span>{previewPlan ? `${previewPlan.files.length} 份實體檔` : '尚無選取'}</span>
          </div>
          {previewPlan && previewPlan.files.length > 0 ? (
            <div className="max-h-48 space-y-1 overflow-y-auto font-mono text-[11px] leading-snug text-slate-300">
              <div className="font-semibold text-white">
                {storageMode === 'directory' ? `${dirName ?? '題庫根目錄'}/` : '國考題庫_YYYYMMDD_HHMMSS.zip/'}
              </div>
              {previewPlan.files.slice(0, 18).map((item) => (
                <div key={item.assetId} className="truncate pl-2" title={item.relativePath}>
                  ├─ {item.relativePath}
                  {item.isProvisional && (
                    <span className="ml-1 text-[10px] text-amber-300">(暫定)</span>
                  )}
                </div>
              ))}
              {previewPlan.files.length > 18 && (
                <div className="pl-2 text-slate-400">
                  … 其餘 {previewPlan.files.length - 18} 份檔案
                </div>
              )}
            </div>
          ) : (
            <div className="py-4 text-center text-xs text-slate-400">
              完成查詢並勾選考科後，將即時顯示預估資料夾結構。
            </div>
          )}
        </div>
      </section>

      {/* 併發與題庫維護 */}
      <section aria-labelledby="tuning-heading" className="space-y-3 border-t border-slate-200 pt-4">
        <div className="flex items-center justify-between">
          <h2 id="tuning-heading" className="flex items-center gap-2 text-sm font-bold text-slate-800">
            <SlidersHorizontal className="h-4 w-4 text-teal-600" aria-hidden="true" />
            下載併發數
          </h2>
          <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-bold text-slate-700">
            {concurrency} 條連線
          </span>
        </div>
        <input
          type="range"
          min={1}
          max={4}
          step={1}
          disabled={isBusy}
          value={concurrency}
          onChange={(e) => onConcurrencyChange(Number(e.target.value))}
          aria-label="下載併發連線數"
          className="w-full accent-teal-600"
        />
        <p className="text-[11px] text-slate-500">
          預設 2 條連線（全站共用 0.5～1.5 秒啟動間隔），兼顧速度與對考選部網站禮貌。
        </p>

        {storageMode === 'directory' && dirPermission === 'granted' && (
          <div className="space-y-2 pt-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
              <FolderCog className="h-3.5 w-3.5 text-teal-600" aria-hidden="true" />
              本機題庫原地維護
            </div>
            <button
              type="button"
              disabled={isBusy || !canReorganize}
              onClick={onReorganize}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-800 transition-colors hover:bg-teal-100 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              依目前模板原地重組已下載檔案
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={onCleanupDuplicates}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              清理未追蹤之重複舊 PDF
            </button>
            {maintenanceNote && (
              <p className="rounded-lg bg-slate-100 p-2 text-[11px] text-slate-700">{maintenanceNote}</p>
            )}
          </div>
        )}
      </section>
    </aside>
  );
}
