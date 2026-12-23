/**
 * Read chosen fields of every document in one of the learner's collections.
 *
 * The web SDK can only fetch whole documents, and a lecture document holds the
 * deck's full slide text. Building the lecture list that way downloaded every
 * slide of every term on each visit. The REST API takes a field list.
 */
import { auth, app } from "./firebase.js";
import { decodeDocId } from "./idCodec.js";

/** Firestore's typed REST value → plain JSON. */
export function decodeValue(value) {
  if (!value || "nullValue" in value) return null;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in value) return Object.fromEntries(Object.entries(value.mapValue.fields || {}).map(([k, v]) => [k, decodeValue(v)]));
  // The rest (string, boolean, timestamp, reference, bytes) are already plain.
  return Object.values(value)[0];
}

function baseUrl() {
  const project = app.options.projectId;
  const host = import.meta.env.VITEST || import.meta.env.VITE_FIREBASE_EMULATORS === "1" ? "http://127.0.0.1:8080" : "https://firestore.googleapis.com";
  return `${host}/v1/projects/${project}/databases/(default)/documents`;
}

/**
 * `fields` of every document in users/{userId}/{collection}, as
 * [{ id, data }] with decoded ids. An empty list returns ids only.
 * Throws on any failure, so the caller can fall back to the SDK.
 */
export async function selectDocuments(userId, collectionId, fields = [], { fetchImpl = fetch, getToken = () => auth.currentUser.getIdToken() } = {}) {
  const response = await fetchImpl(`${baseUrl()}/users/${encodeURIComponent(userId)}:runQuery`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await getToken()}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        select: { fields: (fields.length ? fields : ["__name__"]).map((fieldPath) => ({ fieldPath })) },
      },
    }),
  });
  if (!response.ok) throw new Error(`Firestore field read failed (${response.status}).`);
  const rows = await response.json();
  // A query that breaks off midway reports it in the stream, not the status.
  if (rows.some((row) => row.error)) throw new Error("Firestore field read was interrupted.");
  return rows.filter((row) => row.document).map(({ document }) => ({
    // The name is a path whose last part is the id exactly as we stored it.
    id: decodeDocId(document.name.slice(document.name.lastIndexOf("/") + 1)),
    data: Object.fromEntries(Object.entries(document.fields || {}).map(([k, v]) => [k, decodeValue(v)])),
  }));
}
