// The NOAN API as an agent built from a blueprint uses it. NOAN_API_KEY is the agent's own key.

export const NOTE_MAX = 25000;
export const PARK_TAG = "needs-human";

export class NoanError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
  // A missing permission stays missing until a person changes the key.
  get permanent() {
    return this.status === 403 && this.code === "MissingPermission";
  }
}

const base = () => `${(process.env.NOAN_API_URL || "https://api.getnoan.com").replace(/\/$/, "")}/v1`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function noan(method, path, body, { retries = 3, retryServerErrors = true } = {}) {
  const key = (process.env.NOAN_API_KEY || "").trim();
  if (!key) throw new NoanError("NOAN_API_KEY is not set", 0, "NoKey");
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${base()}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if ((res.status === 429 || (retryServerErrors && res.status >= 500)) && attempt < retries) {
      await wait(500 * 2 ** attempt);
      continue;
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) throw new NoanError(`NOAN ${method} ${path}: ${res.status} ${json?.message ?? ""}`.trim(), res.status, json?.code);
    return json;
  }
}

// Each page is the original path plus page=N, because links.next drops the filters.
export async function getAll(path) {
  const seen = new Map();
  for (let page = 1; ; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const res = await noan("GET", `${path}${sep}per_page=100&page=${page}`);
    for (const item of res.items ?? []) seen.set(item.id, item);
    if (!res.meta?.hasNext) return [...seen.values()];
  }
}

// Creates nest the new object under its resource name.
export const createdId = (res, kind) => res?.[kind]?.id ?? res?.id;

export async function blockFact(blockId) {
  const res = await noan("GET", `/facts?block_id=${encodeURIComponent(blockId)}&per_page=1`);
  return res.items?.[0] ?? null;
}

export async function tagId(name) {
  const found = (await getAll("/tags")).find((t) => t.name.toLowerCase() === name.toLowerCase());
  if (found) return found.id;
  return createdId(await noan("POST", "/tags", { name, usageInstructions: "Set by an agent's worker to track its own tasks. Leave it as it is." }), "tag");
}

export async function memberId(email) {
  const m = (await getAll("/members")).find((x) => x.email?.toLowerCase() === email.toLowerCase());
  if (!m) throw new NoanError(`No member has the email ${email}`, 0, "NoMember");
  return m.id;
}

// Tags and assignees are full replacements, so pass the whole set.
export const setTags = (taskId, ids) => noan("PUT", `/tasks/${taskId}/tags`, { tagIds: [...new Set(ids)] });
export const setAssignees = (taskId, ids) => noan("PUT", `/tasks/${taskId}/assignees`, { assigneeIds: [...new Set(ids)] });
export const comment = (taskId, content) => noan("POST", `/tasks/${taskId}/comments`, { content: content.slice(0, NOTE_MAX) });

export async function openTaskByExternalId(externalId) {
  const tasks = await getAll(`/tasks?completed=false&external_id=${encodeURIComponent(externalId)}`);
  return tasks.find((t) => t.externalId === externalId) ?? null;
}

// A created task needs a person. One waiting on that person has needs-human and no status,
// which is the board's Needs Human column; any other starts in backlog.
export async function createTask({ title, details, assignee, tagIds = [], externalId, forPerson = false }) {
  const id = createdId(await noan("POST", "/tasks", { title, details: details.slice(0, 2048), ...(forPerson ? {} : { status: "backlog" }), ...(externalId ? { externalId } : {}) }), "task");
  await setAssignees(id, [assignee]);
  const tags = forPerson ? [...tagIds, await tagId(PARK_TAG)] : tagIds;
  if (tags.length) await setTags(id, tags);
  return id;
}

export const setStatus = (taskId, status) => noan("PATCH", `/tasks/${taskId}`, { status });

export const setContacts = (taskId, ids) => noan("PUT", `/tasks/${taskId}/contacts`, { contactIds: [...new Set(ids)] });

export async function contactByEmail(email) {
  return (await noan("GET", `/contacts?email=${encodeURIComponent(email)}`)).items?.[0] ?? null;
}

// Memos come newest first.
export async function recentMemos(contactId, n = 5) {
  const res = await noan("GET", `/contacts/${contactId}`);
  return ((res.contact ?? res).memos ?? []).slice(0, n);
}

// A 5xx may have written the memo, so only a 429 is retried.
export const addMemo = (contactId, { title, content }) =>
  noan("POST", `/contacts/${contactId}/memos`, { memos: [{ content: content.slice(0, NOTE_MAX), ...(title ? { title: title.slice(0, 200) } : {}) }] }, { retryServerErrors: false });
