/**
 * 多向交叉篩選、候選聚合、共同科目家族預設與試卷去重統計（純函式，不做 I/O）。
 */

import { AssetRole, type ExamRecord, compactKey, paperGroupKey } from './models';

export const SHORT_NAME_VERSION = 'short-names-v1';
export const COMMON_SUBJECT_VERSION = 'common-subjects-v1';

export const SHORT_NAME_TABLE: Record<string, readonly string[]> = {
  初考: ['初等考試'],
  初等: ['初等考試'],
  高考: ['高等考試'],
  高考一級: ['高等考試一級'],
  高考二級: ['高等考試二級'],
  高考三級: ['高等考試三級'],
  普考: ['普通考試'],
  地特: ['地方政府公務人員'],
  身障: ['身心障礙人員'],
  原民: ['原住民族'],
  關務: ['關務人員'],
  警察: ['警察人員'],
  司法官: ['司法官'],
  律師: ['律師考試'],
  調查局: ['法務部調查局調查人員'],
};

export enum SortOrder {
  YEAR_THEN_EXAM = '年度+考試名稱',
  EXAM_THEN_YEAR = '考試名稱+年度',
}

export interface FilterState {
  readonly exams: ReadonlySet<string>;
  readonly categories: ReadonlySet<string>;
  readonly subjects: ReadonlySet<string>;
  readonly yearStart?: number | null;
  readonly yearEnd?: number | null;
}

export interface Candidate {
  readonly value: string;
  readonly key: string;
  readonly count: number;
}

export interface CandidateSets {
  readonly exams: readonly Candidate[];
  readonly categories: readonly Candidate[];
  readonly subjects: readonly Candidate[];
}

export interface SelectionStats {
  readonly records: number;
  readonly exams: number;
  readonly categories: number;
  readonly questionAssets: number;
  readonly answerAssets: number;
  readonly otherAssets: number;
  readonly totalFiles: number;
  readonly uniqueUrls: number;
  readonly questionPapers: number;
  readonly answerPapers: number;
  readonly otherPapers: number;
  readonly uniquePapers: number;
  readonly sharedFiles: number;
  readonly sharedQuestionFiles: number;
}

export interface FrozenSelection {
  readonly recordIds: readonly string[];
  readonly snapshotId: string;
  readonly frozenAt: string;
  readonly shortNameVersion: string;
}

export class SelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SelectionError';
  }
}

export function expandExamQuery(value: string): readonly string[] {
  const key = compactKey(value);
  const expansions = SHORT_NAME_TABLE[key];
  if (expansions && expansions.length > 0) {
    return expansions.map((item) => compactKey(item));
  }
  return [key];
}

function withinYears(
  record: ExamRecord,
  yearStart?: number | null,
  yearEnd?: number | null,
): boolean {
  if (yearStart !== null && yearStart !== undefined && record.year < yearStart) {
    return false;
  }
  if (yearEnd !== null && yearEnd !== undefined && record.year > yearEnd) {
    return false;
  }
  return true;
}

function toKeySet(values: ReadonlySet<string> | null | undefined): Set<string> | null {
  if (values === null || values === undefined) {
    return null;
  }
  const result = new Set<string>();
  for (const v of values) {
    const k = compactKey(v);
    if (k) result.add(k);
  }
  return result;
}

function matchRecord(
  record: ExamRecord,
  examKeys: Set<string> | null,
  categoryKeys: Set<string> | null,
  subjectKeys: Set<string> | null,
  yearStart?: number | null,
  yearEnd?: number | null,
): boolean {
  if (!withinYears(record, yearStart, yearEnd)) {
    return false;
  }
  if (examKeys !== null) {
    const shortKey = record.examShortName ? compactKey(record.examShortName) : '';
    if (!examKeys.has(record.examNameKey) && !(shortKey && examKeys.has(shortKey))) {
      return false;
    }
  }
  if (categoryKeys !== null && !categoryKeys.has(record.categoryKey)) {
    return false;
  }
  if (subjectKeys !== null && !subjectKeys.has(record.subjectKey)) {
    return false;
  }
  return true;
}

function countByField(
  records: readonly ExamRecord[],
  field: 'examName' | 'category' | 'subject',
): Candidate[] {
  const map = new Map<string, { value: string; count: number }>();
  for (const r of records) {
    const value = r[field];
    const key =
      field === 'examName'
        ? r.examNameKey
        : field === 'category'
          ? r.categoryKey
          : r.subjectKey;
    const prev = map.get(key);
    if (prev) {
      prev.count += 1;
    } else {
      map.set(key, { value, count: 1 });
    }
  }
  return Array.from(map.entries())
    .sort((a, b) => {
      if (b[1].count !== a[1].count) {
        return b[1].count - a[1].count;
      }
      return a[1].value.localeCompare(b[1].value, 'zh-Hant');
    })
    .map(([key, item]) => ({ value: item.value, key, count: item.count }));
}

export function recordsMatchingKeywords(
  records: readonly ExamRecord[],
  keywords: { examName?: string; category?: string; subject?: string },
): ExamRecord[] {
  const examKw = compactKey(keywords.examName);
  const catKw = compactKey(keywords.category);
  const subKw = compactKey(keywords.subject);
  const examTerms = examKw ? expandExamQuery(keywords.examName ?? '') : [];

  return records.filter((record) => {
    if (examTerms.length > 0) {
      const hit = examTerms.some(
        (term) =>
          record.examNameKey.includes(term) ||
          (record.examShortName ? compactKey(record.examShortName).includes(term) : false),
      );
      if (!hit) return false;
    }
    if (catKw && !record.categoryKey.includes(catKw)) {
      return false;
    }
    if (subKw && !record.subjectKey.includes(subKw)) {
      return false;
    }
    return true;
  });
}

export function buildFacetedCandidates(
  records: readonly ExamRecord[],
  options: {
    selectedExams?: ReadonlySet<string> | null;
    selectedCategories?: ReadonlySet<string> | null;
    selectedSubjects?: ReadonlySet<string> | null;
    yearStart?: number | null;
    yearEnd?: number | null;
  } = {},
): CandidateSets {
  const examKeys = toKeySet(options.selectedExams);
  const catKeys = toKeySet(options.selectedCategories);
  const subKeys = toKeySet(options.selectedSubjects);

  const examsPool = records.filter((r) =>
    matchRecord(r, null, catKeys, subKeys, options.yearStart, options.yearEnd),
  );
  const catsPool = records.filter((r) =>
    matchRecord(r, examKeys, null, subKeys, options.yearStart, options.yearEnd),
  );
  const subsPool = records.filter((r) =>
    matchRecord(r, examKeys, catKeys, null, options.yearStart, options.yearEnd),
  );

  return {
    exams: countByField(examsPool, 'examName'),
    categories: countByField(catsPool, 'category'),
    subjects: countByField(subsPool, 'subject'),
  };
}

export function applyFacetedSelection(
  records: readonly ExamRecord[],
  options: {
    selectedExams?: ReadonlySet<string> | null;
    selectedCategories?: ReadonlySet<string> | null;
    selectedSubjects?: ReadonlySet<string> | null;
    yearStart?: number | null;
    yearEnd?: number | null;
  } = {},
): ExamRecord[] {
  const examKeys = toKeySet(options.selectedExams);
  const catKeys = toKeySet(options.selectedCategories);
  const subKeys = toKeySet(options.selectedSubjects);
  return records.filter((r) =>
    matchRecord(r, examKeys, catKeys, subKeys, options.yearStart, options.yearEnd),
  );
}

export function quickFilterCandidates(
  candidates: readonly Candidate[],
  keyword: string,
): Candidate[] {
  const kw = compactKey(keyword);
  if (!kw) return [...candidates];
  const terms = expandExamQuery(keyword);
  return candidates.filter(
    (c) => c.key.includes(kw) || terms.some((t) => c.key.includes(t)),
  );
}

export function sortRecords(
  records: readonly ExamRecord[],
  order: SortOrder = SortOrder.YEAR_THEN_EXAM,
): ExamRecord[] {
  return [...records].sort((a, b) => {
    if (order === SortOrder.YEAR_THEN_EXAM) {
      if (b.year !== a.year) return b.year - a.year;
      const examCmp = a.examName.localeCompare(b.examName, 'zh-Hant');
      if (examCmp !== 0) return examCmp;
    } else {
      const examCmp = a.examName.localeCompare(b.examName, 'zh-Hant');
      if (examCmp !== 0) return examCmp;
      if (b.year !== a.year) return b.year - a.year;
    }
    return a.recordId.localeCompare(b.recordId);
  });
}

export function computeSelectionStats(records: readonly ExamRecord[]): SelectionStats {
  const examSet = new Set<string>();
  const categorySet = new Set<string>();
  const urlSet = new Set<string>();
  const allPapers = new Set<string>();
  const qPapers = new Set<string>();
  const aPapers = new Set<string>();
  const oPapers = new Set<string>();

  let questionAssets = 0;
  let answerAssets = 0;
  let otherAssets = 0;

  for (const r of records) {
    examSet.add(r.examNameKey);
    categorySet.add(`${r.examNameKey}\0${r.categoryKey}`);
    for (const asset of r.assets) {
      urlSet.add(asset.url);
      const pKey = paperGroupKey(asset) ?? asset.assetId;
      allPapers.add(pKey);
      if (asset.role === AssetRole.QUESTION) {
        questionAssets += 1;
        qPapers.add(pKey);
      } else if (asset.role === AssetRole.CHOICE_ANSWER) {
        answerAssets += 1;
        aPapers.add(pKey);
      } else {
        otherAssets += 1;
        oPapers.add(pKey);
      }
    }
  }

  const totalFiles = questionAssets + answerAssets + otherAssets;
  const uniquePapers = allPapers.size;

  return {
    records: records.length,
    exams: examSet.size,
    categories: categorySet.size,
    questionAssets,
    answerAssets,
    otherAssets,
    totalFiles,
    uniqueUrls: urlSet.size,
    questionPapers: qPapers.size,
    answerPapers: aPapers.size,
    otherPapers: oPapers.size,
    uniquePapers,
    sharedFiles: Math.max(0, totalFiles - uniquePapers),
    sharedQuestionFiles: Math.max(0, questionAssets - qPapers.size),
  };
}

export function freezeSelection(
  records: readonly ExamRecord[],
  snapshotId: string,
): FrozenSelection {
  return {
    recordIds: records.map((r) => r.recordId),
    snapshotId,
    frozenAt: new Date().toISOString(),
    shortNameVersion: SHORT_NAME_VERSION,
  };
}

export function resolveFrozen(
  records: readonly ExamRecord[],
  frozen: FrozenSelection,
): ExamRecord[] {
  const index = new Map(records.map((r) => [r.recordId, r]));
  const missing: string[] = [];
  const resolved: ExamRecord[] = [];
  for (const id of frozen.recordIds) {
    const found = index.get(id);
    if (!found) {
      missing.push(id);
    } else {
      resolved.push(found);
    }
  }
  if (missing.length > 0) {
    throw new SelectionError(`快照中找不到凍結的紀錄：${missing.slice(0, 5).join(', ')}`);
  }
  return resolved;
}

export interface CommonSubjectPreset {
  readonly key: 'chinese' | 'law_knowledge' | 'civics' | 'english';
  readonly label: string;
  readonly serverKeyword: string;
  readonly description: string;
}

export const COMMON_SUBJECT_PRESETS: Record<CommonSubjectPreset['key'], CommonSubjectPreset> = {
  chinese: {
    key: 'chinese',
    label: '國文（含作文、公文與測驗）',
    serverKeyword: '國文',
    description:
      '涵蓋「國文」、「國文（作文與測驗）」、「國文（作文、公文與測驗）」等，自動排除「外國文」等子字串誤擊。',
  },
  law_knowledge: {
    key: 'law_knowledge',
    label: '法學知識與英文（含憲法、法學緒論、法學大意）',
    serverKeyword: '法學',
    description:
      '涵蓋「法學知識與英文（包括中華民國憲法、法學緒論、英文）」、「法學知識」、「法學大意」等，自動排除專業法規科目。',
  },
  civics: {
    key: 'civics',
    label: '公民與英文（含初等／五等公民）',
    serverKeyword: '公民',
    description:
      '涵蓋初等考試及五等特考之「公民與英文」、「公民」，自動排除其他含公民字樣的專業科目。',
  },
  english: {
    key: 'english',
    label: '英文／外國文(英文)（共同科目）',
    serverKeyword: '英文',
    description:
      '涵蓋「英文」、「外國文(英文)」、「憲法與英文」、「中華民國憲法與英文」，自動排除「輪機工程（包括…輪機英文）」等專業科目。',
  },
};

export function matchesCommonSubjectPreset(
  subject: string,
  presetKey: CommonSubjectPreset['key'],
): boolean {
  const key = compactKey(subject);
  if (!key) return false;
  switch (presetKey) {
    case 'chinese':
      return key.startsWith('國文');
    case 'law_knowledge':
      return (
        key.startsWith('法學知識') ||
        key === '法學大意' ||
        key === '法學緒論' ||
        key === '憲法與英文' ||
        key === '中華民國憲法與英文' ||
        key === '中華民國憲法'
      );
    case 'civics':
      return key === '公民與英文' || key === '公民' || key.startsWith('公民與英文(');
    case 'english':
      return (
        key === '英文' ||
        key.startsWith('英文(') ||
        key.startsWith('外國文(英文') ||
        key === '憲法與英文' ||
        key === '中華民國憲法與英文'
      );
  }
}

export function commonSubjectValues(
  records: readonly ExamRecord[],
  presetKey: CommonSubjectPreset['key'],
): Set<string> {
  const result = new Set<string>();
  for (const r of records) {
    if (matchesCommonSubjectPreset(r.subject, presetKey)) {
      result.add(r.subject);
    }
  }
  return result;
}
