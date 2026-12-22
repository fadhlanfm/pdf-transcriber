import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  toAsciiDigits,
  stripHarakat,
  normalizeTocEntries,
  buildSafeFilename,
  getBookToc,
  extractSectionContent,
  extractMultiSectionContent,
  applyTocSelectionCascade,
} from '../server/toc.js';
import { getBookMeta } from '../server/store.js';

test('toAsciiDigits converts Arabic-Indic and Eastern Arabic digits', () => {
  assert.equal(toAsciiDigits('٠١٢٣٤٥٦٧٨٩'), '0123456789');
  assert.equal(toAsciiDigits('۰۱۲۳۴۵۶۷۸۹'), '0123456789');
  assert.equal(toAsciiDigits('صفحة ٢٧٩ من ٢٨٤'), 'صفحة 279 من 284');
  assert.equal(toAsciiDigits(''), '');
  assert.equal(toAsciiDigits(null), '');
});

test('stripHarakat removes tashkeel, tatweel, and BOM while keeping base letters', () => {
  assert.equal(stripHarakat('\uFEFFالمُقَدِّمَةُ الأُولَى'), 'المقدمة الأولى');
  assert.equal(stripHarakat('التَّفَرُّقِـــ'), 'التفرق');
  assert.equal(stripHarakat('Bab 1: Pendahuluan'), 'Bab 1: Pendahuluan');
});

test('normalizeTocEntries assigns IDs, parentId, and accurate endPage ranges', () => {
  const raw = [
    { title: 'Bab 1', level: 1, startPage: 1 },
    { title: 'Sub 1.1', level: 2, startPage: 1 },
    { title: 'Sub 1.2', level: 2, startPage: 3 },
    { title: 'Sub 1.3', level: 2, startPage: 3 },
    { title: 'Bab 2', level: 1, startPage: 6 },
    { title: 'Sub 2.1', level: 2, startPage: 7 },
  ];
  const items = normalizeTocEntries(raw, 10);

  assert.equal(items.length, 6);
  assert.equal(items[0].id, 'bab_1');
  assert.equal(items[0].parentId, null);
  assert.equal(items[0].endPage, 5);

  // Adjacent sub-bab starting on same page stops at startPage
  assert.equal(items[1].id, 'bab_1_sub_1');
  assert.equal(items[1].parentId, 'bab_1');
  assert.equal(items[1].endPage, 2);

  assert.equal(items[2].id, 'bab_1_sub_2');
  assert.equal(items[2].endPage, 3);

  assert.equal(items[3].id, 'bab_1_sub_3');
  assert.equal(items[3].endPage, 5);

  assert.equal(items[4].id, 'bab_2');
  assert.equal(items[4].endPage, 10);

  assert.equal(items[5].id, 'bab_2_sub_1');
  assert.equal(items[5].parentId, 'bab_2');
  assert.equal(items[5].endPage, 10);
});

test('normalizeTocEntries respects manualEndPage lock', () => {
  const items = normalizeTocEntries(
    [
      { title: 'Bab 1', level: 1, startPage: 1, endPage: 4, manualEndPage: true },
      { title: 'Bab 2', level: 1, startPage: 10 },
    ],
    20
  );
  assert.equal(items[0].endPage, 4);
  assert.equal(items[1].endPage, 20);
});

test('buildSafeFilename preserves Arabic text and strips invalid characters', () => {
  const name = buildSafeFilename('مقدمات في الفرق', 'المقدمة الأولى: التعريف بالفرق/الافتراق?', 'txt');
  assert.ok(name.endsWith('.txt'));
  assert.ok(!/[<>:"/\\|?*]/.test(name));
  assert.ok(name.includes('مقدمات'));

  const mdName = buildSafeFilename('Kitab Test', 'Bab 1', 'md');
  assert.ok(mdName.endsWith('.md'));
});

test('Sample book TOC has no running-header leaks and valid section extraction', (t) => {
  const bookId = 'book_1797897764049_fa8af1';
  const meta = getBookMeta(bookId);
  if (!meta) return t.skip('Sample book not present locally');

  const toc = getBookToc(bookId);
  if (!toc || !toc.items?.length) return t.skip('toc.json not generated yet');

  const headerLeaks = toc.items.filter((x) =>
    stripHarakat(x.title).includes('مقدمات في الفرق والافتراق')
  );
  assert.equal(headerLeaks.length, 0, `Unexpected running header leak: ${headerLeaks.map((x) => x.id).join(', ')}`);

  const bab2 = toc.items.find((x) => x.id === 'bab_2');
  assert.ok(bab2, 'bab_2 missing');
  const txtWithHeaders = extractSectionContent(bookId, bab2, meta.totalPages, {
    includeHeaders: true,
    format: 'txt',
  });
  const txtPlain = extractSectionContent(bookId, bab2, meta.totalPages, {
    includeHeaders: false,
    format: 'txt',
  });
  const md = extractSectionContent(bookId, bab2, meta.totalPages, {
    includeHeaders: true,
    format: 'md',
  });

  assert.equal(txtWithHeaders.stats.totalPages, bab2.endPage - bab2.startPage + 1);
  assert.ok(txtWithHeaders.stats.words > 1000);
  assert.ok(txtWithHeaders.text.includes('=============================='));
  assert.ok(!txtPlain.text.includes('=============================='));
  assert.ok(md.text.startsWith('# '));
});

test('extractMultiSectionContent combines multiple bab/sub-bab and deduplicates overlapping pages', (t) => {
  const bookId = 'book_1797897764049_fa8af1';
  const meta = getBookMeta(bookId);
  if (!meta) return t.skip('Sample book not present locally');

  const toc = getBookToc(bookId);
  if (!toc?.items?.length) return t.skip('toc.json not generated yet');

  const bab1 = toc.items.find((x) => x.id === 'bab_1');
  const bab2 = toc.items.find((x) => x.id === 'bab_2');
  const bab2Sub1 = toc.items.find((x) => x.id === 'bab_2_sub_1');
  assert.ok(bab1 && bab2 && bab2Sub1);

  // Select out of order + overlapping child bab2Sub1 inside bab2
  const multi = extractMultiSectionContent(bookId, [bab2, bab1, bab2Sub1], meta.totalPages, {
    includeHeaders: true,
    format: 'txt',
  });

  assert.equal(multi.stats.selectedCount, 3);
  // bab1 (6 pages) + bab2 (8 pages) = 14 unique pages (bab2Sub1 on p.11 is deduplicated)
  assert.equal(multi.stats.totalPages, 14);
  // bab1 should appear before bab2 even though passed second
  assert.ok(multi.text.indexOf(bab1.title) < multi.text.indexOf(bab2.title));

  const multiPlain = extractMultiSectionContent(bookId, [bab2Sub1, bab1], meta.totalPages, {
    includeHeaders: false,
    format: 'txt',
  });
  assert.ok(!multiPlain.text.includes('=============================='));
  assert.ok(multiPlain.stats.words > 500);
});

test('applyTocSelectionCascade checks/unchecks child sub-babs and auto-unchecks parent bab', () => {
  const items = [
    { id: 'bab_1', level: 1, parentId: null },
    { id: 'bab_1_sub_1', level: 2, parentId: 'bab_1' },
    { id: 'bab_1_sub_2', level: 2, parentId: 'bab_1' },
    { id: 'bab_2', level: 1, parentId: null },
    { id: 'bab_2_sub_1', level: 2, parentId: 'bab_2' },
  ];

  // 1. Checking bab_1 checks bab_1 + all its sub-babs
  let sel = applyTocSelectionCascade(items, new Set(), 'bab_1', true);
  assert.deepEqual([...sel].sort(), ['bab_1', 'bab_1_sub_1', 'bab_1_sub_2']);

  // 2. Unchecking one sub-bab unchecks parent bab_1 automatically, keeps sibling checked
  sel = applyTocSelectionCascade(items, sel, 'bab_1_sub_1', false);
  assert.deepEqual([...sel].sort(), ['bab_1_sub_2']);

  // 3. Re-checking the missing sub-bab re-checks parent bab_1 automatically
  sel = applyTocSelectionCascade(items, sel, 'bab_1_sub_1', true);
  assert.deepEqual([...sel].sort(), ['bab_1', 'bab_1_sub_1', 'bab_1_sub_2']);

  // 4. Unchecking bab_1 unchecks bab_1 + all its sub-babs
  sel = applyTocSelectionCascade(items, sel, 'bab_1', false);
  assert.deepEqual([...sel], []);

  // 5. Checking a single sub-bab of a multi-child bab selects only that sub-bab
  sel = applyTocSelectionCascade(items, new Set(), 'bab_1_sub_2', true);
  assert.deepEqual([...sel], ['bab_1_sub_2']);
});
