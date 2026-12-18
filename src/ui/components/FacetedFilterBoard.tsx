import { useMemo, useState } from 'react';
import {
  CheckSquare,
  Download,
  Filter,
  Layers,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
} from 'lucide-react';
import {
  type Candidate,
  type CandidateSets,
  type SelectionStats,
  quickFilterCandidates,
} from '../../core/filter';

export type FilterDimension = 'exams' | 'categories' | 'subjects';

interface FacetedFilterBoardProps {
  candidates: CandidateSets;
  activeFilters: Record<FilterDimension, Set<string> | null>;
  onUpdateFilter: (dim: FilterDimension, next: Set<string> | null) => void;
  onClearAllFilters: () => void;
  stats: SelectionStats;
  canStartDownload: boolean;
  isBusy: boolean;
  onStartDownload: (forceUpdateCheck: boolean) => void;
  storageMode: 'directory' | 'zip';
}

const DIMENSION_META: Record<FilterDimension, { title: string; placeholder: string }> = {
  exams: { title: '考試名稱', placeholder: '篩選考試（例：高考、初等）' },
  categories: { title: '類科／組別', placeholder: '篩選類科（例：一般行政）' },
  subjects: { title: '考科名稱', placeholder: '篩選科目（例：行政法）' },
};

export function FacetedFilterBoard(props: FacetedFilterBoardProps) {
  const {
    candidates,
    activeFilters,
    onUpdateFilter,
    onClearAllFilters,
    stats,
    canStartDownload,
    isBusy,
    onStartDownload,
    storageMode,
  } = props;

  const [quickText, setQuickText] = useState<Record<FilterDimension, string>>({
    exams: '',
    categories: '',
    subjects: '',
  });

  const visibleByDim = useMemo(
    () => ({
      exams: quickFilterCandidates(candidates.exams, quickText.exams),
      categories: quickFilterCandidates(candidates.categories, quickText.categories),
      subjects: quickFilterCandidates(candidates.subjects, quickText.subjects),
    }),
    [candidates, quickText],
  );

  const isSelected = (dim: FilterDimension, value: string): boolean => {
    const active = activeFilters[dim];
    return active === null ? true : active.has(value);
  };

  const toggleItem = (dim: FilterDimension, value: string) => {
    const allItems = candidates[dim];
    const current = activeFilters[dim];
    const next =
      current === null ? new Set(allItems.map((c) => c.value)) : new Set(current);
    if (next.has(value)) {
      next.delete(value);
    } else {
      next.add(value);
    }
    if (next.size === allItems.length && allItems.every((c) => next.has(c.value))) {
      onUpdateFilter(dim, null);
    } else {
      onUpdateFilter(dim, next);
    }
  };

  const batchAction = (dim: FilterDimension, action: 'all' | 'none' | 'invert') => {
    const allItems = candidates[dim];
    const visible = visibleByDim[dim];
    const current = activeFilters[dim];
    const next =
      current === null ? new Set(allItems.map((c) => c.value)) : new Set(current);

    for (const item of visible) {
      if (action === 'all') next.add(item.value);
      else if (action === 'none') next.delete(item.value);
      else if (next.has(item.value)) next.delete(item.value);
      else next.add(item.value);
    }

    if (next.size === allItems.length && allItems.every((c) => next.has(c.value))) {
      onUpdateFilter(dim, null);
    } else {
      onUpdateFilter(dim, next);
    }
  };

  const renderColumn = (dim: FilterDimension) => {
    const allItems: readonly Candidate[] = candidates[dim];
    const visible = visibleByDim[dim];
    const selectedCount = allItems.filter((c) => isSelected(dim, c.value)).length;

    return (
      <div
        key={dim}
        className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50/40"
      >
        <div className="border-b border-slate-200 bg-white px-3 py-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-slate-800">{DIMENSION_META[dim].title}</h3>
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
              已選 {selectedCount} / {allItems.length}
            </span>
          </div>

          <div className="relative mt-2">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="text"
              value={quickText[dim]}
              onChange={(e) => setQuickText((prev) => ({ ...prev, [dim]: e.target.value }))}
              placeholder={DIMENSION_META[dim].placeholder}
              aria-label={DIMENSION_META[dim].placeholder}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-2.5 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white"
            />
          </div>

          <div className="mt-2 flex items-center gap-1 text-[11px]">
            <button
              type="button"
              onClick={() => batchAction(dim, 'all')}
              className="rounded border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700 hover:border-teal-300 hover:text-teal-700"
            >
              全選可見
            </button>
            <button
              type="button"
              onClick={() => batchAction(dim, 'none')}
              className="rounded border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700 hover:border-red-300 hover:text-red-700"
            >
              清空可見
            </button>
            <button
              type="button"
              onClick={() => batchAction(dim, 'invert')}
              className="rounded border border-slate-200 bg-white px-2 py-1 font-medium text-slate-700 hover:border-teal-300 hover:text-teal-700"
            >
              反選
            </button>
          </div>
        </div>

        <div className="h-64 divide-y divide-slate-100 overflow-y-auto p-1">
          {visible.length === 0 ? (
            <div className="flex h-full items-center justify-center p-4 text-center text-xs text-slate-400">
              無符合篩選條件的候選項目
            </div>
          ) : (
            visible.map((item) => {
              const checked = isSelected(dim, item.value);
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => toggleItem(dim, item.value)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                    checked
                      ? 'bg-teal-50/70 text-slate-900 hover:bg-teal-50'
                      : 'bg-transparent text-slate-500 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {checked ? (
                      <CheckSquare className="h-4 w-4 shrink-0 text-teal-600" aria-hidden="true" />
                    ) : (
                      <Square className="h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />
                    )}
                    <span className="truncate font-medium" title={item.value}>
                      {item.value}
                    </span>
                  </span>
                  <span className="shrink-0 rounded bg-white px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-600 ring-1 ring-slate-200">
                    {item.count}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    );
  };

  return (
    <section
      aria-labelledby="step2-heading"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-xs font-extrabold text-teal-700 ring-1 ring-teal-200">
            02
          </span>
          <div>
            <h2 id="step2-heading" className="text-base font-bold text-slate-900">
              三欄多向交叉篩選
            </h2>
            <p className="text-xs text-slate-500">
              單欄多選採 OR、三欄之間採 AND；候選旁數字為目前條件下之不重複考科紀錄數。
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClearAllFilters}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-900"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          重設全部勾選
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {renderColumn('exams')}
        {renderColumn('categories')}
        {renderColumn('subjects')}
      </div>

      {/* 選取統計與行動列 */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-teal-200 bg-teal-50/50 p-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-700">
          <div className="flex items-center gap-1.5">
            <Filter className="h-4 w-4 text-teal-600" aria-hidden="true" />
            <span>
              已選 <strong className="font-bold text-slate-900">{stats.records}</strong> 筆考科
            </span>
          </div>
          <div>
            試題 <strong className="font-bold text-slate-900">{stats.questionAssets}</strong> 份
            ・ 測驗答案 <strong className="font-bold text-slate-900">{stats.answerAssets}</strong> 份
          </div>
          <div className="flex items-center gap-1.5 text-teal-800">
            <Layers className="h-4 w-4 text-teal-600" aria-hidden="true" />
            <span>
              試卷去重後僅需下載{' '}
              <strong className="font-extrabold text-teal-900">{stats.uniquePapers}</strong> 份實體 PDF
              {stats.sharedFiles > 0 ? `（省下 ${stats.sharedFiles} 次重複請求）` : ''}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {storageMode === 'directory' && (
            <button
              type="button"
              disabled={!canStartDownload || isBusy}
              onClick={() => onStartDownload(true)}
              title="強制重新向考選部比對雜湊，若有官方更正則保留舊版並存新版"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              檢查官方更新
            </button>
          )}
          <button
            type="button"
            disabled={!canStartDownload || isBusy}
            onClick={() => onStartDownload(false)}
            className="inline-flex items-center gap-2 rounded-lg bg-orange-600 px-5 py-2.5 text-sm font-bold text-white shadow-xs transition-colors hover:bg-orange-700 disabled:opacity-50"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            {storageMode === 'directory' ? '開始直寫下載至本機資料夾' : '開始下載並打包為 ZIP'}
          </button>
        </div>
      </div>
    </section>
  );
}
