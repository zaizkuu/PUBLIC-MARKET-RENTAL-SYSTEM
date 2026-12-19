import { Fragment, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { PAPER, PAGE_MARGIN_MM } from './printPreview';
import type { PaperSize } from './printPreview';
import { BLANK, LEASE_TERMS, OTHER_PROVISIONS, contractDay, contractName, countInWords, longDate, rentFigure } from './leaseTerms';
import type { LeaseContract } from './leaseTerms';

/* ---------- The Contract of Lease, laid out page by page ----------

   The contract runs to several pages, so it is broken into pages here rather
   than left to the printer: the preview then shows exactly the pages that
   come out, each with its "Page 1 of 3" footer, and no paragraph is ever split
   across a page break. Each part of the contract is measured at its printed
   size, then the parts are dealt onto pages in order; a heading always goes
   over with the paragraph after it. The printout prints those same pages.

   The page keeps the document's own margins: 1 inch at the sides, 0.8 inch at
   the top and bottom, counting the 8 mm the printer's page margin leaves. */
const PAD = { top: 12, side: 17.4, bottom: 12 };
/* Room left at the foot of each page so a line drawn a hair taller on paper
   than on screen can never push the last paragraph off it. */
const SLACK_MM = 3;

/* keepNext: goes over with the part after it. newPage: always starts a page. */
type Part = { key: string; node: ReactNode; keepNext?: boolean; newPage?: boolean };

/* A filled-in blank prints underlined, as it would be typed on the form; an
   empty one prints the document's own line. */
function Fill({ value, blank }: { value: string; blank: string }) {
  return value ? <span className="lease-fill">{value}</span> : <>{blank}</>;
}

function contractParts(c: LeaseContract, pageCount?: number): Part[] {
  const day = contractDay(c.signedOn);
  const rent = rentFigure(c.monthlyRent);
  const term3 = LEASE_TERMS[2].split(/\{from\}|\{to\}/);
  const parts: Part[] = [
    {
      key: 'letterhead', keepNext: true,
      node: (
        <div className="lease-part lease-letterhead">
          <div>Republic of the Philippines</div>
          <div>Province of Leyte</div>
          <div className="lease-strong">MUNICIPALITY OF TANAUAN</div>
          <div className="lease-strong">OFFICE OF THE PUBLIC MARKET</div>
        </div>
      ),
    },
    {
      key: 'title', keepNext: true,
      node: (
        <div className="lease-part lease-title-block">
          <div className="lease-title">CONTRACT OF LEASE</div>
          <div className="lease-strong">(Public Market Stall)</div>
          <div className="lease-basis">Pursuant to Resolution <span className="lease-nowrap">No. 2017-299</span> and Ordinance <span className="lease-nowrap">No. 2017-09</span>, dated December 13, 2017 (Market Code), Title VII</div>
        </div>
      ),
    },
    { key: 'know', keepNext: true, node: <p className="lease-part lease-plain lease-strong">KNOW ALL PERSONS BY THESE PRESENTS:</p> },
    {
      key: 'made',
      node: (
        <p className="lease-part lease-para">
          This Contract of Lease is made and entered into this <Fill value={day?.day ?? ''} blank={BLANK.day} /> day
          of <Fill value={day?.month ?? ''} blank={BLANK.month} />, {day ? <Fill value={day.year} blank="" /> : `20${BLANK.year}`}, at
          the Municipality of Tanauan, Province of Leyte, Philippines, by and between:
        </p>
      ),
    },
    {
      key: 'lessor',
      node: (
        <p className="lease-part lease-para">
          The <b>MUNICIPAL GOVERNMENT OF TANAUAN, LEYTE</b>, acting through the Municipal Mayor and its Public Market Office,
          hereinafter referred to as the <b>{'“LESSOR”'}</b>; and
        </p>
      ),
    },
    {
      key: 'lessee',
      node: (
        <p className="lease-part lease-para lease-left">
          <Fill value={c.lessee.trim() ? contractName(c.lessee) : ''} blank={BLANK.party} />, of legal age, Filipino, residing
          at <Fill value={c.residence.trim()} blank={BLANK.party} />, hereinafter referred to as the <b>{'“LESSEE”'}</b>.
        </p>
      ),
    },
    { key: 'witnesseth', keepNext: true, node: <p className="lease-part lease-heading">W I T N E S S E T H:</p> },
    {
      key: 'whereas-1',
      node: (
        <p className="lease-part lease-para">
          WHEREAS, the LESSEE applied for a market stall and was assessed and evaluated by the Lease Evaluation Board, which
          recommended and submitted the LESSEE to the Market Board as a qualified applicant;
        </p>
      ),
    },
    {
      key: 'whereas-2',
      node: (
        <p className="lease-part lease-para">
          WHEREAS, upon the approval of the Market Board, the Contract of Lease is awarded to the LESSEE over Stall
          No. <Fill value={c.stallNo.trim()} blank={BLANK.stall} />, located in the <Fill value={c.section.trim()} blank={BLANK.section} /> Section
          of the Tanauan Public Market, for the business of <Fill value={c.business.trim()} blank={BLANK.business} />, at a monthly
          rental of {'₱'}<Fill value={rent} blank={BLANK.rent} />;
        </p>
      ),
    },
    {
      key: 'now',
      node: (
        <p className="lease-part lease-para">
          NOW, THEREFORE, under Section 31 of the Market Code, the LESSEE shall observe the following terms and conditions,
          which include but are not limited to:
        </p>
      ),
    },
    { key: 'terms', keepNext: true, node: <p className="lease-part lease-heading">TERMS AND CONDITIONS</p> },
    ...LEASE_TERMS.map((text, i): Part => ({
      key: `term-${i + 1}`,
      node: (
        <div className="lease-part lease-term">
          <span className="lease-term-no">{i + 1}.</span>
          <p>
            {i === 2
              ? <>{term3[0]}<Fill value={longDate(c.termFrom)} blank={BLANK.date} />{term3[1]}<Fill value={longDate(c.termTo)} blank={BLANK.date} />{term3[2]}</>
              : text}
          </p>
        </div>
      ),
    })),
    { key: 'other', keepNext: true, node: <p className="lease-part lease-heading">OTHER PROVISIONS</p> },
    ...OTHER_PROVISIONS.map((p, i): Part => ({
      key: `provision-${i + 1}`,
      node: <p className="lease-part lease-provision"><b>{p.title}</b> {p.text}</p>,
    })),
    {
      key: 'in-witness', keepNext: true,
      node: (
        <p className="lease-part lease-para lease-witness">
          IN WITNESS WHEREOF, the parties have hereunto affixed their signatures on the date and at the place first above written.
        </p>
      ),
    },
    {
      key: 'signatures',
      node: (
        <div className="lease-part lease-signatures">
          {[
            { role: 'Tenant / Lessee', name: c.lessee.trim() ? contractName(c.lessee) : '' },
            { role: 'Attorney', name: '' },
            { role: 'Public Market Office Head', name: c.officeHead.trim().toUpperCase() },
          ].map((s) => (
            <div className="lease-sign" key={s.role}>
              <div className="lease-sign-name">{s.name}</div>
              <div className="lease-sign-role">{s.role}</div>
              <div className="lease-sign-label">Signature</div>
              <div className="lease-sign-date">Date: {BLANK.signDate}</div>
            </div>
          ))}
        </div>
      ),
    },
    {
      key: 'witnesses',
      node: (
        <div className="lease-part lease-witnesses">
          <div className="lease-strong">SIGNED IN THE PRESENCE OF:</div>
          <div className="lease-witness-lines">
            <div className="lease-witness-line">Witness</div>
            <div className="lease-witness-line">Witness</div>
          </div>
        </div>
      ),
    },
    {
      /* The notarial acknowledgment, as the 2004 Rules on Notarial Practice
         (A.M. No. 02-8-13-SC) word it: Rule II Sec. 1 for the certificate,
         Sec. 12 for competent evidence of identity, Rule VIII Sec. 2 and
         Bar Matter No. 1922 for the notary's commission details under the
         signature, and Rule VI Sec. 2(e) for the Doc./Page/Book/Series entry
         of the notarial register. It starts its own page, as the notary's
         page is usually kept. */
      key: 'acknowledgment', newPage: true,
      node: (
        <div className="lease-part lease-notary">
          <div className="lease-venue">
            <span>REPUBLIC OF THE PHILIPPINES</span><span>)</span><span />
            <span>PROVINCE OF LEYTE</span><span>)</span><span>S.S.</span>
            <span>MUNICIPALITY OF TANAUAN</span><span>)</span><span />
          </div>
          <div className="lease-heading">ACKNOWLEDGMENT</div>
          <p className="lease-para">
            BEFORE ME, a Notary Public for and in the Municipality of Tanauan, Province of Leyte, Philippines,
            this {BLANK.day} day of {BLANK.month}, 20{BLANK.year}, personally appeared the following persons, with their
            competent evidence of identity:
          </p>
          <table className="lease-id-table">
            <thead>
              <tr><th>Name</th><th>Competent Evidence of Identity (ID and No.)</th><th>Date / Place Issued or Valid Until</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>{c.lessee.trim() ? contractName(c.lessee) : ''}<div className="lease-id-role">Lessee</div></td>
                <td /><td />
              </tr>
              <tr>
                <td>{c.officeHead.trim().toUpperCase()}<div className="lease-id-role">for the Lessor</div></td>
                <td /><td />
              </tr>
            </tbody>
          </table>
          <p className="lease-para">
            known to me and to me known to be the same persons who executed the foregoing Contract of Lease, and they
            acknowledged to me that the same is their free and voluntary act and deed, and that of the entity they represent.
          </p>
          <p className="lease-para">
            This instrument, consisting of {pageCount ? <span className="lease-fill">{countInWords(pageCount)}</span> : BLANK.day} pages,
            including the page on which this acknowledgment is written, refers to a Contract of Lease over Market
            Stall <span className="lease-nowrap">No. <Fill value={c.stallNo.trim()} blank={BLANK.stall} /></span>, and has been
            signed by the parties and their instrumental witnesses on each and every page thereof.
          </p>
          <p className="lease-para">
            WITNESS MY HAND AND SEAL this {BLANK.day} day of {BLANK.month}, 20{BLANK.year} at
            Tanauan, Leyte, Philippines.
          </p>
          <div className="lease-notary-foot">
            <div className="lease-register">
              <div>Doc. No. ______;</div>
              <div>Page No. ______;</div>
              <div>Book No. ______;</div>
              <div>Series of 20____.</div>
            </div>
            <div className="lease-notary-sign">
              <div className="lease-sign-name" />
              <div className="lease-sign-role">Notary Public</div>
              <div className="lease-commission">
                <div>Notarial Commission No. __________</div>
                <div>Commission expires on December 31, 20____</div>
                <div>Roll of Attorneys No. __________</div>
                <div>PTR No. ________ / ________ / ________</div>
                <div>IBP No. ________ / ________ / ________</div>
                <div>MCLE Compliance No. __________</div>
                <div>Office Address: ____________________</div>
              </div>
            </div>
          </div>
        </div>
      ),
    },
  ];
  return parts;
}

/* The printed page for a paper, in millimetres: the sheet less the printer's
   margin, and inside it the room the contract's text has. */
function pageBox(paper: PaperSize) {
  const p = PAPER[paper];
  const width = p.width - 2 * PAGE_MARGIN_MM;
  const height = p.height - 2 * PAGE_MARGIN_MM;
  return { textWidth: width - 2 * PAD.side, textHeight: height - PAD.top - PAD.bottom - SLACK_MM };
}

/* Deals the parts onto pages: a part that would run past the foot of the page
   starts the next one, and so does a heading whose paragraph would. */
function dealPages(heights: number[], room: number, keepNext: boolean[], newPage: boolean[]): number[][] {
  const pages: number[][] = [[]];
  let used = 0;
  heights.forEach((h, i) => {
    const need = h + (keepNext[i] && i + 1 < heights.length ? heights[i + 1] : 0);
    if (used > 0 && (newPage[i] || used + need > room)) {
      pages.push([]);
      used = 0;
    }
    pages[pages.length - 1].push(i);
    used += h;
  });
  return pages;
}

/* This file exports components only, so that editing it in development
   refreshes the open dialog in place rather than reloading the whole app. */

/* A hidden copy of the contract at its printed size, measured to find the
   pages it takes on `paper`; each new set of pages goes to `onPages`. Laid out
   at full size but clipped to nothing, so it adds no scrolling to the dialog.
   Measured in the same units the page is drawn in, so whatever zoom the
   window or the interface is at, the comparison holds. */
export function LeaseContractMeasure({ contract, paper, onPages }: { contract: LeaseContract; paper: PaperSize; onPages: (pages: number[][]) => void }) {
  const parts = contractParts(contract);
  const box = pageBox(paper);
  const rootRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<HTMLDivElement>(null);
  const last = useRef('');
  const signature = JSON.stringify(contract) + paper;

  useLayoutEffect(() => {
    const root = rootRef.current;
    const roomEl = roomRef.current;
    if (!root || !roomEl) return;
    let live = true;
    const lay = () => {
      if (!live) return;
      const room = roomEl.getBoundingClientRect().height;
      const heights = Array.from(root.querySelectorAll(':scope > .lease-body > .lease-part')).map((el) => el.getBoundingClientRect().height);
      if (room <= 0 || heights.length !== parts.length) return;
      const pages = dealPages(heights, room, parts.map((p) => !!p.keepNext), parts.map((p) => !!p.newPage));
      const key = JSON.stringify(pages);
      if (key === last.current) return;
      last.current = key;
      onPages(pages);
    };
    lay();
    document.fonts?.ready.then(lay).catch(() => {});
    return () => { live = false; };
  }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="lease-measure-clip" aria-hidden="true">
      <div className="lease-measure" ref={rootRef} style={{ width: `${box.textWidth}mm` }}>
        <div className="lease-measure-room" ref={roomRef} style={{ height: `${box.textHeight}mm` }} />
        <div className="lease-body">{parts.map((p) => <Fragment key={p.key}>{p.node}</Fragment>)}</div>
      </div>
    </div>
  );
}

/* The contract as printed pages: `pages` from LeaseContractMeasure, for the
   same paper. Until it has measured, the whole contract is one page. */
export function LeaseContractPages({ contract, pages }: { contract: LeaseContract; pages: number[][] | null }) {
  const laid = pages ?? [contractParts(contract).map((_, i) => i)];
  const parts = contractParts(contract, laid.length);
  return (
    <>
      {laid.map((onPage, n) => (
        <div className="lease-page" key={n} style={{ padding: `${PAD.top}mm ${PAD.side}mm ${PAD.bottom}mm` }}>
          <div className="lease-body">{onPage.map((i) => <Fragment key={parts[i].key}>{parts[i].node}</Fragment>)}</div>
          <div className="lease-footer">Contract of Lease {'\u2013'} Page {n + 1} of {laid.length}</div>
        </div>
      ))}
    </>
  );
}
