import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { buildDirectory, compareStallNumbers, sectionByCode, stallFloor, stallNumber, TEMPORARY_CODE } from './directory';
import { registerName } from './registerNames';
import { FACILITY_IDS, FILTER_TINTS, OTHER_AREA, PHOTO_AREAS, PHOTO_COLORS, SECTION_LABELS, STATUS_COLORS, placeStalls, statusGroup } from './photoLayout';
import type { PhotoView, StatusFilter } from './photoLayout';
import { buildCorridor, buildOverview, OVERVIEW_CODES, turnOverview } from './overviewLayout';
import { isSharedStrip, ownerLabel, searchKey } from './stallOwner';
import type { ExistingStall } from './types';
import PhotoScene from './PhotoScene';
import type { ColorBy, SceneStall } from './PhotoScene';
import './PhotoFloorPlan.css';

/* The masterlist's own holder of each ground-floor stall, for the note when the
   records now name someone else. */
const MASTERLIST=new Map(buildDirectory().stalls.map(s=>[s.id,s]));
/* Who the Tenant Records put on a stall, as the map needs it. */
type TenantOnRecord={name:string;stallId:string;section?:string};

type Floor='ground'|'upper';
type CurrentRecord=ExistingStall&{tenant?:string;permit?:string;note?:string};
const FLOORS:{id:Floor;name:string}[]=[{id:'ground',name:'Ground floor'},{id:'upper',name:'2nd floor'}];
const FILTERS:{id:Exclude<StatusFilter,''>;name:string;cls:string}[]=[{id:'Available',name:'Available',cls:'available'},{id:'Occupied',name:'Occupied',cls:'occupied'},{id:'Inactive',name:'Not operating',cls:'inactive'}];
const floorOf=(s:{area:string})=>s.area==='upper'?'upper':'ground';
/* Stalls no layout sheet or vendor list places, so the plan sets them out schematically. */
const schematic=(s:{area:string})=>s.area==='fish-c'||s.area==='other';
/* "ps-01", "PS 1" and "ps1" all mean PS-1. */
const normalizeId=(q:string)=>q.replace(/^([a-z]{2})\s*-?\s*0*(\d+)$/,'$1-$2');
/* A stall ID as typed on a tenant record: no stall is a dash or blank. */
const stallKey=(id:string)=>{const key=id.trim().toUpperCase();return key&&key!=='—'&&key!=='-'?key:'';};

/* A line drawing of the market, for the card before a stall is chosen. */
function MarketSketch() {
 return <svg className="photo-sketch" viewBox="0 0 220 120" aria-hidden="true">
  <path d="M10 112h200" /><path d="M24 112V58h172v54" /><path d="M14 60 110 18l96 42" /><path d="M78 58V36h64v22" />
  <rect x="84" y="40" width="52" height="12" rx="2" />{[40,62,158,180].map(x=><path key={x} d={`M${x} 112V64`} />)}
  <path d="M92 112V80h36v32" /><path d="M110 80v32" /><path d="M30 76h40M150 76h40M30 92h40M150 92h40" />
 </svg>;
}

export default function PhotoFloorPlan({existingStalls,tenants=[],onViewStall}:{existingStalls:ExistingStall[];tenants?:TenantOnRecord[];onViewStall?:(id:string)=>void}) {
 const [area,setArea]=useState<PhotoView>('all'),[selected,setSelected]=useState('');
 const [statusFilter,setStatusFilter]=useState<StatusFilter>('');
 const [colorBy,setColorBy]=useState<ColorBy>('section');
 const [query,setQuery]=useState(''),[searchOpen,setSearchOpen]=useState(false);
 const [focusRequest,setFocusRequest]=useState<{id:string;n:number}>();
 const floor:Floor=area==='upper'?'upper':'ground';
 const records=useMemo(()=>new Map((existingStalls as CurrentRecord[]).map(s=>[s.id,s])),[existingStalls]);
 /* Every stall in the records, and every stall a tenant record names, on the plan:
    on the spot painted with its number where the sheets have one, otherwise set
    out schematically. Statuses come from the stall records, and every tenant from
    the Tenant Records is named on the stall they hold; the stall record's name
    stands where no tenant record does. */
 const liveMapped=useMemo(()=>{
  const rows=new Map<string,CurrentRecord>();
  for(const s of existingStalls as CurrentRecord[])rows.set(s.id.toUpperCase(),s);
  const holders=new Map<string,string>();
  for(const t of tenants){
   const key=stallKey(t.stallId);if(!key)continue;
   if(t.name.trim())holders.set(key,t.name);
   if(!rows.has(key))rows.set(key,{id:key,section:t.section||sectionByCode(key.split('-')[0])?.name||'',status:'Occupied',tenant:t.name});
  }
  const ordered=[...rows.values()].sort((a,b)=>compareStallNumbers(a.id,b.id));
  const spots=placeStalls(ordered.map(s=>({id:s.id,upper:stallFloor(s.id)===2,number:stallNumber(s.id)})));
  return ordered.map((s,i):SceneStall=>{const holder=holders.get(s.id.toUpperCase());return {...spots[i],section:s.section,status:s.status,note:s.note??'',tenant:holder??s.tenant??'',held:!!holder};});
 },[existingStalls,tenants]);
 /* 'All sections' sets the ground floor out as the office sketched it: entrance, then
    Kakanin, Vegetables, Fish and Meat on both sides of one hallway. A stall from a
    section the sketch has no block for keeps to its own section's view. */
 /* The ground floor as the office sketched it, laid across the page like the 2nd floor, entrance on the left. */
 const overview=useMemo(()=>turnOverview(buildOverview(liveMapped.filter(s=>floorOf(s)==='ground'&&OVERVIEW_CODES.has(s.id.split('-')[0])))),[liveMapped]);
 /* The 2nd floor has no drawing: one long hallway from the stairs, its stalls in number order along both sides. */
 const upperPlan=useMemo(()=>buildCorridor(liveMapped.filter(s=>floorOf(s)==='upper')),[liveMapped]);
 const views=useMemo(()=>[{id:'all' as PhotoView,name:'All sections'},...PHOTO_AREAS,...(liveMapped.some(s=>s.area==='other')?[OTHER_AREA]:[])],[liveMapped]);
 /* Tenant records with no stall to show them on. */
 const unplaced=useMemo(()=>tenants.filter(t=>!stallKey(t.stallId)),[tenants]);
 /* A whole floor is drawn as its building; a section as its layout sheet places it. */
 const building=area==='all'?overview:area==='upper'?upperPlan:undefined;
 const stalls=useMemo(()=>building?liveMapped.filter(s=>building.slots.has(s.id)).map(s=>({...s,...building.slots.get(s.id)})):liveMapped.filter(s=>s.area===area),[area,liveMapped,building]);
 const matches=useMemo(()=>new Set(liveMapped.filter(s=>!statusFilter||(!FACILITY_IDS.has(s.id)&&statusGroup(s.status)===statusFilter)).map(s=>s.id)),[liveMapped,statusFilter]);
 const counts=useMemo(()=>{const c={Available:0,Occupied:0,Inactive:0};for(const s of stalls)if(!FACILITY_IDS.has(s.id))c[statusGroup(s.status)]+=1;return c;},[stalls]);
 const floorTotals=useMemo(()=>({ground:liveMapped.filter(s=>floorOf(s)==='ground').length,upper:liveMapped.filter(s=>floorOf(s)==='upper').length}),[liveMapped]);
 const results=useMemo(()=>{
  const q=searchKey(query.trim());if(!q)return [];
  const id=normalizeId(q).toUpperCase();const words=q.split(/\s+/);
  const exact=liveMapped.filter(s=>s.id===id);
  const rest=liveMapped.filter(s=>s.id!==id&&words.every(w=>searchKey(`${s.id} ${s.tenant} ${registerName(s.tenant)} ${s.section}`).includes(w)));
  return [...exact,...rest].slice(0,8);
 },[query,liveMapped]);
 const chosen=liveMapped.find(s=>s.id===selected);
 const original=MASTERLIST.get(selected);
 const current=records.get(selected);
 /* The view a stall is seen in: the overview when it is on it, otherwise its own section's. */
 const viewFor=(s:SceneStall):PhotoView=>floorOf(s)==='upper'?'upper':(area==='all'||area==='upper')&&overview.slots.has(s.id)?'all':s.area;
 /* Clicking in the plan keeps the view; choosing from search goes to the stall's floor and section. */
 const pick=(id:string)=>{if(liveMapped.some(s=>s.id===id))setSelected(id);};
 const find=(id:string)=>{const s=liveMapped.find(s=>s.id===id);if(!s)return;
  setArea(viewFor(s));setSelected(id);setQuery('');setFocusRequest({id,n:Date.now()});};
 const changeFloor=(next:Floor)=>{if(next===floor)return;setArea(next==='upper'?'upper':'all');setSelected('');};
 const legend=colorBy==='status'
  ?Object.entries(STATUS_COLORS).map(([name,color])=>({name,color}))
  :Object.entries(PHOTO_COLORS).filter(([code])=>floor==='upper'?code==='PS':code!=='PS').map(([code,color])=>({name:SECTION_LABELS[code],color}));
 const scope=floor==='upper'?' on the 2nd floor':area==='all'?' across all ground-floor sections':' in this section';
 const areaName=views.find(a=>a.id===area)?.name;
 return <section className="panel photo-plan" aria-labelledby="photo-plan-title">
  <header className="photo-heading"><div><span className="photo-eyebrow">TANAUAN PUBLIC MARKET</span><h3 id="photo-plan-title">Market floor plan</h3><p>View stall locations and current occupancy on both floors.</p></div>
   {/* The results stay open while focus is anywhere inside the search, so they can be reached with Tab. */}
   <div className="photo-search" role="search" onFocus={()=>setSearchOpen(true)} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setSearchOpen(false);}}><span className="material-symbols-outlined" aria-hidden="true">search</span>
    <input type="search" aria-label="Find a stall or tenant" placeholder="Find a stall or tenant…" value={query} onChange={e=>setQuery(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&results[0]){e.preventDefault();find(results[0].id);}else if(e.key==='Escape')setQuery('');}}/>
    {searchOpen&&query.trim()&&<ul className="photo-search-results" aria-label="Matching stalls">{results.length===0?<li className="photo-search-empty">No stall or tenant matches “{query.trim()}”.</li>:results.map(s=><li key={s.id}><button type="button" onClick={()=>find(s.id)}><strong>{s.id}</strong><span>{ownerLabel(s)}</span><small>{floorOf(s)==='upper'?'2nd floor':'Ground floor'} · {s.section}</small></button></li>)}</ul>}
   </div>
  </header>
  <div className="photo-filters">
   <div className="photo-floor-switch"><span>Floor</span><div role="group" aria-label="Floor">{FLOORS.map(f=><button key={f.id} type="button" aria-pressed={floor===f.id} onClick={()=>changeFloor(f.id)}><span className="material-symbols-outlined" aria-hidden="true">{f.id==='upper'?'layers':'storefront'}</span>{f.name} <b>{floorTotals[f.id]}</b></button>)}</div></div>
   {floor==='ground'?<label className="photo-section-select"><span>Market section</span><select aria-label="Market section" value={area} onChange={e=>{setArea(e.target.value as PhotoView);setSelected('');}}>{views.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
    :<div className="photo-section-select"><span>Market section</span><p className="photo-floor-note">2nd Floor · {floorTotals.upper} stalls</p></div>}
   <div className="photo-color-by"><span>Color stalls by</span><div role="group" aria-label="Color stalls by">{(['section','status'] as const).map(c=><button key={c} type="button" aria-pressed={colorBy===c} onClick={()=>setColorBy(c)}>{c==='section'?'Section':'Status'}</button>)}</div></div>
   <div className="photo-status-filter"><span>Highlight stalls</span><div role="group" aria-label="Highlight stalls by occupancy"><button type="button" aria-pressed={!statusFilter} onClick={()=>setStatusFilter('')}>All stalls</button>{FILTERS.map(f=><button key={f.id} type="button" className={f.cls} aria-pressed={statusFilter===f.id} onClick={()=>setStatusFilter(s=>s===f.id?'':f.id)}><i/>{f.name} <b>{counts[f.id]}</b></button>)}</div></div>
  </div>
  {statusFilter&&<p className="photo-filter-summary" role="status">{counts[statusFilter]} {FILTERS.find(f=>f.id===statusFilter)!.name.toLowerCase()} stalls highlighted{scope}.{statusFilter==='Inactive'?' This covers temporarily closed, closed, abandoned and under-maintenance stalls.':''} Other stalls are dimmed.</p>}
  <div className="photo-workspace"><div className="photo-stage"><PhotoScene area={area} areaName={areaName} building={building} stalls={stalls} selected={selected} matches={matches} statusFilter={statusFilter} colorBy={colorBy} focusRequest={focusRequest} onSelect={pick}/>
   <div className="photo-legend">{legend.map(l=><span key={l.name}><i style={{background:l.color}}/>{l.name}</span>)}</div></div>
   <aside className="photo-details" aria-label="Selected stall details"><div className="photo-card-head"><span className="material-symbols-outlined" aria-hidden="true">storefront</span><span>Selected stall</span>{chosen&&<button type="button" className="photo-close" aria-label="Clear selection" onClick={()=>setSelected('')}><span className="material-symbols-outlined" aria-hidden="true">close</span></button>}</div>
    <div className="photo-card-body" aria-live="polite">{chosen?<>
    <span className="photo-eyebrow">{FACILITY_IDS.has(chosen.id)?'MARKET FACILITY':floorOf(chosen)==='upper'?'2ND FLOOR STALL':'GROUND FLOOR STALL'}</span>
    <h4>{chosen.id}</h4>
    {(()=>{const statusText=FACILITY_IDS.has(chosen.id)?'Guard station':chosen.id.startsWith(`${TEMPORARY_CODE}-`)?'Temporary vendor':chosen.status==='Available'?'Vacant':chosen.status;
     const dot=FACILITY_IDS.has(chosen.id)?'#8296aa':STATUS_COLORS[chosen.status]??FILTER_TINTS[statusGroup(chosen.status)];
     return <div className="photo-facts">
      <div className="photo-owner photo-fact"><span className="material-symbols-outlined" aria-hidden="true">person</span><div><span>Tenant / stallholder</span><strong>{ownerLabel(chosen)}</strong></div></div>
      <div className="photo-fact"><span className="material-symbols-outlined" aria-hidden="true">grid_view</span><div><span>Section</span><strong>{chosen.section}</strong></div></div>
      <div className="photo-fact"><span className="material-symbols-outlined" aria-hidden="true">fact_check</span><div><span>Status</span><strong><i className="photo-status-pill" style={{'--dot':dot} as CSSProperties}><span className="photo-status-dot" style={{background:dot}}/>{statusText}</i></strong></div></div>
      <div className="photo-fact"><span className="material-symbols-outlined" aria-hidden="true">{floorOf(chosen)==='upper'?'layers':'storefront'}</span><div><span>Floor</span><strong>{floorOf(chosen)==='upper'?'2nd floor':'Ground floor'}{current?.permit&&current.permit!=='Not Recorded'?` · ${current.permit}`:''}</strong></div></div>
     </div>;})()}
    {onViewStall&&records.has(chosen.id)&&!FACILITY_IDS.has(chosen.id)&&<button type="button" className="btn-primary photo-view-details" onClick={()=>onViewStall(chosen.id)}>View details<span className="material-symbols-outlined" aria-hidden="true">arrow_forward</span></button>}
    <dl className="photo-small-print"><dt>{floorOf(chosen)==='upper'?'Number on the vendor list':schematic(chosen)?'Stall number':'Number on photograph'}</dt><dd>{Number.isFinite(chosen.number)?chosen.number:'—'}</dd></dl>
    {floorOf(chosen)==='ground'&&!schematic(chosen)&&original&&current&&chosen.tenant&&chosen.tenant!==original.tenant&&<p className="photo-note">Current records list <strong>{chosen.status==='Available'&&!chosen.held?'VACANT':registerName(chosen.tenant)}</strong>. The masterlist lists {ownerLabel({...chosen,tenant:original.tenant,status:original.status,held:false})}.</p>}
    {chosen.note&&<p className="photo-note"><strong>{floorOf(chosen)==='upper'?'Record note':'Photo note'}</strong>{chosen.note}.{floorOf(chosen)==='ground'&&!FACILITY_IDS.has(chosen.id)?' Confirm marked or unclear entries with the market office.':''}</p>}
    {isSharedStrip(chosen)&&<p className="photo-note">This number belongs to a shared strip on the sheet. Displayed markers do not imply measured stall partitions.</p>}
    {chosen.area==='fish-c'&&<p className="photo-note">The layout photographs do not show fish stalls 96–104 and 150–158, so they are set out as two facing rows in number order. Their place on the plan is schematic.</p>}
    {chosen.area==='other'&&<p className="photo-note">No layout sheet shows this stall, so it is set out with the other such stalls in number order. Its place on the plan is schematic.</p>}
    {floorOf(chosen)==='upper'&&<p className="photo-note">The 2nd floor list gives stall numbers but no layout drawing, so this position is schematic.</p>}
   </>:<div className="photo-empty"><MarketSketch/><h4>Select a stall</h4><p>Click any stall in the plan, or find one by ID or tenant name above.</p></div>}</div>
   </aside></div>
  <p className="photo-footnote">{floor==='upper'
   ?'The 2nd floor list (as of September 30, 2026) gives stall numbers but no layout drawing, so the floor is set out as one long hallway with the stairs at its left end and a row of stalls on each side, facing each other, in number order from the stairs: the first half along the top, the rest along the bottom. Positions are schematic. Tenant names and occupancy update automatically from rental records.'
   :area==='all'
    ?'All sections follow the market office’s sketch: from the entrance, Kakanin, Vegetables (fruits & vegetables, dried fish/eggs and the temporary vendors), Fish and Meat on both sides of the hallway. Stalls keep the layout sheets’ order and neighbours, read from the Kakanin end, with long sheet rows folded to fit the blocks; distances are schematic. Choose a section to see its stalls exactly as the layout sheets place them. Tenant names and occupancy update automatically from rental records.'
    :schematic({area})
     ?'No layout sheet shows these stalls, so they are set out schematically in number order. Tenant names and occupancy update automatically from rental records.'
     :'Arrangement follows the supplied layout sheets. Dimensions are schematic. Tenant names and occupancy update automatically from rental records. Handwritten layout uncertainties appear in the stall details.'}</p>
  {tenants.length>0&&<p className="photo-footnote photo-unplaced" role="note">{unplaced.length===0
   ?<>Every tenant record is on the plan: <strong>{tenants.length}</strong> {tenants.length===1?'tenant':'tenants'} on the stalls they hold.</>
   :<><strong>No stall assigned:</strong> {unplaced.length===1?'1 tenant record names':`${unplaced.length} tenant records name`} no stall, so the plan has nowhere to show {unplaced.length===1?'it':'them'} — {unplaced.map(t=>registerName(t.name)).join('; ')}. The other {tenants.length-unplaced.length} are on the plan.</>}</p>}
 </section>;
}
