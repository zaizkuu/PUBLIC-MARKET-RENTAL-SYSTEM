/* Checks the market floor plan (src/market/PhotoFloorPlan.tsx) in a real browser.
   Start the dev server first (npm run dev), then: node scripts/verify-photo-plan.mjs
   PLAN_URL picks another address; MARKET_TEST_BROWSER another Chromium-based browser.
   The plan is rendered on its own from the built-in records: no sign-in, and no
   office records are read or changed. Screenshots go to reports/. */
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
const url=process.env.PLAN_URL||'http://localhost:5173';
const browser=await puppeteer.launch({executablePath:process.env.MARKET_TEST_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--no-sandbox']});
try {
 const page=await browser.newPage();await page.setViewport({width:1440,height:1100,deviceScaleFactor:1});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(url,{waitUntil:'networkidle0'});
 await page.evaluate(async()=>{
  const {default:React}=await import('/node_modules/.vite/deps/react.js');
  const {default:ReactDOM}=await import('/node_modules/.vite/deps/react-dom_client.js');
  const {default:Plan}=await import('/src/market/PhotoFloorPlan.tsx');
  const {buildDirectory}=await import('/src/market/directory.ts');
  const {buildSecondFloor}=await import('/src/market/secondFloor.ts');
  document.body.innerHTML='<main id="photo-fixture" style="padding:24px;max-width:1440px;margin:auto"></main>';
  const ground=buildDirectory(),upper=buildSecondFloor();
  const records=[...ground.stalls,...upper.stalls];
  records.find(s=>s.id==='MS-26').status='Available';  // the record now says vacant
  /* Every built-in tenancy, one on a stall no layout sheet shows, and one with no stall at all. */
  const tenants=[...ground.tenancies,...upper.tenancies].map(t=>({name:t.name,stallId:t.stallId,section:t.section}));
  tenants.push({name:'DELA CRUZ, JUAN',stallId:'FV-213',section:'Fruits & Vegetables'},{name:'SANTOS, MARIA',stallId:'—',section:'Fish'});
  window.planTenants=tenants;
  ReactDOM.createRoot(document.getElementById('photo-fixture')).render(React.createElement(Plan,{existingStalls:records,tenants}));
 });
 await page.waitForSelector('.photo-flat .plan-stall');
 const stallCount=()=>page.$$eval('.photo-flat .plan-stall',els=>els.length);
 const viewBox=()=>page.$eval('.photo-flat',el=>el.getAttribute('viewBox').split(' ').map(Number));

 // 2D only: no WebGL canvas and none of the 3D controls.
 assert.equal(await page.$('canvas'),null,'no 3D canvas');
 const controls=await page.$eval('.photo-controls',el=>el.textContent);
 for(const gone of ['Rotate','Top view','3D view','Walk inside','2D plan','roof'])assert.ok(!controls.includes(gone),`${gone} is still offered`);

 // Every tenant record with a stall is drawn on its floor; the one without a stall is named.
 assert.equal(await stallCount(),211,'all 210 ground-floor stalls and FV-213 in All sections');
 /* The ground floor lies across the page like the 2nd floor: entrance on the left, hallway running right. */
 const across=()=>page.evaluate(()=>{const r=n=>document.querySelector(n).getBBox();const f=r('.plan-floor'),e=r('.plan-entrance'),h=r('.plan-hallway');return f.width>f.height&&h.width>h.height&&e.x<h.x;});
 assert.ok(await across(),'the ground floor lies across, entrance on the left');
 const onPlan=()=>page.$$eval('.photo-flat .plan-stall',els=>els.map(el=>el.getAttribute('aria-label').split(',')[0]));
 const groundIds=new Set(await onPlan());
 await page.click('.photo-floor-switch button:last-child');
 assert.equal(await stallCount(),53);
 /* The 2nd floor is one long hallway across the page, the stairs at its left end and
    one row of stalls on each side, facing each other: PS-1 first along the top. */
 assert.ok(await page.$('.plan-hallway')&&await page.$('.plan-wall')&&await page.$('.plan-stairs'),'the 2nd floor has its hallway, walls and stairs');
 assert.match(await page.$eval('.photo-flat',el=>el.textContent),/STAIRS.*HALLWAY/s);
 assert.ok(await page.evaluate(()=>{
   const box=n=>document.querySelector(n).getBBox(),h=box('.plan-hallway'),e=box('.plan-entrance');
   const stalls=[...document.querySelectorAll('.plan-stall rect')].map(r=>r.getBBox());
   const rows=new Set(stalls.map(b=>b.y.toFixed(2)));
   const ps1=document.querySelector('g[aria-label^="PS-1,"] rect').getBBox();
   return h.width>4*h.height&&rows.size===2&&stalls.every(b=>b.x>=e.x+e.width)&&stalls.every(b=>b.y+b.height<=h.y||b.y>=h.y+h.height)&&ps1.y<h.y&&stalls.every(b=>b.x>=ps1.x);
 }),'the 2nd floor is a long hallway with the stairs on the left and a row of stalls on each side');
 await page.screenshot({path:'reports/second-floor-plan.png',fullPage:true});
 const upperIds=new Set(await onPlan());
 const missing=await page.evaluate((g,u)=>window.planTenants.filter(t=>t.stallId!=='—'&&!(t.stallId.startsWith('PS-')?u:g).includes(t.stallId)).map(t=>t.stallId),[...groundIds],[...upperIds]);
 assert.deepEqual(missing,[],'every tenant with a stall is on the plan');
 assert.match(await page.$eval('.photo-unplaced',el=>el.textContent),/No stall assigned:.*1 tenant record.*SANTOS, MARIA/);
 await page.click('.photo-floor-switch button:first-child');

 // The fish rows no photograph shows, and the stall no sheet shows, each have a section.
 await page.select('select[aria-label="Market section"]','fish-c');
 assert.equal(await stallCount(),18);
 await page.click('g[aria-label^="FS-96,"]');
 assert.match(await page.$eval('.photo-owner',el=>el.textContent),/AVILA/);
 assert.match(await page.$eval('.photo-card-body',el=>el.textContent),/set out as two facing rows/);
 await page.select('select[aria-label="Market section"]','other');
 assert.equal(await stallCount(),1);
 await page.click('g[aria-label^="FV-213,"]');
 assert.match(await page.$eval('.photo-owner',el=>el.textContent),/DELA CRUZ/);

 // A tenant record outranks a stall record marked vacant.
 await page.select('select[aria-label="Market section"]','all');
 assert.match(await page.$eval('g[aria-label^="MS-26,"]',el=>el.getAttribute('aria-label')),/MS-26, (?!VACANT)/);

 // Search goes to the stall and zooms in on it.
 const whole=await viewBox();
 await page.type('input[aria-label="Find a stall or tenant"]','avila');
 await page.keyboard.press('Enter');
 await page.waitForFunction(()=>document.querySelector('.photo-details h4')?.textContent==='FS-96');
 assert.ok((await viewBox())[2]<whole[2]/1.4,'search zooms in');
 assert.equal(await page.$eval('g[aria-label^="FS-96,"]',el=>el.getAttribute('aria-pressed')),'true');

 // Fit, zoom and drag.
 await page.click('::-p-text(Fit)');
 assert.deepEqual(await viewBox(),whole);
 await page.click('button[aria-label="Zoom in"]');
 const zoomed=await viewBox();
 assert.ok(zoomed[2]<whole[2]);
 const box=await (await page.$('.photo-flat')).boundingBox();
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
 await page.mouse.down();await page.mouse.move(box.x+box.width/2+120,box.y+box.height/2+60,{steps:6});await page.mouse.up();
 const dragged=await viewBox();
 assert.ok(dragged[0]<zoomed[0]&&dragged[1]<zoomed[1],'dragging moves the plan');
 assert.equal(await page.$eval('.photo-details h4',el=>el.textContent),'FS-96','a drag selects nothing');
 await page.click('::-p-text(Fit)');

 // Highlights use the current records and agree with their counts.
 await page.click('.photo-status-filter .available');
 assert.equal(await page.$$eval('.photo-flat .plan-stall[opacity="1"]',els=>els.length),Number(await page.$eval('.photo-status-filter .available b',el=>el.textContent)));
 assert.equal(await page.$eval('g[aria-label^="MS-26,"]',el=>el.getAttribute('opacity')),'1');
 await page.click('.photo-status-filter button:first-child');
 mkdirSync('reports',{recursive:true});
 await page.screenshot({path:'reports/all-sections-plan.png',fullPage:true});

 // Dark mode recolours the building, full screen fills the screen, and the phone layout fits.
 const lightFloor=await page.$eval('.plan-floor',el=>getComputedStyle(el).fill);
 await page.evaluate(()=>{document.documentElement.dataset.theme='dark';});
 await page.waitForFunction(old=>getComputedStyle(document.querySelector('.plan-floor')).fill!==old,{},lightFloor);
 await page.screenshot({path:'reports/all-sections-dark.png',fullPage:true});
 await page.evaluate(()=>{document.documentElement.dataset.theme='light';});
 await page.click('::-p-text(Full screen)');
 await page.waitForFunction(()=>document.fullscreenElement?.classList.contains('photo-scene'));
 await page.click('::-p-text(Exit full screen)');
 await page.waitForFunction(()=>!document.fullscreenElement);
 await page.setViewport({width:390,height:844,deviceScaleFactor:1});
 assert.ok(await page.$$eval('.photo-status-filter button',els=>els.every(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;})));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.screenshot({path:'reports/all-sections-mobile.png',fullPage:true});
 assert.deepEqual(errors,[]);
 console.log('Passed: 2D only, both floors across the page (entrance and stairs on the left), every tenant record on the plan, schematic sections, search and zoom, drag, highlights, dark mode, full screen and phone layout.');
} finally {await browser.close();}
