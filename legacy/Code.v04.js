const DB='1tAaOp2xI5fjUP9Jbw_lDHFNURrhqAKuHuwSzwidIUn0';
const db_=()=>SpreadsheetApp.openById(DB);

function rows_(n){
  return db_().getSheetByName(n).getDataRange().getValues().slice(1);
}

function day_(d=new Date()){
  return Utilities.formatDate(new Date(d),db_().getSpreadsheetTimeZone(),'yyyy-MM-dd');
}

function config_(){
  return Object.fromEntries(rows_('Settings'));
}

function refreshDashboard_(){
  const today=day_(),w=rows_('Wellbeing'),r=rows_('RPE');
  const rt=db_().getSheetByName('RPE');
  const rpeCol=rt.getRange(1,1,1,rt.getLastColumn()).getValues()[0].indexOf('RPE');
  if(rpeCol<0)throw Error('RPE column missing');
  let count=0;

  const data=rows_('Players').filter(p=>p[2]===true).map(p=>{
    const x=w.find(x=>x[2]===p[0]&&day_(x[1])===today);
    if(x)count++;

    const rr=r.filter(x=>x[2]===p[0]&&day_(x[1])===today);

    const flags=x?[
      x[10]==='No'?'Unable to train':'',
      x[6]==='Yes'?'Pain':'',
      x[3]<=2?'Poor sleep':'',
      x[9]<=2?'Fatigue':'',
      x[5]==='Yes'?'Stress':''
    ].filter(Boolean).join('; '):'Missing';

    return [
      p[1],
      ...(x?x.slice(3,12):Array(9).fill('')),
      rr.length?rr[rr.length-1][rpeCol]:'',
      flags||'No flags'
    ];
  });

  const t=db_().getSheetByName('Daily Overview');
  if(t.getLastRow()>1)t.getRange(2,1,t.getLastRow()-1,12).clearContent();
  if(data.length)t.getRange(2,1,data.length,12).setValues(data);
  const scores=data.map(x=>x[10]).filter(x=>typeof x==='number'&&x>=1&&x<=10);
  t.getRange('N1:O4').setValues([['Metric','Today'],['Wellbeing compliance',count+' / '+data.length],['RPE compliance',scores.length+' / '+data.length],['Average RPE',scores.length?scores.reduce((a,b)=>a+b,0)/scores.length:'']]);
  return count+' / '+data.length;
}

function dailyReport_(){
  refreshTrends_();
  const compliance=refreshDashboard_(),email=config_()['Reminder email'];
  if(email)MailApp.sendEmail(
    String(email),
    'Performance OS daily report',
    'Wellbeing compliance: '+compliance+'\nDashboard: '+db_().getUrl()
  );
}

function onOpen(){
  SpreadsheetApp.getUi().createMenu('Performance OS')
    .addItem('Release RPE today','releaseRpe_')
    .addItem('Close RPE today','closeRpe_')
    .addItem('Rest day today','restDay_')
    .addItem('Training day today','trainingDay_')
    .addItem('Refresh dashboard','refreshDashboard_')
    .addItem('Refresh historical trends','refreshTrends_')
    .addItem('Initialize v0.4','upgradeV04_')
    .addItem('Generate player links','playerLinks_')
    .addToUi();
}

function playerLinks_(){
  const url=ScriptApp.getService().getUrl();
  if(!url)throw Error('Deploy as web app first');
  const s=db_();
  let t=s.getSheetByName('Player Links')||s.insertSheet('Player Links');
  t.clearContents();
  t.appendRow(['Player','Private demo link']);
  const p=rows_('Players').filter(x=>x[2]===true);
  if(p.length)t.getRange(2,1,p.length,2).setValues(
    p.map(x=>[x[1],url+'?token='+encodeURIComponent(x[3])])
  );
}

function player_(token){
  if(typeof token!=='string'||!token)throw Error('Invalid link');
  const p=rows_('Players').find(x=>x[2]===true&&x[3]===token);
  if(!p)throw Error('Invalid link');
  return p;
}

function safeText_(v){
  return /^[=+@\-\s]/.test(v)?"'"+v:v;
}

function submitCheckin(token,d){
  const lock=LockService.getScriptLock();
  lock.waitLock(10000);

  try{
    const p=player_(token),now=new Date(),date=day_(now);
    const state=state_(p);
    if(!d || d.type!==state.next)throw Error('Questionnaire unavailable or already completed. Refresh the page.');

    if(d.type==='wellness'){
      const score=x=>Number.isInteger(x)&&x>=1&&x<=5;
      const yn=x=>['Yes','No'].includes(x);

      if(
        !score(d.sleep)||
        !score(d.fatigue)||
        !Number.isFinite(d.hours)||
        d.hours<0||d.hours>24||d.hours*2%1!==0||
        !yn(d.stress)||!yn(d.pain)||!yn(d.ready)||
        [d.loc1,d.loc2,d.notes].some(x=>typeof x!=='string'||x.length>500)||
        (d.pain==='Yes'&&!d.loc1.trim())
      )throw Error('Complete all required answers');

      if(rows_('Wellbeing').some(x=>x[2]===p[0]&&day_(x[1])===date))
        throw Error('Already submitted today');

      db_().getSheetByName('Wellbeing').appendRow([
        now,date,p[0],d.sleep,d.hours,d.stress,d.pain,
        d.pain==='Yes'?safeText_(d.loc1):'',
        d.pain==='Yes'?safeText_(d.loc2):'',
        d.fatigue,d.ready,safeText_(d.notes)
      ]);

    }else if(d.type==='rpe'){

      if(!Number.isInteger(d.rpe)||d.rpe<1||d.rpe>10)
        throw Error('Choose an RPE score from 1 to 10');

      const t=db_().getSheetByName('RPE');

      if(t.getRange(1,1,1,t.getLastColumn()).getValues()[0].join('|')!=='Timestamp|Date|ID|RPE')
        throw Error('RPE database upgrade required');

      t.appendRow([now,date,p[0],d.rpe]);

    }else{
      throw Error('Invalid type');
    }

    try{
      refreshDashboard_();
    }catch(e){
      console.error(e);
      return 'Saved. Dashboard refresh needed.';
    }

    return 'Submitted successfully';

  }finally{
    lock.releaseLock();
  }
}

function doGet(e){
  let p;
  try{
    p=player_(e.parameter.token);
  }catch(err){
    return HtmlService.createHtmlOutput('Invalid player link. Ask your practitioner.');
  }

  const token=JSON.stringify(p[3]);
  const initial=JSON.stringify(state_(p));

  return HtmlService.createHtmlOutput(`<!doctype html>
<html>
<head>
<style>
body{
  font:16px system-ui;
  background:#f2f5f3;
  color:#17352e;
  margin:0;
}
main{
  max-width:480px;
  margin:auto;
  padding:20px;
}
section{
  background:white;
  border-radius:20px;
  padding:20px;
}
label{
  display:block;
  margin:16px 0 6px;
}
select,input,textarea,button{
  box-sizing:border-box;
  width:100%;
  padding:12px;
  font:inherit;
  border:1px solid #ccd5d0;
  border-radius:10px;
}
button{
  background:#17352e;
  color:white;
  margin-top:20px;
  cursor:pointer;
}
button:disabled{opacity:.5}
[hidden]{display:none!important}
.rpe-grid{
  display:grid;
  grid-template-columns:repeat(5,minmax(0,1fr));
  gap:8px;
  margin:20px 0 10px;
}
.rpe-option{
  background:#f2f5f3;
  color:#17352e;
  font-size:22px;
  font-weight:600;
  min-height:58px;
  padding:8px;
  margin:0;
}
.rpe-option[aria-pressed="true"]{
  background:#17352e;
  color:white;
  border-color:#17352e;
}
.scale-labels{
  display:flex;
  justify-content:space-between;
  font-size:12px;
  color:#66766d;
}
#selection{
  text-align:center;
  min-height:24px;
  font-weight:600;
  margin:20px 0 0;
}
#status{
  text-align:center;
  font-weight:500;
}
</style>
</head>
<body>
<main>
<small>PERFORMANCE OS / DEMO v0.4</small>
<h1>Daily check-in</h1>
<section>

<p id="message" role="status"></p>
<input type="hidden" id="type" value="wellness">
<div id="w">

<label>How did you sleep?
<select id="sleep">
<option value="">Choose</option>
${['Insomnia','Restless sleep','Difficulty falling asleep','Good','Very restful'].map((v,i)=>'<option value="'+(i+1)+'">'+(i+1)+' – '+v+'</option>').join('')}
</select>
</label>

<label>How many hours did you sleep?
<input id="hours" type="number" min="0" max="24" step="0.5">
</label>

<label>Do you experience any stress?
<select id="stress">
<option value="">Choose</option>
<option>No</option>
<option>Yes</option>
</select>
</label>

<label>Do you experience any (muscle) pain?
<select id="pain" onchange="painToggle()">
<option value="">Choose</option>
<option value="No">No, feeling good</option>
<option>Yes</option>
</select>
</label>

<div id="locations" hidden>
<label>Pain location 1 (include left/right)
<input id="loc1" maxlength="500" placeholder="e.g. Left hamstring">
</label>
<label>Pain location 2 (optional)
<input id="loc2" maxlength="500">
</label>
</div>

<label>What is your fatigue status?
<select id="fatigue">
<option value="">Choose</option>
${['Very fatigued','Slightly fatigued','Normal','Fresh','Not fatigued at all'].map((v,i)=>'<option value="'+(i+1)+'">'+(i+1)+' – '+v+'</option>').join('')}
</select>
</label>

<label>Are you able to train?
<select id="ready">
<option value="">Choose</option>
<option>Yes</option>
<option>No</option>
</select>
</label>

<label>Notes (optional)
<textarea id="notes" maxlength="500"></textarea>
</label>

</div>

<div id="r" hidden>
<h2>Post-training RPE</h2>
<p>How hard was today's training session?</p>

<div class="rpe-grid" role="group" aria-label="RPE score">
${Array.from({length:10},(_,i)=>
'<button type="button" class="rpe-option" aria-pressed="false" onclick="pickRpe('+(i+1)+')">'+(i+1)+'</button>'
).join('')}
</div>

<div class="scale-labels">
<span>1 – Very easy</span>
<span>10 – Maximal effort</span>
</div>

<p id="selection" aria-live="polite">Choose your score</p>
</div>

<button id="send" onclick="send()">Submit</button>
<p id="status" role="status"></p>

</section>
<small>Fictional data only. Do not enter real health information.</small>
</main>

<script>
const el=id=>document.getElementById(id);
const v=id=>el(id).value;
let selectedRpe=0;
let busy=false;
function render(state){
  el('type').value=state.next||'';
  el('w').hidden=state.next!=='wellness';
  el('r').hidden=state.next!=='rpe';
  el('send').hidden=!state.next;
  el('send').textContent=state.next==='rpe'?'Submit RPE':'Submit wellbeing';
  el('message').textContent=state.message;
}
render(${initial});
function refreshState(){google.script.run.withSuccessHandler(render).withFailureHandler(()=>{}).checkinState(${token});}
setInterval(()=>{if(!busy && !v('type'))refreshState()},15000);

function toggle(){
  el('w').hidden=v('type')!=='wellness';
  el('r').hidden=!el('w').hidden;
  el('send').textContent=v('type')==='rpe'?'Submit RPE':'Submit';
  el('status').textContent='';
}

function painToggle(){
  el('locations').hidden=v('pain')!=='Yes';
}

function pickRpe(n){
  if(busy)return;
  selectedRpe=n;
  document.querySelectorAll('.rpe-option').forEach(b=>{
    b.setAttribute('aria-pressed',String(Number(b.textContent)===n));
  });
  el('selection').textContent='Selected RPE: '+n+'/10';
  el('status').textContent='';
}

function setBusy(state){
  busy=state;
  el('send').disabled=state;
  el('type').disabled=state;
  document.querySelectorAll('.rpe-option').forEach(b=>b.disabled=state);
}

function send(){
  if(busy)return;
  const type=v('type');
  let d={type};

  if(type==='wellness'){
    if(
      ['sleep','hours','stress','pain','fatigue','ready'].some(k=>!v(k))||
      (v('pain')==='Yes'&&!v('loc1').trim())||
      !el('hours').checkValidity()
    ){
      el('status').textContent='Complete all required answers';
      return;
    }

    Object.assign(d,{
      sleep:Number(v('sleep')),
      hours:Number(v('hours')),
      stress:v('stress'),
      pain:v('pain'),
      loc1:v('loc1'),
      loc2:v('loc2'),
      fatigue:Number(v('fatigue')),
      ready:v('ready'),
      notes:v('notes')
    });

  }else{
    if(selectedRpe<1||selectedRpe>10){
      el('status').textContent='Choose your RPE score';
      return;
    }
    d.rpe=selectedRpe;
  }

  setBusy(true);
  el('status').textContent='Submitting…';

  google.script.run
    .withSuccessHandler(x=>{
      setBusy(false);
      if(type==='rpe'){
        selectedRpe=0;
        document.querySelectorAll('.rpe-option').forEach(b=>{
          b.setAttribute('aria-pressed','false');
        });
        el('selection').textContent='Choose your score';
      }
      el('status').textContent=x;
      el('send').hidden=true;
      el('w').hidden=true;el('r').hidden=true;el('type').value='';
      refreshState();
    })
    .withFailureHandler(x=>{
      el('status').textContent=x.message;
      setBusy(false);
    })
    .submitCheckin(${token},d);
}
</script>
</body>
</html>`)
.addMetaTag('viewport','width=device-width, initial-scale=1')
.setTitle('Performance OS');
}

function mode_(){const c=config_();return (c['Control date'] instanceof Date?day_(c['Control date']):String(c['Control date']))===day_() ? String(c['Day mode']) : 'training';}
function state_(p){
 const date=day_(), mode=mode_();
 const w=rows_('Wellbeing').some(x=>x[2]===p[0]&&day_(x[1])===date);
 const r=rows_('RPE').some(x=>x[2]===p[0]&&day_(x[1])===date);
 if(mode==='rest')return {next:'',message:'Rest day. No check-in required.'};
 if(mode==='rpe'&&!r)return {next:'rpe',message:'Post-training check-in'};
 if(!w)return {next:'wellness',message:'Complete your daily wellbeing.'};
 return {next:'',message:r?'All check-ins completed. Thank you.':'Wellbeing completed. RPE will appear when released by staff.'};
}
function checkinState(token){return state_(player_(token));}
function setMode_(mode){
 const lock=LockService.getScriptLock();lock.waitLock(10000);
 try{const t=db_().getSheetByName('Settings');
 for(const [k,v] of [['Control date',day_()],['Day mode',mode]]){
 const i=t.getDataRange().getValues().findIndex(x=>x[0]===k);
 if(i<0)t.appendRow([k,v]);else t.getRange(i+1,2).setValue(v);
 }
 // Store date as plain text to prevent automatic date conversion.
 const i=t.getDataRange().getValues().findIndex(x=>x[0]==='Control date');t.getRange(i+1,2).setNumberFormat('@').setValue(day_());
 }finally{lock.releaseLock();}
}
function releaseRpe_(){setMode_('rpe');}
function closeRpe_(){setMode_('training');}
function restDay_(){setMode_('rest');}
function trainingDay_(){setMode_('training');}
function upgradeV04_(){refreshDashboard_();refreshTrends_();}
function refreshTrends_(){
 const s=db_(),t=s.getSheetByName('Historical Trends')||s.insertSheet('Historical Trends');
 const names=new Map(rows_('Players').map(p=>[p[0],p[1]]));const map=new Map();
 function get(x){const date=day_(x[1]),key=date+'|'+x[2];if(!map.has(key))map.set(key,[date,names.get(x[2])||x[2],x[2],'','','','']);return map.get(key);}
 rows_('Wellbeing').forEach(x=>{if(!x[2])return;const a=get(x);a[3]=x[3];a[4]=x[4];a[5]=x[9];});
 rows_('RPE').forEach(x=>{if(x[2])get(x)[6]=x[3];});
 const data=[...map.values()].sort((a,b)=>b[0].localeCompare(a[0])||String(a[1]).localeCompare(String(b[1])));
 t.clearContents();t.getRange(1,1,1,7).setValues([['Date','Player','ID','Sleep quality','Sleep hours','Fatigue','RPE']]).setBackground('#17352e').setFontColor('white').setFontWeight('bold');
 if(data.length){if(t.getMaxRows()<data.length+1)t.insertRowsAfter(t.getMaxRows(),data.length+1-t.getMaxRows());t.getRange(2,1,data.length,7).setValues(data);}t.setFrozenRows(1);
}
