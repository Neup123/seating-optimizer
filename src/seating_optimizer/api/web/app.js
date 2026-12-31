/* Phase 3: an API-driven visual client, with no seating or rule evaluation. */
import { floorDisplayName, renderPlanWorkspace } from "./plan-workspace.js";
import { tableFitsRoom, appendRoomMarkers } from "./room-outline.js";
import { renderGenericRules, tablePropertyVocabulary, displayRuleName, describeRuleEffect, ruleCounts, SPLIT_TERM_LABELS } from "./v2-rules.js";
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
  "guests", "ruleEngine", "ruleMechanism", "ruleQuery", "expandedRuleId", "rules", "nextRule", "zones", "tables", "layout",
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
function parseTableProperties(input) {
  const tags = String(input || "").split(",").map(tag => tag.trim()).filter(Boolean);
  if (new Set(tags.map(tag => tag.toLocaleLowerCase())).size !== tags.length)
    throw Error("Table property names must be unique (case-insensitive).");
  return tags;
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
      catalog: [], statusCapabilities: null, ruleEngine: "intra", ruleMechanism: "split_term", ruleQuery: "", expandedRuleId: null, rules: [], nextRule: 1,
      zones: [], tables: [], layout: { floors: [] }, focusedFloor: "",
      sessionId: "session-" + Date.now().toString(36), seconds: 5, reviewListMode:"table", advancedSolver: false, solving: false, plan: null, lastGoodPlan: null, planStale: false, pendingNewSession: false, restoredAfterFailure: false, mobileVenuePane: "map", editingRoomOutline: false, roomDraft: null, markerDraft: null, pendingTableRename: {}, cardsPerPage: 1, includeReasons: false, listFields: [],
       selectedPlanItem: null, expandedPartyKey: null, workspaceQuery: "", workspaceFloor: "",
       workspaceSort: "table", focusedTableId: "", printFormat: "groups-table",
       manualInstructions: [], nextManualId: 1, overflowChoice: "", pendingUnseatGroupId: null, reassignMode: null,
       reassignResponse: null, reassignPlaceType: "table",
       reassignPlaceId: "", reassignAllowSplit: false,
      notice: "", error: false, retryAction: null,
      templateName: "", templateSelected: "", templateDrawerOpen: false, storageWarning: "", validatedTables: {}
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
    syncDrawingMetadata(state.tables, state.layout);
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


  function announce(message, error = false) {
    noticesIssued += 1;
    state.notice = message;
    state.error = error;
    render();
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
    if (!state.guests.length) throw Error("Import valid guests before solving.");
    if (!state.tables.length || !state.zones.length) throw Error("Configure tables and floors before solving.");
    if (configuredTables().length !== state.tables.length) throw Error("Every table requires its own positive chair capacity.");
    return {
      session_id: state.sessionId,
      zones: state.zones.map(z => ({ id: z.id, name: z.name })),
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
      import: "Map registration fields for use in rules",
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

  function renderImport() {
    const blocked = message => {
      state.retryAction = null;
      announce(message, true);
    };
    const importStep = task => working
      ? blocked("An import step is still running. Wait for it to finish.")
      : attempt(task);
    const changeMapping = (header, target) => {
      state.mapping = { ...state.mapping };
      if (target) state.mapping[header] = target;
      else delete state.mapping[header];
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
        state.guests = [];
        invalidate();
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
    if (!state.preview) return area;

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
    state.preview.headers.forEach(header => {
      const rowEl = element("tr");
      rowEl.append(element("td", "", header));
      const targetIsCriterion = (state.mapping[header] || "").startsWith("attribute.") ||
        !["name","size","lap_infants","group_id","group_name"].includes(state.mapping[header]);
      rowEl.append(element("td", targetIsCriterion ? "criterion-ready" : "muted",
        targetIsCriterion ? "◇ Rule field" : "—"));
      const cell = element("td");
      const value = state.mapping[header] || "";
      const selected = choices.some(choice => choice[0] === value) ? value :
                       value.startsWith("attribute.") ? "custom" : "";
      const sel = selectField("Mapping for " + header, choices, selected, next => {
        changeMapping(header, next === "custom" ? "attribute.custom" : next);
      }, { id: "map-" + header.replace(/[^a-z0-9]+/gi, "-").toLowerCase() });
      cell.append(sel);
      if (selected === "custom") {
        const custom = textField("Attribute key", value.startsWith("attribute.") ?
          value.slice(10) : "", next => changeMapping(header, "attribute." + next), {
          id: "custom-" + header.replace(/[^a-z0-9]+/gi, "-").toLowerCase()
        });
        cell.append(custom);
      }
      rowEl.append(cell, element("td", "sample", state.preview.sample_rows[0]?.[header] || "—"));
      body.append(rowEl);
    });
    table.append(body); sheet.append(table); mappingCard.append(sheet);
    // The API rejects duplicate targets; surface the conflict at selection time
    // instead of letting a zero-guest response be the first indication.
    const duplicatesForMapping = () => {
      const mappedSources = new Map();
      for (const header of state.preview?.headers || []) {
        const target = state.mapping[header];
        if (!target) continue;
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
      const file = state.importFile, mapping = state.mapping;
      state.confirmedImport = null;
      const preview = await api.post("/v1/import/preview", { ...file, mapping, header_aliases: {} });
      if (file !== state.importFile || mapping !== state.mapping)
        return blocked("The mapping changed. Confirm the latest preview before importing.");
      state.preview = preview;
      state.importResult = null;
      if (preview.issues?.some(item => item.severity === "error"))
        return blocked("Import blocked: fix the errors in the preview, then confirm it again.");
      state.confirmedImport = { file, mapping };
      announce("Preview confirmed. You can now import the guests.");
    }), "secondary action-with-icon", "preview-mapping", true), iconAction("Import guests", "upload", () => mappingStep(true, async () => {
      const file = state.importFile, mapping = state.mapping;
      const result = await api.post("/v1/import", { ...file, mapping, header_aliases: {} });
      if (file !== state.importFile || mapping !== state.mapping)
        return blocked("The mapping changed. Confirm the latest preview before importing.");
      state.importResult = result;
      if (result.issues.some(i => i.severity === "error")) {
        state.guests = [];
        invalidate();
        announce("Import blocked: fix the reported errors. No rows were silently accepted.", true);
      } else {
        state.guests = result.guests;
        // Keep the mapping and file name but not raw base64 source data in localStorage.
        if (state.importFile) state.importFile = { filename: state.importFile.filename };
        state.confirmedImport = null;
        invalidate();
        const currentTargets=new Set(result.guests.flatMap(g=>[g.id,g.group_id || "guest:"+g.id,g.name]));
        const staleRules=state.rules.filter(rule=>{
          const targets=[
            ...(Array.isArray(rule.targets)?rule.targets:[]),
            ...(rule.target?[rule.target]:[]),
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
    mappingCard.append(buttons);
    area.append(mappingCard);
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
        state.preview.headers.forEach(h => r.append(element("td", "", entry[h])));
        body2.append(r);
      });
      table2.append(body2); wrap.append(table2); sample.append(wrap); area.append(sample);
    }
    if (state.importResult && !state.importResult.issues.some(i => i.severity === "error")) {
      area.append(append(card("Import complete"), element("p", "counter", state.guests.length + " guests are ready for optimization.")));
    }
    return area;
  }

  function renderRules() {
    return renderGenericRules(state, {
      changed: (invalidatePlan = true) => { if (invalidatePlan) invalidate(); saveSession(); render(); },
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
    const request = {
      files: [{ filename: "edited-layout.json", content_base64: encodeText(JSON.stringify(state.layout)) }],
      zones: state.zones, tables: state.tables.map(t => ({ ...t, capacity: Number(t.capacity) }))
    };
    const validated = await api.post("/v1/layouts/import", request);
    state.layout = validated;
    invalidate();
    announce("Venue layout validated by the API. Positions and shapes are ready for printing.");
  }
  async function loadLayoutFiles(files) {
    const encoded = [];
    for (const file of files) encoded.push({ filename: file.name, content_base64: await encodeFile(file) });
    const imported = await api.post("/v1/layouts/import", { files: encoded });
    state.layout = imported;
    state.editingRoomOutline = false; state.roomDraft = null; state.markerDraft = null;
    for (const floor of imported.floors) {
      if (!state.zones.some(z => z.id === floor.zone_id))
        state.zones.push({ id: floor.zone_id, name: floor.zone_id });
      for (const drawing of floor.tables) {
        const old = state.tables.find(t => t.id === drawing.table_id);
        if (old && old.zone_id !== floor.zone_id)
          throw Error("Table " + drawing.table_id + " is assigned to a different floor.");
        if (!old) state.tables.push({
          id: drawing.table_id, zone_id: floor.zone_id, capacity: null,
          properties: [], small_group_priority: false
        });
      }
    }
    syncDrawingMetadata(state.tables, state.layout, "drawing");
    state.focusedFloor = imported.floors[0].zone_id;
    invalidate();
    announce("Layout imported. Set chair capacities and validate the venue before solving.");
  }

  function propertyControl(label, selected, id) {
    const block = element("fieldset", "property-picker");
    block.append(element("legend", "", label));
    const hidden = document.createElement("input");
    hidden.type="hidden"; hidden.id=id; hidden.value=selected.join(", ");
    const list = element("div", "property-options");
    const byKey = new Map();
    for (const tag of [...selected, ...tablePropertyVocabulary(state.tables)]) {
      const key = tag.toLocaleLowerCase();
      if (!byKey.has(key)) byKey.set(key, tag);
    }
    const known = [...byKey.values()];
    // Present the ordinary configurable tag even in a new empty venue.
    // Preserve the spelling from older templates; properties are case-insensitive.
    const accessible = known.find(tag => tag.toLocaleLowerCase() === "accessible") || "accessible";
    const choices = [accessible, ...known.filter(tag => tag !== accessible).sort()];
    const valueSet = new Set(selected);
    const changed = () => {
      hidden.value=[...valueSet].join(", ");
      hidden.dispatchEvent(new window.Event("change", {bubbles:true}));
    };
    for (const property of choices) {
      const tag = element("label", "check-inline");
      const check=document.createElement("input");check.type="checkbox";
      check.checked=valueSet.has(property);
      check.addEventListener("change",()=>{
        if(check.checked)valueSet.add(property);else valueSet.delete(property);
        changed();
      });
      if (property === accessible) check.id = id + "-accessible";
      tag.append(check,element("span","",property === accessible ? "Accessible" : property));list.append(tag);
    }
    const newTag=document.createElement("input");
    newTag.type="text";newTag.placeholder="New table property";
    newTag.setAttribute("aria-label","New table property");
    const add=action("+",()=>{
      const next=newTag.value.trim();
      if (!next || next.includes(",")) {
        newTag.setCustomValidity("Enter one table property without commas.");
        newTag.reportValidity();
        return;
      }
      const existing = choices.find(value => value.toLocaleLowerCase() === next.toLocaleLowerCase());
      if (existing) {
        const check = list.querySelectorAll("input")[choices.indexOf(existing)];
        if (!check.checked) { check.checked = true; check.dispatchEvent(new window.Event("change")); }
      } else {
        valueSet.add(next);
        choices.push(next);
        const option=element("label","check-inline");
        const check=document.createElement("input");check.type="checkbox";check.checked=true;
        check.addEventListener("change",()=>{if(check.checked)valueSet.add(next);else valueSet.delete(next);changed();});
        option.append(check,element("span","",next));list.append(option);
        changed();
      }
      newTag.value="";
    },"quiet small icon-button");
    add.title="Add table property";add.setAttribute("aria-label",add.title);
    newTag.addEventListener("input", () => newTag.setCustomValidity(""));
    newTag.addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();add.click();}});
    block.append(hidden,list,row(newTag,add));
    return block;
  }

  function validateVenueCandidate(layout, tables = state.tables) {
    // When importing a drawing, chair counts may still be unconfigured.
    // Validate geometry without table metadata until all counts are known.
    const complete = tables.every(t => Number.isInteger(Number(t.capacity)) && Number(t.capacity) > 0);
    return api.post("/v1/layouts/import", {
      files: [{filename: "layout.json", content_base64: encodeText(JSON.stringify(layout))}],
      ...(complete ? {zones: state.zones, tables} : {})
    });
  }

  function renderMap() {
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
      let sequence = state.zones.length + 1;
      while (state.zones.some(zone => zone.id === "floor-" + sequence)) sequence++;
      const id = "floor-" + sequence;
      state.zones.push({ id, name });
      state.layout.floors.push({ zone_id: id, width, height, tables: [] });
      state.focusedFloor = id;
      state.editingRoomOutline=false; state.roomDraft=null; state.markerDraft=null;
      invalidate(); announce("Added floor: " + name + ".");
    });
    floorForm.append(floorHelp, addFloor, floorError); area.append(floorForm);

    if (!state.layout.floors.length) {
      area.append(element("div", "empty", "No floors yet. Create one or import structured layout files."));
      return area;
    }
    if (!currentFloor()) state.focusedFloor = state.layout.floors[0].zone_id;
    const layout = currentFloor();
    const panel = card("Tables on " + (state.zones.find(z => z.id === layout.zone_id)?.name || layout.zone_id));
    panel.append(selectField("Floor", state.layout.floors.map(f => [f.zone_id,
      state.zones.find(z => z.id === f.zone_id)?.name || f.zone_id]),
      state.focusedFloor, value => {
        state.focusedFloor = value;
        state.editingRoomOutline = false;
        state.roomDraft = null;
        state.markerDraft = null;
        render();
      }, { id: "floor-select" }));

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
      try { properties = parseTableProperties(tableForm.querySelector("#new-table-properties").value); }
      catch (error) { return announce(error.message, true); }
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
          properties = parseTableProperties(editor.querySelector(
            '[id="table-' + drawing.table_id + '-properties"]').value);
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
          indicator.textContent="Not saved — "+friendlyApiError(error);
          indicator.classList.add("unsaved");
          return; // Retain the draft fields so the operator can correct them.
        }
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
          ((table?.properties || []).some(property => property.toLocaleLowerCase() === "accessible") ? " · Accessible" : ""))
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
    const status = card("Solution · " + plan.status.toUpperCase(), "Score: " + (plan.total_score ?? "—") +
      " · Solver: " + Number(plan.solve_seconds || 0).toFixed(2) + " s");
    if (state.restoredAfterFailure) status.append(element("p", "problem warning",
      "Showing the last successful plan; the latest solve failed and current inputs may differ."));
    if (plan.score_breakdown?.length) {
      // Score entries are plan-wide: do not misattribute them to individual assignments.
      const breakdown = element("section", "score-breakdown");
      breakdown.setAttribute("aria-label", "Plan score breakdown");
      breakdown.append(element("h3", "", "Score breakdown"));
      const entries = element("ul");
      for (const entry of plan.score_breakdown) {
        const name = ruleLabel(state.rules.find(rule => rule.id === entry.rule_id));
        const points = Number(entry.points || 0);
        const formatPoints = value => (value > 0 ? "+" : "") + value +
          (Math.abs(value) === 1 ? " point" : " points");
        const row = element("li", "", name + ": " + formatPoints(points));
        const terms = Object.entries(entry.terms || {});
        if (terms.length) {
          const details = element("ul");
          for (const [metric, contribution] of terms)
            details.append(element("li", "", (SPLIT_TERM_LABELS[metric] || metric) + ": " +
              formatPoints(contribution)));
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
    const ruleDisplay = id => ruleLabel(state.rules.find(rule => rule.id === id), id);
    if ((plan.pattern_matches || []).length) {
      const matches = card("Table patterns");
      (plan.pattern_matches || []).forEach(match => {
        matches.append(element("p", "reason", ruleDisplay(match.rule_id) + ": " + match.description +
          " (" + (match.points > 0 ? "+" : "") + match.points +
          (Math.abs(Number(match.points)) === 1 ? " point)" : " points)")));
      });
      area.append(matches);
    }
    const compromises = card("Compromises and empty chairs");
    if (!plan.compromises?.length) compromises.append(element("p", "muted", "No reported soft compromises."));
    else compromises.append(issuesList(plan.compromises.map(c => ({
      row: null, column: ruleDisplay(c.rule_id), severity: "warning",
      message: c.description + " (lost " + c.lost_points + (c.lost_points === 1 ? " point)" : " points)")
    }))));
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
      part.append(element("h4", "", partyName(a) + " — " + sizeLabel + " → " + a.table_id),
        element("p", "muted", (people.length ? people.join(", ") + " · " : "") +
          (!Number(a.points || 0) && plan.score_breakdown?.length
            ? "No assignment-specific score — see plan breakdown"
            : Number(a.points || 0).toFixed(2) +
              (Math.abs(Number(a.points || 0)) === 1 ? " point" : " points"))));
      const ul = document.createElement("ul");
      (a.reasons || []).forEach(r => ul.append(element("li", "",
        r.description + (Number(r.points) ? " (" + Number(r.points).toFixed(2) + " pts)" : ""))));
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
