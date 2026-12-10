import test from 'node:test';
import assert from 'node:assert/strict';
import { PHOTO_POSITIONS, PHOTO_FEATURES } from '../src/market/photoLayout.ts';
import { buildDirectory } from '../src/market/directory.ts';

test('every ground-floor position appears once, and every masterlist stall has one',()=>{
 const numbers=PHOTO_POSITIONS.map(s=>s.number).sort((a,b)=>a-b);
 assert.equal(new Set(numbers).size,numbers.length);
 const listed=new Set(buildDirectory().stalls.map(s=>Number(s.id.split('-')[1])));
 /* KS #179 is NO STALL on the masterlist, which ends at 211: those positions stay empty. */
 assert.deepEqual(numbers.filter(n=>!listed.has(n)),[179,212]);
 assert.deepEqual([...listed].filter(n=>!numbers.includes(n)),[]);
 /* The layout photographs do not show fish 96–104 and 150–158, so they have a schematic section of their own. */
 const range=(a,b)=>Array.from({length:b-a+1},(_,i)=>a+i);
 assert.deepEqual(PHOTO_POSITIONS.filter(p=>p.area==='fish-c').map(p=>p.number).sort((a,b)=>a-b),[...range(96,104),...range(150,158)]);
});
test('stalls and photographed facilities never overlap',()=>{
 const all=[...PHOTO_POSITIONS,...PHOTO_FEATURES];
 for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++){
  const a=all[i],b=all[j];if(a.area!==b.area)continue;
  assert.ok(!(a.x<b.x+b.w-.001&&a.x+a.w>b.x+.001&&a.z<b.z+b.d-.001&&a.z+a.d>b.z+.001),`Overlap: ${a.number??a.label} and ${b.number??b.label}`);
 }
});
test('facing rows follow the photographs, including the break for stairs',()=>{
 const p=n=>PHOTO_POSITIONS.find(s=>s.number===n);
 assert.equal(p(38).x,p(39).x);assert.equal(p(15).x,p(62).x);
 assert.equal(p(116).x,p(138).x);assert.equal(p(105).x,p(149).x);
 assert.equal(p(125).x,p(126).x);assert.equal(p(123).x,p(131).x);
 assert.ok(p(123).x-p(124).x>5);
 assert.equal(p(95).x,p(159).x);
});
test('the 2nd floor places every stall on its vendor list once, without overlaps, in number order',async()=>{
 const {UPPER_POSITIONS,statusGroup}=await import('../src/market/photoLayout.ts');
 const {SECOND_FLOOR_ROWS}=await import('../src/market/secondFloor.ts');
 assert.deepEqual(UPPER_POSITIONS.map(p=>p.number),SECOND_FLOOR_ROWS.map(r=>r.number));
 assert.ok(UPPER_POSITIONS.every(p=>p.area==='upper'));
 for(let i=0;i<UPPER_POSITIONS.length;i++)for(let j=i+1;j<UPPER_POSITIONS.length;j++){
  const a=UPPER_POSITIONS[i],b=UPPER_POSITIONS[j];
  assert.ok(!(a.x<b.x+b.w-.001&&a.x+a.w>b.x+.001&&a.z<b.z+b.d-.001&&a.z+a.d>b.z+.001),`Overlap: PS-${a.number} and PS-${b.number}`);
 }
 const p=n=>UPPER_POSITIONS.find(s=>s.number===n);
 assert.ok(p(2).x>p(1).x&&p(1).z===p(14).z,'a row runs left to right');
 assert.ok(PHOTO_POSITIONS.every(s=>s.area!=='upper'),'the ground-floor photo layout is unchanged');
 assert.equal(statusGroup('Temporarily Closed'),'Inactive');
 assert.equal(statusGroup('Abandoned'),'Inactive');
 assert.equal(statusGroup('Available'),'Available');
 assert.equal(statusGroup('Occupied'),'Occupied');
});

const overlap=(a,b)=>a.x<b.x+b.w-.001&&a.x+a.w>b.x+.001&&a.z<b.z+b.d-.001&&a.z+a.d>b.z+.001;
/* The map's input as the app builds it: every stall in number order, the 2nd floor told apart by its prefix. */
const onPlan=(ids)=>ids.map(id=>({id,upper:id.startsWith('PS-'),number:Number(id.split('-')[1])}));
test('every stall and every tenant record of the masterlist and 2nd-floor list has its painted spot on the plan',async()=>{
 const {placeStalls}=await import('../src/market/photoLayout.ts');
 const {buildSecondFloor}=await import('../src/market/secondFloor.ts');
 const {compareStallNumbers}=await import('../src/market/directory.ts');
 const ground=buildDirectory(),upper=buildSecondFloor();
 const ids=[...ground.stalls,...upper.stalls].map(s=>s.id).sort(compareStallNumbers);
 const placed=placeStalls(onPlan(ids));
 assert.deepEqual(placed.map(s=>s.id),ids);
 assert.deepEqual(placed.filter(s=>s.area==='other'||(s.area==='upper'&&s.z>9)).map(s=>s.id),[],'nothing is left for the schematic rows');
 for(const s of placed)assert.equal(s.number,Number(s.id.split('-')[1]),`${s.id} is not on its own number`);
 const where=new Set(placed.map(s=>s.id));
 const missing=[...ground.tenancies,...upper.tenancies].filter(t=>!where.has(t.stallId)).map(t=>t.stallId);
 assert.deepEqual(missing,[],'a tenant record has no stall on the plan');
});
test('a stall no sheet places is still drawn, apart from the rest and from each other',async()=>{
 const {placeStalls,UPPER_POSITIONS}=await import('../src/market/photoLayout.ts');
 /* FV-213 and PS-55 are new numbers, DS-12 repeats FV-12's, PS-51 is missing from the vendor list. */
 const placed=placeStalls(onPlan(['FV-12','DS-12','FV-213','FV-214','PS-1','PS-51','PS-55']));
 const at=id=>placed.find(s=>s.id===id);
 assert.equal(at('FV-12').area,'produce');
 for(const id of ['DS-12','FV-213','FV-214'])assert.equal(at(id).area,'other',`${id} has a section of its own`);
 for(const id of ['PS-51','PS-55']){
  assert.equal(at(id).area,'upper');
  for(const p of UPPER_POSITIONS)assert.ok(!overlap(at(id),p),`${id} overlaps PS-${p.number}`);
 }
 for(let i=0;i<placed.length;i++)for(let j=i+1;j<placed.length;j++){
  if(placed[i].area===placed[j].area)assert.ok(!overlap(placed[i],placed[j]),`Overlap: ${placed[i].id} and ${placed[j].id}`);
 }
});
