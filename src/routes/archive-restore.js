// Restores a previously archived snapshot (see archive.js) back over the
// live data — the inverse of "create a new archive". Overwrites every KV
// key a snapshot covers: faculty/subjects/sections/syncPref for all three
// departments, plus the shared-data bundle (rooms, instructor assignments,
// the generated schedule, year preferences, undo state). Open to any
// authorized account (registrar or chair), same as every other archive
// action — this writes across ALL departments at once regardless of who
// triggers it, since a term restore is a whole-campus operation. Deliberately
// its own route
// (POST /api/archive-restore) rather than overloading POST /api/archive,
// which already means "create a new archive" there.
import { getRequester } from "../lib/auth.js";
import { json, unauthorized, forbidden, putJSON, keyFor, DEPARTMENTS } from "../lib/kv.js";
import { PREFIX, SHARED_KEY, DEFAULT_SHARED } from "./archive.js";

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
      return json(400, { error: "Body must be a JSON object." });
    }
    const id = body.id;
    if (!id || !id.startsWith(PREFIX)) return json(400, { error: "Invalid archive id." });

    const kv = env.FACULTY_KV;
    const data = await kv.get(id, { type: "json" });
    if (!data) return json(404, { error: "Archive not found." });

    for (const dept of DEPARTMENTS) {
      await putJSON(kv, keyFor("faculty", dept), (data.faculty && data.faculty[dept]) || []);
      await putJSON(kv, keyFor("subjects", dept), (data.subjects && data.subjects[dept]) || []);
      await putJSON(kv, keyFor("sections", dept), (data.sections && data.sections[dept]) || []);
      await putJSON(kv, keyFor("syncPref", dept), (data.syncPref && data.syncPref[dept]) || {});
    }
    await putJSON(kv, SHARED_KEY, Object.assign({}, DEFAULT_SHARED, data.sharedData || {}));

    return json(200, { ok: true });
  } catch (err) {
    return json(500, { error: "Server error: " + (err && err.message ? err.message : String(err)) });
  }
}
