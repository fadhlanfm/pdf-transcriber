import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseTxtIntoPages, createBookFromTxt } from '../server/txtImporter.js';
import { getBookDir, getPageData, deleteBook } from '../server/store.js';
import { extractSectionContent, extractMultiSectionContent } from '../server/toc.js';

test('parseTxtIntoPages parses dashed page markers and strips section banners', () => {
  const raw = `\uFEFF---------- صفحة 1 ----------\r\nمقدمة الكتاب\r\n\r\n==============================\r\nالمُقَدِّمَةُ الأُولَى\r\n(باب / فصل • صفحة 2–3)\r\n==============================\r\n\r\n---------- صفحة 2 ----------\r\nالفصل الأول\r\nنص الفصل الأول`;
  const pages = parseTxtIntoPages(raw);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].page, 1);
  assert.equal(pages[0].text, 'مقدمة الكتاب');
  assert.ok(!pages[0].text.includes('=============================='));
  assert.equal(pages[1].page, 2);
  assert.ok(pages[1].text.includes('الفصل الأول'));
});

test('parseTxtIntoPages supports ===, markdown ###, and Arabic-Indic digits', () => {
  const raw = `========== صفحة ١ ==========\nالصفحة الأولى\n\n### صفحة ٢\nالصفحة الثانية`;
  const pages = parseTxtIntoPages(raw);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].page, 1);
  assert.equal(pages[0].text, 'الصفحة الأولى');
  assert.equal(pages[1].page, 2);
  assert.equal(pages[1].text, 'الصفحة الثانية');
});

test('parseTxtIntoPages chunks plain text without page markers at paragraph boundaries', () => {
  const para = 'فقرة عربية للاختبار. '.repeat(80).trim();
  const raw = `${para}\n\n${para}\n\n${para}`;
  const pages = parseTxtIntoPages(raw);
  assert.ok(pages.length >= 2);
  assert.equal(pages[0].page, 1);
  assert.ok(pages[0].text.includes('فقرة عربية'));
});

test('parseTxtIntoPages returns empty array for blank input', () => {
  assert.deepEqual(parseTxtIntoPages('   \n\r\n  '), []);
});

test('createBookFromTxt builds full navigable book with TOC, verbatim pages, and multi-select export', async () => {
  const sampleTxt = `
---------- صفحة 1 ----------
مقدمة :
الحمد لله رب العالمين والصلاة والسلام على رسول الله.

---------- صفحة 2 ----------
الفصل الأول
الفرق والتيارات الرافضة
تمهيد قصير للفصل الأول.

---------- صفحة 3 ----------
المبحث الأول
تعريف الرافضة لغة واصطلاحاً
المطلب الأول : تعريف الرافضة لغة :
الرافضة في اللغة مشتقة من الرفض وهو الترك.

---------- صفحة 4 ----------
المطلب الثاني : تعريف الرافضة اصطلاحاً :
طائفة ذات آراء اعتقادية معروفة.

---------- صفحة 5 ----------
الخاتمة
الحمد لله الذي بنعمته تتم الصالحات.

---------- صفحة 6 ----------
فهرس الموضوعات
الفصل الأول
المبحث الأول
المطلب الأول
`;

  const { book, toc } = await createBookFromTxt({
    title: 'Uji Import TXT',
    originalFilename: 'uji_import.txt',
    rawText: sampleTxt,
  });

  try {
    assert.equal(book.sourceType, 'txt');
    assert.equal(book.status, 'completed');
    assert.equal(book.totalPages, 6);
    assert.equal(book.stats.completed, 6);
    assert.ok(fs.existsSync(getBookDir(book.id)));

    // Verify page content stored verbatim
    assert.ok(getPageData(book.id, 3).text.includes('المطلب الأول'));

    // Verify TOC detected headings & stopped at back-of-book fihris (no duplicates)
    assert.equal(toc.source, 'headings');
    assert.ok(toc.items.length >= 4);
    const fihrisEntries = toc.items.filter((x) => x.title.includes('فهرس الموضوعات'));
    assert.equal(fihrisEntries.length, 1);
    const duplicateMabhath = toc.items.filter((x) => x.title.includes('المبحث الأول'));
    assert.equal(duplicateMabhath.length, 1);

    // Verify single & multi section extraction preserve verbatim content
    const first = toc.items[0];
    const single = extractSectionContent(book.id, first, book.totalPages, {
      includeHeaders: false,
      format: 'txt',
    });
    assert.ok(single.text.includes('الحمد لله'));

    const multi = extractMultiSectionContent(book.id, toc.items.slice(0, 2), book.totalPages, {
      includeHeaders: true,
      format: 'md',
    });
    assert.ok(multi.text.includes('# '));
    assert.equal(multi.stats.selectedCount, 2);
  } finally {
    deleteBook(book.id);
  }
});
