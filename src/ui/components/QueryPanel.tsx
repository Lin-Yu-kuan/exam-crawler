import { useState } from 'react';
import {
  AlertTriangle,
  BookMarked,
  CheckCircle2,
  Clock,
  RefreshCcw,
  Search,
  Sparkles,
  XCircle,
} from 'lucide-react';
import {
  COMMON_SUBJECT_PRESETS,
  type CommonSubjectPreset,
} from '../../core/filter';
import {
  MAX_YEAR,
  MIN_YEAR,
  ParseStatus,
  type QuerySnapshot,
  type QuerySpec,
  parseStatusMessage,
} from '../../core/models';

interface QueryPanelProps {
  startYear: number;
  endYear: number;
  examNameKeyword: string;
  categoryKeyword: string;
  subjectKeyword: string;
  onStartYearChange: (y: number) => void;
  onEndYearChange: (y: number) => void;
  onExamKeywordChange: (v: string) => void;
  onCategoryKeywordChange: (v: string) => void;
  onSubjectKeywordChange: (v: string) => void;
  onSubmitQuery: (forceRefresh: boolean) => void;
  onSubmitCommonPreset: (presetKey: CommonSubjectPreset['key'], forceRefresh: boolean) => void;
  onCancelQuery: () => void;
  isQuerying: boolean;
  isDownloading: boolean;
  queryProgress: { completed: number; total: number; currentYear?: number } | null;
  snapshot: QuerySnapshot | null;
  recentSpecs: readonly QuerySpec[];
  onApplyRecentSpec: (spec: QuerySpec) => void;
  errorMessage: string | null;
}

export function QueryPanel(props: QueryPanelProps) {
  const {
    startYear,
    endYear,
    examNameKeyword,
    categoryKeyword,
    subjectKeyword,
    onStartYearChange,
    onEndYearChange,
    onExamKeywordChange,
    onCategoryKeywordChange,
    onSubjectKeywordChange,
    onSubmitQuery,
    onSubmitCommonPreset,
    onCancelQuery,
    isQuerying,
    isDownloading,
    queryProgress,
    snapshot,
    recentSpecs,
    onApplyRecentSpec,
    errorMessage,
  } = props;

  const [mode, setMode] = useState<'general' | 'common'>('general');
  const [selectedPreset, setSelectedPreset] = useState<CommonSubjectPreset['key']>('chinese');
  const [forceRefresh, setForceRefresh] = useState(false);

  const disabled = isQuerying || isDownloading;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'general') {
      onSubmitQuery(forceRefresh);
    } else {
      onSubmitCommonPreset(selectedPreset, forceRefresh);
    }
  };

  return (
    <section
      aria-labelledby="step1-heading"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-50 text-xs font-extrabold text-teal-700 ring-1 ring-teal-200">
            01
          </span>
          <div>
            <h2 id="step1-heading" className="text-base font-bold text-slate-900">
              查詢考選部歷屆試題
            </h2>
            <p className="text-xs text-slate-500">
              本機直連考選部並自動快取 24 小時，跨年度逐年合併與雙軌統計核對。
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-lg bg-slate-100 p-1 text-xs font-semibold">
          <button
            type="button"
            disabled={disabled}
            onClick={() => setMode('general')}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors ${
              mode === 'general' ? 'bg-white text-teal-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Search className="h-3.5 w-3.5" aria-hidden="true" />
            一般關鍵字查詢
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => setMode('common')}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 transition-colors ${
              mode === 'common' ? 'bg-white text-teal-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            共同科目家族速查
          </button>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
          <div className="sm:col-span-2">
            <label htmlFor="start-year" className="mb-1 block text-xs font-semibold text-slate-700">
              起年（民國）
            </label>
            <input
              id="start-year"
              type="number"
              min={MIN_YEAR}
              max={MAX_YEAR}
              disabled={disabled}
              value={startYear}
              onChange={(e) => onStartYearChange(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="end-year" className="mb-1 block text-xs font-semibold text-slate-700">
              迄年（民國）
            </label>
            <input
              id="end-year"
              type="number"
              min={MIN_YEAR}
              max={MAX_YEAR}
              disabled={disabled}
              value={endYear}
              onChange={(e) => onEndYearChange(Number(e.target.value))}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900"
            />
          </div>

          {mode === 'general' ? (
            <>
              <div className="sm:col-span-3">
                <label htmlFor="exam-kw" className="mb-1 block text-xs font-semibold text-slate-700">
                  考試名稱／簡稱（選填）
                </label>
                <input
                  id="exam-kw"
                  type="text"
                  disabled={disabled}
                  value={examNameKeyword}
                  onChange={(e) => onExamKeywordChange(e.target.value)}
                  placeholder="例：高考三級、地特、初考"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="cat-kw" className="mb-1 block text-xs font-semibold text-slate-700">
                  類科（選填）
                </label>
                <input
                  id="cat-kw"
                  type="text"
                  disabled={disabled}
                  value={categoryKeyword}
                  onChange={(e) => onCategoryKeywordChange(e.target.value)}
                  placeholder="例：一般行政"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400"
                />
              </div>
              <div className="sm:col-span-3">
                <label htmlFor="sub-kw" className="mb-1 block text-xs font-semibold text-slate-700">
                  科目（選填）
                </label>
                <input
                  id="sub-kw"
                  type="text"
                  disabled={disabled}
                  value={subjectKeyword}
                  onChange={(e) => onSubjectKeywordChange(e.target.value)}
                  placeholder="例：行政法、資料結構"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400"
                />
              </div>
            </>
          ) : (
            <div className="sm:col-span-8">
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                選擇共同科目家族（自動排除子字串偽陽性並去重跨類科共用卷）
              </label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(Object.values(COMMON_SUBJECT_PRESETS) as CommonSubjectPreset[]).map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    disabled={disabled}
                    onClick={() => setSelectedPreset(preset.key)}
                    className={`flex items-start gap-2 rounded-lg border p-2.5 text-left transition-colors ${
                      selectedPreset === preset.key
                        ? 'border-teal-600 bg-teal-50/80 text-teal-900'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <BookMarked
                      className={`mt-0.5 h-4 w-4 shrink-0 ${
                        selectedPreset === preset.key ? 'text-teal-600' : 'text-slate-400'
                      }`}
                      aria-hidden="true"
                    />
                    <div>
                      <div className="text-xs font-bold">{preset.label}</div>
                      <div className="mt-0.5 text-[11px] leading-snug text-slate-500">
                        {preset.description}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600">
            <input
              type="checkbox"
              disabled={disabled}
              checked={forceRefresh}
              onChange={(e) => setForceRefresh(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-teal-600"
            />
            忽略 24 小時快取，強制向考選部重新查詢
          </label>

          <div className="flex items-center gap-2">
            {isQuerying && (
              <button
                type="button"
                onClick={onCancelQuery}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-100"
              >
                <XCircle className="h-4 w-4" aria-hidden="true" />
                取消查詢
              </button>
            )}
            <button
              type="submit"
              disabled={disabled}
              className="inline-flex items-center gap-2 rounded-lg bg-teal-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-700 disabled:opacity-50"
            >
              {isQuerying ? (
                <>
                  <RefreshCcw className="h-4 w-4 animate-spin" aria-hidden="true" />
                  查詢中…
                </>
              ) : (
                <>
                  <Search className="h-4 w-4" aria-hidden="true" />
                  查詢試題清單
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {/* 歷史查詢快速回填 */}
      {recentSpecs.length > 0 && !isQuerying && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            最近查詢：
          </span>
          {recentSpecs.map((spec, idx) => {
            const parts = [
              spec.startYear === spec.endYear
                ? `${spec.startYear}年`
                : `${spec.startYear}-${spec.endYear}年`,
              spec.examNameKeyword,
              spec.categoryKeyword,
              spec.subjectKeyword,
            ].filter(Boolean);
            return (
              <button
                key={idx}
                type="button"
                disabled={disabled}
                onClick={() => onApplyRecentSpec(spec)}
                className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800"
              >
                {parts.join(' · ')}
              </button>
            );
          })}
        </div>
      )}

      {/* 查詢進度條 */}
      {isQuerying && queryProgress && (
        <div className="mt-4 rounded-xl border border-teal-200 bg-teal-50/70 p-3">
          <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-teal-900">
            <span>
              正在向考選部查詢各年度試題清單
              {queryProgress.currentYear ? `（最新完成民國 ${queryProgress.currentYear} 年）` : ''}
            </span>
            <span>
              {queryProgress.completed} / {queryProgress.total} 年度
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-teal-200">
            <div
              className="h-full bg-teal-600 transition-all duration-300"
              style={{
                width: `${Math.max(8, Math.round((queryProgress.completed / Math.max(1, queryProgress.total)) * 100))}%`,
              }}
            />
          </div>
        </div>
      )}

      {/* 錯誤訊息 */}
      {errorMessage && (
        <div
          role="alert"
          className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
        >
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" aria-hidden="true" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* 快照完整性診斷橫幅 */}
      {snapshot && !isQuerying && (
        <div
          className={`mt-4 flex flex-wrap items-start justify-between gap-2 rounded-xl border p-3 text-xs ${
            snapshot.status === ParseStatus.OK
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
              : snapshot.status === ParseStatus.OK_WITH_DIFF
                ? 'border-amber-200 bg-amber-50/80 text-amber-900'
                : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          <div className="flex items-start gap-2">
            {snapshot.status === ParseStatus.OK ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
            )}
            <div>
              <div className="font-bold">
                {parseStatusMessage(snapshot.status)} — 共 {snapshot.records.length} 筆考科紀錄
                {snapshot.cached ? '（快取命中）' : '（即時取得）'}
              </div>
              {snapshot.warnings.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] opacity-90">
                  {snapshot.warnings.slice(0, 3).map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
          <div className="text-[11px] opacity-75">
            快照時間：{new Date(snapshot.acquiredAt).toLocaleString('zh-TW')}
          </div>
        </div>
      )}
    </section>
  );
}
