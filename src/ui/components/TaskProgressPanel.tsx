import { useState } from 'react';
import {
  Archive,
  CheckCircle2,
  FolderSync,
  Layers,
  RefreshCcw,
  SkipForward,
  StopCircle,
  XCircle,
} from 'lucide-react';
import { AttachmentStatus, TaskStatus } from '../../core/models';
import type { TaskState } from '../../core/taskService';

interface TaskProgressPanelProps {
  taskState: TaskState;
  isRunning: boolean;
  onCancel: () => void;
  onRetryFailed: () => void;
  onExportZip: () => void;
  isExportingZip: boolean;
}

type StatusFilter = 'all' | 'completed' | 'skipped' | 'failed' | 'cancelled';

export function TaskProgressPanel(props: TaskProgressPanelProps) {
  const { taskState, isRunning, onCancel, onRetryFailed, onExportZip, isExportingZip } = props;
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const processed = taskState.results.length;
  const percent =
    taskState.total > 0 ? Math.min(100, Math.round((processed / taskState.total) * 100)) : 0;

  const filteredResults = taskState.results.filter((item) => {
    if (statusFilter === 'all') return true;
    if (statusFilter === 'completed') return item.status === AttachmentStatus.COMPLETED;
    if (statusFilter === 'skipped') return item.status === AttachmentStatus.SKIPPED;
    if (statusFilter === 'failed') return item.status === AttachmentStatus.FAILED;
    return item.status === AttachmentStatus.CANCELLED;
  });

  const canRetry = !isRunning && (taskState.failed > 0 || taskState.cancelled > 0);
  const canExportZip = !isRunning && taskState.completed + taskState.skipped > 0;

  return (
    <section
      aria-labelledby="step3-heading"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-50 text-xs font-extrabold text-orange-700 ring-1 ring-orange-200">
            03
          </span>
          <div>
            <h2 id="step3-heading" className="text-base font-bold text-slate-900">
              下載進度與歸檔結果（{taskState.status}）
            </h2>
            <p className="text-xs text-slate-500">
              已完成 {processed} / {taskState.total} 份附件處理（{percent}%）
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isRunning && (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <StopCircle className="h-4 w-4" aria-hidden="true" />
              取消下載
            </button>
          )}
          {canRetry && (
            <button
              type="button"
              onClick={onRetryFailed}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100"
            >
              <RefreshCcw className="h-3.5 w-3.5" aria-hidden="true" />
              重試失敗／取消項目（{taskState.failed + taskState.cancelled}）
            </button>
          )}
          {canExportZip && (
            <button
              type="button"
              disabled={isExportingZip}
              onClick={onExportZip}
              className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
            >
              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              {isExportingZip ? '打包 ZIP 中…' : '匯出本次任務 ZIP'}
            </button>
          )}
        </div>
      </div>

      {/* 進度條 */}
      <div className="mb-4 h-2.5 overflow-hidden rounded-full bg-slate-100">
        <div
          className={`h-full transition-all duration-300 ${
            taskState.status === TaskStatus.FAILED
              ? 'bg-red-500'
              : taskState.status === TaskStatus.PARTIAL
                ? 'bg-amber-500'
                : 'bg-teal-600'
          }`}
          style={{ width: `${percent}%` }}
        />
      </div>

      {/* 統計摘要卡 */}
      <div className="mb-4 grid grid-cols-2 gap-2.5 sm:grid-cols-5">
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            新下載完成
          </div>
          <div className="mt-1 text-xl font-extrabold text-emerald-900">{taskState.completed}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600">
            <SkipForward className="h-3.5 w-3.5" aria-hidden="true" />
            已存在略過
          </div>
          <div className="mt-1 text-xl font-extrabold text-slate-800">{taskState.skipped}</div>
        </div>
        <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-teal-700">
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            試卷共用去重
          </div>
          <div className="mt-1 text-xl font-extrabold text-teal-900">{taskState.shared}</div>
        </div>
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-700">
            <FolderSync className="h-3.5 w-3.5" aria-hidden="true" />
            原地搬移更新
          </div>
          <div className="mt-1 text-xl font-extrabold text-indigo-900">{taskState.relocated}</div>
        </div>
        <div className="rounded-xl border border-red-200 bg-red-50/60 p-3">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-red-700">
            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
            失敗／取消
          </div>
          <div className="mt-1 text-xl font-extrabold text-red-900">
            {taskState.failed + taskState.cancelled}
          </div>
        </div>
      </div>

      {/* 狀態篩選列 */}
      <div className="mb-2 flex flex-wrap gap-1.5 text-xs">
        {(
          [
            ['all', `全部 (${taskState.results.length})`],
            ['completed', `新下載 (${taskState.completed})`],
            ['skipped', `略過／共用 (${taskState.skipped})`],
            ['failed', `失敗 (${taskState.failed})`],
            ['cancelled', `取消 (${taskState.cancelled})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setStatusFilter(key)}
            className={`rounded-full px-3 py-1 font-semibold transition-colors ${
              statusFilter === key
                ? 'bg-slate-800 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 明細清單 */}
      <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-slate-50 text-[11px] font-bold text-slate-600">
            <tr>
              <th className="border-b border-slate-200 px-3 py-2">狀態</th>
              <th className="border-b border-slate-200 px-3 py-2">題型</th>
              <th className="border-b border-slate-200 px-3 py-2">歸檔相對路徑／說明</th>
              <th className="border-b border-slate-200 px-3 py-2 text-right">大小</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredResults.map((item) => (
              <tr key={item.assetId} className="hover:bg-slate-50/80">
                <td className="px-3 py-2 whitespace-nowrap">
                  <span
                    className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      item.status === AttachmentStatus.COMPLETED
                        ? 'bg-emerald-100 text-emerald-800'
                        : item.status === AttachmentStatus.SKIPPED
                          ? item.sharedWith
                            ? 'bg-teal-100 text-teal-800'
                            : item.relocatedFrom
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-slate-100 text-slate-700'
                          : item.status === AttachmentStatus.FAILED
                            ? 'bg-red-100 text-red-800'
                            : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {item.sharedWith
                      ? '共用'
                      : item.relocatedFrom
                        ? '已搬移'
                        : item.status}
                  </span>
                </td>
                <td className="px-3 py-2 whitespace-nowrap text-slate-700">{item.questionType}</td>
                <td className="max-w-md truncate px-3 py-2 font-mono text-[11px] text-slate-700">
                  {item.relativePath ? (
                    <span title={item.relativePath}>{item.relativePath}</span>
                  ) : (
                    <span className="font-sans text-red-700">{item.errorMessage ?? '—'}</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right font-mono text-[11px] whitespace-nowrap text-slate-500">
                  {item.sizeBytes !== null ? `${(item.sizeBytes / 1024).toFixed(1)} KB` : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
