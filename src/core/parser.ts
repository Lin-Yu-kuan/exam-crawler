/**
 * 考選部 HTML / ASP.NET WebForms 表單解析為資料模型（純邏輯，不做網路或檔案 I/O）。
 *
 * - 支援 Big5 / UTF-8 安全解碼。
 * - 處理瀏覽器 DOMParser 自動補齊 <tbody> 的外層 <tr> 遍歷，避免雙層表格重複計算。
 * - 同時支援 label+checkbox 與伺服端篩選時無 checkbox 之 span 類科列。
 * - 完整支援 t=Q（試題）、t=S（答案）、t=M（更正答案）、t=A/B（整場考試附件）。
 */

import {
  ASSET_ENDPOINT,
  AssetRole,
  AssetScope,
  type ExamAsset,
  type ExamRecord,
  type OfficialCounts,
  type ParsedCounts,
  type ParsedPage,
  ParseStatus,
  QuestionType,
  type SearchFormPage,
  type SelectOption,
  SOURCE_PAGE,
  type TypeEvidence,
  buildAssetId,
  buildExamAssetId,
  buildRecordId,
  compactKey,
  normalizeText,
} from './models';

export const TABLE_ID = 'ctl00_holderContent_tblExamQand';
export const STATS_ID = 'ctl00_holderContent_lblStatistics';
export const YEAR_START_CONTROL = 'ctl00$holderContent$wUctlExamYearStart$ddlExamYear';
export const YEAR_END_CONTROL = 'ctl00$holderContent$wUctlExamYearEnd$ddlExamYear';
export const EXAM_CODE_CONTROL = 'ctl00$holderContent$ddlExamCode';

export const RULE_VERSION = 'html-v1';

const STATS_PATTERN = /共\s*(\d+)\s*考試\s*(\d+)\s*類科\s*(\d+)\s*科目/;
const LIMIT_PATTERN = /大於\s*6000\s*筆/;
const NO_RESULT_TEXT = '查無結果';
const ERROR_TITLES = ['您所輸入的網址並不存在', '404'];
const CONTROL_PATTERN = /^ctl00\$holderContent\$chk_(\d{6})_(\d{3})(?:_([0-9A-Za-z]+))?$/;
const HREF_FORMAT_PATTERN = /\((Pdf|zip)檔\)/i;

const ROLE_BY_TYPE: Record<string, { role: AssetRole; scope: AssetScope }> = {
  Q: { role: AssetRole.QUESTION, scope: AssetScope.SUBJECT },
  S: { role: AssetRole.CHOICE_ANSWER, scope: AssetScope.SUBJECT },
  M: { role: AssetRole.CHOICE_ANSWER, scope: AssetScope.SUBJECT }, // 更正答案
  A: { role: AssetRole.CHOICE_ANSWER, scope: AssetScope.EXAM },
  B: { role: AssetRole.OTHER, scope: AssetScope.EXAM },
};

export function decodeHtmlBytes(
  buffer: ArrayBuffer | Uint8Array,
  contentType = '',
): { html: string; encoding: string } {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let declared = '';
  const headerMatch = /charset=["']?([\w-]+)/i.exec(contentType);
  if (headerMatch) {
    declared = headerMatch[1].toLowerCase();
  } else {
    const headBytes = bytes.subarray(0, Math.min(2048, bytes.length));
    const headAscii = new TextDecoder('latin1').decode(headBytes);
    const metaMatch = /charset=["']?([\w-]+)/i.exec(headAscii);
    if (metaMatch) {
      declared = metaMatch[1].toLowerCase();
    }
  }

  const candidates: string[] = [];
  for (const enc of [declared, 'utf-8', 'big5']) {
    if (enc && !candidates.includes(enc)) {
      candidates.push(enc);
    }
  }

  for (const enc of candidates) {
    try {
      const normalizedEnc = enc === 'cp950' ? 'big5' : enc;
      const decoder = new TextDecoder(normalizedEnc, { fatal: true });
      return { html: decoder.decode(bytes), encoding: normalizedEnc };
    } catch {
      continue;
    }
  }

  return {
    html: new TextDecoder('utf-8', { fatal: false }).decode(bytes),
    encoding: 'utf-8(replace)',
  };
}

function nowIso(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
}

function parseDocument(html: string): Document {
  const parser = new DOMParser();
  return parser.parseFromString(html, 'text/html');
}

function isErrorPage(doc: Document): boolean {
  const title = normalizeText(doc.title);
  return ERROR_TITLES.some((marker) => title.includes(marker));
}

function assetParams(href: string): Record<string, string> {
  const params: Record<string, string> = {};
  try {
    const parsed = new URL(href, ASSET_ENDPOINT);
    parsed.searchParams.forEach((value, key) => {
      if (!(key in params)) {
        params[key] = value;
      }
    });
  } catch {
    // 忽略異常 URL
  }
  return params;
}

function contentHint(anchor: Element, role: AssetRole): string | null {
  const title = anchor.getAttribute('title') ?? '';
  const match = HREF_FORMAT_PATTERN.exec(title);
  if (match) {
    return match[1].toLowerCase();
  }
  if (role === AssetRole.OTHER) {
    const href = anchor.getAttribute('href') ?? '';
    if (href.toLowerCase().endsWith('.zip')) {
      return 'zip';
    }
  }
  return null;
}

function evidenceForQuestion(hasAnswer: boolean): TypeEvidence {
  if (hasAnswer) {
    return {
      questionType: QuestionType.UNKNOWN,
      source: 'html:answer-link',
      reason: '同考科存在測驗答案連結，僅代表含測驗部分，無法區分純測驗或混合；須待 PDF 嗅探',
      ruleVersion: RULE_VERSION,
    };
  }
  return {
    questionType: QuestionType.UNKNOWN,
    source: 'html:no-answer-link',
    reason: '同考科無答案連結，不能推論為純申論；須待 PDF 嗅探',
    ruleVersion: RULE_VERSION,
  };
}

function evidenceForAnswer(): TypeEvidence {
  return {
    questionType: QuestionType.UNKNOWN,
    source: 'html:official-label',
    reason: '附件角色依官方標籤「答案」判定；不得暗示包含申論解答',
    ruleVersion: RULE_VERSION,
  };
}

function examNameFromLevel1(level1: Element): string {
  const cells = level1.querySelectorAll('td');
  for (const cell of cells) {
    if (cell.querySelector('a')) {
      continue;
    }
    const text = normalizeText(cell.textContent);
    if (text) {
      return text;
    }
  }
  return '';
}

function categoryText(level2: Element): { text: string; controlName: string | null } {
  const node = level2.querySelector('label') ?? level2.querySelector('span');
  let text = node ? normalizeText(node.textContent) : '';
  if (!text) {
    text = normalizeText(level2.textContent);
  }
  const box = level2.querySelector('input[type="checkbox"]');
  return { text, controlName: box?.getAttribute('name') ?? null };
}

function yearFromExamName(examName: string): number | null {
  const match = /^\s*(\d{2,3})\s*年/.exec(examName);
  return match ? Number.parseInt(match[1], 10) : null;
}

function officialCodes(
  controlName: string | null,
  params: Record<string, string>,
): { examCode: string | null; categoryCode: string | null; subjectCode: string | null } {
  if (controlName) {
    const match = CONTROL_PATTERN.exec(controlName);
    if (match) {
      return {
        examCode: match[1] ?? null,
        categoryCode: match[2] ?? null,
        subjectCode: match[3] ?? null,
      };
    }
  }
  return {
    examCode: params.code ?? null,
    categoryCode: params.c ?? null,
    subjectCode: params.s ?? null,
  };
}

function getDirectTableRows(table: Element): Element[] {
  const rows: Element[] = [];
  for (const child of Array.from(table.children)) {
    const tag = child.tagName.toUpperCase();
    if (tag === 'TR') {
      rows.push(child);
    } else if (tag === 'TBODY' || tag === 'THEAD' || tag === 'TFOOT') {
      for (const grand of Array.from(child.children)) {
        if (grand.tagName.toUpperCase() === 'TR') {
          rows.push(grand);
        }
      }
    }
  }
  return rows;
}

export function parseResultPage(
  html: string,
  options: { sourceUrl?: string; observedAt?: string } = {},
): ParsedPage {
  const sourceUrl = options.sourceUrl ?? SOURCE_PAGE;
  const observedAt = options.observedAt ?? nowIso();
  const doc = parseDocument(html);
  const warnings: string[] = [];

  const table = doc.getElementById(TABLE_ID);
  const statsEl = doc.getElementById(STATS_ID);
  const statsText = statsEl ? normalizeText(statsEl.textContent) : '';

  if (!table) {
    const status = isErrorPage(doc) ? ParseStatus.ERROR_PAGE : ParseStatus.STRUCTURE_CHANGED;
    if (statsText) {
      warnings.push(`缺少結果表格但仍有統計文字：${statsText}`);
    }
    return {
      status,
      records: [],
      examAssets: [],
      officialCounts: null,
      parsedCounts: { exams: 0, categories: 0, subjects: 0, duplicateRows: 0 },
      statsText,
      sourceUrl,
      observedAt,
      warnings,
    };
  }

  let officialCounts: OfficialCounts | null = null;
  let baseStatus = ParseStatus.OK;

  if (LIMIT_PATTERN.test(statsText)) {
    baseStatus = ParseStatus.LIMIT_EXCEEDED;
    warnings.push('官方回覆結果超過 6,000 筆上限，需縮小年度或條件');
  } else if (statsText.includes(NO_RESULT_TEXT)) {
    baseStatus = ParseStatus.NO_RESULT;
  } else {
    const match = STATS_PATTERN.exec(statsText);
    if (match) {
      officialCounts = {
        exams: Number.parseInt(match[1], 10),
        categories: Number.parseInt(match[2], 10),
        subjects: Number.parseInt(match[3], 10),
      };
    } else {
      baseStatus = ParseStatus.STRUCTURE_CHANGED;
      warnings.push(`統計文字格式無法辨識：${statsText || '（空白）'}`);
    }
  }

  const records: ExamRecord[] = [];
  const examAssets: ExamAsset[] = [];
  const examNames = new Set<string>();
  const categories = new Set<string>();
  let duplicateRows = 0;

  const recordIndex = new Map<string, number>();
  const seenExamAssets = new Set<string>();
  let currentExam = '';
  let currentExamCode: string | null = null;
  let currentCategory = '';
  let currentCategoryCode: string | null = null;

  for (const row of getDirectTableRows(table)) {
    const level1 = row.querySelector('td.level1');
    const level2 = row.querySelector('td.level2');
    const title = row.querySelector('label.exam-title');

    if (level1) {
      currentExam = examNameFromLevel1(level1);
      examNames.add(currentExam);
      currentExamCode = null;

      for (const anchor of Array.from(level1.querySelectorAll('a[href]'))) {
        const href = anchor.getAttribute('href') ?? '';
        const params = assetParams(href);
        const code = params.code ?? null;
        if (!currentExamCode && code) {
          currentExamCode = code;
        }
        const typeCode = params.t ?? '';
        const roleInfo = ROLE_BY_TYPE[typeCode];
        if (!roleInfo || !code) {
          continue;
        }
        const assetKey = `${code}|${typeCode}|${params.q ?? ''}`;
        if (seenExamAssets.has(assetKey)) {
          continue;
        }
        seenExamAssets.add(assetKey);
        examAssets.push({
          assetId: buildExamAssetId(code, typeCode, examAssets.length + 1),
          officialId: `moex:${code}:${typeCode}`,
          role: roleInfo.role,
          originalLabel: normalizeText(anchor.textContent),
          url: new URL(href, ASSET_ENDPOINT).toString(),
          observedAt,
          sourceVersion: null,
          evidence:
            roleInfo.role === AssetRole.CHOICE_ANSWER
              ? evidenceForAnswer()
              : {
                  questionType: QuestionType.UNKNOWN,
                  source: 'html:official-label',
                  reason: '考試層級附件（非 PDF 或不屬單一考科），不作為題型證據',
                  ruleVersion: RULE_VERSION,
                },
          scope: roleInfo.scope,
          contentHint: contentHint(anchor, roleInfo.role),
        });
      }
      continue;
    }

    if (level2) {
      const cat = categoryText(level2);
      currentCategory = cat.text;
      currentCategoryCode = officialCodes(cat.controlName, {}).categoryCode;
      categories.add(`${currentExam}\0${currentCategory}`);
      continue;
    }

    if (!title) {
      continue;
    }

    const subject = normalizeText(title.textContent);
    const box = row.querySelector('input[type="checkbox"]');
    const control = box?.getAttribute('name') ?? null;

    const anchors = Array.from(row.querySelectorAll('a[href]')).filter((a) =>
      (a.getAttribute('href') ?? '').includes('wHandExamQandA_File.ashx'),
    );
    const parsedLinks = anchors.map((anchor) => {
      const href = anchor.getAttribute('href') ?? '';
      return { href, params: assetParams(href), anchor };
    });

    const firstParams = parsedLinks.length > 0 ? parsedLinks[0].params : {};
    const codes = officialCodes(control, firstParams);
    const examCode = codes.examCode ?? currentExamCode;
    const categoryCode = codes.categoryCode ?? currentCategoryCode;
    const subjectCode = codes.subjectCode;

    const hasAnswer = parsedLinks.some((item) => item.params.t === 'S');
    const { recordId, officialId, idStrategy } = buildRecordId(
      examCode,
      categoryCode,
      subjectCode,
      currentExam,
      currentCategory,
      subject,
    );

    const assets: ExamAsset[] = [];
    const seenUrls = new Set<string>();
    const ordinalByType: Record<string, number> = {};

    for (const { href, params, anchor } of parsedLinks) {
      const typeCode = params.t ?? 'X';
      const roleInfo = ROLE_BY_TYPE[typeCode];
      let role: AssetRole;
      let scope: AssetScope;
      if (!roleInfo) {
        warnings.push(`未知附件型別 t=${JSON.stringify(typeCode)}（${subject}）`);
        role = AssetRole.OTHER;
        scope = AssetScope.SUBJECT;
      } else {
        role = roleInfo.role;
        scope = roleInfo.scope;
      }
      if (scope !== AssetScope.SUBJECT) {
        continue;
      }
      const url = new URL(href, ASSET_ENDPOINT).toString();
      if (seenUrls.has(url)) {
        continue;
      }
      seenUrls.add(url);
      ordinalByType[typeCode] = (ordinalByType[typeCode] ?? 0) + 1;
      const label =
        normalizeText(anchor.textContent) || (role === AssetRole.QUESTION ? '試題' : '答案');

      assets.push({
        assetId: buildAssetId(recordId, typeCode, ordinalByType[typeCode]),
        officialId:
          examCode && categoryCode && subjectCode
            ? `moex:${examCode}:${categoryCode}:${subjectCode}:${params.t ?? ''}${params.q ?? ''}`
            : null,
        role,
        originalLabel: label,
        url,
        observedAt,
        sourceVersion: null,
        evidence:
          role === AssetRole.QUESTION ? evidenceForQuestion(hasAnswer) : evidenceForAnswer(),
        scope,
        contentHint: contentHint(anchor, role),
      });
    }

    let year = yearFromExamName(currentExam);
    if (year === null) {
      warnings.push(`考試名稱無法取得民國年度：${currentExam || '（空白）'}`);
      if (baseStatus === ParseStatus.OK) {
        baseStatus = ParseStatus.STRUCTURE_CHANGED;
      }
      year = 0;
    }

    const existingIdx = recordIndex.get(recordId);
    if (existingIdx !== undefined) {
      duplicateRows += 1;
      const existing = records[existingIdx];
      const knownUrls = new Set(existing.assets.map((a) => a.url));
      const mergedAssets = [...existing.assets, ...assets.filter((a) => !knownUrls.has(a.url))];
      records[existingIdx] = { ...existing, assets: mergedAssets };
      continue;
    }

    const record: ExamRecord = {
      recordId,
      officialId,
      year,
      examName: currentExam,
      examShortName: null,
      category: currentCategory,
      subject,
      level: null,
      sourcePage: sourceUrl,
      assets,
      examNameKey: compactKey(currentExam),
      categoryKey: compactKey(currentCategory),
      subjectKey: compactKey(subject),
      observedAt,
      idStrategy,
    };
    recordIndex.set(recordId, records.length);
    records.push(record);
  }

  const parsedCounts: ParsedCounts = {
    exams: examNames.size,
    categories: categories.size,
    subjects: records.length,
    duplicateRows,
  };

  if (
    baseStatus === ParseStatus.OK &&
    parsedCounts.subjects === 0 &&
    (!officialCounts ||
      officialCounts.subjects > 0 ||
      officialCounts.categories > 0 ||
      officialCounts.exams > 0)
  ) {
    baseStatus = ParseStatus.STRUCTURE_CHANGED;
    warnings.push('結果表格存在但沒有任何考科列');
  } else if (baseStatus === ParseStatus.OK && officialCounts) {
    if (
      parsedCounts.exams !== officialCounts.exams ||
      parsedCounts.categories !== officialCounts.categories ||
      parsedCounts.subjects !== officialCounts.subjects
    ) {
      if (parsedCounts.duplicateRows > 0) {
        baseStatus = ParseStatus.INCOMPLETE;
        warnings.push(
          `重複列合併後筆數與統計不符：官方 ${officialCounts.exams}/${officialCounts.categories}/${officialCounts.subjects}；實際解析 ${parsedCounts.exams}/${parsedCounts.categories}/${parsedCounts.subjects}`,
        );
      } else {
        baseStatus = ParseStatus.OK_WITH_DIFF;
        warnings.push(
          `統計不符：官方 ${officialCounts.exams}/${officialCounts.categories}/${officialCounts.subjects}；實際解析 ${parsedCounts.exams}/${parsedCounts.categories}/${parsedCounts.subjects}`,
        );
      }
    }
  }

  if (baseStatus === ParseStatus.NO_RESULT && parsedCounts.subjects > 0) {
    baseStatus = ParseStatus.STRUCTURE_CHANGED;
    warnings.push('統計顯示查無結果，但表格仍有考科列');
  }

  return {
    status: baseStatus,
    records,
    examAssets,
    officialCounts,
    parsedCounts,
    statsText,
    sourceUrl,
    observedAt,
    warnings,
  };
}

export function parseSearchForm(html: string, baseUrl = SOURCE_PAGE): SearchFormPage {
  const doc = parseDocument(html);
  const form = doc.querySelector('form#aspnetForm') ?? doc.querySelector('form');

  const hiddenFields: Record<string, string> = {};
  const controlNames: string[] = [];
  const postbackTargets: string[] = [];
  const seenTargets = new Set<string>();
  const textFields: string[] = [];
  const selectValues: Record<string, string> = {};

  for (const el of Array.from(doc.querySelectorAll('input, select'))) {
    const name = el.getAttribute('name');
    if (!name) continue;
    controlNames.push(name);

    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      const type = (el.getAttribute('type') ?? '').toLowerCase();
      if (type === 'hidden') {
        hiddenFields[name] = el.getAttribute('value') ?? '';
      } else if (type === 'text') {
        textFields.push(name);
      }
    } else if (tag === 'select') {
      const options = Array.from(el.querySelectorAll('option'));
      const chosen = options.find((o) => o.hasAttribute('selected')) ?? options[0];
      selectValues[name] = chosen?.getAttribute('value') ?? '';
    }

    const onchange = (el.getAttribute('onchange') ?? '').replace(/\\/g, '');
    const regex = /__doPostBack\('([^']+)'/g;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(onchange)) !== null) {
      if (!seenTargets.has(m[1])) {
        seenTargets.add(m[1]);
        postbackTargets.push(m[1]);
      }
    }
  }

  const optionsOf = (control: string): SelectOption[] => {
    const select = Array.from(doc.querySelectorAll('select')).find(
      (s) => s.getAttribute('name') === control,
    );
    if (!select) return [];
    return Array.from(select.querySelectorAll('option')).map((o) => ({
      value: o.getAttribute('value') ?? '',
      text: normalizeText(o.textContent),
      selected: o.hasAttribute('selected'),
    }));
  };

  let action = baseUrl;
  const rawAction = form?.getAttribute('action');
  if (rawAction) {
    try {
      action = new URL(rawAction, baseUrl).toString();
    } catch {
      action = baseUrl;
    }
  }

  return {
    action,
    hiddenFields,
    yearOptions: optionsOf(YEAR_START_CONTROL),
    examOptions: optionsOf(EXAM_CODE_CONTROL),
    controlNames,
    postbackTargets,
    textFields,
    selectValues,
  };
}
