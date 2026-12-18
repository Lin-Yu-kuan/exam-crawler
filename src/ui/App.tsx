import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpenCheck, ShieldCheck } from 'lucide-react';
import {
  COMMON_SUBJECT_PRESETS,
  type CommonSubjectPreset,
  applyFacetedSelection,
  buildFacetedCandidates,
  commonSubjectValues,
  computeSelectionStats,
  freezeSelection,
} from '../core/filter';
import {
  MAX_YEAR,
  MIN_YEAR,
  type QuerySnapshot,
  type QuerySpec,
  isSnapshotComplete,
  validateQueryInputs,
} from '../core/models';
import { MoexClient } from '../core/moexClient';
import {
  PathMode,
  buildPathPlan,
  collapseSharedPaperPaths,
  resolveTemplate,
} from '../core/pathBuilder';
import { QueryCancelledError, QueryService } from '../core/queryService';
import { RateLimiter } from '../core/rateLimiter';
import { TaskService, type TaskState } from '../core/taskService';
import { buildTaskZip, triggerBrowserZipDownload } from '../core/zipExporter';
import {
  BrowserFileSystemAdapter,
  type FileSystemPort,
  MemoryFileSystemAdapter,
} from '../storage/fileSystemAdapter';
import {
  DEFAULT_USER_SETTINGS,
  ManifestStore,
} from '../storage/manifestStore';
import {
  type DirectoryPermissionState,
  DirectorySidebar,
} from './components/DirectorySidebar';
import {
  FacetedFilterBoard,
  type FilterDimension,
} from './components/FacetedFilterBoard';
import { QueryPanel } from './components/QueryPanel';
import { TaskProgressPanel } from './components/TaskProgressPanel';

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
  }) => Promise<FileSystemDirectoryHandle>;
};

type PermissionCapableHandle = FileSystemDirectoryHandle & {
  queryPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (desc: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>;
};

function initialYearFromUrl(): number {
  const params = new URLSearchParams(window.location.search);
  const y = Number.parseInt(params.get('year') ?? '', 10);
  if (Number.isInteger(y) && y >= MIN_YEAR && y <= MAX_YEAR) {
    return y;
  }
  return 113;
}

export function App() {
  const storeRef = useRef<ManifestStore | null>(null);
  const limiterRef = useRef<RateLimiter | null>(null);
  const clientRef = useRef<MoexClient | null>(null);
  const queryServiceRef = useRef<QueryService | null>(null);
  const queryAbortRef = useRef<AbortController | null>(null);
  const taskServiceRef = useRef<TaskService | null>(null);
  const activeFsRef = useRef<FileSystemPort | null>(null);

  if (!storeRef.current) storeRef.current = new ManifestStore();
  if (!limiterRef.current) limiterRef.current = new RateLimiter();
  if (!clientRef.current) clientRef.current = new MoexClient({ rateLimiter: limiterRef.current });
  if (!queryServiceRef.current) {
    queryServiceRef.current = new QueryService({
      client: clientRef.current,
      store: storeRef.current,
    });
  }

  // 設定與資料夾狀態
  const [storageMode, setStorageMode] = useState<'directory' | 'zip'>(
    DEFAULT_USER_SETTINGS.storageMode,
  );
  const [dirHandle, setDirHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [dirPermission, setDirPermission] = useState<DirectoryPermissionState>(() =>
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'
      ? 'none'
      : 'unsupported',
  );
  const [pathMode, setPathMode] = useState<PathMode>(DEFAULT_USER_SETTINGS.pathMode);
  const [customTemplate, setCustomTemplate] = useState<string>(
    DEFAULT_USER_SETTINGS.customTemplate,
  );
  const [concurrency, setConcurrency] = useState<number>(DEFAULT_USER_SETTINGS.concurrency);
  const [recentSpecs, setRecentSpecs] = useState<QuerySpec[]>([]);
  const [maintenanceNote, setMaintenanceNote] = useState<string | null>(null);

  // 查詢條件
  const [startYear, setStartYear] = useState<number>(initialYearFromUrl);
  const [endYear, setEndYear] = useState<number>(initialYearFromUrl);
  const [examNameKeyword, setExamNameKeyword] = useState('');
  const [categoryKeyword, setCategoryKeyword] = useState('');
  const [subjectKeyword, setSubjectKeyword] = useState('');
  const [isQuerying, setIsQuerying] = useState(false);
  const [queryProgress, setQueryProgress] = useState<{
    completed: number;
    total: number;
    currentYear?: number;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<QuerySnapshot | null>(null);

  // 三欄交叉篩選狀態（null 代表該維度不限／全選）
  const [activeFilters, setActiveFilters] = useState<Record<FilterDimension, Set<string> | null>>({
    exams: null,
    categories: null,
    subjects: null,
  });

  // 下載任務狀態
  const [taskState, setTaskState] = useState<TaskState | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);

  // 啟動時載入 IndexedDB 偏好設定與記憶的資料夾 Handle
  useEffect(() => {
    const store = storeRef.current!;
    void (async () => {
      const settings = await store.loadSettings();
      setPathMode(settings.pathMode);
      setCustomTemplate(settings.customTemplate);
      setConcurrency(settings.concurrency);
      setStorageMode(settings.storageMode);
      setRecentSpecs(settings.recentSpecs);
      limiterRef.current?.setMaxInFlight(settings.concurrency);

      if (typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function') {
        const savedHandle = await store.loadDirectoryHandle();
        if (savedHandle) {
          setDirHandle(savedHandle);
          const permHandle = savedHandle as PermissionCapableHandle;
          const perm = (await permHandle.queryPermission?.({ mode: 'readwrite' })) ?? 'prompt';
          setDirPermission(perm === 'granted' ? 'granted' : 'prompt');
        }
      }
    })();
  }, []);

  const persistSettings = (patch: Partial<typeof DEFAULT_USER_SETTINGS>) => {
    const next = {
      pathMode,
      customTemplate,
      concurrency,
      storageMode,
      recentSpecs,
      ...patch,
    };
    void storeRef.current?.saveSettings(next);
  };

  const handlePickDirectory = async () => {
    const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
    if (!picker) return;
    try {
      const handle = await picker({ id: 'moex-exam-bank', mode: 'readwrite' });
      setDirHandle(handle);
      setDirPermission('granted');
      await storeRef.current?.saveDirectoryHandle(handle);
      setErrorMessage(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorMessage(`無法開啟本機資料夾：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleResumePermission = async () => {
    if (!dirHandle) return;
    try {
      const permHandle = dirHandle as PermissionCapableHandle;
      const perm = (await permHandle.requestPermission?.({ mode: 'readwrite' })) ?? 'denied';
      setDirPermission(perm === 'granted' ? 'granted' : 'prompt');
      if (perm !== 'granted') {
        setErrorMessage('未取得資料夾寫入權限，請重新授權或改用「打包 ZIP」模式。');
      } else {
        setErrorMessage(null);
      }
    } catch (err) {
      setErrorMessage(`恢復權限失敗：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // 解析目前模板與錯誤
  const { activeTemplate, templateError } = useMemo(() => {
    try {
      return {
        activeTemplate: resolveTemplate(pathMode, customTemplate),
        templateError: null,
      };
    } catch (err) {
      return {
        activeTemplate: null,
        templateError: err instanceof Error ? err.message : String(err),
      };
    }
  }, [pathMode, customTemplate]);

  // 三欄候選與選取結果
  const candidates = useMemo(() => {
    if (!snapshot) return { exams: [], categories: [], subjects: [] };
    return buildFacetedCandidates(snapshot.records, {
      selectedExams: activeFilters.exams,
      selectedCategories: activeFilters.categories,
      selectedSubjects: activeFilters.subjects,
      yearStart: snapshot.spec.startYear,
      yearEnd: snapshot.spec.endYear,
    });
  }, [snapshot, activeFilters]);

  const selectedRecords = useMemo(() => {
    if (!snapshot) return [];
    return applyFacetedSelection(snapshot.records, {
      selectedExams: activeFilters.exams,
      selectedCategories: activeFilters.categories,
      selectedSubjects: activeFilters.subjects,
      yearStart: snapshot.spec.startYear,
      yearEnd: snapshot.spec.endYear,
    });
  }, [snapshot, activeFilters]);

  const stats = useMemo(() => computeSelectionStats(selectedRecords), [selectedRecords]);

  // 即時樹狀目錄預覽（自動套用試卷去重收斂）
  const previewPlan = useMemo(() => {
    if (!activeTemplate || selectedRecords.length === 0) return null;
    try {
      const rawPlan = buildPathPlan(selectedRecords, {
        root: dirHandle?.name ?? '國考題庫',
        template: activeTemplate,
      });
      return collapseSharedPaperPaths(rawPlan, selectedRecords);
    } catch {
      return null;
    }
  }, [activeTemplate, selectedRecords, dirHandle]);

  const executeQuery = async (
    spec: QuerySpec,
    forceRefresh: boolean,
    commonPresetKey?: CommonSubjectPreset['key'],
  ) => {
    const errors = validateQueryInputs(spec.startYear, spec.endYear);
    if (errors.length > 0) {
      setErrorMessage(errors.join('；'));
      return;
    }

    setErrorMessage(null);
    setIsQuerying(true);
    setQueryProgress({ completed: 0, total: spec.endYear - spec.startYear + 1 });
    const controller = new AbortController();
    queryAbortRef.current = controller;

    try {
      const snap = await queryServiceRef.current!.query(spec, {
        forceRefresh,
        signal: controller.signal,
        onProgress: (completed, total, diag) => {
          setQueryProgress({ completed, total, currentYear: diag.year });
        },
      });
      setSnapshot(snap);
      setTaskState(null);

      if (commonPresetKey && snap.records.length > 0) {
        const matchedSubjects = commonSubjectValues(snap.records, commonPresetKey);
        setActiveFilters({ exams: null, categories: null, subjects: matchedSubjects });
      } else {
        setActiveFilters({ exams: null, categories: null, subjects: null });
      }

      const updatedRecent = await storeRef.current!.recordRecentSpec(spec);
      setRecentSpecs(updatedRecent);
    } catch (err) {
      if (err instanceof QueryCancelledError) {
        setErrorMessage('查詢已取消，未取得完整結果。');
      } else {
        setErrorMessage(`查詢失敗：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      setIsQuerying(false);
      queryAbortRef.current = null;
    }
  };

  const handleSubmitQuery = (forceRefresh: boolean) => {
    const spec: QuerySpec = {
      startYear,
      endYear,
      examCode: '',
      examNameKeyword: examNameKeyword.trim(),
      categoryKeyword: categoryKeyword.trim(),
      subjectKeyword: subjectKeyword.trim(),
    };
    void executeQuery(spec, forceRefresh);
  };

  const handleSubmitCommonPreset = (
    presetKey: CommonSubjectPreset['key'],
    forceRefresh: boolean,
  ) => {
    const preset = COMMON_SUBJECT_PRESETS[presetKey];
    const spec: QuerySpec = {
      startYear,
      endYear,
      examCode: '',
      examNameKeyword: '',
      categoryKeyword: '',
      subjectKeyword: preset.serverKeyword,
    };
    void executeQuery(spec, forceRefresh, presetKey);
  };

  const handleApplyRecentSpec = (spec: QuerySpec) => {
    setStartYear(spec.startYear);
    setEndYear(spec.endYear);
    setExamNameKeyword(spec.examNameKeyword);
    setCategoryKeyword(spec.categoryKeyword);
    setSubjectKeyword(spec.subjectKeyword);
  };

  const ensureDirectoryReady = async (): Promise<FileSystemPort | null> => {
    if (storageMode === 'zip') {
      const mem = new MemoryFileSystemAdapter('國考題庫');
      activeFsRef.current = mem;
      return mem;
    }

    let handle = dirHandle;
    if (!handle) {
      const picker = (window as DirectoryPickerWindow).showDirectoryPicker;
      if (!picker) {
        setErrorMessage('目前瀏覽器不支援本機資料夾直寫，請切換至「打包 ZIP」模式。');
        return null;
      }
      try {
        handle = await picker({ id: 'moex-exam-bank', mode: 'readwrite' });
        setDirHandle(handle);
        setDirPermission('granted');
        await storeRef.current?.saveDirectoryHandle(handle);
      } catch {
        return null;
      }
    } else if (dirPermission !== 'granted') {
      const permHandle = handle as PermissionCapableHandle;
      const perm = (await permHandle.requestPermission?.({ mode: 'readwrite' })) ?? 'denied';
      if (perm !== 'granted') {
        setDirPermission('prompt');
        setErrorMessage('請先授權本機資料夾寫入權限，或切換至「打包 ZIP」模式。');
        return null;
      }
      setDirPermission('granted');
    }

    const adapter = new BrowserFileSystemAdapter(handle);
    activeFsRef.current = adapter;
    return adapter;
  };

  const handleStartDownload = async (forceUpdateCheck: boolean) => {
    if (!snapshot || !activeTemplate || selectedRecords.length === 0) return;
    setErrorMessage(null);
    const fs = await ensureDirectoryReady();
    if (!fs) return;

    const frozen = freezeSelection(selectedRecords, snapshot.snapshotId);
    const service = new TaskService({
      fs,
      store: storeRef.current!,
      rateLimiter: limiterRef.current!,
    });
    taskServiceRef.current = service;
    setIsDownloading(true);

    try {
      const finalState = await service.runDownload({
        snapshot,
        frozen,
        template: activeTemplate,
        concurrency,
        force: forceUpdateCheck,
        onProgress: (st) => setTaskState(st),
      });
      setTaskState(finalState);

      // 若為「打包 ZIP」模式且有成功檔案，自動觸發 ZIP 匯出
      if (storageMode === 'zip' && finalState.completed + finalState.skipped > 0) {
        const zip = await buildTaskZip(finalState.results, fs);
        triggerBrowserZipDownload(zip);
      }
    } catch (err) {
      setErrorMessage(`下載任務發生錯誤：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsDownloading(false);
    }
  };

  const handleRetryFailed = async () => {
    const service = taskServiceRef.current;
    if (!service) return;
    setIsDownloading(true);
    try {
      const state = await service.retryFailed({
        concurrency,
        onProgress: (st) => setTaskState(st),
      });
      setTaskState(state);
    } finally {
      setIsDownloading(false);
    }
  };

  const handleExportZip = async () => {
    if (!taskState || !activeFsRef.current) return;
    setIsExportingZip(true);
    setErrorMessage(null);
    try {
      const zip = await buildTaskZip(taskState.results, activeFsRef.current);
      triggerBrowserZipDownload(zip);
    } catch (err) {
      setErrorMessage(`匯出 ZIP 失敗：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsExportingZip(false);
    }
  };

  const handleReorganize = async () => {
    if (!snapshot || !activeTemplate || selectedRecords.length === 0 || !dirHandle) return;
    setMaintenanceNote('正在依目前模板原地重組已下載檔案…');
    try {
      const fs = new BrowserFileSystemAdapter(dirHandle);
      const service = new TaskService({
        fs,
        store: storeRef.current!,
        rateLimiter: limiterRef.current!,
      });
      const frozen = freezeSelection(selectedRecords, snapshot.snapshotId);
      const report = await service.reorganize({ snapshot, frozen, template: activeTemplate });
      setMaintenanceNote(
        `整理完成：掃描 ${report.scanned} 檔，搬移 ${report.moved} 檔、未變動 ${report.unchanged} 檔、遺失 ${report.missing} 檔` +
          (report.failed > 0 ? `、失敗 ${report.failed} 檔` : '。'),
      );
    } catch (err) {
      setMaintenanceNote(`整理失敗：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleCleanupDuplicates = async () => {
    if (!dirHandle) return;
    setMaintenanceNote('正在掃描未追蹤之重複舊 PDF…');
    try {
      const fs = new BrowserFileSystemAdapter(dirHandle);
      const service = new TaskService({
        fs,
        store: storeRef.current!,
        rateLimiter: limiterRef.current!,
      });
      const report = await service.cleanupUntrackedDuplicates();
      setMaintenanceNote(
        `掃描 ${report.scannedPdfCount} 份 PDF，已安全移除 ${report.removedPaths.length} 份重複未追蹤舊檔。`,
      );
    } catch (err) {
      setMaintenanceNote(`清理失敗：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const canStartDownload = Boolean(
    snapshot &&
      isSnapshotComplete(snapshot.status) &&
      activeTemplate &&
      selectedRecords.length > 0 &&
      stats.totalFiles > 0,
  );

  return (
    <div className="flex min-h-screen flex-col bg-slate-50">
      {/* 頂部導覽列 */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 px-6 py-3.5 backdrop-blur-xs">
        <div className="mx-auto flex max-w-[1520px] flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-600 text-white shadow-xs">
              <BookOpenCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold tracking-tight text-slate-900">
                國考刷題神器
              </h1>
              <p className="text-xs text-slate-500">
                考選部歷屆試題本機篩選、題型嗅探與自動歸檔工作台（Chrome Extension）
              </p>
            </div>
          </div>

          <div className="inline-flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">
            <ShieldCheck className="h-4 w-4 text-teal-600" aria-hidden="true" />
            完全免伺服器・本機瀏覽器直連考選部
          </div>
        </div>
      </header>

      {/* 雙欄工作台 */}
      <div className="mx-auto flex w-full max-w-[1520px] flex-1 flex-col lg:flex-row">
        <DirectorySidebar
          storageMode={storageMode}
          onStorageModeChange={(m) => {
            setStorageMode(m);
            persistSettings({ storageMode: m });
          }}
          dirName={dirHandle?.name ?? null}
          dirPermission={dirPermission}
          onPickDirectory={() => void handlePickDirectory()}
          onResumePermission={() => void handleResumePermission()}
          pathMode={pathMode}
          customTemplate={customTemplate}
          templateError={templateError}
          onPathModeChange={(m) => {
            setPathMode(m);
            persistSettings({ pathMode: m });
          }}
          onCustomTemplateChange={(tpl) => {
            setCustomTemplate(tpl);
            persistSettings({ customTemplate: tpl });
          }}
          concurrency={concurrency}
          onConcurrencyChange={(n) => {
            setConcurrency(n);
            limiterRef.current?.setMaxInFlight(n);
            persistSettings({ concurrency: n });
          }}
          previewPlan={previewPlan}
          isBusy={isQuerying || isDownloading}
          canReorganize={Boolean(snapshot && selectedRecords.length > 0 && activeTemplate)}
          onReorganize={() => void handleReorganize()}
          onCleanupDuplicates={() => void handleCleanupDuplicates()}
          maintenanceNote={maintenanceNote}
        />

        <main className="flex-1 space-y-5 p-5 lg:p-6">
          <QueryPanel
            startYear={startYear}
            endYear={endYear}
            examNameKeyword={examNameKeyword}
            categoryKeyword={categoryKeyword}
            subjectKeyword={subjectKeyword}
            onStartYearChange={setStartYear}
            onEndYearChange={setEndYear}
            onExamKeywordChange={setExamNameKeyword}
            onCategoryKeywordChange={setCategoryKeyword}
            onSubjectKeywordChange={setSubjectKeyword}
            onSubmitQuery={handleSubmitQuery}
            onSubmitCommonPreset={handleSubmitCommonPreset}
            onCancelQuery={() => queryAbortRef.current?.abort()}
            isQuerying={isQuerying}
            isDownloading={isDownloading}
            queryProgress={queryProgress}
            snapshot={snapshot}
            recentSpecs={recentSpecs}
            onApplyRecentSpec={handleApplyRecentSpec}
            errorMessage={errorMessage}
          />

          {snapshot && snapshot.records.length > 0 && (
            <FacetedFilterBoard
              candidates={candidates}
              activeFilters={activeFilters}
              onUpdateFilter={(dim, next) =>
                setActiveFilters((prev) => ({ ...prev, [dim]: next }))
              }
              onClearAllFilters={() =>
                setActiveFilters({ exams: null, categories: null, subjects: null })
              }
              stats={stats}
              canStartDownload={canStartDownload}
              isBusy={isQuerying || isDownloading}
              onStartDownload={(force) => void handleStartDownload(force)}
              storageMode={storageMode}
            />
          )}

          {taskState && (
            <TaskProgressPanel
              taskState={taskState}
              isRunning={isDownloading}
              onCancel={() => taskServiceRef.current?.cancel()}
              onRetryFailed={() => void handleRetryFailed()}
              onExportZip={() => void handleExportZip()}
              isExportingZip={isExportingZip}
            />
          )}
        </main>
      </div>
    </div>
  );
}
