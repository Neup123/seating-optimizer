/* Phase 3: an API-driven visual client, with no seating or rule evaluation. */
import { floorDisplayName, renderPlanWorkspace } from "./plan-workspace.js";
import { tableFitsRoom, appendRoomMarkers } from "./room-outline.js";
import { renderGenericRules, displayRuleName, describeRuleEffect, ruleCounts, SPLIT_TERM_LABELS } from "./v2-rules.js";
import { attributeKey, attributeVocabulary, normalizeTags, attachAttributeSuggestions, attributeValues, normalizeAttributeValue } from "./attribute-vocabulary.js";
import { renderScoreBadge, renderScoreLegend, formatSignedPoints, scoreScale, planScoreScale, styleRuleRow } from "./rule-visuals.js";
const SVG_NS = "http://www.w3.org/2000/svg";
const SCREENS = [["import", "Guest import"], ["rules", "Rules"], ["map", "Venue map"], ["plan", "Seating plan"]];
const LIST_VIEWS = new Set(["people", "people-floor", "groups", "groups-table", "not-seated"]);
const PRINT_DOCUMENTS = [
  ["people", "People list"], ["people-floor", "People by floor"],
  ["groups", "Table list"], ["groups-table", "Per-table pages"],
  ["not-seated", "Not seated in main room"],
  ["floor", "Floor maps PDF"], ["cards", "Table cards PDF"]
];
const SESSION_KEY = "seating-optimizer:session:v2";
const LEGACY_SESSION_KEY = "seating-optimizer:session:v1";
const TEMPLATES_KEY = "seating-optimizer:templates:v2";
const LEGACY_TEMPLATES_KEY = "seating-optimizer:templates:v1";
const SESSION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // Seven days since last saved change.
const SESSION_FIELDS = ["screen", "view", "importFile", "preview", "mapping", "importResult",
  "guests", "nextManualGuestId", "guestEditorScope", "guestEditorTarget", "guestEditorField", "ruleEngine", "ruleMechanism", "rulePresetId", "ruleQuery", "rules", "nextRule", "zones", "tables", "layout",
  "focusedFloor", "sessionId", "seconds", "reviewListMode", "plan", "lastGoodPlan", "planStale", "cardsPerPage", "includeReasons", "listFields", "notice", "error", "templateName", "templateSelected", "templateDrawerOpen", "selectedPlanItem", "expandedPartyKey", "workspaceQuery", "workspaceFloor", "workspaceSort", "focusedTableId", "printFormat", "manualInstructions", "nextManualId", "advancedSolver"];

function storedJSON(key, fallback) {
  try {
    const value = window.localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch (_) { return fallback; }
}
function deepCopy(value) { return JSON.parse(JSON.stringify(value)); }
function recentSession(key) {
  const candidate = storedJSON(key, null);
  if (candidate?.saved_at && (!Number.isFinite(candidate.saved_at) ||
      Date.now() - candidate.saved_at > SESSION_RETENTION_MS)) {
    try { window.localStorage.removeItem(key); } catch (_) { /* storage disabled */ }
    return null;
  }
  return candidate;
}

/** Spread new tables across a centered packing grid before looking for tight fits.
 * Actual drawings (including manual moves) and the room outline remain authoritative.
 */
export function nextFreeTablePosition(floor, width, height, gap = 8) {
  const maxX = Math.floor(floor.width - width);
  const maxY = Math.floor(floor.height - height);
  if (maxX < 0 || maxY < 0 || !Number.isFinite(maxX + maxY)) return null;
  const axis = max => {
    const values = [];
    for (let n = Math.min(gap, max); n <= max; n += gap) values.push(n);
    if (!values.includes(max)) values.push(max);
    if (!values.includes(0)) values.push(0);
    return values;
  };
  const overlaps = (x, y, other) => {
    const ox = Number(other.x), oy = Number(other.y);
    const ow = Number(other.width), oh = Number(other.height);
    return x < ox + ow + gap && x + width + gap > ox &&
      y < oy + oh + gap && y + height + gap > oy;
  };
  const tables = floor.tables || [];
  const fits = (x, y) => !tables.some(other => overlaps(x, y, other)) &&
    tableFitsRoom(floor.room_outline, x, y, width, height);
  const packingAxis = (max, size) => {
    const count = Math.min(32, 1 + Math.floor(max / (size + gap)));
    const step = count > 1 ? Math.max(size + gap, Math.floor((max - 2 * gap) / (count - 1))) : 0;
    const inset = Math.floor((max - (count - 1) * step) / 2);
    return Array.from({length: count}, (_, i) => inset + i * step);
  };
  let best = null, bestSpacing = -1;
  for (const y of packingAxis(maxY, height)) for (const x of packingAxis(maxX, width)) {
    if (!fits(x, y)) continue;
    if (!tables.length) return { x, y };
    // Distance normalized by canvas dimensions, so a wide room still reaches
    // both rows early; a fixed grid does not fragment the remaining slots.
    let spacing = Infinity;
    for (const other of tables)
      spacing = Math.min(spacing, ((x + width / 2 - other.x - other.width / 2) / floor.width) ** 2 +
        ((y + height / 2 - other.y - other.height / 2) / floor.height) ** 2);
    if (spacing > bestSpacing) { best = { x, y }; bestSpacing = spacing; }
  }
  if (best) return best;
  // Irregular rooms and moved tables may leave a valid non-grid slot.
  for (const y of axis(maxY)) for (const x of axis(maxX)) if (fits(x, y)) return { x, y };
  return null;
}

/** Atomically rekey only fields whose schema represents a TABLE reference.
 * Do not replace arbitrary strings: labels and criteria may coincidentally
 * contain the same text, and must not be silently altered.
 */
export function renamedTableState(tables, layout, rules, instructions, oldId, newId) {
  const nextId = String(newId || "").trim();
  if (!nextId || nextId === oldId || tables.some(t => t.id === nextId))
    throw Error("Choose a new, unique table ID.");
  if (!tables.some(t => t.id === oldId))
    throw Error("The table to rename no longer exists.");
  const copy = {
    tables: deepCopy(tables), layout: deepCopy(layout),
    rules: deepCopy(rules), instructions: deepCopy(instructions || [])
  };
  for (const t of copy.tables) if (t.id === oldId) {
    t.id = nextId;
    if (!t.name || t.name === oldId) t.name = nextId;
  }
  for (const floor of copy.layout.floors || [])
    for (const drawing of floor.tables || [])
      if (drawing.table_id === oldId) drawing.table_id = nextId;
  for (const rule of copy.rules) {
    if (rule.table === oldId) rule.table = nextId;
    if (rule.parameters?.table === oldId) rule.parameters.table = nextId;
    if (rule.legacy_source?.parameters?.table === oldId)
      rule.legacy_source.parameters.table = nextId;
    for (const tier of rule.tiers || []) {
      if (Array.isArray(tier.tables))
        tier.tables = tier.tables.map(id => id === oldId ? nextId : id);
    }
  }
  for (const instruction of copy.instructions) {
    if (instruction.place_type === "table" && instruction.place_id === oldId)
      instruction.place_id = nextId;
    if (instruction.guest_tables) for (const [guestId, tableId]
      of Object.entries(instruction.guest_tables))
      if (tableId === oldId) instruction.guest_tables[guestId] = nextId;
  }
  return copy;
}

/** Zone owns floor scoring metadata; the portable drawing mirrors it.
 * A validated portable-layout import deliberately adopts the drawing's value
 * (including explicit []). The import API fills omitted metadata from the
 * supplied existing zones; older snapshots with no mirror keep canonical tags.
 */
function syncFloorMetadata(zones, layout, from = "zone") {
  const byId = new Map(zones.map(zone => [zone.id, zone]));
  for (const floor of layout.floors || []) {
    const zone = byId.get(floor.zone_id);
    if (!zone) continue;
    const defined = Array.isArray(floor.properties);
    const value = from === "drawing" && defined ? floor.properties :
      (Array.isArray(zone.properties) ? zone.properties : (defined ? floor.properties : []));
    zone.properties = [...value];
    floor.properties = [...value];
  }
  for (const zone of zones) if (!Array.isArray(zone.properties)) zone.properties = [];
}

function syncDrawingMetadata(tables, layout, from = "table") {
  // One metadata mapping for import, edits, templates and solver submissions.
  // Table owns scoring metadata. A new portable layout is the only input
  // that intentionally imports drawing metadata into the canonical Table.
  const byId = new Map(tables.map(table => [table.id, table]));
  for (const floor of layout.floors || []) for (const drawing of floor.tables || []) {
    const table = byId.get(drawing.table_id);
    if (!table) continue;
    if (from === "drawing") {
      table.properties = [...(drawing.properties || [])];
      table.small_group_priority = Boolean(drawing.small_group_priority);
    } else {
      drawing.properties = [...(table.properties || [])];
      drawing.small_group_priority = Boolean(table.small_group_priority);
    }
  }
}


function partyName(assignment) {
  const names = assignment.guest_names || [];
  const proposed = assignment.group_name?.trim();
  if (proposed && !/^(registration:|guest:)/i.test(proposed) &&
      (names.length === 1 ||
       !names.some(name => name.trim().toLocaleLowerCase() === proposed.toLocaleLowerCase())))
    return proposed;
  const parts = names.map(name => /^(.*) \((\d+)\/(\d+)\)$/.exec(name));
  if (parts.length && parts.every(part => part && part[1] === parts[0][1] && part[3] === parts[0][3]) &&
      !names.some(name => name === parts[0][1]))
    return parts[0][1];
  if (names.length === 1 && names[0]?.trim() &&
      !/^(registration:|guest:)/i.test(names[0].trim()))
    return names[0].trim();
  let neutral = names.length === 1 ? "Guest" : "Party";
  while (names.some(name => name.trim().toLocaleLowerCase() === neutral.toLocaleLowerCase()))
    neutral = "Unnamed " + neutral;
  return neutral;
}
function ruleLabel(rule, fallback) {
  // Never surface an internal rule ID as an operator-facing label.
  if (rule) return displayRuleName(rule);
  if (["capacity", "table_capacity"].includes(fallback)) return "Chair capacity";
  return "Solver constraint";
}
function importedPartyName(guest) {
  if (guest.group_name?.trim()) return guest.group_name.trim();
  const generated = /^(.*) \((\d+)\/(\d+)\)$/.exec(guest.name || "");
  return generated ? generated[1] : (guest.name || guest.group_id || guest.id);
}
function partyMembers(assignment) {
  const names = assignment.guest_names || [];
  const parts = names.map(name => /^(.*) \((\d+)\/(\d+)\)$/.exec(name));
  const generated = parts.length && parts.every(part => part && part[1] === parts[0][1] &&
    part[3] === parts[0][3]) && parts[0][1] === partyName(assignment);
  if (generated || names.every(name => !name.trim() || name === partyName(assignment))) return [];
  return names;
}


function element(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
}
function append(parent, ...children) {
  for (const child of children.flat()) {
    if (child !== null && child !== undefined) parent.append(child);
  }
  return parent;
}
function action(label, callback, className = "secondary", id) {
  const b = element("button", className, label);
  b.type = "button";
  if (id) b.id = id;
  b.addEventListener("click", callback);
  return b;
}
function iconAction(title, kind, callback, className = "secondary icon-button", id, showText = false) {
  const b = action("", callback, className, id);
  b.title=title;b.setAttribute("aria-label", title);
  const svg=document.createElementNS(SVG_NS,"svg");
  svg.setAttribute("width","19");svg.setAttribute("height","19");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("fill","none");svg.setAttribute("stroke","currentColor");
  svg.setAttribute("stroke-width","2");svg.setAttribute("stroke-linejoin","round");
  svg.setAttribute("stroke-linecap","round");svg.setAttribute("aria-hidden","true");
  const shapes={
    download:["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4","m7 10 5 5 5-5","M12 15V3"],
    printer:["M6 9V2h12v7","M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2","M6 14h12v8H6z"],
    list:["M8 6h13","M8 12h13","M8 18h13","M3 6h.01","M3 12h.01","M3 18h.01"],
    map:["M3 6 9 3l6 3 6-3v15l-6 3-6-3-6 3z","M9 3v15","M15 6v15"],
    tables:["M3 3h18v18H3z","M3 10h18","M10 3v18"],
    people:["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2","M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8","M22 21v-2a4 4 0 0 0-3-3.87","M16 3.13a4 4 0 0 1 0 7.75"],
    check:["M20 6 9 17l-5-5"],
    upload:["M12 16V3","m5 10 7-7 7 7","M3 16v4a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-4"],
    plus:["M12 5v14","M5 12h14"]
  };
  for (const path of shapes[kind] || shapes.list) {
    const item=document.createElementNS(SVG_NS,"path");
    item.setAttribute("d",path);svg.append(item);
  }
  b.append(svg);
  if (showText) b.append(element("span","",title));
  return b;
}
function fileControl(title, input, visibleLabel = "") {
  // Keep the file input programmable and accessible without native chooser chrome.
  input.classList.add("visually-hidden-file");
  input.setAttribute("aria-label", title);
  const chooser = iconAction(title, "upload", () => input.click(),
    "secondary icon-button", input.id + "-trigger");
  if (visibleLabel) chooser.append(element("span", "", visibleLabel));
  return append(element("div", "file-picker"), chooser, input);
}
function textField(label, value, onChange, options = {}) {
  const holder = element("label", "field");
  holder.append(element("span", "", label));
  const field = document.createElement("input");
  field.type = options.type || "text";
  field.value = value === null || value === undefined ? "" : String(value);
  if (options.id) field.id = options.id;
  if (options.placeholder) field.placeholder = options.placeholder;
  if (options.min !== undefined) field.min = String(options.min);
  if (options.step !== undefined) field.step = String(options.step);
  if (options.required) field.required = true;
  field.addEventListener("change", () => onChange(field.value));
  holder.append(field);
  return holder;
}
function selectField(label, choices, current, onChange, options = {}) {
  const holder = element("label", "field");
  holder.append(element("span", "", label));
  const field = document.createElement("select");
  if (options.id) field.id = options.id;
  for (const candidate of choices) {
    const value = Array.isArray(candidate) ? candidate[0] : candidate;
    const title = Array.isArray(candidate) ? candidate[1] : candidate;
    const o = document.createElement("option");
    o.value = value;
    o.textContent = title;
    field.append(o);
  }
  field.value = String(current === null || current === undefined ? "" : current);
  field.addEventListener("change", () => onChange(field.value));
  holder.append(field);
  return holder;
}
function card(title, description) {
  const holder = element("section", "card");
  if (title) holder.append(element("h2", "", title));
  if (description) holder.append(element("p", "muted", description));
  return holder;
}
function row(...nodes) { return append(element("div", "row"), nodes); }
function grid(...nodes) { return append(element("div", "grid"), nodes); }
function issuesList(issues) {
  const holder = element("div", "stack");
  for (const issue of issues || []) {
    const d = element("div", "problem" + (issue.severity === "warning" ? " warning" : ""),
      (issue.row == null ? "File" : "Row " + issue.row) +
      (issue.column ? " · " + issue.column : "") + ": " + issue.message);
    holder.append(d);
  }
  return holder;
}
function safeNumber(input) {
  const number = Number(input);
  return Number.isFinite(number) ? number : NaN;
}
function patternCountError(value) {
  // Avoid Number("") === 0, fractional/negative values and implicit string coercion.
  const canonical = typeof value === "number" ? String(value) : value;
  if (typeof canonical === "string" && /^(0|[1-9][0-9]*)$/.test(canonical)) {
    const count = Number(canonical);
    if (Number.isSafeInteger(count) && count <= 100000) return "";
  }
  return "Enter a whole number from 0 to 100000 (no blanks or fractions).";
}
const propertyKey = attributeKey;
function propertyLabel(value) { return propertyKey(value) === "accessible" ? "Accessible" : value; }

function propertySelection(input) {
  // A JSON array preserves an older layout's explicit property spelling
  // (even a legacy literal comma) instead of silently splitting it on save.
  let tags;
  try { tags = JSON.parse(input || "[]"); }
  catch (_) { throw Error("Choose valid attributes."); }
  if (!Array.isArray(tags) || tags.some(tag => typeof tag !== "string" || !tag.trim()))
    throw Error("Choose valid attributes.");
  const normalized = normalizeTags(tags);
  if (normalized.length !== tags.length)
    throw Error("Attribute names must be unique (case-insensitive).");
  return normalized;
}
function typedProperties(value, vocabulary) {
  const text = value.trim();
  if (!text) return [];
  const suggestions = new Map(vocabulary.map(tag => [propertyKey(tag), tag]));
  // Selecting an explicit legacy tag that happens to contain a comma must
  // preserve that tag. Otherwise a comma-paste adds multiple textual tags.
  const exact = suggestions.get(propertyKey(text));
  if (exact) return [exact];
  return normalizeTags(text).map(tag => suggestions.get(propertyKey(tag)) || tag);
}
function pickerValues(container, id, includeDraft = false) {
  const hidden = Array.from(container.querySelectorAll("input[type=hidden]")).find(input => input.id === id);
  if (!hidden) throw Error("The attribute editor is unavailable.");
  const selected = propertySelection(hidden.value);
  if (!includeDraft) return selected;
  // Create floor/table is an explicit action: include any intentionally
  // entered attribute still in the picker instead of discarding it silently.
  const picker = hidden.closest(".attribute-picker");
  const pending = picker.querySelector('input[type="text"]').value.trim();
  if (!pending) return selected;
  const vocabulary = [...picker.querySelectorAll("datalist option")].map(option => option.value);
  const added = typedProperties(pending, vocabulary);
  if (!added.length) throw Error("Enter at least one attribute.");
  return normalizeTags([...selected, ...added]);
}
function attributeFocus(id) {
  const picker = document.getElementById(id)?.closest(".attribute-picker");
  const active = document.activeElement;
  if (!picker || !active || !picker.contains(active)) return null;
  return { id, key: active.dataset.attributeKey ?? null };
}
function propertyDraft(id) {
  return document.getElementById(id)?.closest(".attribute-picker")
    ?.querySelector("input[type=text]")?.value || "";
}
function restorePropertyDraft(id, text) {
  if (!text.trim()) return;
  const input = document.getElementById(id + "-tag");
  if (input) {
    input.value = text;
    input.dispatchEvent(new window.Event("input", {bubbles:true}));
  }
}
function propertyDraftError(id, message) {
  const picker = document.getElementById(id)?.closest(".attribute-picker");
  const feedback = picker?.querySelector(".property-feedback");
  if (feedback) {
    feedback.textContent = message;
    feedback.hidden = false;
  }
  picker?.querySelector("input[type=text]")?.focus();
}
function restoreAttributeFocus(snapshot) {
  if (!snapshot) return;
  const picker = document.getElementById(snapshot.id)?.closest(".attribute-picker");
  if (!picker) return;
  const checkbox = [...picker.querySelectorAll("input[type=checkbox]")]
    .find(check => check.dataset.attributeKey === snapshot.key);
  (checkbox || picker.querySelector("input[type=text]"))?.focus({preventScroll:true});
}
function encodeBytes(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}
async function encodeFile(file) {
  if (!file || file.size > 10_000_000) throw Error("File must be smaller than 10 MB.");
  return encodeBytes(new Uint8Array(await file.arrayBuffer()));
}
function encodeText(text) { return encodeBytes(new TextEncoder().encode(text)); }

export function friendlyApiError(error) {
  const message = typeof error?.message === "string" ? error.message : String(error || "");
  if (error instanceof TypeError || /failed to fetch|fetch failed|networkerror|network request failed|load failed|err_name_not_resolved/i.test(message))
    return "Could not reach the server — check your connection and try again.";
  return message || "The server could not complete this request. Please try again.";
}

export function createGateway(fetcher = fetch) {
  async function request(path, options, resultType = "json") {
    let response;
    try { response = await fetcher(path, options); }
    catch (error) { throw Error(friendlyApiError(error), { cause: error }); }
    if (!response.ok) {
      let detail = await response.text();
      try { const parsed = JSON.parse(detail); detail = typeof parsed.detail === "string" ? parsed.detail : JSON.stringify(parsed.detail); }
      catch (_) { /* preserve human-readable HTTP error */ }
      throw Error(friendlyApiError(Error(detail || "Server returned HTTP " + response.status + ". Please try again.")));
    }
    return resultType === "blob" ? response.blob() :
      resultType === "text" ? response.text() : response.json();
  }
  return {
    get: (path) => request(path),
    post: (path, value, type = "json") => request(path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(value)
    }, type)
  };
}

export function createApp(root, api = createGateway()) {
  function emptySession() {
    return {
      screen: "import", view: "table", viewContent: null, viewError: "",
      importFile: null, preview: null, mapping: {}, confirmedImport: null, importResult: null, guests: [],
      nextManualGuestId: 1, guestEditorScope: "family", guestEditorTarget: "", guestEditorField: "",
      catalog: [], statusCapabilities: null, ruleEngine: "intra", ruleMechanism: "split_term", rulePresetId: "", ruleQuery: "", expandedRuleId: null, rules: [], nextRule: 1,
      zones: [], tables: [], layout: { floors: [] }, focusedFloor: "",
      sessionId: "session-" + Date.now().toString(36), seconds: 5, reviewListMode:"table", advancedSolver: false, solving: false, plan: null, lastGoodPlan: null, planStale: false, pendingNewSession: false, restoredAfterFailure: false, mobileVenuePane: "map", editingRoomOutline: false, roomDraft: null, markerDraft: null, pendingTableRename: {}, cardsPerPage: 1, includeReasons: false, listFields: [],
       selectedPlanItem: null, expandedPartyKey: null, workspaceQuery: "", workspaceFloor: "",
       workspaceSort: "table", focusedTableId: "", printFormat: "groups-table",
       manualInstructions: [], nextManualId: 1, overflowChoice: "", pendingUnseatGroupId: null, reassignMode: null,
       reassignResponse: null, reassignPlaceType: "table",
       reassignPlaceId: "", reassignAllowSplit: false,
      notice: "", error: false, retryAction: null,
      templateName: "", templateSelected: "", templateDrawerOpen: false, storageWarning: "", validatedTables: {}, validatedFloors: {}
    };
  }
  const state = emptySession();
  // Backend owns both the status vocabulary and its permitted operations.
  // Fail closed until its policy is loaded; never infer privileges from labels.
  function planHasCapability(status, capability) {
    return state.statusCapabilities?.[status]?.[capability] === true;
  }
  function validatePlanCapabilities(reply) {
    if (!reply || typeof reply !== "object" || Array.isArray(reply) ||
        Object.keys(reply).length === 0 ||
        Object.values(reply).some(policy => !policy || typeof policy !== "object" ||
          ["complete","printable","reviewable","retryable"].some(key =>
            typeof policy[key] !== "boolean"))) {
      throw Error("The server returned an invalid seating plan status policy.");
    }
    return reply;
  }
  // Uncommitted invalid text stays visible through re-renders, but never enters rules.
  const invalidPatternDrafts = new WeakMap();
  // The canonical record, not its transient DOM editor, owns the most
  // recent validation request. A re-render/screen switch must not let an
  // older response overwrite a newer attribute or drawing edit.
  const venueEditRevisions = new WeakMap();
  function beginVenueEdit(record) {
    const revision = Symbol();
    venueEditRevisions.set(record, revision);
    return revision;
  }
  function isCurrentVenueEdit(record, revision) {
    return venueEditRevisions.get(record) === revision;
  }
  const savedTemplates = storedJSON(TEMPLATES_KEY, storedJSON(LEGACY_TEMPLATES_KEY, []));
  const templates = Array.isArray(savedTemplates) ? savedTemplates : [];
  const previous = recentSession(SESSION_KEY) || recentSession(LEGACY_SESSION_KEY);
  if ([1, 2].includes(previous?.version) && previous.data && Array.isArray(previous.data.guests) &&
      Array.isArray(previous.data.rules) && Array.isArray(previous.data.tables) &&
      Array.isArray(previous.data.zones) && Array.isArray(previous.data.layout?.floors)) {
    for (const key of SESSION_FIELDS) {
      if (Object.hasOwn(previous.data, key)) state[key] = previous.data[key];
    }
    if (!Array.isArray(state.manualInstructions))
      state.manualInstructions = state.plan?.manual_instructions || [];
    state.notice = "Restored your previous planning session.";
    state.needsMigration = previous.version === 1 || state.rules.some(rule => rule.shape);
    state.error = false;
  }
  syncFloorMetadata(state.zones, state.layout);
  // A spreadsheet's raw base64 bytes are never restored into the next saved snapshot.
  if (state.importFile?.content_base64) {
    state.importFile = { filename: state.importFile.filename };
    // Sanitization is itself a data change; purge old bytes immediately.
    saveSession();
  }
  if (!state.needsMigration) for (const rule of state.rules) {
    if (rule.mechanism && !rule.name?.trim()) rule.name = displayRuleName(rule);
  }
  if (!state.plan && state.lastGoodPlan) state.planStale = true;
  let viewObjectUrl = null;
  let listContentEndpoint = null;
  let viewRequest = 0;
  let inputVersion = 0;
  let working = false;
  let noticesIssued = 0;
  let confirmingErase = false;
  let manualGuestAddOpen = false;
  let manualGuestFamily = "";

  function hasInvalidStoredPatternCounts(rules) {
    return (rules || []).some(rule => rule.enabled !== false && rule.shape === "global_pattern" &&
      (!Array.isArray(rule.parameters?.conditions) ||
        rule.parameters.conditions.some(condition =>
          !condition || typeof condition.value !== "number" || patternCountError(condition.value))));
  }
  function assertValidPatternCounts() {
    const invalidDraft = state.rules.some(rule => rule.enabled !== false && rule.shape === "global_pattern" &&
      (rule.parameters?.conditions || []).some(condition => invalidPatternDrafts.has(condition)));
    if (invalidDraft || hasInvalidStoredPatternCounts(state.rules))
      throw Error("Fix the highlighted global-pattern count fields before saving or solving.");
  }

  function saveSession() {
    if (hasInvalidStoredPatternCounts(state.rules)) {
      state.storageWarning = "An invalid global-pattern count cannot be saved. Correct it on Rules.";
      return;
    }
    const data = {};
    for (const key of SESSION_FIELDS) data[key] = state[key];
    try {
      window.localStorage.setItem(SESSION_KEY, JSON.stringify({ version: 2, saved_at: Date.now(), data }));
      state.storageWarning = "";
    } catch (_) {
      // Import source data can exceed the per-origin quota; retain all imported
      // guests, mapping, rules, layout and solution instead of losing the session.
      if (data.importFile?.content_base64) {
        data.importFile = { filename: data.importFile.filename };
        try {
          window.localStorage.setItem(SESSION_KEY, JSON.stringify({ version: 2, saved_at: Date.now(), data }));
          state.storageWarning = "Source spreadsheet could not be cached. Re-select it to redo the import.";
          return;
        } catch (_) { /* even the smaller snapshot did not fit */ }
      }
      state.storageWarning = "Browser storage is unavailable or full; this session may not survive a reload.";
    }
  }
  function saveTemplates() {
    if (templates.some(template => hasInvalidStoredPatternCounts(template.rules)))
      throw Error("A template contains an invalid global-pattern count; correct it before saving.");
    try { window.localStorage.setItem(TEMPLATES_KEY, JSON.stringify(templates)); }
    catch (_) { throw Error("Cannot save templates: browser storage is unavailable or full. Export the configuration instead."); }
  }
  function configuration(name) {
    assertValidPatternCounts();
    if (!name) throw Error("Enter a configuration name.");
    if (!state.layout.floors.length || !state.tables.length)
      throw Error("Add a floor and at least one table before saving a configuration.");
    if (configuredTables().length !== state.tables.length)
      throw Error("All configured tables need a positive chair capacity.");
    syncDrawingMetadata(state.tables, state.layout);
    syncFloorMetadata(state.zones, state.layout);
    return deepCopy({
      version: 2, name, zones: state.zones, tables: state.tables,
      layout: state.layout, rules: state.rules
    });
  }
  function applyConfiguration(config) {
    const copy = deepCopy(config);
    if (copy.version !== 2) throw Error("Migrate this template through the API first.");
    if (hasInvalidStoredPatternCounts(copy.rules))
      throw Error("Imported configuration contains an invalid global-pattern count.");
    state.zones = copy.zones;
    state.tables = copy.tables;
    state.layout = copy.layout;
    state.editingRoomOutline = false;
    state.roomDraft = null;
    state.markerDraft = null;
    state.pendingTableRename = {};
    state.validatedFloors = {};
    syncDrawingMetadata(state.tables, state.layout);
    syncFloorMetadata(state.zones, state.layout);
    state.rules = copy.rules;
    for (const rule of state.rules) {
      if (rule.mechanism && !rule.name?.trim()) rule.name = displayRuleName(rule);
    }
    state.nextRule = Math.max(1, ...state.rules.map(r => {
      const match = /^rule-(\d+)$/.exec(r.id);
      return match ? Number(match[1]) + 1 : 1;
    }));
    state.focusedFloor = state.layout.floors[0]?.zone_id || "";
    state.templateName = copy.name;
    invalidate();
  }
  function clearBrowserData() {
    ++inputVersion;
    const catalog = state.catalog;
    const statusCapabilities = state.statusCapabilities;
    // Saved templates can contain named party targets, so clear both versions as well.
    templates.splice(0);
    Object.assign(state, emptySession(), { catalog, statusCapabilities });
    state.notice = "Saved guest data, planning sessions and templates cleared from this browser.";
    confirmingErase = false;
    render();
    for (const key of [SESSION_KEY, LEGACY_SESSION_KEY, TEMPLATES_KEY, LEGACY_TEMPLATES_KEY]) {
      try { window.localStorage.removeItem(key); } catch (_) {
        state.storageWarning = "Browser storage could not be cleared. Clear site data in browser settings.";
        render();
      }
    }
  }
  function newSession() {
    ++inputVersion;
    const catalog = state.catalog;
    const statusCapabilities = state.statusCapabilities;
    clearObjectUrl();
    Object.assign(state, emptySession(), { catalog, statusCapabilities });
    if (Array.isArray(catalog) && catalog.length) {
      state.ruleEngine = catalog[0].engine;
      state.ruleMechanism = catalog[0].mechanism;
    }
    announce("New empty session started. Saved configuration templates are still available.");
  }
  function requestNewSession() {
    state.pendingNewSession = true;
    render();
    // An accidental Enter can only open this confirmation. Focus the safe choice.
    root.querySelector("#cancel-new-session")?.focus();
  }
  function cancelNewSession() {
    state.pendingNewSession = false;
    render();
    root.querySelector("#new-session")?.focus();
  }
  // Change handlers on inputs sometimes update state without re-rendering.
  root.addEventListener("change", saveSession);


  function announce(message, error = false, draw = true) {
    noticesIssued += 1;
    state.notice = message;
    state.error = error;
    if (draw) render();
  }
  async function attempt(task) {
    if (working) return;
    working = true;
    state.retryAction = null;
    const earlierNotices = noticesIssued;
    try {
      await task();
      // Downloads have no separate success notice, unlike a rejected import:
      // preserve explicit validation notices while clearing stale network errors.
      if (state.error && !state.retryAction && earlierNotices === noticesIssued)
        announce("Request completed successfully.", false);
    }
    catch (error) {
      state.retryAction = task;
      // The retry/error controls render synchronously. Release the gate first
      // so an immediate correction click cannot be silently discarded.
      working = false;
      announce(friendlyApiError(error), true);
    }
    finally { working = false; }
  }
  function invalidate() {
    ++inputVersion;
    if (["optimal", "feasible"].includes(state.plan?.status))
      state.lastGoodPlan = deepCopy(state.plan);
    if (state.lastGoodPlan) state.planStale = true;
    state.plan = null; state.viewContent = null; state.selectedPlanItem = null;
    state.reassignMode = null; state.reassignResponse = null;
    state.pendingUnseatGroupId = null;
    clearObjectUrl(); ++viewRequest;
  }
  function currentFloor() { return state.layout.floors.find(f => f.zone_id === state.focusedFloor); }
  function configuredTables() { return state.tables.filter(t => Number.isInteger(Number(t.capacity)) && Number(t.capacity) > 0); }
  function projectProblem() {
    assertValidPatternCounts();
    if (!state.guests.length) throw Error("Import or add valid guests before solving.");
    if (!state.tables.length || !state.zones.length) throw Error("Configure tables and floors before solving.");
    if (configuredTables().length !== state.tables.length) throw Error("Every table requires its own positive chair capacity.");
    syncFloorMetadata(state.zones, state.layout);
    syncDrawingMetadata(state.tables, state.layout);
    return {
      session_id: state.sessionId,
      zones: state.zones.map(z => ({ id: z.id, name: z.name, properties: [...(z.properties || [])] })),
      tables: state.tables.map(t => ({ id: t.id, zone_id: t.zone_id,
        capacity: Number(t.capacity), name: t.name || null, properties: [...(t.properties || [])],
        small_group_priority: Boolean(t.small_group_priority) })),
      guests: state.guests,
      rules: state.rules,
      manual_instructions: state.manualInstructions || [],
      config: { time_limit_seconds: Number(state.seconds), workers: 8, random_seed: 42 },
      layout: state.layout.floors.length ? state.layout : null
    };
  }
  function importColumnHeaders() {
    return new Map(Object.entries(state.mapping || {})
      .filter(([, target]) => typeof target === "string" && target.startsWith("attribute."))
      .map(([header, target]) => [target.slice("attribute.".length), header]));
  }
  function attributeLabel(key, importHeaders) {
    return importHeaders.get(key) || key.replace(/_+/g, " ").replace(/^./, char => char.toUpperCase());
  }
  function listEndpoint(view) {
    if (view === "not-seated") return "/v2/exports/not-seated-list/html";
    const people = view === "people" || view === "people-floor";
    const grouped = view === "people-floor" || view === "groups-table";
    const by = people ? (grouped ? "floor" : "combined") : (grouped ? "table" : "combined");
    const available = new Set((state.plan?.assignments || []).flatMap(
      entry => (entry.guest_attributes || []).flatMap(attrs => Object.keys(attrs))));
    const query = new URLSearchParams({group_by: by, include_reasons: String(Boolean(state.includeReasons))});
    const importHeaders = people ? importColumnHeaders() : null;
    for (const field of (state.listFields || [])) if (available.has(field)) {
      query.append("fields", field);
      if (people) query.append("field_labels", attributeLabel(field, importHeaders));
    }
    return "/v2/exports/" + (people ? "people-list" : "table-list") + "/html?" + query.toString();
  }
  function planForExport() {
    // Older browser snapshots have the venue labels but no solved label map.
    return {...state.plan, zone_names: {
      ...Object.fromEntries(state.zones.filter(zone => zone.name?.trim())
        .map(zone => [zone.id, zone.name.trim()])),
      ...state.plan?.zone_names
    }};
  }
  function printDocumentLabel() {
    return PRINT_DOCUMENTS.find(([id]) => id === state.printFormat)?.[1] || "Seating plan";
  }
  function tableCardsEndpoint() {
    return "/v2/exports/table-cards/pdf" +
      (state.cardsPerPage === 1 ? "" : "?cards_per_page=" + state.cardsPerPage);
  }
  function clearObjectUrl() {
    if (viewObjectUrl && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(viewObjectUrl);
    viewObjectUrl = null;
  }
  function downloadBlob(data, name, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    if (typeof URL.createObjectURL !== "function") throw Error("File downloads are unavailable in this browser.");
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = name;
    document.body.append(a);
    a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function drawHeader() {
    const sidebar = element("aside", "sidebar");
    const brand = element("div", "brand", "Seating Plan Optimizer");
    brand.append(element("span", "", "Event meal planning"));
    sidebar.append(brand);
    const nav = element("nav", "nav");
    nav.setAttribute("aria-label", "Workflow screens");
    SCREENS.forEach(([screen, name], index) => {
      const b = action("", () => { state.screen = screen; render(); }, "");
      b.append(element("span", "step", "0" + (index + 1)), element("span", "", name));
      b.id = "nav-" + screen;
      if (state.screen === screen) b.setAttribute("aria-current", "page");
      nav.append(b);
    });
    sidebar.append(nav);
    return sidebar;
  }
  function render(persist = true) {
    if (state.screen === "plan" && state.view === "print" &&
        LIST_VIEWS.has(state.printFormat) && typeof state.viewContent === "string" &&
        listContentEndpoint !== listEndpoint(state.printFormat)) {
      void loadView("print");
      return;
    }
    if (persist !== false && !state.needsMigration) saveSession();
    root.replaceChildren();
    const shell = element("div", "shell");
    shell.append(drawHeader());
    const main = element("main", "workspace");
    const header = element("div", "topline");
    const text = element("div");
    const title = SCREENS.find(([screen]) => screen === state.screen)?.[1] || "Seating Plan";
    const subtitles = {
      import: "Import or edit guests and family attributes for rules",
      rules: "Define who, what, where and priority",
      map: "Place tables and set chair counts",
      plan: "Solve and review the operator's choices"
    };
    text.append(element("h1", "", title), element("p", "", subtitles[state.screen]));
    const stats = element("div", "stats");
    stats.append(element("span", "pill", state.guests.length + " guests"),
      element("span", "pill", state.tables.length + " tables"),
      element("span", "pill", state.rules.length + " rules · " + ruleCounts(state.rules)));
    header.append(text, stats);
    main.append(header);
    const newButton = action(state.screen === "import" ? "New session" : "＋", requestNewSession,
      state.screen === "import" ? "quiet small" : "quiet small icon-button", "new-session");
    newButton.title = "Start a new empty session";
    newButton.setAttribute("aria-label", newButton.title);
    main.append(row(newButton, element("span", "save-state", state.storageWarning
      ? "Changes could not be saved" : "✓ Saved locally")));
    if (state.pendingNewSession) {
      const confirmation = element("section", "card reset-confirmation");
      confirmation.id = "new-session-confirmation";
      confirmation.setAttribute("role", "group");
      confirmation.setAttribute("aria-label", "Confirm starting a new empty session");
      confirmation.append(
        element("h2", "", "Discard this planning session?"),
        element("p", "problem", "Starting over removes the guests, tables, rules and current seating plan saved in this browser. This cannot be undone."),
        row(
          action("Keep current session", cancelNewSession, "secondary small", "cancel-new-session"),
          action("Discard session and start new", newSession, "danger small", "confirm-new-session")
        )
      );
      confirmation.addEventListener("keydown", event => {
        if (event.key === "Escape") { event.preventDefault(); cancelNewSession(); }
      });
      main.append(confirmation);
    }
    if (state.storageWarning) main.append(element("p", "problem", state.storageWarning));
    const notice = element("div", "notice" + (state.error ? " error" : ""), state.notice);
    notice.setAttribute("role", "status");
    notice.id = "notice";
    if (state.notice) main.append(notice);
    if (state.error && state.retryAction) {
      main.append(row(action("Retry failed action", () => attempt(state.retryAction),
        "primary", "retry-action")));
    }
    if (state.screen === "import") main.append(renderImport());
    else if (state.screen === "rules") main.append(renderRules());
    else if (state.screen === "map") main.append(renderMap());
    else main.append(renderPlan());
    shell.append(main);
    root.append(shell);
  }

  function guestGroups() {
    const groups = new Map();
    for (const guest of state.guests) {
      const id = guest.group_id || "guest:" + guest.id;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(guest);
    }
    return groups;
  }

  function newGuestIdentity(prefix) {
    // Persist the counter; never derive identity from a mutable display name.
    let id;
    if (!Number.isSafeInteger(state.nextManualGuestId) || state.nextManualGuestId < 1 || state.nextManualGuestId>=Number.MAX_SAFE_INTEGER-1)
      state.nextManualGuestId = 1;
    do { id = prefix + state.nextManualGuestId++; }
    while (state.guests.some(g => g.id === id || g.group_id === id) ||
      (state.manualInstructions || []).some(instruction => instruction.group_id === id) ||
      state.rules.some(rule => rule.target===id || rule.targets?.includes(id) ||
        rule.criterion?.field==="party" && rule.criterion.value===id));
    return id;
  }

  function renderGuestEditor() {
    const area = card("Guests and family attributes",
      "Add people manually or edit imported values. Attributes do not change seating until you enable a rule that uses them.");
    area.id = "guest-attribute-editor";
    const groups = guestGroups();
    const groupLabel = members => {
      const label=importedPartyName(members[0]);
      const namedMembers=members.map(member=>member.name).filter(name=>name!==label).slice(0,3);
      return label + " · " + members.length + (members.length===1 ? " person" : " people") +
        (namedMembers.length && !namedMembers.every(name=>/ \(\d+\/\d+\)$/.test(name)) ? " · " + namedMembers.join(", ") : "");
    };
    // Use real stored IDs, not display names, for every selection. Distinct
    // families or people can legitimately share the same visible name.
    const families = [...groups].map(([id,members]) => [id, groupLabel(members)]);
    // Distinguish even identical family labels without displaying technical IDs.
    const labels=new Map();
    for (const [,label] of families) labels.set(label,(labels.get(label)||0)+1);
    const labelIndex=new Map();
    for (const choice of families) if (labels.get(choice[1])>1) {
      const label=choice[1], index=(labelIndex.get(label)||0)+1; labelIndex.set(label,index);
      choice[1]=label+" (group "+index+")";
    }
    const add = element("details", "manual-guest-add");
    add.open = manualGuestAddOpen || !state.guests.length;
    add.addEventListener("toggle",()=>{if (add.isConnected) manualGuestAddOpen=add.open;});
    add.append(element("summary", "", "Add a person manually"));
    const form = element("form", "stack");
    const name = textField("Guest name", "", () => {}, {id:"manual-guest-name", placeholder:"Enter the person's name"});
    // The sentinel cannot collide with an actual imported group ID.
    let newFamilyChoice="__new_family__";
    while(groups.has(newFamilyChoice)) newFamilyChoice+="_";
    const family = selectField("Family", [["", "Individual (no family group)"],
      [newFamilyChoice, "Create a family"], ...families], groups.has(manualGuestFamily)?manualGuestFamily:"", () => {}, {id:"manual-guest-family"});
    const familyName = textField("New family name", "", () => {}, {id:"manual-family-name",placeholder:"Enter a family name"});
    familyName.hidden = true;
    family.querySelector("select").addEventListener("change", event => {
      familyName.hidden = event.target.value !== newFamilyChoice;
    });
    const chair = element("label", "check-inline");
    const chairInput = document.createElement("input");
    chairInput.type = "checkbox"; chairInput.id = "manual-guest-chair"; chairInput.checked = true;
    chair.append(chairInput, element("span", "", "Needs a chair (uncheck only for a lap infant)"));
    const create = element("button", "secondary small", "Add person");
    create.type = "submit"; create.id = "add-manual-guest";
    form.append(grid(name,family),familyName,chair,create);
    form.addEventListener("submit", event => {
      event.preventDefault();
      if (working) return announce("Wait for the current import or solve step to finish.", true);
      const personName = name.querySelector("input").value.trim();
      const familyChoice = family.querySelector("select").value;
      const newName = familyName.querySelector("input").value.trim();
      if (!personName) return announce("Enter the guest's name before adding a person.",true);
      if (familyChoice === newFamilyChoice && !newName)
        return announce("Enter a name for the new family.",true);
      // Imported single-person groups have a stable party key even when
      // group_id is absent. Convert that one individual to a real group
      // using its already existing party key if another person joins it.
      let group = null, label = null;
      if (familyChoice === newFamilyChoice) {
        group = newGuestIdentity("manual-family-"); label = newName;
      } else if (familyChoice) {
        const members = guestGroups().get(familyChoice);
        if (!members) return announce("That family is no longer available. Choose again.", true);
        group = familyChoice; label = importedPartyName(members[0]);
        for (const member of members) {
          if (!member.group_id) member.group_id = group;
          if (!member.group_name) member.group_name = label;
        }
      }
      const guest = {id:newGuestIdentity("manual-guest-"),name:personName,
        group_id:group,group_name:label,requires_chair:chairInput.checked,attributes:{}};
      state.guests.push(guest);
      manualGuestAddOpen=true; manualGuestFamily=group || "";
      state.guestEditorScope = "guest"; state.guestEditorTarget = guest.id; state.guestEditorField = "";
      invalidate(); state.retryAction = null;
      announce("Added " + guest.name + ". Add more people or set attributes below.");
    });
    add.append(form); area.append(add);
    if (!state.guests.length) {
      area.append(element("p", "empty", "No guests yet. Import a spreadsheet or add a person above."));
      return area;
    }
    area.append(element("h3", "", "Edit an attribute"));
    const scope = state.guestEditorScope === "guest" ? "guest" : "family";
    const targetChoices = scope === "family" ? families : state.guests.map(g =>
      [g.id,g.name + (g.group_name && g.group_name !== g.name ? " · " + g.group_name : "")]);
    const selected = targetChoices.some(([id]) => id === state.guestEditorTarget) ? state.guestEditorTarget : "";
    area.append(grid(selectField("Apply to", [["guest","One person"],["family","All members of a family"]],scope,value=>{
      state.guestEditorScope = value; state.guestEditorTarget = ""; state.guestEditorField = ""; render();
    },{id:"guest-scope"}), selectField(scope === "family" ? "Family" : "Guest",
      [["",scope === "family" ? "Choose a family" : "Choose a guest"],...targetChoices],selected,value=>{
        state.guestEditorTarget=value; state.guestEditorField=""; render();
    },{id:"guest-attribute-target"})));
    if (!selected) {
      area.append(element("p", "muted", "Choose the exact person or family you want to edit. No attribute is selected by default."));
      return area;
    }
    const selectedMembers = scope === "family" ? groups.get(selected) : state.guests.filter(g=>g.id===selected);
    if (!selectedMembers?.length) return area;
    const allFields = [...new Set(state.guests.flatMap(g=>Object.keys(g.attributes || {})))].sort((a,b)=>a.localeCompare(b));
    const fieldHeaders = importColumnHeaders();
    const fields = [...new Set(selectedMembers.flatMap(g=>Object.keys(g.attributes || {})))].sort((a,b)=>a.localeCompare(b));
    const valuesFor = field => selectedMembers.map(g=>g.attributes && Object.hasOwn(g.attributes,field) ?
      normalizeAttributeValue(g.attributes[field]) : undefined);
    const fieldName = key => attributeLabel(key,fieldHeaders);
    const displayValue = value => value === undefined || value === "" ? "Not set" : String(value);
    const valueKey = value => value===undefined||value==="" ? "missing" : typeof value === "string" && value ? JSON.stringify(normalizeTags(value).map(attributeKey).sort()) : JSON.stringify([typeof value,value]);
    const shared = values => values.length>0 && values.every(value=>valueKey(value)===valueKey(values[0]));
    const existing = element("div","stack guest-attribute-values");
    if (fields.length) {
      const table = element("table");
      const header = element("tr");
      ["Attribute",scope === "family" ? "Current family values" : "Current value",""].forEach(t=>header.append(element("th","",t)));
      table.append(append(element("thead"),header));
      const body = element("tbody");
      for (const field of fields) {
        const values = valuesFor(field);
        const unique = [...new Map(values.map(value=>[valueKey(value),displayValue(value)])).values()];
        const line = element("tr");
        const contents = unique.length === 1 ? unique[0] : "Mixed: " + unique.join(" · ");
        line.append(element("td","",fieldName(field)),element("td","",contents),
          append(element("td"),action("Edit",()=>{
            state.guestEditorField=field; render(); root.querySelector("#guest-attribute-value")?.focus();
          },"quiet small")));
        body.append(line);
      }
      table.append(body); existing.append(append(element("div","table-scroll"),table));
    } else existing.append(element("p","muted","No attributes are set for this selection yet."));
    area.append(existing);
    const editor = element("form","stack guest-attribute-form");
    const field = textField("Attribute field",state.guestEditorField || "",()=>{},
      {id:"guest-attribute-field",placeholder:"Choose or type a field, for example language"});
    const value = textField("Values", "", ()=>{},
      {id:"guest-attribute-value",placeholder:"Choose or type one or more comma-separated values"});
    const fieldInput = field.querySelector("input"), valueInput = value.querySelector("input");
    const fieldSuggestions = attachAttributeSuggestions(fieldInput,"guest-attribute-fields",allFields);
    const valueSuggestions = attachAttributeSuggestions(valueInput,"guest-attribute-values",[]);
    const knownHint = element("p","muted");
    // In addition to typing, offer explicit additions from the same observed
    // vocabulary; native datalist matching does not support a multi-token
    // suffix consistently across browsers.
    const knownSelect = selectField("Add an existing value", [["","Choose an existing value"]], "", next=>{
      if (!next) return;
      valueInput.value = normalizeTags([...normalizeTags(valueInput.value),next]).join(", ");
      knownSelect.querySelector("select").value="";
    },{id:"guest-attribute-known-value"});
    const resolveField = raw => {
      const typed=raw.trim();
      const matches=allFields.filter(key=>attributeKey(key)===attributeKey(typed));
      if(allFields.includes(typed))return {key:typed,ambiguous:false};
      return {key:matches.length===1?matches[0]:typed,ambiguous:matches.length>1};
    };
    const clear = action("Clear this attribute",()=>{
      const {key,ambiguous}=resolveField(fieldInput.value);
      if(ambiguous)return announce("More than one field has that name. Choose its exact spelling.",true);
      if (!key || !selectedMembers.some(g=>Object.hasOwn(g.attributes || {},key)))
        return announce("Choose an existing attribute to clear.", true);
      if (working) return announce("Wait for the current import or solve step to finish.", true);
      // Compact explicit removal applies only to the selected scope and field.
      for (const guest of selectedMembers)
        guest.attributes = Object.fromEntries(Object.entries(guest.attributes || {}).filter(([k])=>k!==key));
      state.guestEditorField=key; invalidate(); state.retryAction=null;
      announce("Cleared " + fieldName(key) + " from " + selectedMembers.length +
        (selectedMembers.length===1 ? " person." : " family members."));
    },"quiet small","clear-guest-attribute");
    const apply = element("button","secondary","Apply attribute");
    apply.type="submit"; apply.id="apply-guest-attribute";
    const refresh = (prefill=true) => {
      const {key,ambiguous}=resolveField(fieldInput.value);
      if(!ambiguous)fieldInput.value=key;
      const local = key ? valuesFor(key) : [];
      const observed = state.guests.flatMap(g=>attributeValues(g.attributes && Object.hasOwn(g.attributes,key) ? g.attributes[key] : undefined));
      const scalarTypes = [...new Set(observed.map(v=>typeof v))];
      const numeric = scalarTypes.length===1 && scalarTypes[0]==="number";
      const boolean = scalarTypes.length===1 && scalarTypes[0]==="boolean";
      if (prefill) {
        const same = shared(local);
        valueInput.value = same && local[0]!==undefined ? String(local[0]) : "";
      }
      const suggestions = numeric || boolean ? [...new Set(observed.map(String))] :
        normalizeTags([...observed.filter(v=>typeof v==="string"),...attributeVocabulary(state)]);
      valueSuggestions.replaceChildren(...suggestions.map(v=>{
        const option=element("option"); option.value=v; return option;
      }));
      const select = knownSelect.querySelector("select");
      select.replaceChildren(append(element("option","","Choose an existing value")));
      select.options[0].value="";
      for (const suggestion of suggestions) {
        const option=element("option","",suggestion); option.value=suggestion; select.append(option);
      }
      knownSelect.hidden=numeric||boolean;
      knownHint.textContent = numeric ? "This is a numeric field. Enter a number to keep numeric comparisons available." :
        boolean ? "This is a true/false field. Choose or type true or false." :
        "Separate multiple values with commas. Existing values are suggestions; they do not activate any rule.";
      if (local.length && !shared(local)) knownHint.textContent +=
        " Members have different current values; applying replaces this field for every selected member.";
    };
    fieldInput.addEventListener("change",()=>refresh(true));
    editor.addEventListener("submit",event=>{
      event.preventDefault();
      if (working) return announce("Wait for the current import or solve step to finish.", true);
      const {key,ambiguous}=resolveField(fieldInput.value);
      // Preserve arbitrary existing imported keys, including e.g. Age (years).
      // Reserve only dangerous object-property names or NEW rule expressions.
      if(ambiguous)return announce("More than one field has that name. Choose its exact spelling.",true);
      const reserved=["name","party","party_size","youngest_age(family)","oldest_age(family)"].includes(key)||/^(min|max|any|any_tag)\(.+\)$/.test(key);
      if(!key||/[\r\n\x00]/.test(key)||["__proto__","prototype","constructor"].includes(key)||!allFields.includes(key)&&reserved)
        return announce("Choose or enter a nonempty attribute field name, not a reserved guest or rule field.",true);
      const observed = state.guests.flatMap(g=>attributeValues(g.attributes && Object.hasOwn(g.attributes,key) ? g.attributes[key] : undefined));
      const raw=valueInput.value.trim();
      let normalized;
      if (observed.length && observed.every(v=>typeof v==="number")) {
        normalized=Number(raw); if (!raw || !Number.isFinite(normalized)) return announce("Enter a valid number for this attribute.",true);
      } else if (observed.length && observed.every(v=>typeof v==="boolean")) {
        if (!["true","false"].includes(raw.toLowerCase())) return announce("Enter true or false for this attribute.",true);
        normalized=raw.toLowerCase()==="true";
      } else normalized=normalizeAttributeValue(raw);
      if (normalized === "") return announce("Enter at least one value, or use Clear this attribute to remove it.",true);
      for (const guest of selectedMembers) guest.attributes={...(guest.attributes || {}),[key]:normalized};
      state.guestEditorField=key; invalidate(); state.retryAction=null;
      announce("Updated " + fieldName(key) + " for " + selectedMembers.length +
        (selectedMembers.length===1 ? " person." : " family members."));
    });
    editor.append(field,fieldSuggestions,value,valueSuggestions,knownSelect,knownHint,row(apply,clear));
    area.append(editor); refresh();
    return area;
  }

  function renderImport() {
    const blocked = message => {
      state.retryAction = null;
      announce(message, true);
    };
    const importStep = task => working
      ? blocked("An import step is still running. Wait for it to finish.")
      : attempt(task);
    const ownMapping = header => Object.hasOwn(state.mapping,header) && typeof state.mapping[header]==="string" ? state.mapping[header] : "";
    const effectiveMapping = () => Object.fromEntries((state.preview?.headers||[]).map(header=>
      [header,ownMapping(header)||"attribute."+header]));
    const ownSample = (entry, header) => entry && Object.hasOwn(entry,header) ? entry[header] : undefined;
    const changeMapping = (header, target) => {
      if (target) state.mapping = { ...state.mapping,[header]:target };
      else {state.mapping={...state.mapping};delete state.mapping[header];}
      state.confirmedImport = null;
      render();
    };
    const area = element("div", "form-measure import-flow");
    const form = card("Guest registrations");
    const file = document.createElement("input");
    file.type = "file"; file.id = "guest-file"; file.accept = ".csv,.xlsx";
    file.addEventListener("change", () => {
      const selected = file.files?.[0];
      if (!selected) return;
      const version = inputVersion;
      return importStep(async () => {
        if (inputVersion !== version) return;
        state.confirmedImport = null;
        const base64 = await encodeFile(selected);
        if (inputVersion !== version) return;
        const uploaded = { filename: selected.name, content_base64: base64 };
        const preview = await api.post("/v1/import/preview", uploaded);
        if (inputVersion !== version) return;
        state.importFile = uploaded;
        state.preview = preview;
        state.mapping = { ...preview.mapping };
        state.importResult = null;
        // A preview never changes the active guest list or its custom values.
        // Only a successful explicit Import guests commits the replacement.
        announce("Header preview loaded. Review and confirm the mapping before importing.");
      });
    });
    form.append(fileControl("Choose guest list spreadsheet (CSV or XLSX)", file, "Choose guest file"));
    if (state.importFile) form.append(element("p", "muted", "Selected: " + state.importFile.filename));
    area.append(form);
    const privacy = element("section", "privacy-controls");
    privacy.append(element("p", "muted", "This browser saves a working session for 7 days after its last change. Raw spreadsheet bytes are discarded after import. Templates stay until removed and may contain party names."));
    if (!confirmingErase) {
      privacy.append(action("Clear saved guest data", () => { confirmingErase = true; render(); },
        "quiet small", "clear-guest-data"));
    } else {
      privacy.append(element("p", "problem", "Permanently erase this browser's saved session AND all saved templates? Export any reusable templates first. This does not delete files you downloaded."));
      privacy.append(row(action("Erase saved data", clearBrowserData, "danger small", "confirm-clear-guest-data"),
        action("Cancel", () => { confirmingErase = false; render(); }, "quiet small", "cancel-clear-guest-data")));
    }
    area.append(privacy);
    if (!state.preview) { area.append(renderGuestEditor()); return area; }

    const mappingCard = card("Map columns");
    const confirmed = () => Boolean(state.confirmedImport &&
      state.confirmedImport.file === state.importFile && state.confirmedImport.mapping === state.mapping);
    mappingCard.append(element("span", "draft-status", confirmed()
      ? "Preview confirmed" : "Draft mapping · Confirm before import"));
    const choices = [["", "Unmapped (preserve as attribute)"],
      ["name", "Guest / registration name"], ["size", "Party size"],
       ["lap_infants", "Infants on lap (no chair)"],
      ["group_id", "Group ID"], ["group_name", "Group name"],
      ["attribute.language", "Attribute: language"],
      ["attribute.age_layer", "Attribute: age layer"],
      ["attribute.mobility", "Attribute: mobility"], ["custom", "Custom attribute..."]];
    const sheet = element("div", "table-scroll");
    const table = document.createElement("table");
    const head = element("thead");
    const tr = element("tr");
    ["Source column", "Criterion", "Target field", "Preview value"].forEach(t => tr.append(element("th", "", t)));
    head.append(tr); table.append(head);
    const body = element("tbody");
    const usedIds=new Set();
    state.preview.headers.forEach(header => {
      const baseId=header.replace(/[^a-z0-9]+/gi,"-").toLowerCase()||"column";
      let suffix=baseId,index=2;while(usedIds.has(suffix))suffix=baseId+"-"+index++;
      usedIds.add(suffix);
      const rowEl = element("tr");
      rowEl.append(element("td", "", header));
      const value=ownMapping(header);
      const targetIsCriterion = value.startsWith("attribute.") ||
        !["name","size","lap_infants","group_id","group_name"].includes(value);
      rowEl.append(element("td", targetIsCriterion ? "criterion-ready" : "muted",
        targetIsCriterion ? "◇ Rule field" : "—"));
      const cell = element("td");
      const selected = choices.some(choice => choice[0] === value) ? value :
                       value.startsWith("attribute.") ? "custom" : "";
      const sel = selectField("Mapping for " + header, choices, selected, next => {
        changeMapping(header, next === "custom" ? "attribute." + header.trim() : next);
      }, { id: "map-" + suffix });
      cell.append(sel);
      if (selected === "custom") {
        const customId = "custom-" + suffix;
        const custom = textField("Attribute key", value.startsWith("attribute.") ?
          value.slice(10) : "", next => changeMapping(header, "attribute." + next.trim()), {id:customId});
        const fieldSuggestions = [...new Set([...state.preview.headers,
          ...Object.keys(state.mapping).map(h=>(state.mapping[h] || "").startsWith("attribute.") ? state.mapping[h].slice(10) : "").filter(Boolean),
          ...state.guests.flatMap(g=>Object.keys(g.attributes || {}))])];
        cell.append(custom,attachAttributeSuggestions(custom.querySelector("input"),customId+"-suggestions",fieldSuggestions));
      }
      const rawSample=ownSample(state.preview.sample_rows[0],header);
      const sampleValue=targetIsCriterion?normalizeAttributeValue(rawSample):rawSample;
      rowEl.append(cell, element("td", "sample", sampleValue===undefined||sampleValue===null||sampleValue==="" ? "—" : String(sampleValue)));
      body.append(rowEl);
    });
    table.append(body); sheet.append(table); mappingCard.append(sheet);
    // The API rejects duplicate targets; surface the conflict at selection time
    // instead of letting a zero-guest response be the first indication.
    const duplicatesForMapping = () => {
      const mappedSources = new Map();
      for (const header of state.preview?.headers || []) {
        const target = ownMapping(header) || "attribute." + header;
        mappedSources.set(target, [...(mappedSources.get(target) || []), header]);
      }
      return [...mappedSources].filter(([, sources]) => sources.length > 1);
    };
    const duplicateMappings = duplicatesForMapping();
    for (const [target, sources] of duplicateMappings) {
      mappingCard.append(element("p", "problem warning",
        "Multiple columns mapped to " + target + ": " + sources.join(", ") +
        ". Choose a different target before importing."));
    }
    const validationIssue = () => {
      if (duplicatesForMapping().length) return "Resolve the duplicate column mappings before importing.";
      const targets = new Set(Object.values(state.mapping));
      if ([...targets].some(target=>typeof target!=="string"||target.startsWith("attribute.") && !target.slice(10).trim()))
        return "Choose a nonempty key for every custom attribute.";
      if (!targets.has("name")) return "Map a column to Guest / registration name before importing.";
      if (!targets.has("size")) return "Map a column to Party size before importing.";
      return "";
    };
    const preflight = importing => {
      if (!state.importFile?.content_base64)
        return importing ? "Choose the guest file again to import guests." :
          "Choose the guest file again to confirm its preview.";
      const issue = validationIssue();
      if (issue) return "Import blocked: " + issue;
      if (importing && !confirmed()) return "Confirm the preview before importing.";
      return "";
    };
    const mappingStep = (importing, task) => {
      const problem = preflight(importing);
      if (problem) return blocked(problem);
      return importStep(async () => {
        // Retry uses this same guarded task; never import a changed mapping.
        const retryProblem = preflight(importing);
        if (retryProblem) return blocked(retryProblem);
        await task();
      });
    };
    const buttons = row(iconAction("Confirm preview", "check", () => mappingStep(false, async () => {
      const file = state.importFile, mapping = state.mapping, wireMapping=effectiveMapping();
      state.confirmedImport = null;
      // Explicitly preserve every unmapped header as its original attribute.
      // Omitting it from the request could accidentally auto-map an optional
      // core field the operator intentionally chose to leave as custom data.
      const preview = await api.post("/v1/import/preview", { ...file, mapping:wireMapping, header_aliases: {} });
      if (file !== state.importFile || mapping !== state.mapping)
        return blocked("The mapping changed. Confirm the latest preview before importing.");
      state.preview = preview;
      state.importResult = null;
      if (preview.issues?.some(item => item.severity === "error"))
        return blocked("Import blocked: fix the errors in the preview, then confirm it again.");
      state.confirmedImport = { file, mapping, wireMapping };
      announce("Preview confirmed. You can now import the guests.");
    }), "secondary action-with-icon", "preview-mapping", true), iconAction("Import guests", "upload", () => mappingStep(true, async () => {
      const file = state.importFile, mapping = state.mapping;
      const result = await api.post("/v1/import", { ...file, mapping:state.confirmedImport.wireMapping, header_aliases: {} });
      if (file !== state.importFile || mapping !== state.mapping)
        return blocked("The mapping changed. Confirm the latest preview before importing.");
      state.importResult = result;
      if (result.issues.some(i => i.severity === "error")) {
        announce("Import blocked: fix the reported errors. The current guest list has not been replaced.", true);
      } else {
        state.guests = result.guests.map(guest=>({...guest,attributes:Object.fromEntries(
          Object.entries(guest.attributes || {}).map(([key,value])=>[key,normalizeAttributeValue(value)])
            .filter(([,value])=>value!==""))}));
        state.guestEditorTarget=""; state.guestEditorField="";
        // Keep the mapping and file name but not raw base64 source data in localStorage.
        if (state.importFile) state.importFile = { filename: state.importFile.filename };
        state.confirmedImport = null;
        invalidate();
        const currentTargets=new Set(result.guests.flatMap(g=>[g.id,g.group_id || "guest:"+g.id,g.name]));
        const staleRules=state.rules.filter(rule=>{
          const targets=[
            ...(Array.isArray(rule.targets)?rule.targets:[]),
            ...(rule.target?[rule.target]:[]),
            ...(rule.criterion?.field==="party" && typeof rule.criterion.value==="string"?[rule.criterion.value]:[]),
            ...((rule.engine===undefined && rule.shape==="pair")?
              [rule.parameters?.left,rule.parameters?.right]:[]),
            ...((rule.engine===undefined && rule.shape==="pin")?[rule.parameters?.target]:[])
          ].filter(Boolean);
          return targets.some(target=>!currentTargets.has(target));
        });
        const staleInstructions=state.manualInstructions.filter(i=>!currentTargets.has(i.group_id));
        announce("Imported " + result.guests.length + " guests (" +
          result.guests.filter(g => g.requires_chair !== false).length +
          " chairs needed) from " + result.rows_imported +
          " registrations." +
          (staleRules.length || staleInstructions.length ?
            " Warning: " + staleRules.length + " consideration(s) and " +
            staleInstructions.length + " manual direction(s) refer to missing registrations. Rebind them before solving." : ""),
          Boolean(staleRules.length || staleInstructions.length));
      }
    }), "primary action-with-icon", "import-guests", true));
    mappingCard.append(element("p","muted","Attribute preview values show how comma-separated text will be stored. The spreadsheet sample below stays as read by the API."));
    if (state.guests.length) mappingCard.append(element("p","problem","Import guests replaces the current guest list and its manual edits. Preview confirmation alone never changes them."));
    mappingCard.append(buttons);
    area.append(mappingCard);
    if (state.guests.length) area.append(renderGuestEditor());
    if (state.preview.issues?.length || state.importResult?.issues?.length) {
      const problems = card("Validation diagnostics", "Every import error and warning stays visible for correction.");
      problems.append(issuesList(state.importResult ? state.importResult.issues : state.preview.issues));
      area.append(problems);
    }
    if (state.preview.sample_rows?.length) {
      const sample = card("Spreadsheet sample", "First rows as parsed by the API.");
      const wrap = element("div", "table-scroll");
      const table2 = document.createElement("table");
      const h2 = element("tr");
      state.preview.headers.forEach(h => h2.append(element("th", "", h)));
      table2.append(append(element("thead"), h2));
      const body2 = element("tbody");
      state.preview.sample_rows.forEach(entry => {
        const r = element("tr");
        state.preview.headers.forEach(h => r.append(element("td", "", ownSample(entry,h))));
        body2.append(r);
      });
      table2.append(body2); wrap.append(table2); sample.append(wrap); area.append(sample);
    }
    if (state.importResult && !state.importResult.issues.some(i => i.severity === "error")) {
      area.append(append(card("Import complete"), element("p", "counter", state.guests.length + " guests are ready for optimization.")));
    }
    if (!state.guests.length) area.append(renderGuestEditor());
    return area;
  }

  function renderRules() {
    return renderGenericRules(state, {
      changed: (invalidatePlan = true, draw = true) => {
        if (invalidatePlan) invalidate();
        saveSession();
        if (draw) render();
      },
      redraw: render,
      announce,
      optimize: () => { state.screen = "plan"; render(); return attempt(solveSeating); },
      viewPlan: () => { state.screen = "plan"; render(); },
      hasCurrentScore: !state.planStale && !state.restoredAfterFailure &&
        planHasCapability(state.plan?.status, "complete")
    });
  }

  async function validateLayout() {
    if (!state.layout.floors.length) throw Error("Add or import at least one floor.");
    if (configuredTables().length !== state.tables.length) throw Error("Set every table's chair capacity before validating.");
    syncFloorMetadata(state.zones, state.layout);
    const request = {
      files: [{ filename: "edited-layout.json", content_base64: encodeText(JSON.stringify(state.layout)) }],
      zones: state.zones, tables: state.tables.map(t => ({ ...t, capacity: Number(t.capacity) }))
    };
    const validated = await api.post("/v1/layouts/import", request);
    state.layout = validated;
    syncFloorMetadata(state.zones, state.layout);
    state.validatedFloors = Object.fromEntries(state.layout.floors.map(floor => [floor.zone_id,true]));
    invalidate();
    announce("Venue layout validated by the API. Positions and shapes are ready for printing.");
  }
  async function loadLayoutFiles(files) {
    const encoded = [];
    for (const file of files) encoded.push({ filename: file.name, content_base64: await encodeFile(file) });
    syncFloorMetadata(state.zones, state.layout);
    // Geometry-only import carries the current canonical zone metadata as
    // a fallback. The API distinguishes omitted from explicit empty tags.
    const imported = await api.post("/v1/layouts/import", { files: encoded, zones: state.zones });
    const zones = deepCopy(state.zones), tables = deepCopy(state.tables);
    for (const floor of imported.floors) {
      if (!zones.some(z => z.id === floor.zone_id))
        zones.push({ id: floor.zone_id, name: floor.zone_id, properties: [] });
      for (const drawing of floor.tables) {
        const old = tables.find(t => t.id === drawing.table_id);
        if (old && old.zone_id !== floor.zone_id)
          throw Error("Table " + drawing.table_id + " is assigned to a different floor.");
        if (!old) tables.push({
          id: drawing.table_id, zone_id: floor.zone_id, capacity: null,
          properties: [], small_group_priority: false
        });
      }
    }
    syncDrawingMetadata(tables, imported, "drawing");
    syncFloorMetadata(zones, imported, "drawing");
    state.zones = zones;
    state.tables = tables;
    state.layout = imported;
    state.editingRoomOutline = false; state.roomDraft = null; state.markerDraft = null;
    state.validatedFloors = {};
    state.focusedFloor = imported.floors[0].zone_id;
    invalidate();
    announce("Layout imported. Set chair capacities and validate the venue before solving.");
  }

  function propertyControl(label, selected, id, scope = "table") {
    const block = element("fieldset", scope === "floor"
      ? "attribute-picker floor-property-picker" : "attribute-picker property-picker");
    block.append(element("legend", "", label));
    const hidden = document.createElement("input");
    hidden.type = "hidden"; hidden.id = id;
    const list = element("div", "property-options");
    const selectedNames = new Map(normalizeTags(selected).map(tag => [propertyKey(tag), tag]));
    const known = new Map();
    const addKnown = tag => {
      if (typeof tag !== "string" || !tag.trim()) return;
      const key = propertyKey(tag);
      if (!known.has(key)) known.set(key, tag.trim());
    };
    // Preserve the selected spelling and existing venue checkboxes. All
    // imported string values also participate through the shared suggestions.
    for (const tag of [...selected, ...state.tables.flatMap(table => table.properties || []),
      ...state.zones.flatMap(zone => zone.properties || [])]) addKnown(tag);
    if (!known.has("accessible")) known.set("accessible", "accessible");
    const venueChoices = [...known.values()].filter(tag => propertyKey(tag) !== "accessible").sort();
    const choices = new Map();
    const changed = () => {
      hidden.value = JSON.stringify([...selectedNames.values()]);
      hidden.dispatchEvent(new window.Event("change", { bubbles: true }));
    };
    const addChoice = property => {
      const key = propertyKey(property);
      if (choices.has(key)) return;
      const tag = element("label", "check-inline");
      const check = document.createElement("input"); check.type = "checkbox";
      check.checked = selectedNames.has(key);
      check.dataset.attributeKey = key;
      if (key === "accessible") check.id = id + "-accessible";
      check.addEventListener("change", event => {
        // Only the canonical hidden-value change submits an existing table
        // editor; the checkbox's own bubbling change must not submit twice.
        event.stopPropagation();
        if (check.checked) selectedNames.set(key, property);
        else selectedNames.delete(key);
        changed();
      });
      choices.set(key, check);
      tag.append(check, element("span", "", propertyLabel(property))); list.append(tag);
    };
    addChoice(known.get("accessible"));
    for (const property of venueChoices) addChoice(property);
    for (const tag of attributeVocabulary(state)) addKnown(tag);
    hidden.value = JSON.stringify([...selectedNames.values()]);
    const newTag = document.createElement("input");
    newTag.type = "text"; newTag.id = id + "-tag"; newTag.placeholder = "Choose or type attributes";
    const suggestions = attachAttributeSuggestions(newTag, id + "-suggestions",
      [...known.values()].sort((a,b) => a.localeCompare(b)));
    // Preserve existing table labels for established automation/accessibility.
    const itemLabel = scope === "floor" ? "floor attribute" : "table property";
    newTag.setAttribute("aria-label", "New " + itemLabel);
    newTag.title = "Choose an existing attribute or type new ones separated by commas";
    const feedback = element("span", "property-feedback");
    feedback.setAttribute("role", "status"); feedback.hidden = true;
    const add = action("+", () => {
      const tags = typedProperties(newTag.value, [...known.values()]);
      if (!tags.length) {
        feedback.textContent = "Choose or type an attribute first."; feedback.hidden = false;
        newTag.focus();
        return;
      }
      let added = false;
      for (const property of tags) {
        const key = propertyKey(property);
        if (selectedNames.has(key)) continue;
        if (!known.has(key)) {
          addKnown(property);
          const option = element("option"); option.value = property; suggestions.append(option);
        }
        selectedNames.set(key, property);
        addChoice(property);
        choices.get(key).checked = true;
        added = true;
      }
      newTag.value = "";
      if (!added) {
        feedback.textContent = "Already selected."; feedback.hidden = false;
        return;
      }
      feedback.hidden = true;
      changed();
    }, "quiet small icon-button", id + "-add");
    add.title = "Add " + itemLabel; add.setAttribute("aria-label", add.title);
    newTag.addEventListener("input", () => {
      feedback.hidden = true;
    });
    // Typing a draft is not yet a save, nor may blur lose it before clicking +.
    newTag.addEventListener("change", event => event.stopPropagation());
    newTag.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); add.click(); }
    });
    const entry = row(newTag, add);
    entry.classList.add("attribute-entry");
    block.append(hidden, list, entry, suggestions, feedback);
    return block;
  }

  function validateVenueCandidate(layout, tables = state.tables, zones = state.zones) {
    // When importing a drawing, chair counts may still be unconfigured.
    // Validate geometry without table metadata until all counts are known.
    const complete = tables.every(t => Number.isInteger(Number(t.capacity)) && Number(t.capacity) > 0);
    return api.post("/v1/layouts/import", {
      files: [{filename: "layout.json", content_base64: encodeText(JSON.stringify(layout))}],
      zones, ...(complete ? {tables} : {})
    });
  }

  function renderMap() {
    syncFloorMetadata(state.zones, state.layout);
    const area = element("div");
    const templatesCard = card("Venue templates");
    templatesCard.classList.add("form-measure");
    templatesCard.append(textField("Configuration name", state.templateName, value => {
      state.templateName = value;
    }, { id: "template-name", placeholder: "e.g. Weekly dinner" }));
    templatesCard.append(row(
      action("Save / update template", () => attempt(async () => {
        const name = document.getElementById("template-name").value.trim();
        const validated = await api.post("/v2/configurations/validate", configuration(name));
        const index = templates.findIndex(t => t.name === name);
        const oldValue = index < 0 ? null : templates[index];
        if (index < 0) templates.push(validated);
        else templates[index] = validated;
        try { saveTemplates(); } catch (error) {
          if (index < 0) templates.pop();
          else templates[index] = oldValue;
          throw error;
        }
        state.templateSelected = name;
        announce((index < 0 ? "Saved" : "Updated") + " configuration template: " + name);
      }), "primary", "save-template"),
      action("Export full configuration JSON", () => attempt(async () => {
        const name = document.getElementById("template-name").value.trim() || "Venue configuration";
        const validated = await api.post("/v2/configurations/validate", configuration(name));
        downloadBlob(JSON.stringify(validated, null, 2), "venue-configuration.json", "application/json");
        announce("Exported the complete venue, capacities and rules.");
      }), "secondary", "export-configuration")
    ));
    templatesCard.append(selectField("Saved templates",
      [["", "Choose saved template"], ...templates.map(t => [t.name, t.name])],
      state.templateSelected, value => { state.templateSelected = value; }, { id: "template-select" }));
    templatesCard.append(row(
      action("Load template", () => attempt(async () => {
        const found = templates.find(t => t.name === state.templateSelected);
        if (!found) throw Error("Choose a saved configuration template.");
        const migrated = found.version === 2 ? found : (await api.post("/v2/configurations/migrate", found)).configuration;
        const validated = await api.post("/v2/configurations/validate", migrated);
        applyConfiguration(validated);
        announce("Loaded template " + found.name + ". Import guests whenever ready.");
      }), "secondary", "load-template"),
      action("Duplicate template", () => attempt(async () => {
        const found = templates.find(t => t.name === state.templateSelected);
        if (!found) throw Error("Choose a template to duplicate.");
        let name = found.name + " (copy)";
        for (let number = 2; templates.some(t => t.name === name); number++)
          name = found.name + " (copy " + number + ")";
        const copy = deepCopy(found);
        copy.name = name;
        templates.push(copy);
        try { saveTemplates(); } catch (error) { templates.pop(); throw error; }
        state.templateSelected = name;
        announce("Duplicated template as " + name);
      }), "secondary", "duplicate-template"),
      action("Delete template", () => attempt(async () => {
        const index = templates.findIndex(t => t.name === state.templateSelected);
        if (index === -1) throw Error("Choose a template to delete.");
        const [removed] = templates.splice(index, 1);
        try { saveTemplates(); } catch (error) { templates.splice(index, 0, removed); throw error; }
        state.templateSelected = "";
        announce("Deleted saved template " + removed.name + ".");
      }), "danger small", "delete-template")
    ));
    const configFile = document.createElement("input");
    configFile.id = "configuration-file";
    configFile.type = "file";
    configFile.accept = ".json,application/json";
    configFile.addEventListener("change", () => attempt(async () => {
      const file = configFile.files?.[0];
      if (!file) return;
      if (file.size > 2_000_000) throw Error("Configuration JSON must be smaller than 2 MB.");
      const incoming = JSON.parse(await file.text());
      const migrated = incoming.version === 2 ? incoming : (await api.post("/v2/configurations/migrate", incoming)).configuration;
      const validated = await api.post("/v2/configurations/validate", migrated);
      applyConfiguration(validated);
      announce("Imported complete configuration " + validated.name + ".");
    }));
    const configurationPicker = fileControl("Import full configuration JSON", configFile);
    configurationPicker.querySelector("button")?.append(element("span","", "Import configuration"));
    templatesCard.append(configurationPicker);
    const templateActions = [
      ["save-template","Save template","Save or update venue template"],
      ["export-configuration","Export JSON","Download full configuration JSON"],
      ["load-template","Load template","Load selected venue template"],
      ["duplicate-template","Duplicate","Duplicate selected venue template"],
      ["delete-template","Delete template","Delete selected venue template"]
    ];
    for (const [id,label,title] of templateActions) {
      const b=templatesCard.querySelector("#"+id);
      b.textContent=label;
      b.classList.remove("icon-button");
      b.title=title;b.setAttribute("aria-label",title);
    }
    const templateDrawer=element("details","card form-measure template-drawer");
    templateDrawer.open=Boolean(state.templateDrawerOpen);
    const templateToggle=element("summary","","Venue templates");
    templateToggle.id="template-toggle";
    templateToggle.title="Expand or collapse saved venue templates";
    templateToggle.setAttribute("aria-label", templateToggle.title);
    templateDrawer.append(templateToggle);
    templatesCard.querySelector("h2")?.remove();
    templatesCard.classList.remove("card","form-measure");
    templatesCard.classList.add("template-content");
    templateDrawer.append(templatesCard);
    templateDrawer.addEventListener("toggle",()=>{
      state.templateDrawerOpen=templateDrawer.open;saveSession();
    });
    area.append(templateDrawer);
    const intro = card("Floor layout");
    intro.classList.add("form-measure");
    const file = document.createElement("input");
    file.type = "file"; file.id = "layout-file"; file.accept = ".json,.svg"; file.multiple = true;
    file.addEventListener("change", () => attempt(async () => {
      if (file.files?.length) await loadLayoutFiles(Array.from(file.files));
    }));
    const layoutPicker = fileControl("Import venue layout files (JSON or SVG)", file);
    layoutPicker.querySelector("button")?.append(element("span","", "Import layout"));
    intro.append(layoutPicker);
    intro.append(row(
      action("✓ Validate layout", () => attempt(validateLayout), "primary small", "validate-layout"),
      action("↓ Export layout", () => attempt(async () => {
        syncFloorMetadata(state.zones, state.layout);
        const validated = await api.post("/v1/layouts/import", {
          files: [{ filename: "layout.json", content_base64: encodeText(JSON.stringify(state.layout)) }]
        });
        downloadBlob(JSON.stringify(validated, null, 2), "venue-layout.json", "application/json");
      }), "secondary small", "export-layout")
    ));
    for (const [id,title] of [["validate-layout","Validate layout"],["export-layout","Export layout JSON"]]) {
      const b=intro.querySelector("#"+id);b.title=title;b.setAttribute("aria-label",title);
    }
    area.append(intro);
    const floorForm = card("Create a floor");
    floorForm.classList.add("form-measure");
    const addFloor = element("form", "grid three");
    addFloor.id = "floor-form";
    addFloor.noValidate = true; // Keep actionable, persistent errors in this form.
    const floorHelp = element("p", "muted", "Map units set the drawing size and proportions, not the room's physical measurements.");
    floorHelp.id = "floor-dimensions-help";
    const floorError = element("p", "problem");
    floorError.id = "floor-form-error";
    floorError.setAttribute("role", "alert");
    floorError.hidden = true;
    const inputs = {};
    [["name", "Floor name", "e.g. Ground floor"],
     ["width", "Canvas width (map units)", "700"], ["height", "Canvas height (map units)", "450"]].forEach(([key,label,example]) => {
      const input = document.createElement("input");
      input.name = key; input.required = true;
      input.setAttribute("aria-errormessage", floorError.id);
      input.type = key === "name" ? "text" : "number";
      if (key === "name") input.placeholder = example;
      else {
        input.min = "1"; input.max = "10000"; input.step = "any"; input.value = example;
        input.setAttribute("aria-describedby", floorHelp.id);
      }
      input.addEventListener("input", () => {
        floorError.hidden = true;
        for (const field of Object.values(inputs)) field.removeAttribute("aria-invalid");
      });
      inputs[key] = input;
      addFloor.append(append(element("label"), element("span", "", label), input));
    });
    const newFloorAttributes = propertyControl("Floor attributes", [], "new-floor-properties", "floor");
    const floorTagInput = newFloorAttributes.querySelector('input[type=text]');
    floorTagInput.setAttribute("aria-errormessage", floorError.id);
    floorTagInput.addEventListener("input", () => {
      floorError.hidden = true; floorTagInput.removeAttribute("aria-invalid");
    });
    addFloor.append(newFloorAttributes);
    const submit = element("button", "primary small", "＋ Create floor");
    submit.title = "Create floor"; submit.setAttribute("aria-label", "Create floor");
    submit.type = "submit"; submit.id = "add-floor";
    addFloor.append(submit);
    addFloor.addEventListener("submit", event => {
      event.preventDefault();
      const fail = (field, message) => {
        floorError.textContent = message;
        floorError.hidden = false;
        field.setAttribute("aria-invalid", "true");
        field.focus();
      };
      const name = inputs.name.value.trim();
      if (!name) return fail(inputs.name, "Enter a floor name, then choose Create floor.");
      const width = safeNumber(inputs.width.value), height = safeNumber(inputs.height.value);
      if (!(width >= 1 && width <= 10000)) return fail(inputs.width, "Enter a canvas width from 1 to 10,000 map units.");
      if (!(height >= 1 && height <= 10000)) return fail(inputs.height, "Enter a canvas height from 1 to 10,000 map units.");
      let properties;
      try { properties = pickerValues(addFloor, "new-floor-properties", true); }
      catch (error) { return fail(floorTagInput, error.message); }
      let sequence = state.zones.length + 1;
      while (state.zones.some(zone => zone.id === "floor-" + sequence)) sequence++;
      const id = "floor-" + sequence;
      state.zones.push({ id, name, properties: [...properties] });
      state.layout.floors.push({ zone_id: id, width, height, tables: [], properties: [...properties] });
      state.focusedFloor = id;
      state.editingRoomOutline=false; state.roomDraft=null; state.markerDraft=null;
      invalidate(); announce("Added floor: " + name + ".");
    });
    floorForm.append(floorHelp,
      element("p", "muted attribute-hint", "Attributes affect seating only through rules you enable."),
      addFloor, floorError); area.append(floorForm);

    if (!state.layout.floors.length) {
      area.append(element("div", "empty", "No floors yet. Create one or import structured layout files."));
      return area;
    }
    if (!currentFloor()) state.focusedFloor = state.layout.floors[0].zone_id;
    const layout = currentFloor();
    const panel = card("Tables on " + (state.zones.find(z => z.id === layout.zone_id)?.name || layout.zone_id));
    const floorContext = element("div", "floor-context");
    floorContext.append(selectField("Floor", state.layout.floors.map(f => [f.zone_id,
      state.zones.find(z => z.id === f.zone_id)?.name || f.zone_id]),
      state.focusedFloor, value => {
        state.focusedFloor = value;
        state.editingRoomOutline = false;
        state.roomDraft = null;
        state.markerDraft = null;
        render();
      }, { id: "floor-select" }));
    const floorZone = state.zones.find(zone => zone.id === layout.zone_id);
    if (floorZone) {
      const attributes = propertyControl("Floor attributes", floorZone.properties || [], "floor-properties", "floor");
      const hidden = attributes.querySelector("#floor-properties");
      const indicator = element("span", "save-state",
        state.validatedFloors[floorZone.id] ? "✓ Attributes validated" : "✓ Saved locally");
      indicator.id = "floor-properties-status";
      indicator.setAttribute("role", "status");
      const retry = action("Retry save", () => void saveAttributes(), "secondary small", "retry-floor-properties");
      retry.hidden = true;
      const saveAttributes = async () => {
        const submitted = beginVenueEdit(floorZone);
        const focus = attributeFocus("floor-properties");
        const rejected = message => {
          if (!isCurrentVenueEdit(floorZone, submitted)) return;
          indicator.textContent = "Not saved — " + message;
          indicator.classList.add("unsaved");
          retry.hidden = false;
        };
        let properties;
        try { properties = propertySelection(hidden.value); }
        catch (error) { return rejected(error.message); }
        const candidateZones = state.zones.map(zone => zone.id === floorZone.id
          ? {...zone, properties:[...properties]} : zone);
        const candidateLayout = {floors:state.layout.floors.map(floor => floor.zone_id === layout.zone_id
          ? {...floor, properties:[...properties]} : floor)};
        indicator.textContent = "Validating changes…";
        indicator.classList.add("unsaved");
        retry.hidden = true;
        let validated;
        try {
          const reply = await validateVenueCandidate(candidateLayout, state.tables, candidateZones);
          validated = reply?.floors?.find(floor => floor.zone_id === floorZone.id)?.properties;
          if (!Array.isArray(validated) || JSON.stringify(validated) !== JSON.stringify(properties))
            throw Error("The server returned different floor attributes.");
        } catch (error) { return rejected(friendlyApiError(error)); }
        if (!isCurrentVenueEdit(floorZone, submitted) || !state.zones.includes(floorZone) || !state.layout.floors.includes(layout)) return;
        const keepFocus = focus && attributes.contains(document.activeElement);
        const pending = propertyDraft("floor-properties");
        floorZone.properties = [...validated];
        layout.properties = [...validated];
        state.validatedFloors[floorZone.id] = true;
        invalidate();
        announce("Saved floor attributes for " + (floorZone.name || floorZone.id) + ".");
        restorePropertyDraft("floor-properties", pending);
        if (keepFocus) restoreAttributeFocus(focus);
      };
      hidden.addEventListener("change", () => void saveAttributes());
      attributes.querySelector('input[type=text]').addEventListener("input", event => {
        if (!retry.hidden || indicator.textContent === "Validating changes…") return;
        indicator.textContent = event.target.value.trim() ? "Not added yet — choose + or Enter." :
          (state.validatedFloors[floorZone.id] ? "✓ Attributes validated" : "✓ Saved locally");
      });
      const status = row(indicator,retry);
      status.classList.add("attribute-status");
      attributes.append(status);
      floorContext.append(attributes);
    }
    panel.append(floorContext,
      element("p", "muted attribute-hint", "Floor and table attributes affect seating only through rules you enable."));

    const mobileTabs = element("div", "venue-mobile-tabs segmented");
    mobileTabs.setAttribute("role", "group");
    mobileTabs.setAttribute("aria-label", "Venue editor section");
    for (const [mode, title] of [["map", "Map"], ["tables", "Table settings"]]) {
      const tab = action(title, () => {
        state.mobileVenuePane = mode; render();
        if (mode === "tables" && state.focusedTableId) {
          const selected = root.querySelector(".table-row-details[open] .table-editor");
          selected?.scrollIntoView?.({ block: "nearest" });
        }
      }, "secondary small", "venue-mobile-" + mode);
      tab.setAttribute("aria-pressed", String((state.mobileVenuePane || "map") === mode));
      tab.title = "Show venue " + (mode === "map" ? "map" : "table settings");
      mobileTabs.append(tab);
    }
    panel.append(mobileTabs);
    const roomTools = element("div", "venue-outline-tools");
    const saveOutline = async outline => {
      const candidate = {floors: state.layout.floors.map(floor =>
        floor.zone_id === layout.zone_id ? {...floor, room_outline: outline} : floor)};
      // The same backend schema checks polygons, walls and whole table footprints
      // for API imports, saved templates, and direct UI edits.
      await validateVenueCandidate(candidate);
      layout.room_outline = outline;
      state.editingRoomOutline = false;
      state.roomDraft = null;
      invalidate();
      announce(outline ? "Room outline validated and saved." : "Rectangular room restored.");
    };
    const saveMarkers = async markers => {
      const candidate = {floors: state.layout.floors.map(floor =>
        floor.zone_id === layout.zone_id ? {...floor, room_markers: markers} : floor)};
      await validateVenueCandidate(candidate);
      layout.room_markers = markers;
      state.markerDraft = null;
      invalidate();
      announce("Room markings saved.");
    };
    if (state.markerDraft !== null) {
      const points = state.markerDraft;
      const coords = element("div", "marker-coordinates");
      const fields = ["Start X", "Start Y", "End X", "End Y"].map((label, index) => {
        const field = textField(label, points[Math.floor(index/2)]?.[index%2] ?? "", () => {}, {
          id: "marker-coordinate-" + index, type: "number", min: 0, step: "any"
        });
        coords.append(field);
        return field.querySelector("input");
      });
      roomTools.append(element("span", "muted", "Click two endpoints, or enter coordinates."),
        coords,
        action("Save line", () => attempt(async () => {
          if (fields.some(field => !field.value.trim())) throw Error("Set both line endpoints.");
          const values = fields.map(field => Number(field.value));
          if (!values.every(Number.isFinite)) throw Error("Enter finite coordinates.");
          state.markerDraft = [values.slice(0,2), values.slice(2)];
          await saveMarkers([...(layout.room_markers || []), state.markerDraft]);
        }), "primary small", "save-room-marker"),
        action("Cancel", () => { state.markerDraft=null; render(); }, "quiet small", "cancel-room-marker"));
    } else if (state.editingRoomOutline) {
      roomTools.append(
        element("span", "muted", "Click room corners in order; at least three are required."),
        action("Undo corner", () => { state.roomDraft?.pop(); render(); },
          "secondary small", "undo-room-corner"),
        action("Save outline", () => attempt(async () => {
          if (!state.roomDraft || state.roomDraft.length < 3)
            throw Error("Draw at least three room corners before saving.");
          await saveOutline([...state.roomDraft]);
        }), "primary small", "save-room-outline"),
        action("Cancel", () => { state.editingRoomOutline=false;state.roomDraft=null;render(); },
          "quiet small", "cancel-room-outline")
      );
    } else {
      roomTools.append(
        action("Draw room outline", () => {
          state.editingRoomOutline=true;state.roomDraft=[];state.mobileVenuePane="map";render();
        }, "secondary small", "start-room-outline")
      );
      if (layout.room_outline) roomTools.append(
        action("Use rectangular floor", () => attempt(() => saveOutline(null)),
          "quiet small", "clear-room-outline")
      );
      roomTools.append(action("Add dashed line", () => {
        state.markerDraft=[]; state.mobileVenuePane="map"; render();
      }, "secondary small", "start-room-marker"));
      if (layout.room_markers?.length) {
        const markers = element("details", "room-marker-list");
        markers.append(element("summary", "", "Markings (" + layout.room_markers.length + ")"));
        layout.room_markers.forEach(([[x1,y1],[x2,y2]], index) => {
          const remove = action("×", () => attempt(() => saveMarkers(
            layout.room_markers.filter((_, i) => i !== index))), "quiet small", "remove-room-marker-" + index);
          remove.title = "Remove line " + (index + 1);
          remove.setAttribute("aria-label", remove.title);
          markers.append(row(element("span", "muted",
            (index+1) + ". (" + x1 + ", " + y1 + ") → (" + x2 + ", " + y2 + ")"), remove));
        });
        roomTools.append(markers);
      }
    }
    panel.append(roomTools);
    if (!state.editingRoomOutline && state.markerDraft === null) {
      const hint = element("p", "muted map-gesture-hint");
      hint.append(element("span", "map-gesture-desktop", "Drag tables · Double-click a name or number to rename"),
        element("span", "map-gesture-touch", "Drag tables · Double-tap a name or number to rename"));
      panel.append(hint);
    }
    const split = element("div", "map-layout");
    split.dataset.mobilePane = state.mobileVenuePane || "map";
    const canvas = element("div", "map-canvas");
    canvas.append(makeEditorSvg(layout));
    split.append(canvas);
    const controls = element("div", "venue-table-settings");
    const tableForm = element("form", "stack");
    tableForm.id = "table-form";
    tableForm.append(element("h3", "", "Add numbered table"));
    let nextId = state.tables.length + 1;
    while (state.tables.some(t => t.id === "T" + nextId)) nextId++;
    const idInput = textField("Table ID", "T" + nextId, () => {}, { id: "new-table-id", required: true });
    const capacityInput = textField("Chair count", "10", () => {}, { id: "new-table-capacity", type: "number", min: 1, step: 1 });
    const shapeInput = selectField("Shape", ["rectangle", "ellipse", "circle"], "rectangle", () => {}, { id: "new-table-shape" });
    const propertyInput = propertyControl("Table attributes", [], "new-table-properties");
    const priorityLabel = element("label", "priority-checkbox");
    const priorityInput = document.createElement("input");
    priorityInput.type = "checkbox"; priorityInput.id = "new-table-small-priority";
    priorityLabel.append(priorityInput, element("span", "", "Priority for couples and singles (soft)"));
    const tableAdvanced = element("details", "table-advanced");
    tableAdvanced.append(element("summary", "", "Shape and preferences"),
      shapeInput, priorityLabel);
    tableForm.append(grid(idInput, capacityInput), propertyInput, tableAdvanced);
    const create = element("button", "secondary small", "＋ Add table");
    create.type = "submit"; create.id = "add-table";
    create.title = "Add table to floor"; create.setAttribute("aria-label", create.title);
    tableForm.append(create);
    tableForm.addEventListener("submit", event => {
      event.preventDefault();
      const id = tableForm.querySelector("#new-table-id").value.trim();
      const capacity = Number(tableForm.querySelector("#new-table-capacity").value);
      const shape = tableForm.querySelector("#new-table-shape").value;
      let properties;
      try { properties = pickerValues(tableForm, "new-table-properties", true); }
      catch (error) { return propertyDraftError("new-table-properties", error.message); }
      if (!id || state.tables.some(t => t.id === id)) return announce("Each table requires a unique ID.", true);
      if (!Number.isInteger(capacity) || capacity < 1) return announce("Chair capacity must be a positive integer.", true);
      const width = Math.min(160, layout.width * 0.42, shape === "circle" ? layout.height * 0.42 : Infinity);
      const height = shape === "circle" ? width : Math.min(125, layout.height * 0.42);
      const place = nextFreeTablePosition(layout, width, height);
      if (!place) return announce("No non-overlapping space for this table. Move or resize an existing table, or enlarge the floor.", true);
      const { x, y } = place;
      const small_group_priority = priorityInput.checked;
      state.tables.push({ id, zone_id: layout.zone_id, capacity, name: id, properties, small_group_priority });
      layout.tables.push({ table_id: id, x, y, width, height, shape });
      syncDrawingMetadata(state.tables, state.layout);
      state.focusedTableId = id;
      invalidate(); announce("Added table " + id + " with " + capacity + " chairs.");
    });
    controls.append(tableForm);
    const list = element("div", "stack");
    list.append(element("h3", "", "Tables on this floor"));
    const tableSearch = textField("Find table", "", () => {}, {
      id: "table-search", placeholder: "Search by name or ID"
    });
    list.append(tableSearch);
    tableSearch.querySelector("input").addEventListener("input", event => {
      for (const details of list.querySelectorAll(".table-row-details")) {
        const text = (details.dataset.tableName || "").toLowerCase();
        details.hidden = !text.includes(event.target.value.toLowerCase().trim());
      }
    });
    for (const drawing of layout.tables) {
      const table = state.tables.find(t => t.id === drawing.table_id);
      const editor = element("form", "table-editor");
      editor.dataset.tableId = drawing.table_id;
      editor.append(textField("Table name", table?.name || drawing.table_id, () => {},
        { id: "table-" + drawing.table_id + "-name" }));
      const renameLine = element("div", "row table-rename-row");
      const renameField = textField("Table ID (changes rule references)",
        state.pendingTableRename[drawing.table_id] ?? drawing.table_id, () => {},
        { id: "table-" + drawing.table_id + "-id" });
      const preserveRenameDraft = event => {
        state.pendingTableRename[drawing.table_id] = event.target.value;
      };
      renameField.querySelector("input").addEventListener("input", preserveRenameDraft);
      renameField.querySelector("input").addEventListener("change", preserveRenameDraft);
      const renameButton = action("Change table ID", () => attempt(async () => {
        const requested = renameField.querySelector("input").value;
        const changed = renamedTableState(state.tables, state.layout,
          state.rules, state.manualInstructions, drawing.table_id, requested);
        await api.post("/v2/configurations/validate", {
          version:2, name:"Renamed venue", zones:state.zones,
          tables:changed.tables, layout:changed.layout, rules:changed.rules
        });
        const nextId = requested.trim();
        const previousValidated = state.validatedTables[drawing.table_id];
        state.tables=changed.tables;
        state.layout=changed.layout;
        state.rules=changed.rules;
        state.manualInstructions=changed.instructions;
        delete state.validatedTables[drawing.table_id];
        delete state.pendingTableRename[drawing.table_id];
        if (previousValidated) state.validatedTables[nextId]=true;
        state.focusedTableId=nextId;
        if(state.reassignPlaceType==="table"&&state.reassignPlaceId===drawing.table_id)
          state.reassignPlaceId=nextId;
        invalidate();
        announce("Renamed table ID " + drawing.table_id + " to " + nextId +
          ". Linked rules and manual directions were updated.");
      }), "secondary small", "rename-table-" + drawing.table_id);
      renameLine.append(renameField, renameButton);
      editor.append(renameLine);
      const fields = element("div", "grid three");
      const definitions = [
        ["capacity", "Chairs", table?.capacity, 1],
        ["x", "X", drawing.x, 0], ["y", "Y", drawing.y, 0],
        ["width", "Width", drawing.width, 1], ["height", "Height", drawing.height, 1]
      ];
      for (const [key, label, value, min] of definitions) {
        const f = textField(label, value, () => {}, {
          type: "number", step: key === "capacity" ? 1 : "any",
          min, id: "table-" + drawing.table_id + "-" + key
        });
        fields.append(f);
      }
      fields.append(selectField("Shape", ["rectangle", "ellipse", "circle"], drawing.shape,
        () => {}, { id: "table-" + drawing.table_id + "-shape" }));
      editor.append(propertyControl("Table attributes",
        table?.properties || drawing.properties || [], "table-" + drawing.table_id + "-properties"), fields);
      const priorityLabel = element("label", "priority-checkbox");
      const priorityInput = document.createElement("input");
      priorityInput.type = "checkbox";
      priorityInput.id = "table-" + drawing.table_id + "-small-priority";
      priorityInput.checked = Boolean(table?.small_group_priority);
      priorityLabel.append(priorityInput, element("span", "",
        "Priority for couples and singles (soft)"));
      editor.append(priorityLabel);
      const save = element("button", "secondary small icon-button", "✓");
      save.type = "submit"; save.title="Save table";save.setAttribute("aria-label",save.title);
      save.hidden=true;
      const indicator=element("span","save-state",
        state.validatedTables[drawing.table_id] ? "✓ Server validated" : "✓ Saved locally");
      editor.addEventListener("input",e=>{
        if(e.target.type==="hidden")return;
        indicator.textContent="Editing draft";indicator.classList.add("unsaved");
      });
      editor.addEventListener("change",e=>{
        // Stable table-ID renames are an explicit, validated transaction.
        if(e.target.id==="table-"+drawing.table_id+"-id")return;
        if(e.target.matches('input,select'))editor.requestSubmit();
      });
      const remove = action("Remove", () => {
        layout.tables = layout.tables.filter(d => d.table_id !== drawing.table_id);
        state.tables = state.tables.filter(t => t.id !== drawing.table_id);
        invalidate(); announce("Removed table " + drawing.table_id + ".");
      }, "danger small");
      remove.title="Remove table";remove.setAttribute("aria-label",remove.title);
      editor.append(row(save, indicator, remove));
      editor.addEventListener("submit", async event => {
        event.preventDefault();
        if (!table) {
          indicator.textContent = "Not saved — Table metadata is missing.";
          indicator.classList.add("unsaved");
          return;
        }
        const submitted = beginVenueEdit(table);
        const propertyId = "table-" + drawing.table_id + "-properties";
        const inputFocus = attributeFocus(propertyId);
        const next = {};
        for (const [key] of definitions) {
          const val = editor.querySelector('[id="table-' + drawing.table_id + "-" + key + '"]').value;
          next[key] = Number(val);
        }
        const invalid = message => {
          indicator.textContent="Not saved — "+message;
          indicator.classList.add("unsaved");
        };
        if (["x","y","width","height"].some(k => !Number.isFinite(next[k])))
          return invalid("Table drawing coordinates must be finite numbers.");
        if (!Number.isInteger(next.capacity) || next.capacity < 1)
          return invalid("Chair capacity must be a positive integer.");
        let properties;
        try {
          properties = pickerValues(editor, "table-" + drawing.table_id + "-properties");
        } catch (error) { return invalid(error.message); }
        const shape = editor.querySelector('[id="table-' + drawing.table_id + '-shape"]').value;
        const {capacity: _tableCapacity, ...drawingFields}=next;
        const proposedDrawing = {...drawing,...drawingFields,shape,properties:[...properties],
          small_group_priority:priorityInput.checked};
        const proposedTable = {...table,capacity:next.capacity,
          name: editor.querySelector('[id="table-' + drawing.table_id + '-name"]').value.trim() || drawing.table_id,
          properties:[...properties],
          small_group_priority:priorityInput.checked};
        const candidate = {
          floors:state.layout.floors.map(floor=>({
            ...floor,tables:floor.tables.map(old=>old.table_id===drawing.table_id?
              proposedDrawing:old)
          }))
        };
        const candidateTables=state.tables.map(old=>old.id===table.id?proposedTable:old);
        // A freshly imported map may have incomplete chair counts. The
        // geometry-only import still validates every drawing before saving;
        // it cannot yet validate the complete table metadata.
        const awaitingCapacities=candidateTables.some(t=>
          !Number.isInteger(Number(t.capacity)) || Number(t.capacity)<1);
        indicator.textContent="Validating changes…";
        indicator.classList.add("unsaved");
        try {
          await validateVenueCandidate(candidate, candidateTables);
        } catch (error) {
          if (!isCurrentVenueEdit(table, submitted)) return;
          indicator.textContent="Not saved — "+friendlyApiError(error);
          indicator.classList.add("unsaved");
          return; // Retain the draft fields so the operator can correct them.
        }
        if (!isCurrentVenueEdit(table, submitted) || !state.tables.includes(table) ||
          !state.layout.floors.some(floor => floor.tables.includes(drawing))) return;
        const keepFocus = inputFocus && editor.contains(document.activeElement);
        const pending = propertyDraft(propertyId);
        Object.assign(table,proposedTable);
        Object.assign(drawing,proposedDrawing);
        syncDrawingMetadata(state.tables, state.layout);
        if (awaitingCapacities) {
          delete state.validatedTables[drawing.table_id];
          invalidate();announce("Geometry validated and saved locally. Finish chair counts for all tables, then validate layout.");
        } else {
          state.validatedTables[drawing.table_id]=true;
          invalidate();announce("Saved and validated table " + drawing.table_id + ".");
        }
        restorePropertyDraft(propertyId, pending);
        if (keepFocus) restoreAttributeFocus(inputFocus);
      });
      const compact = element("details", "table-row-details");
      compact.dataset.tableName = [drawing.table_id, table?.name || ""].join(" ");
      compact.open = state.focusedTableId === drawing.table_id ||
        (!state.focusedTableId && layout.tables[0]?.table_id === drawing.table_id);
      const heading = element("summary", "table-row-heading");
      heading.append(
        element("strong", "", table?.name || drawing.table_id),
        element("span", "muted", drawing.table_id + " · " +
          (table?.capacity ?? "Set chairs") + " chairs · " + drawing.shape +
          ((table?.properties || []).length ? " · " + table.properties.map(propertyLabel).join(", ") : ""))
      );
      compact.append(heading, editor);
      heading.addEventListener("click", () => {
        state.focusedTableId = drawing.table_id;
        for (const sibling of list.querySelectorAll(".table-row-details"))
          if (sibling !== compact) sibling.open = false;
      });
      list.append(compact);
    }
    controls.append(list);
    split.append(controls); panel.append(split); area.append(panel);
    return area;
  }

  function makeEditorSvg(floor) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 " + floor.width + " " + floor.height);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Interactive table layout for " +
      (state.zones.find(zone => zone.id === floor.zone_id)?.name?.trim() || floor.zone_id));
    svg.id = "map-editor-svg";
    const bg = document.createElementNS(SVG_NS, "rect");
    bg.setAttribute("width", String(floor.width)); bg.setAttribute("height", String(floor.height));
    bg.setAttribute("fill", "#f5f8fa"); svg.append(bg);
    const outline = state.editingRoomOutline ? state.roomDraft : floor.room_outline;
    if (outline?.length) {
      const polygon = document.createElementNS(SVG_NS,
        outline.length >= 3 ? "polygon" : "polyline");
      polygon.setAttribute("points", outline.map(point => point.join(",")).join(" "));
      polygon.setAttribute("class", "room-boundary");
      polygon.setAttribute("fill", outline.length >= 3 ? "white" : "none");
      polygon.setAttribute("pointer-events", "none");
      svg.append(polygon);
      for (const [x,y] of outline) {
        const corner=document.createElementNS(SVG_NS,"circle");
        corner.setAttribute("cx", String(x));corner.setAttribute("cy",String(y));
        corner.setAttribute("r", "4");corner.setAttribute("class","room-corner");
        svg.append(corner);
      }
    }
    appendRoomMarkers(svg, floor.room_markers || []);
    const markerDraft = state.markerDraft;
    if (markerDraft?.length === 2) appendRoomMarkers(svg, [markerDraft]);
    if (markerDraft?.length) for (const [x,y] of markerDraft) {
      const dot = document.createElementNS(SVG_NS, "circle");
      dot.setAttribute("cx", x); dot.setAttribute("cy", y);
      dot.setAttribute("r", "4"); dot.setAttribute("class", "room-corner");
      svg.append(dot);
    }
    const drawingRoom = () => state.editingRoomOutline || state.markerDraft !== null;
    const localPoint = event => {
      // SVG viewBox can be letterboxed; its CSS bounding rect is not the
      // painted coordinate system. Convert actual pointer coordinates via CTM.
      // Listen on the SVG so table shapes and corner handles cannot swallow a
      // room-outline click intended for the editor.
      let x, y;
      if (typeof svg.getScreenCTM === "function" &&
          typeof svg.createSVGPoint === "function") {
        const matrix = svg.getScreenCTM();
        if (!matrix) return;
        const point = svg.createSVGPoint();
        point.x = event.clientX;
        point.y = event.clientY;
        const local = point.matrixTransform(matrix.inverse());
        x = local.x;
        y = local.y;
      } else {
        // DOM test runtimes do not implement SVG transforms; keep the
        // approximated coordinate mapping solely as a test/browser fallback.
        const bounds = svg.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        x = (event.clientX - bounds.left) * floor.width / bounds.width;
        y = (event.clientY - bounds.top) * floor.height / bounds.height;
      }
      return [x,y];
    };
    svg.addEventListener("click", event => {
      if (!drawingRoom() || working) return;
      const point = localPoint(event);
      if (!point) return;
      const [x,y] = point.map((n,i) => Math.round(Math.max(0, Math.min(i ? floor.height : floor.width,n))));
      if (state.markerDraft !== null) {
        if (state.markerDraft.length === 2) state.markerDraft = [];
        state.markerDraft.push([x,y]);
      } else state.roomDraft.push([x,y]);
      render();
    });
    let lastTap = null;
    // Keep the SVG nodes alive on a simple selection, so a second click can
    // target the very same label (native dblclick) and no draft is destroyed.
    const selectTable = id => {
      state.focusedTableId = id;
      for (const group of svg.querySelectorAll(".map-group"))
        group.dataset.focused = String(group.dataset.tableId === id);
      for (const details of root.querySelectorAll(".table-row-details"))
        details.open = details.querySelector(".table-editor")?.dataset.tableId === id;
      saveSession();
    };
    for (const drawing of floor.tables) {
      const g = document.createElementNS(SVG_NS, "g"); g.setAttribute("class", "map-group");
      g.setAttribute("tabindex","0");
      g.setAttribute("role","button");
      const table = state.tables.find(t => t.id === drawing.table_id);
      const tableName = table?.name || drawing.table_id;
      g.setAttribute("aria-label","Table " + tableName + ". Enter to rename; arrow keys to move; Shift plus arrow to resize.");
      g.setAttribute("data-table-id", drawing.table_id);
      g.setAttribute("data-focused", String(state.focusedTableId === drawing.table_id));
      const shape = document.createElementNS(SVG_NS, drawing.shape === "rectangle" ? "rect" : "ellipse");
      if (drawing.shape === "rectangle") {
        ["x", "y", "width", "height"].forEach(k => shape.setAttribute(k, String(drawing[k])));
      } else {
        shape.setAttribute("cx", String(drawing.x + drawing.width / 2));
        shape.setAttribute("cy", String(drawing.y + drawing.height / 2));
        shape.setAttribute("rx", String(drawing.width / 2));
        shape.setAttribute("ry", String(drawing.height / 2));
      }
      shape.setAttribute("fill", "#d8eef0");
      shape.setAttribute("stroke", "#19758a");
      shape.setAttribute("stroke-width", "2");
      const label = document.createElementNS(SVG_NS, "text");
      label.setAttribute("x", String(drawing.x + drawing.width / 2));
      label.setAttribute("y", String(drawing.y + drawing.height / 2));
      label.setAttribute("text-anchor", "middle");
      label.setAttribute("fill", "#154b5a");
      label.setAttribute("font-size", "15");
      label.setAttribute("font-weight", "700");
      label.textContent = tableName;
      label.setAttribute("class","map-table-label");
      const number = label.cloneNode(false);
      number.setAttribute("font-size","11");
      number.setAttribute("font-weight","500");
      number.setAttribute("class","map-table-label map-table-number");
      number.textContent = drawing.table_id;
      if (tableName === drawing.table_id) number.setAttribute("display","none");
      const handle = document.createElementNS(SVG_NS, "rect");
      handle.setAttribute("width", "14");handle.setAttribute("height", "14");
      handle.setAttribute("class", "map-resize-handle");
      handle.setAttribute("data-resize", "true");
      const paint = (position = drawing) => {
        const drawing = position;
        if (drawing.shape === "rectangle") {
          for (const key of ["x","y","width","height"]) shape.setAttribute(key, String(drawing[key]));
        } else {
          shape.setAttribute("cx", String(drawing.x + drawing.width / 2));
          shape.setAttribute("cy", String(drawing.y + drawing.height / 2));
          shape.setAttribute("rx", String(drawing.width / 2));
          shape.setAttribute("ry", String(drawing.height / 2));
        }
        label.setAttribute("x", String(drawing.x + drawing.width / 2));
        label.setAttribute("y", String(drawing.y + drawing.height / 2 - (tableName !== drawing.table_id ? 6 : 0)));
        number.setAttribute("x", String(drawing.x + drawing.width / 2));
        number.setAttribute("y", String(drawing.y + drawing.height / 2 + 11));
        handle.setAttribute("x", String(drawing.x + drawing.width - 7));
        handle.setAttribute("y", String(drawing.y + drawing.height - 7));
      };
      g.append(shape,label,number,handle); svg.append(g); paint();
      const beginNameEdit = () => {
        if (drawingRoom() || working || !table || !svg.isConnected) return;
        const canvas = svg.parentElement;
        if (canvas.querySelector(".map-inline-editor")) return;
        selectTable(drawing.table_id);
        const box = shape.getBoundingClientRect(), mapBox = canvas.getBoundingClientRect();
        const form = element("form", "map-inline-editor");
        form.style.left = Math.max(0, Math.min(mapBox.width - 4,
          box.left + box.width/2 - mapBox.left)) + "px";
        form.style.top = (box.top + box.height/2 - mapBox.top) + "px";
        const input = document.createElement("input");
        input.id = "map-table-name";
        input.setAttribute("aria-label", "Table name");
        input.value = tableName;
        const save = element("button", "primary small", "✓");
        save.type="submit"; save.title="Save table name"; save.setAttribute("aria-label",save.title);
        const cancel = action("×", () => close(false), "quiet small");
        cancel.title="Cancel table name edit"; cancel.setAttribute("aria-label",cancel.title);
        form.append(input, save, cancel);
        canvas.append(form);
        // Keep the input on the canvas even for a table at its very edge.
        const width = form.offsetWidth;
        form.style.left = Math.max(4, Math.min(mapBox.width-width-4,
          box.left+box.width/2-mapBox.left-width/2))+"px";
        form.style.top = Math.max(form.offsetHeight/2+4, Math.min(mapBox.height-form.offsetHeight/2-4,
          box.top+box.height/2-mapBox.top))+"px";
        let closed = false;
        function close(commit) {
          if (closed) return;
          closed = true;
          const name = input.value.trim() || drawing.table_id;
          form.remove();
          if (!commit || name === tableName) { g.focus(); return; }
          void attempt(async () => {
            const nextTables = state.tables.map(t => t.id === table.id ? {...t,name} : t);
            await validateVenueCandidate(state.layout, nextTables);
            table.name = name;
            invalidate();
            announce("Saved table name " + name + ".");
            [...root.querySelectorAll("#map-editor-svg .map-group")]
              .find(item => item.dataset.tableId === drawing.table_id)?.focus({preventScroll:true});
          });
        }
        form.addEventListener("submit", event => { event.preventDefault(); close(true); });
        form.addEventListener("keydown", event => {
          if (event.key === "Escape") { event.preventDefault(); close(false); }
        });
        form.addEventListener("focusout", event => {
          if (!form.contains(event.relatedTarget)) close(true);
        });
        input.focus(); input.select();
      };
      g.addEventListener("dblclick", event => {
        if (event.target.classList.contains("map-table-label")) {
          event.preventDefault(); beginNameEdit();
        }
      });
      const commitPosition = proposed => {
        if (working) { paint(); return; }
        void attempt(async () => {
          const candidate = {floors: state.layout.floors.map(other => ({
            ...other, tables: other.tables.map(item => item.table_id === drawing.table_id ? proposed : item)
          }))};
          try { await validateVenueCandidate(candidate); }
          catch (error) { if (svg.isConnected) paint(); throw error; }
          Object.assign(drawing,proposed);
          delete state.validatedTables[drawing.table_id];
          state.focusedTableId = drawing.table_id;
          invalidate(); render();
          [...root.querySelectorAll("#map-editor-svg .map-group")]
            .find(item => item.dataset.tableId === drawing.table_id)?.focus({preventScroll:true});
        });
      };
      g.addEventListener("keydown", event => {
        if (drawingRoom() || working) return;
        if (event.key === "Enter" || event.key === "F2") {
          event.preventDefault(); beginNameEdit(); return;
        }
        const delta = {ArrowLeft:[-5,0],ArrowRight:[5,0],ArrowUp:[0,-5],ArrowDown:[0,5]}[event.key];
        if (!delta) return;
        event.preventDefault();
        const proposed = {...drawing};
        if (event.shiftKey) {
          proposed.width=Math.min(floor.width-drawing.x,Math.max(20,drawing.width+delta[0]));
          proposed.height=Math.min(floor.height-drawing.y,Math.max(20,drawing.height+delta[1]));
          if (drawing.shape==="circle") {
            const diameter=Math.min(proposed.width,proposed.height);
            proposed.width=diameter; proposed.height=diameter;
          }
        } else {
          proposed.x=Math.max(0,Math.min(floor.width-drawing.width,drawing.x+delta[0]));
          proposed.y=Math.max(0,Math.min(floor.height-drawing.height,drawing.y+delta[1]));
        }
        commitPosition(proposed);
      });
      // Chromium may treat SVG child touch-action as the root SVG's pan-y.
      // Cancel native scrolling only on a table, not across the whole canvas.
      // Pointer events still drive the shared move/resize and double-tap path.
      g.addEventListener("touchstart", event => {
        if (!drawingRoom() && event.touches.length === 1) event.preventDefault();
      }, {passive:false});
      g.addEventListener("pointerdown", event => {
        if (drawingRoom() || working || !event.isPrimary || event.button !== 0) return;
        const origin = localPoint(event);
        if (!origin) return;
        const startX = event.clientX, startY = event.clientY, pointerId = event.pointerId;
        const before = {...drawing};
        const resizing = event.target.getAttribute("data-resize")==="true";
        const labelTarget = event.target.classList.contains("map-table-label");
        let preview = null;
        function move(e) {
          if (e.pointerId !== pointerId) return;
          // Tiny pointer jitter is a tap/click, never a drag.
          if (!preview && Math.hypot(e.clientX-startX,e.clientY-startY)<5) return;
          const local=localPoint(e);
          if (!local) return;
          lastTap=null;
          const [dx,dy]=local.map((value,i)=>value-origin[i]);
          preview={...before};
          if (resizing) {
            preview.width=Math.min(floor.width-before.x,Math.max(20,Math.round(before.width+dx)));
            preview.height=Math.min(floor.height-before.y,Math.max(20,Math.round(before.height+dy)));
            if (drawing.shape==="circle") {
              const diameter=Math.min(preview.width,preview.height);
              preview.width=diameter; preview.height=diameter;
            }
          } else {
            preview.x=Math.max(0,Math.min(floor.width-before.width,Math.round(before.x+dx)));
            preview.y=Math.max(0,Math.min(floor.height-before.height,Math.round(before.y+dy)));
          }
          paint(preview);
        }
        function cleanup() {
          document.removeEventListener("pointermove",move);
          document.removeEventListener("pointerup",stop);
          document.removeEventListener("pointercancel",cancel);
        }
        function cancel(e) {
          if (e.pointerId !== pointerId) return;
          cleanup(); paint(); lastTap=null;
        }
        function stop(e) {
          if (e.pointerId !== pointerId) return;
          cleanup();
          if (!svg.isConnected) return;
          if (preview) { commitPosition(preview); return; }
          selectTable(drawing.table_id);
          if (e.pointerType === "touch" && labelTarget) {
            const now=Date.now();
            if (lastTap?.id === drawing.table_id && now-lastTap.time < 450) {
              lastTap=null; beginNameEdit();
            } else lastTap={id:drawing.table_id,time:now};
          }
        }
        document.addEventListener("pointermove",move);
        document.addEventListener("pointerup",stop);
        document.addEventListener("pointercancel",cancel);
      });
    }
    return svg;
  }

  function resetPlanPreview() {
    state.viewContent = null; state.viewError = "";
    state.reassignMode = null; state.reassignResponse = null;
    clearObjectUrl(); ++viewRequest;
  }

  function proposeReassignment(direction) {
    void attempt(async () => {
      if (!state.plan || !(planHasCapability(state.plan.status, "complete") ||
            (direction.action === "seat_pending" && planHasCapability(state.plan.status, "reviewable"))))
        throw Error("A solved plan or low-priority review is required before checking options.");
      const instruction = { ...direction, id: "manual-" + (state.nextManualId++) };
      const previousPlan = state.plan;
      const response = await api.post("/v2/reassign/options", {
        problem: projectProblem(), plan: previousPlan, instruction
      });
      if (state.plan !== previousPlan)
        throw Error("The seating plan changed. Select the party and check the move again.");
      state.reassignIntent = instruction;
      state.reassignResponse = response;
      announce(response.options?.length
        ? "Found " + response.options.length + " solver-checked options. Review consequences before applying."
        : "No confirmed move. Review the named hard-rule and capacity blockers.",
        response.status === "blocked");
    });
  }

  function applyReassignment(option) {
    if (!state.reassignResponse?.options?.includes(option) || !state.reassignIntent)
      throw Error("Re-check the intended move before applying.");
    const instructions = option.plan.manual_instructions || [];
    if (!instructions.some(item => item.id === state.reassignIntent.id))
      throw Error("The chosen solution does not retain the manual direction.");
    state.manualInstructions = deepCopy(instructions);
    state.plan = deepCopy(option.plan);
    resetPlanPreview();
    announce("Operator decision saved: " + option.title +
      ". The updated plan retains the confirmed direction.");
  }

  function unseatParty(groupId) {
    // Both workspace removal and the over-capacity chooser use the exact
    // operator-authored "unseat" instruction from Topic 2.
    void attempt(async () => {
      const registered = state.guests.some(g => (g.group_id || "guest:" + g.id) === groupId);
      if (!registered) throw Error("Select a registered party before moving it off the plan.");
      if (state.manualInstructions.some(i => i.group_id === groupId && i.action === "unseat"))
        throw Error("That party is already marked not seated.");
      const previous = state.manualInstructions;
      const direction = { id: "manual-" + state.nextManualId++, group_id: groupId, action: "unseat" };
      state.manualInstructions = [...previous, direction];
      try {
        const updated = await api.post("/v2/solve", projectProblem());
        state.plan = updated;
        state.manualInstructions = deepCopy(updated.manual_instructions || state.manualInstructions);
        state.selectedPlanItem = null;
        resetPlanPreview();
        const label=state.guests.find(g=>(g.group_id || "guest:"+g.id)===groupId);
        announce("Operator moved " + (label?.group_name || label?.name || "the selected family") +
          " to the not-seated list.");
      } catch (error) {
        state.manualInstructions = previous;
        throw error;
      }
    });
  }

  function removeInstruction(id) {
    void attempt(async () => {
      const remaining = state.manualInstructions.filter(item => item.id !== id);
      if (remaining.length === state.manualInstructions.length)
        throw Error("Instruction not found.");
      const old = state.manualInstructions;
      state.manualInstructions = remaining;
      try {
        const updated = await api.post("/v2/solve", projectProblem());
        state.plan = updated;
        state.manualInstructions = deepCopy(updated.manual_instructions || remaining);
        resetPlanPreview();
        announce("Manual direction removed. Solver re-optimized using the remaining instructions.");
      } catch (error) {
        state.manualInstructions = old;
        throw error;
      }
    });
  }

  function operatorConflictRule(rule) {
    // The v2 rule formatter is shared with the assignment details panel.
    if (rule.mechanism) return displayRuleName(rule) + " — " + describeRuleEffect(rule);
    const p=rule.parameters || {};
    const name=rule.name?.trim() || ({
      pin:"Fixed table",zone_restriction:"Floor restriction",
      table_property_need:"Table requirement",pair:"Together/apart requirement",
      capacity:"Chair capacity"
    }[rule.shape] || "Mandatory seating requirement");
    let effect="";
    if (rule.shape==="pin") effect="Keep " + p.target + " at table " + p.table;
    else if (rule.shape==="zone_restriction") effect="Seat matching guests (" +
      [p.attribute,p.value].filter(Boolean).join(" = ") + ") only on " +
      (p.zone || (p.allowed_zones || []).join(", "));
    else if (rule.shape==="table_property_need") effect="Provide table property " + p.property;
    else if (rule.shape==="pair") effect="Keep " + p.left + " and " + p.right +
      (p.relation==="apart" ? " apart" : " together");
    return name + (rule.description?.trim() ? " — " + rule.description.trim() :
      effect ? " — " + effect : "");
  }
  function explainRuleRefs(value) {
    // Machine IDs remain in API/JSON; only the UI is interpreted.
    let output=String(value);
    const ordered=[...state.rules].sort((a,b)=>String(b.id).length-String(a.id).length);
    for (const rule of ordered) {
      const ref="rule:"+rule.id;
      if (!output.includes(ref)) continue;
      const friendly=operatorConflictRule(rule);
      output=output.replaceAll(ref+" ("+(rule.name || "")+")",friendly);
      output=output.replaceAll(ref,friendly);
    }
    return output.replace(/rule:[\w.-]+/g,"An unidentified required consideration");
  }
  async function solveSeating() {
    const problem = projectProblem();
    const solveVersion = inputVersion;
    state.solving = true; render();
    let plan;
    try { plan = await api.post("/v2/solve", problem); }
    catch (error) {
      // An unsuccessful request is not an instruction to discard the last solved seating.
      if (!state.plan && state.lastGoodPlan && !state.planStale)
        state.plan = deepCopy(state.lastGoodPlan);
      state.restoredAfterFailure = Boolean(state.plan);
      throw error;
    }
    finally { state.solving = false; render(); }
    // A rule, venue, or import edit made while the solver was running
    // invalidates this result; never promote stale inputs to a current plan.
    if (solveVersion !== inputVersion) {
      announce("Inputs changed during optimization. Optimize again.", true);
      return;
    }
    state.plan = plan;
    state.planStale = false;
    state.restoredAfterFailure = false;
    if (planHasCapability(plan.status, "complete"))
      state.lastGoodPlan = deepCopy(plan);
    state.manualInstructions = deepCopy(plan.manual_instructions || state.manualInstructions);
    state.reassignResponse = null;
    state.reassignMode = null;
    state.view = "table";
    state.viewContent = null;
    state.selectedPlanItem = null;
    state.expandedPartyKey = null;
    state.workspaceFloor = "";
    state.focusedTableId = "";
    ++viewRequest;
    clearObjectUrl();
    announce("Solver returned " + plan.status.toUpperCase() + "; " +
      (plan.assignments?.length || 0) + " group " +
      ((plan.assignments?.length || 0) === 1 ? "assignment." : "assignments."));
    if (state.screen === "plan" && planHasCapability(plan.status, "complete")) await loadView("table");
  }
  function renderPlan() {
    const area = element("div");
    const controls = card("Solve seating");
    const advanced = element("details", "advanced-settings");
    if (state.advancedSolver) advanced.open = true;
    advanced.addEventListener("toggle", () => { state.advancedSolver = advanced.open; saveSession(); });
    advanced.append(element("summary", "", "Advanced solver settings"),
      textField("Time limit (seconds)", state.seconds, v => { state.seconds = Number(v); invalidate(); render(); },
        { id: "time-limit", type: "number", min: 0.1, step: 0.1 }));
    controls.append(row(
      action("Optimize seating", () => attempt(solveSeating), "primary", "solve-plan")
    ));
    controls.append(advanced);
    if (state.solving) {
      const progress = element("div", "solve-progress");
      progress.setAttribute("role","status");
      progress.append(element("div","skeleton-block"),element("div","skeleton-block short"),
        element("p","muted","Checking seating constraints in the solver…"));
      controls.append(progress);
    }
    area.append(controls);
    if (!state.plan) {
      if (state.planStale && state.lastGoodPlan) {
        const previous = state.lastGoodPlan;
        const stale = card("Previous seating plan — needs recalculation");
        stale.id = "stale-plan-preview";
        stale.setAttribute("aria-label", "Read-only outdated seating plan");
        stale.append(element("p", "problem warning",
          "Inputs have changed. This is the last solved arrangement, not a valid result for the current guests, rules or venue. Re-optimize before using or printing it."));
        const byTable = new Map();
        for (const entry of previous.assignments || []) {
          const groups = byTable.get(entry.table_id) || [];
          groups.push(partyName(entry) + " (" + (entry.guest_names || []).length + ")");
          byTable.set(entry.table_id, groups);
        }
        const tableList = element("ul", "stale-table-list");
        for (const [tableId, groups] of byTable) {
          tableList.append(element("li", "", "Table " + tableId + " — " + groups.join(", ")));
        }
        if (!byTable.size) stale.append(element("p", "muted", "The previous solution contains no assignments."));
        else stale.append(tableList);
        area.append(stale);
      } else {
        area.append(element("div", "empty",
          "Import guests, configure the venue, add considerations, then optimize."));
      }
      if (state.manualInstructions.length) {
        const stored = card("Saved manual directions", "These remain mandatory when seating is re-optimized.");
        for (const instruction of state.manualInstructions) {
          stored.append(row(element("span", "", instruction.group_id + " · " + instruction.action +
            (instruction.place_id ? " · " + instruction.place_type + " " +
              (instruction.place_type === "table" ? instruction.place_id :
                floorDisplayName(state.lastGoodPlan, instruction.place_id, state.zones)) : "")),
          action("Remove", () => {
            state.manualInstructions = state.manualInstructions.filter(item => item.id !== instruction.id);
            render();
          }, "quiet small")));
        }
        area.append(stored);
      }
      return area;
    }
    if (!state.statusCapabilities) {
      area.append(card("Plan status policy unavailable",
        "The server plan policy must load before reviewing, editing or printing a seating plan. Retry the connection."));
      return area;
    }
    const plan = state.plan;
    const rulesById=new Map((state.rules || []).map(rule=>[rule.id,rule]));
    const breakdownScale=planScoreScale(plan.score_breakdown);
    const assignmentScoreScale=scoreScale((plan.assignments || []).map(a=>a.points));
    const reasonScale=scoreScale((plan.assignments || []).flatMap(a=>(a.reasons || []).map(r=>r.points)));
    const conditionRow=(ruleId,tag="li",css="")=>styleRuleRow(element(tag,css),rulesById.get(ruleId));
    function renderListPreview() {
      const content = element("div");
      if (state.viewError) content.append(element("p", "problem", state.viewError));
      if (typeof state.viewContent !== "string") {
        content.append(element("p", "muted", "Loading print pages…"));
        return content;
      }
      const frame = element("iframe", "print-preview list-preview");
      frame.id = "list-preview";
      frame.title = "Print preview: " + printDocumentLabel();
      frame.srcdoc = state.viewContent;
      content.append(frame);
      content.append(row(
        action("Print from preview", () => {
          const target = document.getElementById("list-preview");
          if (!target?.contentWindow?.print) throw Error("Printing unavailable in this browser.");
          target.contentWindow.focus();
          target.contentWindow.print();
        }, "primary", "print-list"),
        action("Download list HTML", () => {
          downloadBlob(state.viewContent, state.printFormat +
            (state.includeReasons && state.printFormat !== "not-seated" ? "-reasons" : "") +
            ".html", "text/html;charset=utf-8");
        }, "secondary", "download-list")
      ));
      return content;
    }
    function renderNotSeatedInAlarm() {
      if (state.view !== "print" || state.printFormat !== "not-seated" ||
          !plan.not_seated?.length) return null;
      const preview = card("Not seated in the main room");
      preview.append(renderListPreview());
      return preview;
    }
    function renderNotSeated() {
      const recorded = plan.unseated_reasons || [];
      if (!recorded.length && !plan.not_seated?.length) return null;
      const panel = card("Not seated");
      for (const group of (recorded.length ? recorded : plan.not_seated)) {
        const instruction = state.manualInstructions.find(i =>
          i.group_id === group.group_id && i.action === "unseat");
        panel.append(row(
          element("span", "", group.group_name + " · " + group.guest_ids.length + " people" +
            (group.reason ? " · " + (group.reason === "lack_of_space" ? "Shortage" : "Operator decision") : "")),
          instruction ? action("Restore", () => removeInstruction(instruction.id),
            "quiet small", "restore-" + group.group_id) : element("span", "", "")));
      }
      if (!planHasCapability(plan.status, "printable")) {
        panel.append(action("Print list", () => {
          state.printFormat = "not-seated";
          void loadView("print");
        }, "secondary small", "open-not-seated-print"));
      }
      return panel;
    }
    function renderOvercapacity() {
      const panel = card("Over-capacity — human selection required",
        "No family has been dropped automatically. Choose explicitly who belongs on the not-seated list.");
      const grouped = new Map();
      state.guests.forEach(g => {
        const gid = g.group_id || "guest:" + g.id;
        if (!grouped.has(gid)) grouped.set(gid, []);
        grouped.get(gid).push(g);
      });
      const marked = new Map((plan.priority_marks || []).map(m => [m.group_id, m]));
      const excluded = new Set((plan.not_seated || []).map(g => g.group_id));
      const choices = [...grouped.entries()].filter(([gid]) => !excluded.has(gid))
        .map(([gid, members]) => {
          const mark = marked.get(gid);
          const title = mark?.group_name || importedPartyName(members[0]) || gid;
          const grade = mark ? " · grade " + mark.grade : "";
          return { gid, mark, title: title + " (" + members.length + ")" + grade };
        })
        .sort((a,b) => {
          if (!!a.mark !== !!b.mark) return a.mark ? -1 : 1;
          return (b.mark?.grade || 0) - (a.mark?.grade || 0) ||
            a.title.localeCompare(b.title);
        });
      if (!choices.length) return panel;
      if (!choices.some(x => x.gid === state.overflowChoice))
        state.overflowChoice = choices[0].gid;
      panel.append(row(
        selectField("Choose family", choices.map(x => [x.gid, x.title]),
          state.overflowChoice, v => { state.overflowChoice = v; },
          { id: "overflow-choice" }),
        action("Move to not seated", () => unseatParty(state.overflowChoice),
          "secondary small", "confirm-unseat")));
      return panel;
    }
    const status = card("Solution · " + plan.status.toUpperCase(), "Score: " +
      (Number.isFinite(plan.total_score)?formatSignedPoints(plan.total_score):"—") +
      " · Solver: " + Number(plan.solve_seconds || 0).toFixed(2) + " s");
    if (state.restoredAfterFailure) status.append(element("p", "problem warning",
      "Showing the last successful plan; the latest solve failed and current inputs may differ."));
    if (plan.score_breakdown?.length) {
      // Score entries are plan-wide: do not misattribute them to individual assignments.
      const breakdown = element("section", "score-breakdown");
      breakdown.setAttribute("aria-label", "Plan score breakdown");
      breakdown.append(element("h3", "", "Score breakdown"),renderScoreLegend());
      const entries = element("ul");
      for (const entry of plan.score_breakdown) {
        const name=ruleLabel(rulesById.get(entry.rule_id),entry.rule_id);
        const row=conditionRow(entry.rule_id);
        row.append(element("span","rule-visual-label",name+": "),
          renderScoreBadge(entry.points,{maxMagnitude:breakdownScale}));
        const terms = Object.entries(entry.terms || {});
        if (terms.length) {
          const details = element("ul");
          for (const [metric, contribution] of terms) {
            const item=element("li","rule-visual-row");
            item.append(element("span","rule-visual-label",(SPLIT_TERM_LABELS[metric] || metric)+": "),
              renderScoreBadge(contribution,{maxMagnitude:breakdownScale}));
            details.append(item);
          }
          row.append(details);
        }
        entries.append(row);
      }
      breakdown.append(entries); status.append(breakdown);
    }
    if (!planHasCapability(plan.status, "complete") &&
        !planHasCapability(plan.status, "reviewable")) {
      status.append(element("p", "problem", plan.message));
      if ((plan.conflicting_constraints || []).length) {
        status.append(element("h3", "", "Why no seating plan fits"));
        status.append(element("p", "muted", "These requirements explain the conflict but are not necessarily a minimal set. Edit a requirement or adjust table capacity, then solve again."));
        const explanations = element("div", "stack");
        for (const explanation of plan.conflicting_constraints) {
          const line = element("div","problem conflict-row");
          line.append(element("span","",explainRuleRefs(explanation)));
          const diagnostics=element("details","rule-diagnostics");
          diagnostics.append(element("summary","","Technical reference"),
            element("code","",String(explanation)));
          line.append(diagnostics);
          const match = state.rules.find(rule => explanation.includes(rule.id) ||
            (rule.name && explanation.includes(rule.name)));
          if (match) {
            styleRuleRow(line,match);
            if(match.mode==="hard") line.append(element("span","rule-requirement","Required"));
            const fix = action("Edit rule",()=>{
              state.screen="rules";state.expandedRuleId=match.id;render();
            },"secondary small");
            fix.title="Edit "+match.name;line.append(fix);
          }
          explanations.append(line);
        }
        status.append(explanations);
      }
      area.append(status);
      const unseated = renderNotSeated();
      if (unseated) area.append(unseated);
      if (plan.message?.toLowerCase().includes("short by"))
        area.append(renderOvercapacity());
      const overflowPreview = renderNotSeatedInAlarm();
      if (overflowPreview) area.append(overflowPreview);
      return area;
    }
    status.classList.add("compact-status");
    for (const warning of plan.validation_warnings || []) status.append(element("p", "problem warning", warning));
    area.append(status);
    const unseated = renderNotSeated();
    if (unseated) area.append(unseated);
    if (planHasCapability(plan.status, "reviewable")) {
      const panel = card("Low-priority placement needs a decision",
        "Earlier families remain seated. Nothing pending was moved to not seated.");
      panel.append(element("p", "problem", plan.message));
      for (const mark of plan.pending_groups || []) {
        const line = element("div", "row between");
        line.append(element("span", "", mark.group_name + " · " +
          mark.guest_count + " people · grade " + mark.grade));
        line.append(action("Find options", () => proposeReassignment({
          group_id: mark.group_id, action: "seat_pending"
        }), "secondary small", "pending-options-" + mark.group_id));
        panel.append(line);
      }
      area.append(panel);
      area.append(renderPlanWorkspace(state, {
        partyName, partyMembers, refresh: render,
        proposeReassignment, applyReassignment, removeInstruction, unseatParty
      }));
      const overflowPreview = renderNotSeatedInAlarm();
      if (overflowPreview) area.append(overflowPreview);
      return area;
    }
    const views = card("Review seating");
    const toolbar = element("div","plan-view-toolbar");
    const review = element("div","review-cluster");
    const tabs = element("div", "view-tabs segmented");tabs.setAttribute("role","tablist");
    const listSelected=["table","people"].includes(state.view);
    const listMode = iconAction("List","list",()=>loadView(state.reviewListMode || "table"),
      "secondary small", "view-list",true);
    listMode.setAttribute("role","tab");
    listMode.setAttribute("aria-selected",String(listSelected));
    const mapMode = iconAction("Map","map",()=>loadView("floor"),
      "secondary small","view-floor",true);
    mapMode.setAttribute("role","tab");
    mapMode.setAttribute("aria-selected",String(state.view==="floor"));
    tabs.append(listMode,mapMode);review.append(tabs);
    const format = element("div","list-modes");format.setAttribute("role","group");
    format.setAttribute("aria-label","List grouping");
    for (const [mode,title,icon] of [["table","Tables","tables"],["people","People","people"]]) {
      const b=iconAction(title,icon,()=>loadView(mode),"quiet small","view-"+mode,true);
      b.setAttribute("aria-selected",String(state.view===mode));format.append(b);
    }
    review.append(format);
    const exports = element("fieldset","export-cluster");
    exports.append(element("legend","","Exports"));
    const printButton=iconAction("Print and PDF","printer",()=>loadView("print"),
      "quiet small icon-button","view-print");
    const exportButton=iconAction("Download plan JSON","download",()=>attempt(async()=>{
      const result = await api.post("/v2/exports/json", planForExport());
      downloadBlob(JSON.stringify(result,null,2),"seating-plan.json","application/json");
    }),"quiet small icon-button","download-json");
    exports.append(printButton,exportButton);
    toolbar.append(review,exports);
    views.append(toolbar);
    if (state.viewError) views.append(element("p", "problem", state.viewError));
    if (state.view === "print") {

      views.append(selectField("Document", PRINT_DOCUMENTS, state.printFormat, value => {
        state.printFormat = value;
        state.includeReasons = false;
        loadView("print");
      }, { id: "print-format" }));
      if (LIST_VIEWS.has(state.printFormat)) {
        if (state.printFormat !== "not-seated") {
          const toggle = element("label", "print-reasons-toggle");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.id = "print-reasons";
        checkbox.checked = Boolean(state.includeReasons);
        checkbox.addEventListener("change", () => {
          state.includeReasons = checkbox.checked;
          loadView("print");
        });
          toggle.append(checkbox, element("span", "", "Include written reasons (default off)"));
          views.append(toggle);
        }
        if (state.printFormat.startsWith("people")) {
          const available = [...new Set((plan.assignments || []).flatMap(
            entry => (entry.guest_attributes || []).flatMap(attrs => Object.keys(attrs))))].sort();
          if (available.length) {
            const importHeaders = importColumnHeaders();
            const picker = element("fieldset", "list-field-picker");
            picker.append(element("legend", "", "Additional import columns"));
            for (const key of available) {
              const label = element("label", "list-field-choice");
              const choice = document.createElement("input");
              choice.type = "checkbox";
              choice.value = key;
              choice.checked = (state.listFields || []).includes(key);
              choice.addEventListener("change", () => {
                state.listFields = choice.checked
                  ? [...(state.listFields || []).filter(k => available.includes(k)), key]
                  : (state.listFields || []).filter(k => k !== key);
                loadView("print");
              });
              label.append(choice, element("span", "", attributeLabel(key, importHeaders)));
              picker.append(label);
            }
            views.append(picker);
          }
        }
        views.append(renderListPreview());
      } else {
        if (state.printFormat === "cards") views.append(selectField("Cards per page", [
          ["1", "1 per page (A5)"], ["2", "2 per page (A4)"], ["4", "4 per page (A4)"]
        ], state.cardsPerPage, value => {
          state.cardsPerPage = Number(value); loadView("print");
        }, { id: "cards-per-page" }));
        if (viewObjectUrl) {
          const frame = element("iframe", "print-preview");
          frame.id = state.printFormat === "cards" ? "cards-preview" : "floor-preview";
          frame.title = "Print preview: " + printDocumentLabel();
          frame.src = viewObjectUrl;
          views.append(frame);
          views.append(row(
            action("Print from preview", () => {
              const target = document.getElementById(frame.id);
              if (!target?.contentWindow?.print) throw Error("PDF printing unavailable in this browser. Download the PDF to print it.");
              target.contentWindow.focus();
              target.contentWindow.print();
            }, "primary", "print-preview-document"),
            action("Download PDF", () => attempt(async () => {
              const endpoint = state.printFormat === "floor"
                ? "/v2/exports/floor-map/pdf" : tableCardsEndpoint();
              const blob = await api.post(endpoint, planForExport(), "blob");
              downloadBlob(blob, state.printFormat === "floor" ? "floor-maps.pdf" : "table-cards.pdf",
                "application/pdf");
            }), "secondary", state.printFormat === "cards" ? "download-cards" : "download-floor-pdf")
          ));
        } else views.append(element("p", "muted", "Loading PDF preview…"));
      }
    } else {
      views.append(renderPlanWorkspace(state, {
        partyName, partyMembers, refresh: render,
        proposeReassignment, applyReassignment, removeInstruction, unseatParty, explainRuleRefs
      }));
    }
    area.append(views);
    const ruleDisplay = id => ruleLabel(rulesById.get(id), id);
    if ((plan.pattern_matches || []).length) {
      const matches = card("Table patterns");
      matches.append(renderScoreLegend());
      const scale=scoreScale(plan.pattern_matches.map(match=>match.points));
      for (const match of plan.pattern_matches) {
        const line=conditionRow(match.rule_id,"p","reason");
        line.append(element("span","rule-visual-label",ruleDisplay(match.rule_id)+": "+match.description+" "),
          renderScoreBadge(match.points,{maxMagnitude:scale}));
        matches.append(line);
      }
      area.append(matches);
    }
    const compromises = card("Compromises and empty chairs");
    if (!plan.compromises?.length) compromises.append(element("p", "muted", "No reported soft compromises."));
    else {
      compromises.append(element("p","muted","Recorded losses compared with the rule’s potential; not a second deduction."),renderScoreLegend());
      const losses=element("div","stack");
      const scale=scoreScale(plan.compromises.map(c=>c.lost_points));
      for(const c of plan.compromises) {
        const item=conditionRow(c.rule_id,"div","problem warning");
        const description=c.description==="Penalty from "+c.rule_id?"Recorded preference penalty.":explainRuleRefs(c.description);
        item.append(element("span","rule-visual-label",ruleDisplay(c.rule_id)+": "+description+" "),
          renderScoreBadge(Number.isFinite(c.lost_points)&&c.lost_points>=0?-c.lost_points:undefined,{maxMagnitude:scale}));
        losses.append(item);
      }
      compromises.append(losses);
    }
    const tableWrap = element("div", "table-scroll");
    const table = document.createElement("table");
    const head = element("tr");
    ["Table", "Floor", "Occupied", "Capacity", "Empty chairs"].forEach(x => head.append(element("th", "", x)));
    table.append(append(element("thead"),head));
    const body = element("tbody");
    (plan.tables || []).forEach(t => {
      const r = element("tr");
      [t.table_id, floorDisplayName(plan, t.zone_id, state.zones), t.occupied, t.capacity, t.empty_seats].forEach(x => r.append(element("td", "", x)));
      body.append(r);
    });
    table.append(body); tableWrap.append(table); compromises.append(tableWrap); area.append(compromises);
    const reasons = card("Reasons by assignment");
    if (assignmentScoreScale || reasonScale) {
      reasons.append(element("p","muted","Assignment totals and individual reason values have their own scales; plan-wide scores are not assigned to people."),renderScoreLegend());
    }
    const list = element("div", "reasons");
    const partyTotals = new Map();
    (plan.assignments || []).forEach(a =>
      partyTotals.set(a.group_id, (partyTotals.get(a.group_id) || 0) + a.guest_ids.length));
    (plan.assignments || []).forEach(a => {
      const part = element("article", "reason-card");
      const people = partyMembers(a);
      const total = partyTotals.get(a.group_id);
      const sizeLabel = total > a.guest_ids.length
        ? a.guest_ids.length + "/" + total
        : String(a.guest_ids.length);
      part.append(element("h4", "", partyName(a) + " — " + sizeLabel + " → " + a.table_id));
      const summary=element("p","muted",(people.length?people.join(", ")+" · ":""));
      if (!Number(a.points || 0) && plan.score_breakdown?.length)
        summary.append(element("span","","No assignment-specific score — see plan breakdown"));
      else if (Number.isFinite(a.points)) summary.append(renderScoreBadge(a.points,{maxMagnitude:assignmentScoreScale}));
      else summary.append(element("span","","No assignment-specific score recorded"));
      part.append(summary);
      const ul = document.createElement("ul");
      for (const r of a.reasons || []) {
        const rule=rulesById.get(r.rule_id), item=conditionRow(r.rule_id);
        item.append(element("span","rule-visual-label",r.description+" "));
        if (Number.isFinite(r.points)&&r.points!==0) item.append(renderScoreBadge(r.points,{maxMagnitude:reasonScale}));
        else if (rule?.mode==="hard") item.append(element("span","rule-requirement","Required"));
        ul.append(item);
      }
      part.append(ul); list.append(part);
    });
    reasons.append(list); area.append(reasons);
    return area;
  }

  async function loadView(view) {
    const request = ++viewRequest;
    if (view === "print" && state.view !== view) state.includeReasons = false;
    if (view === "floor" && state.view !== "floor" &&
        state.plan?.layout?.floors?.length)
      state.focusedFloor = state.plan.layout.floors[0].zone_id;
    if (view === "table" || view === "people") state.reviewListMode=view;
    state.view = view;
    state.viewContent = null;
    state.viewError = "";
    clearObjectUrl();
    render();
    try {
      if (view === "print") {
        const format = state.printFormat;
        if (LIST_VIEWS.has(format)) {
          const endpoint = listEndpoint(format);
          const result = await api.post(endpoint, planForExport(), "text");
          if (request !== viewRequest) return;
          if (endpoint !== listEndpoint(format)) return loadView("print");
          state.viewContent = result;
          listContentEndpoint = endpoint;
        } else {
          const density = state.cardsPerPage;
          const endpoint = format === "floor" ? "/v2/exports/floor-map/pdf" : tableCardsEndpoint();
          const blob = await api.post(endpoint, planForExport(), "blob");
          if (request !== viewRequest || (format === "cards" && density !== state.cardsPerPage)) return;
          if (typeof URL.createObjectURL !== "function") throw Error("PDF preview unavailable in this browser.");
          viewObjectUrl = URL.createObjectURL(blob);
        }
      } else if (view === "json") {
        const json = await api.post("/v2/exports/json", planForExport());
        if (request !== viewRequest) return;
        state.viewContent = json;
      }
    } catch (error) {
      if (request !== viewRequest) return;
      state.viewError = friendlyApiError(error);
      state.notice = state.viewError;
      state.error = true;
      state.retryAction = () => loadView(view);
      render();
      return;
    }
    if (request !== viewRequest) return;
    if (state.error) {
      state.error = false;
      state.notice = "Export preview loaded successfully.";
    }
    state.retryAction = null;
    render();
  }

  const ready = (async () => {
    try {
      state.catalog = await api.get("/v2/rules/catalog");
      state.statusCapabilities = validatePlanCapabilities(
        await api.get("/v2/plan/status-capabilities"));
      if (state.plan && planHasCapability(state.plan.status, "complete"))
        state.lastGoodPlan = deepCopy(state.plan);
    } catch (error) {
      state.notice = friendlyApiError(error);
      state.error = true;
      state.retryAction = async () => {
        state.catalog = await api.get("/v2/rules/catalog");
        state.statusCapabilities = validatePlanCapabilities(
          await api.get("/v2/plan/status-capabilities"));
        if (state.plan && planHasCapability(state.plan.status, "complete"))
          state.lastGoodPlan = deepCopy(state.plan);
        announce("Rule and seating status policies loaded successfully.");
      };
    }
    if (state.needsMigration) {
      try {
        const old = {version:1,name:"Restored venue",zones:state.zones,
          tables:state.tables,layout:state.layout,rules:state.rules};
        const migrated = await api.post("/v2/configurations/migrate",old);
        state.rules = migrated.configuration.rules;
        state.needsMigration = false; state.plan = null; state.viewContent = null;
        state.notice = "Legacy rules migrated to v2. Review them before optimizing.";
      } catch (error) {
        state.error = true; state.notice = "Legacy session needs migration: " + friendlyApiError(error);
        state.rules = [];
      }
    }
    render(false);
    if (state.plan && Array.isArray(state.catalog)) await loadView(state.view);
  })();
  // Catalog/policy fetches must not overwrite storage before an explicit user edit.
  render(false);
  return { state, ready, render, show: screen => { state.screen = screen; render(); },
           loadView, validateLayout, loadLayoutFiles, projectProblem, newSession };
}

if (typeof document !== "undefined") {
  const mounted = document.querySelector("[data-seat-app]");
  if (mounted) createApp(mounted);
}
