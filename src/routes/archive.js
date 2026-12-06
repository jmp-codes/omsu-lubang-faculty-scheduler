// Term archiving: lets any authorized account (registrar OR a department
// chair — this is a shared page, same trust model as Rooms/Assign
// Instructors/Generate Schedule) snapshot the ENTIRE live dataset (every
// department's faculty/subjects/sections/syncPref, plus the shared
// rooms/assignments/schedule/yearPref bundle from shared-data.js) into one
// KV entry under an "archive:<id>" key, list past snapshots cheaply using
// KV metadata (no need to read every blob just to show a list), and
// restore or delete one. Counts are stored as metadata on the archive key
// itself so the list view never has to fetch the (potentially large)
// stored JSON just to show "42 faculty / 18 sections / etc." — see
// summarize() below. Restoring an archive is handled by the sibling file
// archive-restore.js, since it needs its own POST route
// (/api/archive-restore) distinct from "create a new archive" at POST
// /api/archive.
import { getRequester } from "../lib/auth.js";
import { json, unauthorized, forbidden, getJSON, keyFor, DEPARTMENTS } from "../lib/kv.js";

export const PREFIX = "archive:";
export const SHARED_KEY = "shared-data";
export const DEFAULT_SHARED = {
  rooms: [],
  assignments: {},
  yearPref: {},
  schedule: [],
  manualRemoved: {},
  previousSchedule: [],
  previousManualRemoved: {},
  hasScheduleBackup: false,
};

// Reads every KV key a full snapshot needs to cover and bundles them into
// one plain object — the exact shape archive-restore.js later writes back
// out key-by-key.
export async function snapshotCurrentData(kv) {
  const data = { faculty: {}, subjects: {}, sections: {}, syncPref: {} };
  for (const dept of DEPARTMENTS) {
    data.faculty[dept] = await getJSON(kv, keyFor("faculty", dept), []);
    data.subjects[dept] = await getJSON(kv, keyFor("subjects", dept), []);
    data.sections[dept] = await getJSON(kv, keyFor("sections", dept), []);
    data.syncPref[dept] = await getJSON(kv, keyFor("syncPref", dept), {});
  }
  const sharedRaw = await getJSON(kv, SHARED_KEY, DEFAULT_SHARED);
  data.sharedData = Object.assign({}, DEFAULT_SHARED, sharedRaw);
  return data;
}

function summarize(data) {
  let facultyCount = 0, subjectsCount = 0, sectionsCount = 0;
  for (const dept of DEPARTMENTS) {
    facultyCount += ((data.faculty && data.faculty[dept]) || []).length;
    subjectsCount += ((data.subjects && data.subjects[dept]) || []).length;
    sectionsCount += ((data.sections && data.sections[dept]) || []).length;
  }
  const scheduleCount = ((data.sharedData && data.sharedData.schedule) || []).length;
  return { facultyCount, subjectsCount, sectionsCount, scheduleCount };
}

export async function onRequestGet(context) {
  const { request, env } = context;
  try {
    const requester = await getRequester(request, env);
    if (!requester) return unauthorized();
    if (!requester.authorized) return forbidden("Your account isn't tagged with a department or the registrar role yet. Ask the registrar to fix your account's role on the Users page.");

    const kv = env.FACULTY_KV;
    const url = new URL(request.url);
    const id = url.searchParams.get("id");

    // Fetching one archive's full stored data — used by Restore (to show
    // a confirmation summary) and by Download (to build the JSON file).
    if (id) {
      if (!id.startsWith(PREFIX)) return json(400, { error: "Invalid archive id." });
      const raw = await kv.get(id, { type: "json" });
      if (!raw) return json(404, { error: "Archive not found." });
      return json(200, raw);
    }

    // No id — list every archive using KV list() metadata only, so this
    // never has to read every (potentially large) stored blob just to
    // render the table.
    const list = await kv.list({ prefix: PREFIX });
    const archives = list.keys.map((k) => {
      const m = k.metadata || {};
      return {
        id: k.name,
        label: m.label || "(untitled)",
        createdAt: m.createdAt || null,
        createdBy: m.createdBy || null,
        facultyCount: m.facultyCount || 0,
        subjectsCount: m.subjectsCount || 0,
        sectionsCount: m.sectionsCount || 0,
        scheduleCount: m.scheduleCount || 0,
      };
    });
    archives.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    return json(200, archives);
  } catch (err) {
    return json(500, { error: "Server error: " + (err && err.message ? err.message : String(err)) });
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  try {
    const requester = await getRequester(request, env);
    if (!requester) return unauthorized();
    if (!requester.authorized) return forbidden("Your account isn't tagged with a department or the registrar role yet. Ask the registrar to fix your account's role on the Users page.");

    let body;
    try {
      body = await request.json();
    } catch (e) {
      body = {};
    }
    const label = (body.label || "").trim() || ("Untitled archive — " + new Date().toISOString().slice(0, 10));

    const kv = env.FACULTY_KV;
    const data = await snapshotCurrentData(kv);
    const counts = summarize(data);
    const id = PREFIX + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
    const createdAt = new Date().toISOString();
    const metadata = Object.assign({ label, createdAt, createdBy: requester.email }, counts);

    await kv.put(id, JSON.stringify(data), { metadata });
    return json(200, Object.assign({ ok: true, id, label, createdAt, createdBy: requester.email }, counts));
  } catch (err) {
    return json(500, { error: "Server error: " + (err && err.message ? err.message : String(err)) });
  }
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  try {
    const requester = await getRequester(request, env);
    if (!requester) return unauthorized();
    if (!requester.authorized) return forbidden("Your account isn't tagged with a department or the registrar role yet. Ask the registrar to fix your account's role on the Users page.");

    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    if (!id || !id.startsWith(PREFIX)) return json(400, { error: "Invalid archive id." });

    await env.FACULTY_KV.delete(id);
    return json(200, { ok: true });
  } catch (err) {
    return json(500, { error: "Server error: " + (err && err.message ? err.message : String(err)) });
  }
}
