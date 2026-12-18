/**
 * 歸檔路徑計算、模板驗證、非法字元清理、UTF-8 位元組安全截斷與碰撞消歧（純函式）。
 */

import {
  AssetRole,
  type ExamAsset,
  type ExamRecord,
  QuestionType,
  paperGroupKey,
  stableHash,
} from './models';

export enum PathMode {
  A = 'A 依科目',
  B = 'B 依年度考試',
  C = 'C 平鋪',
  D = 'D 自訂',
}

export const DEFAULT_TEMPLATES: Record<'A' | 'B' | 'C', string> = {
  A: '{科目}/{年度}_{考試名稱}_{類科}_{題型}.pdf',
  B: '{年度}/{考試名稱}_{類科}/{科目}_{題型}.pdf',
  C: '{年度}_{考試名稱}_{類科}_{科目}_{題型}.pdf',
};

export const ALLOWED_VARIABLES = new Set([
  '年度',
  '年度標籤',
  '考試名稱',
  '考試簡稱',
  '類科',
  '科目',
  '等別',
  '題型類別',
  '題型',
]);

export const FILENAME_TYPE_TOKENS: Record<QuestionType, string> = {
  [QuestionType.ESSAY]: '申論試題',
  [QuestionType.CHOICE]: '測驗試題',
  [QuestionType.MIXED]: '混合試題',
  [QuestionType.UNKNOWN]: '試題',
};

export const ANSWER_TOKEN = '測驗答案';
export const MISSING_LEVEL = '等別未確認';

const ILLEGAL_CHARS_RE = /[<>:"/\\|?*]/g;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F]/g;
const WHITESPACE_RE = /\s+/g;
const PLACEHOLDER_RE = /\{([^{}]*)\}/g;

const RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export const DEFAULT_MAX_SEGMENT_LENGTH = 100;
export const DEFAULT_MAX_SEGMENT_BYTES = 200;
export const DEFAULT_MAX_TOTAL_LENGTH = 240;

const utf8Encoder = new TextEncoder();
function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export class PathBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathBuildError';
  }
}

export class TemplateError extends PathBuildError {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateError';
  }
}

export class PathEscapeError extends PathBuildError {
  constructor(message: string) {
    super(message);
    this.name = 'PathEscapeError';
  }
}

export interface PlannedFile {
  readonly recordId: string;
  readonly assetId: string;
  readonly role: AssetRole;
  readonly questionType: QuestionType;
  readonly relativePath: string;
  readonly isProvisional: boolean;
  readonly disambiguated: boolean;
}

export interface PathPlan {
  readonly root: string;
  readonly template: string;
  readonly files: readonly PlannedFile[];
  readonly warnings: readonly string[];
}

export function resolveTemplate(mode: PathMode, customTemplate?: string): string {
  switch (mode) {
    case PathMode.A:
      return DEFAULT_TEMPLATES.A;
    case PathMode.B:
      return DEFAULT_TEMPLATES.B;
    case PathMode.C:
      return DEFAULT_TEMPLATES.C;
    case PathMode.D:
      return validateTemplate(customTemplate ?? '');
  }
}

export function validateTemplate(template: string): string {
  if (!template || !template.trim()) {
    throw new TemplateError('模板不可為空');
  }
  if (template.includes('\\')) {
    throw new TemplateError('模板請使用「/」作為目錄分隔符，不可使用反斜線');
  }
  if (/^[A-Za-z]:/.test(template)) {
    throw new TemplateError('模板不可使用磁碟機代號（絕對路徑）');
  }
  if (template.includes('\0')) {
    throw new TemplateError('模板含有控制字元');
  }
  if (!template.toLowerCase().endsWith('.pdf')) {
    throw new TemplateError('模板必須以 .pdf 結尾');
  }

  const segments = template.split('/');
  if (segments.some((s) => s === '')) {
    throw new TemplateError('模板含有空目錄段（連續斜線或開頭／結尾斜線）');
  }
  if (segments.some((s) => s === '.' || s === '..')) {
    throw new TemplateError('模板不可包含「.」或「..」目錄段');
  }

  const filename = segments[segments.length - 1];
  if (!/\{題型\}\.pdf$/i.test(filename)) {
    throw new TemplateError('模板檔名必須以「{題型}.pdf」作結尾');
  }

  const sanitized = template.replace(PLACEHOLDER_RE, 'X');
  if (sanitized.includes('{') || sanitized.includes('}')) {
    throw new TemplateError('模板含未配對的大括號');
  }

  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const varName = match[1];
    if (!ALLOWED_VARIABLES.has(varName)) {
      throw new TemplateError(`模板含未知或不允許的變數：{${varName}}`);
    }
  }
  return template;
}

function truncateBody(body: string, keepChars: number, keepBytes: number): string {
  if (keepChars <= 0 || keepBytes <= 0) return '';
  let kept = '';
  let usedChars = 0;
  let usedBytes = 0;
  for (const ch of body) {
    if (usedChars >= keepChars) break;
    const b = utf8ByteLength(ch);
    if (usedBytes + b > keepBytes) break;
    kept += ch;
    usedChars += 1;
    usedBytes += b;
  }
  return kept;
}

function truncateSegment(
  text: string,
  token: string,
  maxChars: number,
  maxBytes: number,
  context: string,
): string {
  const suffix = text.toLowerCase().endsWith('.pdf') ? '.pdf' : '';
  const stem = suffix ? text.slice(0, -suffix.length) : text;

  const parts = stem.split('_');
  let tail = '';
  if (parts.length >= 2) {
    const tailParts: string[] = [];
    let tailBytes = 0;
    for (let i = parts.length - 1; i >= 1; i--) {
      const seg = `_${parts[i]}`;
      const segBytes = utf8ByteLength(seg);
      if (tailBytes + segBytes <= 60) {
        tailParts.unshift(parts[i]);
        tailBytes += segBytes;
      } else {
        break;
      }
    }
    if (tailParts.length > 0) {
      tail = `_${tailParts.join('_')}`;
    }
  }

  let head = tail ? stem.slice(0, stem.length - tail.length) : stem;
  const middleTag = `_${token}`;
  let fixedBytes =
    utf8ByteLength(middleTag) + utf8ByteLength(tail) + utf8ByteLength(suffix);
  let availBytes = maxBytes - fixedBytes;
  let availChars = maxChars - middleTag.length - tail.length - suffix.length;

  if (availBytes < 3 || availChars < 1) {
    tail = '';
    fixedBytes = utf8ByteLength(middleTag) + utf8ByteLength(suffix);
    availBytes = maxBytes - fixedBytes;
    availChars = maxChars - middleTag.length - suffix.length;
    head = stem;
  }

  if (availBytes < 1 || availChars < 1) {
    throw new PathBuildError(`名稱過長且位元組上限過小，無法安全縮短：${context || text}`);
  }

  const keptHead = truncateBody(head, availChars, availBytes).replace(/[_ ]+$/, '');
  return `${keptHead}${middleTag}${tail}${suffix}`;
}

export function sanitizeSegment(
  value: string,
  options: { maxLength?: number; maxBytes?: number; context?: string } = {},
): string {
  const maxLength = options.maxLength ?? DEFAULT_MAX_SEGMENT_LENGTH;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SEGMENT_BYTES;
  const context = options.context ?? '';

  let text = (value ?? '').normalize('NFKC');
  text = text.replace(CONTROL_CHARS_RE, '');
  text = text.replace(ILLEGAL_CHARS_RE, '_');
  text = text.replace(WHITESPACE_RE, ' ').trim();
  text = text.replace(/^[ .]+|[ .]+$/g, '');

  if (!text) {
    throw new PathBuildError(`清理後名稱為空：${context || value}`);
  }

  const stem = text.split('.')[0].toUpperCase();
  if (RESERVED_NAMES.has(stem)) {
    text = `_${text}`;
  }

  if (text.length > maxLength || utf8ByteLength(text) > maxBytes) {
    const token = stableHash(value, 6);
    text = truncateSegment(text, token, maxLength, maxBytes, context || value);
  }

  if (!text) {
    throw new PathBuildError(`清理後名稱為空：${context || value}`);
  }
  return text;
}

export function simplifyExamName(examName: string, category = ''): string {
  if (!examName || examName.length <= 30) {
    return examName;
  }
  const parts = examName
    .split(/[、及]/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) {
    return examName;
  }

  const yearMatch = /^(\d{2,3}年)/.exec(examName);
  const yearPrefix = yearMatch ? yearMatch[1] : '';

  const tokens = (category ?? '')
    .split(/[_（）()\s/]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const kws = new Set<string>();
  for (const t of tokens) {
    let tClean = t.replace(
      /(?:高員)?(?:[一二三四五]等|高考(?:[一二三]級)?|普考|初等)(?:考試)?/g,
      '',
    );
    for (const term of ['特種考試', '特考', '考試', '人員', '業務', '類科', '組', '官']) {
      tClean = tClean.replaceAll(term, '');
    }
    if (tClean.length >= 2) kws.add(tClean);
    if (t.length >= 2) {
      kws.add(t.slice(0, 2));
      kws.add(t.slice(0, 4));
    }
  }

  const sortedKws = Array.from(kws).sort((a, b) => b.length - a.length);
  let matched: string | null = null;
  for (const kw of sortedKws) {
    for (const part of parts) {
      const cleanPart = part.replace(/^\d{2,3}年/, '');
      if (cleanPart.includes(kw)) {
        matched = part;
        break;
      }
    }
    if (matched) break;
  }

  if (matched) {
    if (yearPrefix && !matched.startsWith(yearPrefix)) {
      return `${yearPrefix}${matched}`;
    }
    return matched;
  }

  const firstClean = parts[0].replace(/考試$/, '');
  return `${firstClean}等考試`;
}

function buildVariableMap(
  record: ExamRecord,
  asset: ExamAsset,
  assetType: QuestionType,
  recordType: QuestionType,
): Record<string, string> {
  const isAnswer = asset.role === AssetRole.CHOICE_ANSWER;
  const typeToken = isAnswer ? ANSWER_TOKEN : FILENAME_TYPE_TOKENS[assetType];
  const simplifiedExam = simplifyExamName(record.examName, record.category);
  return {
    年度: record.year ? String(record.year) : '',
    年度標籤: record.year ? `${record.year}年` : '',
    考試名稱: simplifiedExam,
    考試簡稱: record.examShortName ?? simplifiedExam,
    類科: record.category,
    科目: record.subject,
    等別: record.level ?? MISSING_LEVEL,
    題型類別: isAnswer ? recordType : assetType,
    題型: typeToken,
  };
}

function renderSegments(template: string, variables: Record<string, string>, maxSegment: number): string[] {
  return template.split('/').map((rawSegment, idx) => {
    const substituted = rawSegment.replace(PLACEHOLDER_RE, (_, name: string) => variables[name] ?? '');
    return sanitizeSegment(substituted, {
      maxLength: maxSegment,
      context: `第 ${idx + 1} 段：${rawSegment}`,
    });
  });
}

function withShortId(segments: string[], shortId: string, typeToken: string): string[] {
  const result = [...segments];
  const filename = result[result.length - 1];
  const stem = filename.slice(0, -4);
  const suffix = filename.slice(-4);
  const tokenIdx = stem.lastIndexOf(typeToken);
  if (tokenIdx >= 0) {
    result[result.length - 1] = `${stem.slice(0, tokenIdx)}${shortId}_${stem.slice(tokenIdx)}${suffix}`;
  } else {
    result[result.length - 1] = `${stem}_${shortId}${suffix}`;
  }
  return result;
}

export function withVersionHashSuffix(relativePath: string, sha256: string): string {
  const tag = sha256.slice(0, 8);
  if (relativePath.toLowerCase().endsWith('.pdf')) {
    return `${relativePath.slice(0, -4)}_v${tag}.pdf`;
  }
  return `${relativePath}_v${tag}`;
}

export function normalizeRelativePath(relativePath: string): string {
  const cleaned = relativePath.replace(/\\/g, '/').trim();
  if (!cleaned || cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) {
    throw new PathEscapeError(`不合法的相對路徑：${relativePath}`);
  }
  const parts = cleaned.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new PathEscapeError(`路徑不可包含空段或跳層符號：${relativePath}`);
    }
  }
  return parts.join('/');
}

function collisionKey(relativePath: string): string {
  return relativePath.normalize('NFKC').toLowerCase();
}

export function determineRecordQuestionType(
  record: ExamRecord,
  knownTypes?: ReadonlyMap<string, QuestionType>,
): QuestionType {
  const questionAssets = record.assets.filter((a) => a.role === AssetRole.QUESTION);
  const types = new Set<QuestionType>();
  for (const a of questionAssets) {
    const t = knownTypes?.get(a.assetId) ?? a.evidence.questionType;
    if (t !== QuestionType.UNKNOWN) {
      types.add(t);
    }
  }
  if (types.size === 1) {
    return Array.from(types)[0];
  }
  return QuestionType.UNKNOWN;
}

export function buildPathPlan(
  records: readonly ExamRecord[],
  options: {
    root: string;
    template: string;
    knownTypes?: ReadonlyMap<string, QuestionType>;
    maxSegment?: number;
  },
): PathPlan {
  const template = validateTemplate(options.template);
  const maxSegment = options.maxSegment ?? DEFAULT_MAX_SEGMENT_LENGTH;
  const warnings: string[] = [];
  const planned: PlannedFile[] = [];
  const usedPaths = new Set<string>();

  for (const record of records) {
    const recordType = determineRecordQuestionType(record, options.knownTypes);
    const pdfAssets = record.assets.filter(
      (a) => a.role === AssetRole.QUESTION || a.role === AssetRole.CHOICE_ANSWER,
    );

    const roleCounts = new Map<AssetRole, number>();
    for (const a of pdfAssets) {
      roleCounts.set(a.role, (roleCounts.get(a.role) ?? 0) + 1);
    }

    for (const asset of pdfAssets) {
      const assetType =
        options.knownTypes?.get(asset.assetId) ?? asset.evidence.questionType;
      const vars = buildVariableMap(record, asset, assetType, recordType);
      let segments = renderSegments(template, vars, maxSegment);
      let disambiguated = false;

      // 同考科同角色多附件（如拆卷或原答案＋更正答案 t=M）強制加短 ID 消歧
      if ((roleCounts.get(asset.role) ?? 0) > 1) {
        const shortId = stableHash(asset.assetId, 6);
        segments = withShortId(segments, shortId, vars['題型']);
        disambiguated = true;
      }

      let relPath = normalizeRelativePath(segments.join('/'));
      let key = collisionKey(relPath);
      if (usedPaths.has(key)) {
        const shortId = stableHash(asset.assetId, 8);
        segments = withShortId(segments, shortId, vars['題型']);
        relPath = normalizeRelativePath(segments.join('/'));
        key = collisionKey(relPath);
        disambiguated = true;
      }

      if (relPath.length > DEFAULT_MAX_TOTAL_LENGTH) {
        warnings.push(`路徑較長（${relPath.length} 字元）：${relPath}`);
      }

      usedPaths.add(key);
      const isProvisional =
        asset.role === AssetRole.QUESTION && assetType === QuestionType.UNKNOWN;

      planned.push({
        recordId: record.recordId,
        assetId: asset.assetId,
        role: asset.role,
        questionType: assetType,
        relativePath: relPath,
        isProvisional,
        disambiguated,
      });
    }
  }

  return {
    root: options.root,
    template,
    files: planned,
    warnings,
  };
}

export function collapseSharedPaperPaths(
  plan: PathPlan,
  records: readonly ExamRecord[],
): PathPlan {
  const assetIndex = new Map<string, ExamAsset>();
  for (const r of records) {
    for (const a of r.assets) {
      assetIndex.set(a.assetId, a);
    }
  }

  const seenGroups = new Set<string>();
  const kept: PlannedFile[] = [];
  let collapsedCount = 0;

  for (const item of plan.files) {
    const asset = assetIndex.get(item.assetId);
    const gKey = asset ? paperGroupKey(asset) : null;
    if (gKey) {
      if (seenGroups.has(gKey)) {
        collapsedCount += 1;
        continue;
      }
      seenGroups.add(gKey);
    }
    kept.push(item);
  }

  const warnings = [...plan.warnings];
  if (collapsedCount > 0) {
    warnings.unshift(
      `已啟用試卷層級去重：跨類科共用之 ${collapsedCount} 份重複附件將自動共用代表檔案，實際僅建立 ${kept.length} 份 PDF`,
    );
  }

  return {
    ...plan,
    files: kept,
    warnings,
  };
}
