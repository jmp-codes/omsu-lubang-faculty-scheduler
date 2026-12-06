import { bootSession, escapeHtml, apiFetch, toast, downloadTextFile, DEPARTMENTS } from './shared.js';

let archives = [];

// Philippine academic years typically start around June/August, so before
// that a "new" calendar year still belongs to the AY that began the
// previous year — this just picks a sensible default to preselect, the
// dropdown itself covers a few years either side in case someone's
// archiving something from last year or planning ahead.
function currentAcademicYearStart(){
  const now = new Date();
  const y = now.getFullYear();
  return now.getMonth() >= 5 ? y : y - 1; // getMonth() is 0-indexed; 5 = June
}

function populateYearSelect(){
  const sel = document.getElementById('archiveYear');
  const startY = currentAcademicYearStart();
  const options = [];
  for(let offset=-2; offset<=3; offset++) options.push(startY+offset);
  sel.innerHTML = options.map(y=>`<option value="${y}-${y+1}">${y}-${y+1}</option>`).join('');
  sel.value = startY+'-'+(startY+1);
}

function fmtDate(iso){
  if(!iso) return '—';
  const d = new Date(iso);
  if(isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {year:'numeric', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'});
}

function renderTable(){
  const tbody = document.getElementById('archiveTableBody');
  tbody.innerHTML = "";
  document.getElementById('archiveEmpty').classList.toggle('hidden', archives.length>0);
  archives.forEach(a=>{
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${escapeHtml(a.label)}</strong></td>
      <td>${escapeHtml(fmtDate(a.createdAt))}</td>
      <td>${escapeHtml(a.createdBy||'—')}</td>
      <td style="font-size:12.5px; color:var(--muted);">
        ${a.facultyCount} faculty &middot; ${a.subjectsCount} subjects &middot; ${a.sectionsCount} sections &middot; ${a.scheduleCount} schedule blocks
      </td>
      <td>
        <button class="btn btn-sm restoreBtn" data-id="${escapeHtml(a.id)}" title="Overwrite the current live data with this archive">Restore</button>
        <button class="btn btn-sm downloadBtn" data-id="${escapeHtml(a.id)}" data-label="${escapeHtml(a.label)}" title="Download this archive as a JSON file">Download</button>
        <button class="btn btn-sm btn-danger deleteBtn" data-id="${escapeHtml(a.id)}" title="Permanently delete this archive">Delete</button>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function reload(){
  archives = await apiFetch('/api/archive');
  renderTable();
}

// Shared by both the standalone "Start New Term" button and the "Also
// start a new term right after archiving" checkbox on the Archive card, so
// the clearing behavior (and any future fix to it) only has to live once.
async function clearForNewTerm(){
  const shared = await apiFetch('/api/shared-data');
  const clearedShared = {
    rooms: shared.rooms || [],
    assignments: {},
    yearPref: shared.yearPref || {},
    schedule: [],
    manualRemoved: {},
    previousSchedule: [],
    previousManualRemoved: {},
    hasScheduleBackup: false,
    deptScheduleBackups: {}
  };
  await apiFetch('/api/shared-data', {method:'PUT', body: JSON.stringify(clearedShared)});
  for(const dept of DEPARTMENTS){
    // Keep each section as-is (name, year, student count) and only wipe
    // its subjectIds — the chair re-populates subjects for the new term
    // without having to recreate the sections themselves. (For a chair
    // account the server always forces writes to their own department
    // regardless of this department value, so this loop only ever
    // actually clears that chair's own sections; for the registrar it
    // runs once per department as intended.)
    const sections = await apiFetch('/api/sections?department='+encodeURIComponent(dept));
    const clearedSections = (Array.isArray(sections) ? sections : []).map(sec=> Object.assign({}, sec, {subjectIds: []}));
    await apiFetch('/api/sections?department='+encodeURIComponent(dept), {method:'PUT', body: JSON.stringify(clearedSections)});
    await apiFetch('/api/sync-pref?department='+encodeURIComponent(dept), {method:'PUT', body: JSON.stringify({})});
  }
}

document.getElementById('archiveCreateBtn').addEventListener('click', async function(){
  const semester = document.getElementById('archiveSemester').value;
  const year = document.getElementById('archiveYear').value;
  const label = `${semester}, AY ${year}`;
  const alsoClear = document.getElementById('archiveAndClearChk').checked;
  if(alsoClear && !confirm(
    `Archive "${label}" and then start a new term?\n\n`+
    `This saves a snapshot first, then clears, for every department: each section's assigned subjects (the sections themselves stay), same-time-scheduling settings, instructor assignments, and the generated schedule.\n\n`+
    `Faculty, subjects, rooms and the sections themselves are left exactly as they are. This cannot be undone from here, but you'll have the archive to look back at.`
  )) return;
  const btn = this;
  btn.disabled = true;
  try{
    const result = await apiFetch('/api/archive', {method:'POST', body: JSON.stringify({label})});
    if(alsoClear){
      try{
        await clearForNewTerm();
        toast(`Archived "${result.label}" (${result.facultyCount} faculty, ${result.subjectsCount} subjects, ${result.sectionsCount} sections, ${result.scheduleCount} schedule blocks) and cleared every section's subjects, instructor assignments and the schedule for the new term.`, 'success', 7000);
      }catch(clearErr){
        toast(`Archived "${result.label}", but could not finish clearing for the new term: ${clearErr.message} — check each page, some data may be partially cleared.`, 'error', 8000);
      }
    }else{
      toast(`Archived "${result.label}" — ${result.facultyCount} faculty, ${result.subjectsCount} subjects, ${result.sectionsCount} sections, ${result.scheduleCount} schedule blocks.`, 'success', 5000);
    }
    await reload();
  }catch(err){
    toast("Could not create the archive: " + err.message, 'error', 5000);
  }finally{
    btn.disabled = false;
  }
});

document.getElementById('archiveTableBody').addEventListener('click', async function(e){
  const restoreBtn = e.target.closest('.restoreBtn');
  const downloadBtn = e.target.closest('.downloadBtn');
  const deleteBtn = e.target.closest('.deleteBtn');

  if(restoreBtn){
    const a = archives.find(x=>x.id===restoreBtn.dataset.id);
    const label = a ? a.label : restoreBtn.dataset.id;
    if(!confirm(
      `Restore "${label}"?\n\n`+
      `This OVERWRITES every department's current faculty, subjects, sections and same-time-scheduling settings, plus rooms, instructor assignments and the generated schedule, with what was saved in this archive.\n\n`+
      `Whatever is live right now will be lost unless you've archived it too. This cannot be undone.`
    )) return;
    restoreBtn.disabled = true;
    try{
      await apiFetch('/api/archive-restore', {method:'POST', body: JSON.stringify({id: restoreBtn.dataset.id})});
      toast(`Restored "${label}".`, 'success', 5000);
    }catch(err){
      toast("Could not restore this archive: " + err.message, 'error', 5000);
    }finally{
      restoreBtn.disabled = false;
    }
    return;
  }

  if(downloadBtn){
    downloadBtn.disabled = true;
    try{
      const data = await apiFetch('/api/archive?id='+encodeURIComponent(downloadBtn.dataset.id));
      const safeLabel = (downloadBtn.dataset.label||'archive').replace(/[^a-z0-9]+/gi,'-').replace(/^-+|-+$/g,'').toLowerCase() || 'archive';
      downloadTextFile("faculty-scheduler-archive-"+safeLabel+".json", "application/json", JSON.stringify(data, null, 2));
    }catch(err){
      toast("Could not download this archive: " + err.message, 'error', 5000);
    }finally{
      downloadBtn.disabled = false;
    }
    return;
  }

  if(deleteBtn){
    const a = archives.find(x=>x.id===deleteBtn.dataset.id);
    const label = a ? a.label : deleteBtn.dataset.id;
    if(!confirm(`Permanently delete the archive "${label}"? This cannot be undone.`)) return;
    deleteBtn.disabled = true;
    try{
      await apiFetch('/api/archive?id='+encodeURIComponent(deleteBtn.dataset.id), {method:'DELETE'});
      await reload();
    }catch(err){
      toast("Could not delete this archive: " + err.message, 'error', 5000);
      deleteBtn.disabled = false;
    }
    return;
  }
});

document.getElementById('startNewTermBtn').addEventListener('click', async function(){
  const btn = this;
  if(!confirm(
    "Start a new term?\n\n"+
    "This clears, for every department: each section's assigned subjects (the sections themselves stay, so nobody has to recreate them — just add the new term's subjects back onto them), same-time-scheduling settings, instructor assignments, and the generated schedule.\n\n"+
    "Faculty, subjects, rooms and the sections themselves are left exactly as they are.\n\n"+
    "Make sure you've archived the current data first if you want to keep a copy — this cannot be undone from here."
  )) return;
  btn.disabled = true;
  try{
    await clearForNewTerm();
    toast("Every section's subjects, instructor assignments and the schedule are cleared. Sections, faculty, subjects and rooms are untouched.", 'success', 6000);
  }catch(err){
    toast("Could not finish clearing: " + err.message + " — check each page, some data may be partially cleared.", 'error', 7000);
  }finally{
    btn.disabled = false;
  }
});

(async function boot(){
  const ok = await bootSession('archive');
  if(!ok) return;
  populateYearSelect();
  await reload();
})();
