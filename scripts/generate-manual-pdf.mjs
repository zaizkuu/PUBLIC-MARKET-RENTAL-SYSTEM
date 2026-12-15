/**
 * generate-manual-pdf.mjs
 * Renders docs/manual.html into the printed, book-bound operator's manual.
 *
 * The HTML is the single source. For print, docs/manual-book.css is laid
 * over it and the page is rearranged in the browser before printing:
 *
 *   - a front cover, a blank inside cover and a back cover;
 *   - each part gets an opening page, each chapter starts on a right-hand
 *     page, and a chapter's running head names it;
 *   - the table of contents is rebuilt from the headings, with page numbers.
 *
 * Page numbers come from a first, throw-away print: every contents entry is a
 * link, and the page each link lands on is read back from that PDF with
 * pdf-lib. The second print fills the numbers in. Both prints lay out
 * identically, because the numbers' space is reserved in the first.
 *
 * Usage:  node scripts/generate-manual-pdf.mjs            (user manual)
 *         node scripts/generate-manual-pdf.mjs install    (installation manual)
 *         node scripts/generate-manual-pdf.mjs short      (concise user manual)
 *         node scripts/generate-manual-pdf.mjs install-short (concise installation manual)
 *         (set PUPPETEER_EXECUTABLE_PATH to use a Chrome already installed)
 * Output: docs/PMRMS_User_Manual.pdf or docs/PMRMS_Installation_Manual.pdf
 */

import puppeteer from 'puppeteer';
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFRef, PDFString, PDFHexString } from 'pdf-lib';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const cssPath = path.join(projectRoot, 'docs', 'manual-book.css');

/* The two books share one layout. `node … install` prints the Installation
   Manual; with no argument the Operator's User Manual is printed. */
const DOCS = {
  user: {
    html: 'manual.html',
    out: 'PMRMS_User_Manual.pdf',
    title: 'Tanauan Public Market Rental Monitoring System — Operator’s User Manual',
    subject: 'Bound edition, version 3.0, for system version 0.4.0',
    edition: 'Bound edition &nbsp;·&nbsp; <b>System version 0.4.0</b>',
    short: 'Operator’s User Manual',
    code: 'PMRMS-UM-001 · Version 3.0',
    blurb: 'The complete operating reference for the Public Market Rental Monitoring System: stalls, tenants and rent, applicants, utility billing, violations, reports and the market floor plan, for every officer of the Market Office.',
    meta: 'Operator&rsquo;s User Manual &nbsp;·&nbsp; Document No. PMRMS&#8209;UM&#8209;001 &nbsp;·&nbsp; Version 3.0<br>For system version 0.4.0 &nbsp;·&nbsp; December 2026 &nbsp;·&nbsp; Controlled copy',
  },
  install: {
    html: 'install-manual.html',
    out: 'PMRMS_Installation_Manual.pdf',
    title: 'Tanauan Public Market Rental Monitoring System — Installation Manual',
    subject: 'Bound edition, version 1.0, for system version 0.4.0',
    edition: 'Bound edition &nbsp;·&nbsp; <b>Installer version 0.4.0</b>',
    short: 'Installation Manual',
    code: 'PMRMS-IM-001 · Version 1.0',
    blurb: 'How to install, set up, update, move and remove the Public Market Rental Monitoring System on a Windows computer of the Market Office, with a fix for every problem met along the way.',
    meta: 'Installation Manual &nbsp;·&nbsp; Document No. PMRMS&#8209;IM&#8209;001 &nbsp;·&nbsp; Version 1.0<br>For installer version 0.4.0 &nbsp;·&nbsp; December 2026 &nbsp;·&nbsp; Controlled copy',
  },
};
DOCS.short = {
  ...DOCS.user,
  short: 'Operator’s User Manual · Concise Edition',
  out: 'PMRMS_User_Manual_Concise.pdf',
  concise: true,
  runOn: true,
  title: 'Tanauan Public Market Rental Monitoring System — Operator’s User Manual (Concise Edition)',
  subject: 'Concise edition of version 3.0, for system version 0.4.0',
  edition: 'Concise edition &nbsp;·&nbsp; <b>System version 0.4.0</b>',
  code: 'PMRMS-UM-001 · Version 3.0 C',
  blurb: 'The everyday guide to the Public Market Rental Monitoring System: the first day, eighteen counter tasks step by step, the business rules and troubleshooting, for every officer of the Market Office.',
  meta: 'Operator&rsquo;s User Manual, Concise Edition &nbsp;·&nbsp; Document No. PMRMS&#8209;UM&#8209;001 &nbsp;·&nbsp; Version 3.0 C<br>For system version 0.4.0 &nbsp;·&nbsp; December 2026 &nbsp;·&nbsp; Controlled copy',
};
DOCS['install-short'] = {
  ...DOCS.install,
  short: 'Installation Manual · Concise Edition',
  tocChaptersOnly: true,
  out: 'PMRMS_Installation_Manual_Concise.pdf',
  runOn: true,
  title: 'Tanauan Public Market Rental Monitoring System — Installation Manual (Concise Edition)',
  subject: 'Concise edition of version 1.0, for installer version 0.4.0',
  edition: 'Concise edition &nbsp;·&nbsp; <b>Installer version 0.4.0</b>',
  code: 'PMRMS-IM-001 · Version 1.0 C',
  meta: 'Installation Manual, Concise Edition &nbsp;·&nbsp; Document No. PMRMS&#8209;IM&#8209;001 &nbsp;·&nbsp; Version 1.0 C<br>For installer version 0.4.0 &nbsp;·&nbsp; December 2026 &nbsp;·&nbsp; Controlled copy',
};
const docKey = ['install', 'short', 'install-short'].includes(process.argv[2]) ? process.argv[2] : 'user';
const DOC = DOCS[docKey];
const htmlPath = path.join(projectRoot, 'docs', DOC.html);
const outputPath = path.join(projectRoot, 'docs', DOC.out);

/* Runs inside the page: turn the continuous manual into a book. */
function makeBook(DOC) {
  const body = document.body;
  const q = (sel, root = document) => root.querySelector(sel);
  const qa = (sel, root = document) => [...root.querySelectorAll(sel)];
  const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
  const cssString = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

  /* ---- concise edition: only Start Here, Appendices A, B and E ---- */
  if (DOC.concise) {
    qa('.full-only').forEach((e) => e.remove());
    qa('.short-only').forEach((e) => e.classList.remove('short-only'));
    const partEls = qa('.part');
    const from = partEls.find((p) => text(q('.part-no', p)) === 'Part I');
    const to = partEls.find((p) => text(q('.part-no', p)) === 'Appendices');
    let node = from;
    while (node && node !== to) { const next = node.nextSibling; node.remove(); node = next; }
    qa('.chapter-header').forEach((h) => {
      if (!['Appendix C', 'Appendix D'].includes(text(q('.chapter-num', h)))) return;
      let n = h;
      do { const next = n.nextSibling; n.remove(); n = next; }
      while (n && !(n.nodeType === 1 && (n.classList.contains('chapter-header') || n.classList.contains('colophon'))));
    });
  } else if (DOC.runOn) {
    qa('.full-only').forEach((e) => e.remove());
    qa('.short-only').forEach((e) => e.classList.remove('short-only'));
  } else {
    qa('.short-only').forEach((e) => e.remove());
  }

  if (DOC.runOn) qa('.cover-badge').forEach((b) => b.insertAdjacentHTML('beforeend', ' &middot; Concise'));

  /* ---- covers ---- */
  const cover = q('.cover');
  const edition = document.createElement('div');
  edition.className = 'cover-edition';
  edition.innerHTML = DOC.edition;
  q('.cover-badge', cover).parentElement.after(edition);
  // The figures strip and the document line come off the printed cover.
  q('.cover-strip', cover)?.remove();
  q('.cover-foot', cover)?.remove();
  const verso = cover;

  /* ---- front matter: everything up to the old contents ---- */
  const oldBreak = q('.break-before');
  const front = document.createElement('section');
  front.className = 'front';
  front.id = 'front';
  front.style.page = 'front';
  while (verso.nextSibling && verso.nextSibling !== oldBreak) front.appendChild(verso.nextSibling);
  verso.after(front);

  /* ---- contents: from the old break to the first part ---- */
  const firstPart = q('.part');
  const tocSec = document.createElement('section');
  tocSec.className = 'toc-section';
  tocSec.id = 'contents';
  tocSec.style.page = 'contents';
  while (front.nextSibling && front.nextSibling !== firstPart) tocSec.appendChild(front.nextSibling);
  front.after(tocSec);
  qa('.break-before', tocSec).forEach((e) => e.remove());

  /* ---- chapters: wrap each header and what follows it ---- */
  const pages = [];
  const parts = [];
  let part = null;
  let n = 0;
  for (const node of [...body.children]) {
    if (node.classList.contains('part')) {
      part = { el: node, no: text(q('.part-no', node)), name: text(q('.part-name', node)), chapters: [] };
      parts.push(part);
    }
  }
  qa('.chapter-header').forEach((header) => {
    n += 1;
    const id = `ch-${n}`;
    const label = text(q('.chapter-num', header)); // "Chapter 4" / "Appendix A"
    const [word, num] = label.split(' ');
    const title = text(q('.chapter-title', header));
    const icon = q('.chapter-icon', header);
    icon.dataset.label = word;
    icon.dataset.num = num;

    const sec = document.createElement('section');
    sec.className = 'book-chapter';
    sec.id = id;
    sec.style.page = `p${n}`;
    header.before(sec);
    const stops = ['chapter-header', 'part', 'colophon'];
    let node = header;
    while (node) {
      if (node !== header && node.nodeType === 1 && stops.some((c) => node.classList.contains(c))) break;
      const following = node.nextSibling;
      sec.appendChild(node);
      node = following;
    }
    // the part this chapter belongs to is the last part opener before it
    const owner = [...parts].reverse().find((p) => p.el.compareDocumentPosition(sec) & Node.DOCUMENT_POSITION_FOLLOWING);
    const sections = qa('h3', sec).map((h, i) => {
      h.id = `${id}-s${i + 1}`;
      const m = text(h).match(/^([0-9A-E]+\.[0-9]+|[QT][0-9]+)\s+(.*)$/);
      return { id: h.id, num: m ? m[1] : '', title: m ? m[2] : text(h) };
    });
    const ch = { id, word, num, title, sections };
    owner?.chapters.push(ch);
    pages.push({ name: `p${n}`, head: `${word} ${num} · ${title}` });
  });

  /* ---- part openers ---- */
  parts.forEach((p, i) => {
    const desc = q('.part-desc', p.el)?.innerHTML ?? '';
    // A wrapper takes the right-hand break: Chromium drops it on the opener itself.
    const wrap = document.createElement('section');
    wrap.className = 'book-part';
    wrap.id = `part-${i + 1}-wrap`;
    p.el.before(wrap);
    wrap.appendChild(p.el);
    p.el.id = `part-${i + 1}`;
    p.el.innerHTML = `
      <div class="part-band">
        <span class="part-no">${p.no}</span>
        <span class="part-name">${p.name}</span>
        <span class="part-desc">${desc}</span>
      </div>
      <div class="part-list">
        <div class="part-list-title">In this part</div>
        ${p.chapters.map((c) => `<div class="pl-row"><span class="pl-num">${c.word} ${c.num}</span><span class="pl-title">${c.title}</span><span class="pl-pg" data-target="${c.id}">000</span></div>`).join('')}
      </div>`;
  });

  /* ---- contents ---- */
  const toc = document.createElement('div');
  toc.className = 'book-toc';
  const pg = (id) => `<span class="lead"></span><span class="pg" data-target="${id}">000</span>`;
  toc.innerHTML = parts.map((p) => `
    <a class="t-part" href="#${p.el.id}"><span>${p.no} &mdash; ${p.name}</span><span class="pg" data-target="${p.el.id}">000</span></a>
    ${p.chapters.map((c) => `
      <a class="t-row t-ch" href="#${c.id}"><span class="num">${c.num}</span><span>${c.word === 'Appendix' ? 'Appendix ' + c.num + ' — ' : ''}${c.title}</span>${pg(c.id)}</a>
      ${c.sections.map((s) => `<a class="t-row t-sec" href="#${s.id}"><span class="num">${s.num}</span><span>${s.title}</span>${pg(s.id)}</a>`).join('')}
    `).join('')}`).join('');
  q('.toc-cols').replaceWith(toc);

  /* ---- back cover (replaces the colophon) ---- */
  q('.colophon')?.remove();
  const back = document.createElement('div');
  back.className = 'back-cover';
  back.id = 'back-cover';
  back.innerHTML = `
    <p class="bc-blurb">${DOC.blurb}</p>
    <img src="${q('.cover-seal').getAttribute('src')}" alt="">
    <div class="bc-rule"></div>
    <div class="bc-title">Public Market Rental Monitoring System</div>
    <div class="bc-sub">Municipality of Tanauan, Leyte &nbsp;·&nbsp; Market Office</div>
    <div class="bc-meta">${DOC.meta}</div>`;
  body.appendChild(back);

  /* Every block that must open on a given side gets a link, so the first
     print reports the page it landed on. */
  const probes = document.createElement('div');
  probes.className = 'side-probes';
  probes.innerHTML = [...document.querySelectorAll('[data-side]')].map((el) => `<a href="#${el.id}">.</a>`).join('');
  tocSec.appendChild(probes);

  /* ---- running heads: one named page per chapter ---- */
  const rules = pages.map(({ name, head }) => `
    @page ${name}:right { @top-right { content: ${cssString(head)}; } }
  `);
  rules.unshift(`@page :left { @top-right { content: ${cssString(DOC.short)}; } @bottom-right { content: ${cssString(DOC.code)}; } }`);
  rules.push(`@page front:right { @top-right { content: "About This Manual"; } }`);
  rules.push(`@page contents:right { @top-right { content: "Contents"; } }`);
  /* The concise edition runs its guides and appendices on without page
     breaks or part openers, in slightly smaller type, to save paper. */
  if (DOC.runOn) {
    qa('section.book-part').forEach((e) => e.remove());
    qa('.book-toc .t-part .pg').forEach((e) => e.remove());
    qa('section.book-chapter').forEach((e) => { e.style.page = 'pc'; });
    if (DOC.tocChaptersOnly) qa('.book-toc .t-sec').forEach((e) => e.remove());
    rules.push(`@page pc:right { @top-right { content: ${cssString(DOC.short)}; } }`);
    rules.push(`html { font-size: 9.4pt; line-height: 1.45; }
      .book-chapter > .chapter-header { margin-top: 9mm; }
      #front + * .book-chapter:first-child > .chapter-header { margin-top: 0; }
      .figure-body.shot img { max-height: 62mm; }
      .task { margin: 8px 0 10px; padding: 8px 11px; }
      .trouble { margin: 6px 0; }`);
  }
  const style = document.createElement('style');
  style.textContent = rules.join('\n');
  document.head.appendChild(style);
}

/* Which page each internal link in the PDF lands on: href id -> page number. */
async function readLinkPages(pdfBytes) {
  const doc = await PDFDocument.load(pdfBytes);
  const pageRefs = doc.getPages().map((p) => p.ref.toString());
  const pageOf = (dest) => {
    if (dest instanceof PDFArray) {
      const ref = dest.get(0);
      if (ref instanceof PDFRef) return pageRefs.indexOf(ref.toString()) + 1;
    }
    return 0;
  };
  // Chromium writes named destinations; resolve the name tree first.
  const names = new Map();
  const catalog = doc.catalog;
  const walk = (node) => {
    if (!(node instanceof PDFDict)) return;
    const kids = node.lookup(PDFName.of('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i += 1) walk(kids.lookup(i));
    const arr = node.lookup(PDFName.of('Names'));
    if (arr instanceof PDFArray) {
      for (let i = 0; i < arr.size(); i += 2) {
        const key = arr.lookup(i);
        const val = arr.lookup(i + 1);
        const dest = val instanceof PDFDict ? val.lookup(PDFName.of('D')) : val;
        names.set(key.decodeText ? key.decodeText() : String(key), pageOf(dest));
      }
    }
  };
  const nameDict = catalog.lookup(PDFName.of('Names'));
  if (nameDict instanceof PDFDict) walk(nameDict.lookup(PDFName.of('Dests')));
  const dests = catalog.lookup(PDFName.of('Dests'));
  if (dests instanceof PDFDict) {
    for (const [k, v] of dests.entries()) names.set(k.decodeText(), pageOf(v instanceof PDFDict ? v.lookup(PDFName.of('D')) : v));
  }
  return { names, pageCount: pageRefs.length };
}

/* Chromium ignores break-before: right once pages are named, so the sides
   are set by hand: a spacer page goes in front of any block that landed on
   the wrong side. Blocks keep their own layout (each starts a fresh page),
   so one pass of the arithmetic is exact. */
async function fixSides(page, names) {
  return page.evaluate((map) => {
    let shift = 0;
    let added = 0;
    for (const el of document.querySelectorAll('[data-side]')) {
      const at = map[el.id];
      if (!at) continue;
      const odd = (at + shift) % 2 === 1;
      if ((el.dataset.side === 'right') !== odd) {
        const spacer = document.createElement('div');
        spacer.className = 'spacer';
        el.before(spacer);
        shift += 1;
        added += 1;
      }
    }
    return added;
  }, Object.fromEntries(names));
}

async function render(page) {
  return page.pdf({
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: false,
    outline: true,
    tagged: true,
  });
}

async function generatePDF() {
  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--font-render-hinting=none'],
  });
  const page = await browser.newPage();
  await page.goto(`file:///${htmlPath.replace(/\\/g, '/')}`, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.addStyleTag({ content: await fs.readFile(cssPath, 'utf8') });
  await page.evaluate(makeBook, DOC);
  await page.evaluate(() => document.fonts.ready);
  // The icon font resolves through ligatures; let it settle before printing.
  await new Promise((r) => setTimeout(r, 2000));

  console.log('First pass: laying out pages…');
  let { names, pageCount } = await readLinkPages(await render(page));
  console.log(`  ${pageCount} pages, ${names.size} destinations`);
  const spacers = await fixSides(page, names);
  if (spacers) {
    ({ names, pageCount } = await readLinkPages(await render(page)));
    console.log(`  ${spacers} blank pages added so parts and chapters open on the right: ${pageCount} pages`);
    const again = await fixSides(page, names);
    if (again) console.warn(`  ${again} blocks still on the wrong side`);
  }

  const missing = await page.evaluate((map) => {
    const lost = [];
    document.querySelectorAll('[data-target]').forEach((el) => {
      const n = map[el.dataset.target];
      if (n) el.textContent = String(n);
      else { el.textContent = ''; lost.push(el.dataset.target); }
    });
    return lost;
  }, Object.fromEntries(names));
  if (missing.length) console.warn(`  No page found for: ${[...new Set(missing)].join(', ')}`);

  /* A bound book needs an even count, so the back cover is the outside of
     the last sheet. When the pages come out odd, a ruled Notes page goes in
     front of the back cover rather than an empty one. */
  const expected = pageCount + (pageCount % 2);
  if (pageCount % 2) {
    await page.evaluate(() => {
      const notes = document.createElement('section');
      notes.className = 'notes-page';
      notes.innerHTML = '<div class="plate-title"><span class="material-symbols-outlined">edit_note</span><h2>Notes</h2></div>' +
        '<div class="notes-lines">' + '<div></div>'.repeat(30) + '</div>';
      document.querySelector('.back-cover').before(notes);
    });
    console.log('  Odd page count: a Notes page goes before the back cover.');
  }

  console.log('Second pass: printing with page numbers…');
  const final = await render(page);
  const check = await PDFDocument.load(final);
  const count = check.getPageCount();
  if (count !== expected) console.warn(`  Page count moved from ${expected} to ${count}; run again.`);
  if (count % 2) console.warn('  Odd page count: the back cover is not on a left-hand page.');
  check.setTitle(DOC.title);
  check.setAuthor('Market Office, Municipality of Tanauan, Leyte');
  check.setSubject(DOC.subject);
  await fs.writeFile(outputPath, await check.save());
  console.log(`PDF written to ${outputPath} (${count} pages)`);
  await browser.close();
}

generatePDF().catch((err) => {
  console.error('Error generating PDF:', err);
  process.exit(1);
});
