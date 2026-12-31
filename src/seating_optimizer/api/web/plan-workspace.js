import { appendRoomMarkers } from "./room-outline.js";
/* Interactive v2 working surfaces. All placement data comes from the solved API Plan. */
import { assignmentMatchesSelection, selectedPlanAssignments, togglePlanSelection,
  partyTotals, portionLabel } from "./plan-selection.js";
import { displayRuleName, describeRuleEffect } from "./v2-rules.js";
import { renderScoreBadge, renderScoreLegend, scoreScale, planScoreScale, styleRuleRow } from "./rule-visuals.js";

function el(tag, css = "", text) {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (text !== undefined) node.textContent = String(text);
  return node;
}
function clicker(text, fn, css = "secondary small", id) {
  const glyphs = {"Not here":"⊘","Move to":"↪","Move to…":"↪","Details":"ⓘ",
    "Hide details":"ⓘ","Clear selection":"←","Remove direction":"⌫",
    "Remove":"⌫","Focus table":"◎","Inspect selection":"ⓘ"};
  const node = el("button", glyphs[text] ? css + " icon-button" : css, glyphs[text] || text);
  node.title = text; node.setAttribute("aria-label",text);
  node.type = "button";
  if (id) node.id = id;
  node.addEventListener("click", fn);
  return node;
}
function choice(label, options, current, fn, id) {
  const holder = el("label", "field");
  if (label === "Floor" || label === "Sort") {
    holder.classList.add("compact-filter");
    holder.title = label === "Floor" ? "Filter by floor" : "Sort assignments";
    holder.append(el("span", "", label === "Floor" ? "⚲" : "↕"));
  } else holder.append(el("span", "", label));
  const select = el("select");
  select.id = id;
  select.setAttribute("aria-label",label);
  for (const [value, text] of options) {
    const option = el("option", "", text);
    option.value = value; select.append(option);
  }
  select.value = current;
  select.addEventListener("change", () => fn(select.value));
  holder.append(select);
  return holder;
}
function tableOf(plan, id) {
  return (plan.tables || []).find(table => table.table_id === id);
}
function tableLabel(plan, id) {
  const name = tableOf(plan, id)?.name?.trim();
  return name && name !== id ? name + " (Table " + id + ")" : "Table " + id;
}
function floorOf(plan, assignment) {
  return tableOf(plan, assignment.table_id)?.zone_id || "";
}
export function floorDisplayName(plan, id, zones = []) {
  const name = Object.hasOwn(plan?.zone_names || {}, id) ? plan.zone_names[id] : null;
  return (typeof name === "string" && name.trim()) ||
    zones.find(zone => zone.id === id)?.name?.trim() || id || "Unspecified floor";
}
function venueTags(values) {
  // Display the solved snapshot only. Do not infer metadata from a venue
  // being edited after this result or from the guests' private attributes.
  return Array.isArray(values) ? values.filter(value => typeof value === "string" && value.trim()) : [];
}
function floorTags(plan, floor) {
  return Object.hasOwn(plan?.zone_properties || {}, floor) ? venueTags(plan.zone_properties[floor]) : [];
}
function venueTagLabel(kind, values) {
  const tags = venueTags(values);
  return tags.length ? kind + " attributes: " + tags.join(", ") : "";
}
function appendVenueMetadata(parent, plan, table) {
  if (!table) return;
  for (const label of [venueTagLabel("Floor", floorTags(plan, table.zone_id)),
    venueTagLabel("Table", table.properties)]) {
    if (label) parent.append(el("p", "muted venue-attributes", label));
  }
}
function memberNames(assignment, partyMembers) {
  const names = partyMembers(assignment);
  return names.length === (assignment.guest_ids || []).length ? names : [];
}

export function renderPlanWorkspace(state, {
  partyName, partyMembers, refresh, proposeReassignment, applyReassignment, removeInstruction, unseatParty,
  explainRuleRefs = value => value
}) {
  const plan = state.plan;
  const area = el("div", "plan-workspace");
  const totals = partyTotals(plan);
  const assignments = plan.assignments || [];
  const rulesById = new Map((state.rules || []).map(rule=>[rule.id,rule]));
  const breakdownScale = planScoreScale(plan.score_breakdown);
  const assignmentReasonScale = scoreScale(assignments.flatMap(a=>(a.reasons || []).map(r=>r.points)));
  const tablePatternScale = scoreScale((plan.pattern_matches || []).map(match=>match.points));
  const patternsAt = new Map();
  for (const match of plan.pattern_matches || []) {
    if (!patternsAt.has(match.table_id)) patternsAt.set(match.table_id,[]);
    patternsAt.get(match.table_id).push(match);
  }
  function conditionRow(ruleId, tag="li", css="") {
    return styleRuleRow(el(tag,css),rulesById.get(ruleId));
  }
  function reasonRow(reason) {
    const rule = rulesById.get(reason.rule_id);
    const item = conditionRow(reason.rule_id);
    item.append(el("span", "rule-visual-label", reason.description));
    if (Number.isFinite(reason.points) && reason.points !== 0)
      item.append(renderScoreBadge(reason.points,{maxMagnitude:assignmentReasonScale}));
    else if (rule?.mode === "hard") item.append(el("span","rule-requirement","Required"));
    return item;
  }

  const floorName = id => floorDisplayName(plan, id, state.zones || []);
  const floors = [...new Set([...(plan.layout?.floors || []), ...(plan.tables || [])]
    .map(item => item.zone_id || ""))];
  const selectItem = (kind, id) => {
    state.selectedPlanItem = togglePlanSelection(state.selectedPlanItem, kind, id);
    state.reassignMode = null;
    state.reassignResponse = null;
    state.pendingUnseatGroupId = null;
    refresh();
  };
  const chooseIntent = (assignment, action) => {
    if (assignment) state.selectedPlanItem = { kind: "party", id: assignment.group_id };
    const current = assignment?.table_id ||
      selectedPlanAssignments(plan, state.selectedPlanItem)[0]?.table_id;
    state.reassignMode = action;
    state.pendingUnseatGroupId = null;
    state.reassignPlaceType = "table";
    state.reassignPlaceId = action === "not_here" ? current :
      ((plan.tables || []).find(t => t.table_id !== current)?.table_id || current);
    state.reassignAllowSplit = false;
    state.reassignResponse = null;
    refresh();
  };
  const nameFor = a => portionLabel(a, totals, partyName);
  const sorted = items => [...items].sort((left, right) => {
    const by = state.workspaceSort || "table";
    const key = a => by === "name" ? partyName(a).toLocaleLowerCase() :
      by === "size" ? (a.guest_ids || []).length : a.table_id;
    const a = key(left), b = key(right);
    return (typeof a === "number" ? a - b : String(a).localeCompare(String(b))) ||
      left.table_id.localeCompare(right.table_id) || left.group_id.localeCompare(right.group_id);
  });
  const query = (state.workspaceQuery || "").toLocaleLowerCase().trim();
  const matches = a => {
    if (state.workspaceFloor && floorOf(plan, a) !== state.workspaceFloor) return false;
    if (!query) return true;
    return [partyName(a), a.table_id, floorName(floorOf(plan, a)),
      ...(a.guest_names || []), ...(a.reasons || []).map(r => r.description)]
      .some(value => String(value || "").toLocaleLowerCase().includes(query));
  };

  if (state.selectedPlanItem) {
    const chosen = selectedPlanAssignments(plan, state.selectedPlanItem);
    if (chosen.length) {
      const selection = el("section", "plan-selection", "");
      selection.id = "plan-selection";selection.tabIndex=-1;
      const isPerson = state.selectedPlanItem.kind === "person";
      const name = isPerson
        ? (chosen[0].guest_names || [])[chosen[0].guest_ids.indexOf(state.selectedPlanItem.id)] || "Person"
        : partyName(chosen[0]);
      const touchedPeople = isPerson ? 1 : chosen.reduce((n,a)=>n+(a.guest_ids || []).length,0);
      const touchedTables = new Set(chosen.map(a=>a.table_id)).size;
      selection.append(el("strong", "", name),
        el("span", "selection-footprint", touchedPeople + " " +
          (touchedPeople===1?"person":"people") + " · " + touchedTables +
          " " + (touchedTables===1?"table":"tables") + " affected"));
      const bar = el("div", "row");
      bar.append(clicker("Inspect selection", () => {
        state.expandedPartyKey = chosen[0].group_id + "@" + chosen[0].table_id;
        refresh();
      }, "secondary small", "inspect-selection"));
      if (isPerson) bar.append(clicker("Select whole party", () => {
        state.selectedPlanItem = { kind: "party", id: chosen[0].group_id };
        refresh();
      }, "secondary small", "select-whole-party"));
      bar.append(clicker("Focus table", () => {
        state.workspaceFloor = floorOf(plan, chosen[0]);
        state.focusedTableId = chosen[0].table_id;
        refresh();
      }, "secondary small", "focus-selected-table"));
      bar.append(clicker("Not here", () => chooseIntent(chosen[0], "not_here"),
        "secondary small", "intent-not-here"));
      bar.append(clicker("Move to", () => chooseIntent(chosen[0], "move_to"),
        "secondary small", "intent-move-to"));
      // A person selection does not silently remove their entire registration.
      // Select the whole party first, then explicitly confirm the removal.
      if (!isPerson) bar.append(clicker("Not seated", () => {
        state.pendingUnseatGroupId = chosen[0].group_id;
        state.reassignMode = null;
        state.reassignResponse = null;
        refresh();
      }, "secondary small", "intent-unseat-party"));
      bar.append(clicker("Clear selection", () => {
        state.selectedPlanItem = null; state.reassignMode = null;
        state.reassignResponse = null;
        state.pendingUnseatGroupId = null;
        refresh();
      }, "quiet small", "clear-plan-selection"));
      selection.append(bar);

      if (!isPerson && state.pendingUnseatGroupId === chosen[0].group_id) {
        const confirm = el("div", "reassign-editor");
        confirm.append(el("p", "muted", "Move the whole party " + partyName(chosen[0]) +
          " to the not-seated list? Only your confirmation changes the plan."));
        confirm.append(clicker("Confirm removal", () => unseatParty(chosen[0].group_id),
          "secondary small", "confirm-unseat-party"));
        confirm.append(clicker("Cancel", () => {
          state.pendingUnseatGroupId = null;
          refresh();
        }, "quiet small", "cancel-unseat-party"));
        selection.append(confirm);
      }

      if (state.reassignMode) {
        const editor = el("div", "reassign-editor");
        editor.addEventListener("keydown",event=>{
          if(event.key!=="Escape")return;
          event.preventDefault();
          state.reassignMode=null;state.reassignResponse=null;
          refresh();document.querySelector("#plan-selection")?.focus();
        });
        const isMove = state.reassignMode === "move_to";
        editor.append(el("h4", "", isMove ? "Move party to a place" : "Exclude party from a place"));
        const kinds = [["table", "Table"], ["floor", "Floor"], ["zone", "Zone"]];
        editor.append(choice("Place type", kinds, state.reassignPlaceType || "table", type => {
          state.reassignPlaceType = type;
          const locations = type === "table" ? (plan.tables || []).map(t => t.table_id) :
            [...new Set((plan.tables || []).map(t => t.zone_id))];
          state.reassignPlaceId = type === "table" ? chosen[0].table_id :
            (floorOf(plan, chosen[0]) || locations[0] || "");
          if (isMove) state.reassignPlaceId = locations.find(v => v !== state.reassignPlaceId) ||
            locations[0] || "";
          state.reassignResponse = null;
          refresh();
        }, "reassign-place-type"));
        const locations = state.reassignPlaceType === "table"
          ? (plan.tables || []).map(t => [t.table_id, tableLabel(plan, t.table_id)])
          : [...new Set((plan.tables || []).map(t => t.zone_id))].map(zone => [zone, floorName(zone)]);
        editor.append(choice(isMove ? "Destination" : "Excluded place", locations,
          state.reassignPlaceId || "", value => {
            state.reassignPlaceId = value; state.reassignResponse = null; refresh();
          }, "reassign-place"));
        const splitLabel = el("label", "reassign-split");
        const split = el("input"); split.type = "checkbox"; split.id = "reassign-allow-split";
        split.checked = Boolean(state.reassignAllowSplit);
        split.addEventListener("change", () => {
          state.reassignAllowSplit = split.checked; state.reassignResponse = null; refresh();
        });
        splitLabel.append(split, el("span", "", "Allow this party to split across tables (show fractions)"));
        editor.append(splitLabel);
        editor.append(clicker("Find feasible options", () => proposeReassignment({
          group_id: chosen[0].group_id, action: state.reassignMode,
          place_type: state.reassignPlaceType, place_id: state.reassignPlaceId,
          allow_split: Boolean(state.reassignAllowSplit)
        }), "primary small", "find-reassign-options"));
        selection.append(editor);
      }
      area.append(selection);
    } else {
      // Invalidate stale selections after a new solve or replacement plan.
      state.selectedPlanItem = null;
    }
  }

  if (state.reassignResponse) {
    const response = state.reassignResponse;
    const panel = el("section", "reassign-results");
    panel.id = "reassign-results";
    panel.append(el("h3", "", response.status === "available"
      ? "Feasible reassignment options — review before applying"
      : response.status === "unknown"
        ? "No option confirmed within the solver time limit"
        : "No feasible option"));
    if (!response.options?.length) {
      panel.append(el("p", "problem", response.status === "unknown"
        ? "The solver has not proved infeasibility. Raise the time limit and try again."
        : "All routes must satisfy infinite-weight rules and table capacities."));
      const details = el("ul");
      for (const blocker of response.blockers || []) details.append(
        el("li", "", explainRuleRefs(blocker)));
      panel.append(details);
    }
    const deltaScale=scoreScale((response.options || []).map(option=>option.score_delta));
    if (response.options?.length) panel.append(renderScoreLegend());
    for (const option of response.options || []) {
      const optionCard = el("article", "reassign-option");
      optionCard.append(el("h4", "", option.title + " · " + option.kind));
      const change=el("p", "muted rule-visual-row", "Score change: ");
      change.append(renderScoreBadge(option.score_delta,{maxMagnitude:deltaScale}));
      optionCard.append(change);
      const affected = el("ul");
      for (const move of option.movements || []) {
        const portions = (option.plan.assignments || []).filter(a => a.group_id === move.group_id)
          .map(a => a.table_id + " (" + a.guest_ids.length + "/" + move.people + ")").join(", ");
        affected.append(el("li", "", move.party_name + ": " +
          move.before.join(", ") + " → " + portions));
      }
      optionCard.append(el("strong", "", "People affected"), affected);
      if (option.soft_rule_warnings?.length) {
        const warning = el("div", "problem warning");
        warning.append(el("strong", "", "Warning: ordinary rules overridden (finite weights only)"));
        const list = el("ul");
        for (const text of option.soft_rule_warnings) list.append(el("li", "", text));
        warning.append(list);
        optionCard.append(warning);
      } else optionCard.append(el("p", "muted", "No additional finite-weight rule losses."));
      optionCard.append(el("p", "muted", "All infinite-weight rules and table chair limits remain satisfied."));
      optionCard.append(clicker("Apply this option", () => applyReassignment(option),
        "primary small", "apply-" + option.id));
      panel.append(optionCard);
    }
    area.append(panel);
  }

  if (state.manualInstructions?.length) {
    const stored = el("section", "reassign-stored");
    stored.id = "stored-instructions";
    stored.append(el("h3", "", "Active manual directions (honoured on every re-solve)"));
    for (const item of state.manualInstructions) {
      const line = el("div", "row");
      const name = assignments.find(a => a.group_id === item.group_id);
      line.append(el("span", "", (name ? partyName(name) : item.group_id) + " · " +
        (item.action === "unseat" ? "Not seated" :
          item.action === "pin_placement" ? "Confirmed placement" :
          (item.action === "not_here" ? "Not here: " : "Move to: ") +
          item.place_type + " " + (item.place_type === "table" ? item.place_id : floorName(item.place_id))) +
        (item.allow_split ? " · splitting permitted" : "")));
      line.append(clicker("Remove direction", () => removeInstruction(item.id),
        "quiet small", "remove-instruction-" + item.id));
      stored.append(line);
    }
    area.append(stored);
  }

  const listLike = ["table", "people", "people-floor", "groups", "groups-table"].includes(state.view);
  if (listLike) {
    const toolbar = el("div", "plan-toolbar");
    const search = el("label", "field");
    search.append(el("span", "", "Search parties, people, tables, reasons"));
    const input = el("input");
    input.type = "search"; input.id = "plan-search"; input.value = state.workspaceQuery || "";
    input.placeholder = "Search this view";
    input.addEventListener("input", () => {
      state.workspaceQuery = input.value;
      const caret = input.selectionStart;
      refresh();
      const next = document.getElementById("plan-search");
      if (next) { next.focus(); if (caret !== null) next.setSelectionRange(caret, caret); }
    });
    search.append(input);
    toolbar.append(search,
      choice("Floor", [["", "All floors"], ...floors.map(f => [f, floorName(f)])],
        state.workspaceFloor || "", value => { state.workspaceFloor = value; refresh(); }, "plan-filter-floor"),
      choice("Sort", [["table", "Table"], ["name", "Party name"], ["size", "Party size"]],
        state.workspaceSort || "table", value => { state.workspaceSort = value; refresh(); }, "plan-sort"));
    area.append(toolbar);
  }

  function detail(a) {
    const details = el("div", "plan-details");
    const people = memberNames(a, partyMembers);
    details.append(el("h4", "", nameFor(a) + " · " + tableLabel(plan, a.table_id)));
    appendVenueMetadata(details, plan, tableOf(plan, a.table_id));
    details.append(el("p", "muted", "Members: " +
      (people.length ? people.join(", ") : (a.guest_ids || []).length + " registered " +
      ((a.guest_ids || []).length === 1 ? "person" : "people"))));
    const ruleIds = new Set((a.reasons || []).map(reason => reason.rule_id));
    const related = (state.rules || []).filter(rule => ruleIds.has(rule.id));
    const members = el("div", "plan-members");
    (a.guest_ids || []).forEach((id, index) => {
      const member = el("label","plan-person-check");
      const check = el("input");check.type="checkbox";
      check.checked=state.selectedPlanItem?.kind==="person" && state.selectedPlanItem.id===id;
      check.setAttribute("aria-label","Select "+(people[index] || "Member "+(index+1)));
      check.addEventListener("change",()=>selectItem("person",id));
      member.append(check,el("span","",people[index] || "Member "+(index+1)));
      members.append(member);
    });
    details.append(members);
    details.append(el("h4", "", "Rules for this assignment"));
    if (related.length) {
      const rules = el("ul");
      for (const rule of related) {
        const item = conditionRow(rule.id,"li","related-rule");
        item.append(el("strong", "rule-visual-label", displayRuleName(rule)),
          el("span", "muted", " — " + describeRuleEffect(rule)));
        if (rule.mode === "hard") item.append(el("span","rule-requirement","Required"));
        const technical = el("details", "rule-diagnostics");
        technical.append(el("summary", "", "Technical details"));
        technical.append(el("code", "", "ID: " + rule.id +
          " · Engine: " + (rule.engine || "legacy") +
          " · Mechanism: " + (rule.mechanism || rule.shape || "unknown") +
          " · Mode: " + (rule.mode || "unknown")));
        item.append(technical);
        rules.append(item);
      }
      details.append(rules);
    } else details.append(el("p", "muted", "No assignment-specific rule references returned."));
    // Score breakdown is a property of the full plan, not of any single family.
    if (plan.score_breakdown?.length) {
      details.append(el("h4", "", "Plan-wide scoring (not attributed to this family)"));
      const scored = el("ul");
      for (const entry of plan.score_breakdown) {
        const rule = rulesById.get(entry.rule_id);
        const item=conditionRow(entry.rule_id);
        item.append(el("span","rule-visual-label",displayRuleName(rule)+": "),
          renderScoreBadge(entry.points,{maxMagnitude:breakdownScale}));
        scored.append(item);
      }
      details.append(renderScoreLegend(),scored);
    }
    details.append(el("h4", "", "Solver explanation"));
    if (!(a.reasons || []).length) details.append(el("p", "muted", "No individual explanation recorded."));
    else {
      const reasons = el("ul");
      for (const reason of a.reasons) reasons.append(reasonRow(reason));
      if (a.reasons.some(reason=>Number.isFinite(reason.points) && reason.points!==0))
        details.append(renderScoreLegend());
      details.append(reasons);
    }
    return details;
  }

  function assignmentRow(a, withPeople = false) {
    const key = a.group_id + "@" + a.table_id;
    const holder = el("article", "plan-entry");
    holder.tabIndex=0;
    holder.setAttribute("role","group");
    holder.setAttribute("aria-label","Assignment for "+partyName(a)+" at table "+a.table_id);
    const restoreFocus=()=>{
      const copy=[...document.querySelectorAll(".plan-entry")].find(item=>
        item.dataset.groupId===a.group_id && item.dataset.tableId===a.table_id);
      copy?.focus();
    };
    holder.addEventListener("keydown",event=>{
      if(event.target!==holder)return; // Buttons, checkboxes and inputs retain native keys.
      const rows=[...document.querySelectorAll(".plan-entry")];
      const index=rows.indexOf(holder);
      if(event.key==="ArrowDown"||event.key==="ArrowUp"){
        event.preventDefault();
        const next=rows[index+(event.key==="ArrowDown"?1:-1)];
        next?.focus();
      }else if(event.key===" "){
        event.preventDefault();
        selectItem("party",a.group_id);restoreFocus();
      }else if(event.key==="Enter"){
        event.preventDefault();
        state.expandedPartyKey=state.expandedPartyKey===key?null:key;
        refresh();restoreFocus();
      }else if(event.key==="Escape" && (state.expandedPartyKey===key || state.reassignMode)){
        event.preventDefault();
        state.expandedPartyKey=null;
        state.reassignMode=null;state.reassignResponse=null;
        refresh();restoreFocus();
      }
    });
    holder.dataset.groupId = a.group_id;
    holder.dataset.tableId = a.table_id;
    if (assignmentMatchesSelection(a, state.selectedPlanItem)) holder.classList.add("is-selected");
    const line = el("div", "plan-entry-line");
    const party = el("label","plan-target plan-check");
    const check = el("input");check.type="checkbox";
    check.checked=state.selectedPlanItem?.kind==="party" && state.selectedPlanItem.id===a.group_id;
    check.setAttribute("aria-label","Select "+partyName(a));
    check.addEventListener("change",()=>selectItem("party",a.group_id));
    party.append(check,el("span","",nameFor(a)));
    line.append(party, el("span", "muted", tableLabel(plan, a.table_id) +
      " · " + floorName(floorOf(plan, a))));
    line.append(clicker("Not here", () => chooseIntent(a, "not_here"),
      "quiet small"));
    line.append(clicker("Move to", () => chooseIntent(a, "move_to"),
      "quiet small"));
    const show = state.expandedPartyKey === key;
    line.append(clicker(show ? "Hide details" : "Details", () => {
      state.expandedPartyKey = show ? null : key; refresh();
    }, "quiet small", "details-" + encodeURIComponent(key).replace(/%/g, "_")));
    holder.append(line);
    if (withPeople) {
      const named = memberNames(a, partyMembers);
      if (named.length) {
        const members = el("div", "plan-members");
        named.forEach((name, index) => {
          const id = a.guest_ids[index];
          const choice = el("label","plan-person-check");
          const box = el("input");box.type="checkbox";
          box.checked=state.selectedPlanItem?.kind==="person" && state.selectedPlanItem.id===id;
          box.setAttribute("aria-label","Select "+name);
          box.addEventListener("change",()=>selectItem("person",id));
          choice.append(box,el("span","",name));members.append(choice);
        });
        holder.append(members);
      }
    }
    if (show) holder.append(detail(a));
    return holder;
  }
  function tableSection(t, variant) {
    const holder = el("section", variant === "cards" ? "working-table-card" : "working-table-section");
    holder.dataset.tableId = t.table_id;
    holder.append(el("h3", "", tableLabel(plan, t.table_id)),
      el("p", "muted", floorName(t.zone_id) + " · " +
        t.occupied + "/" + t.capacity + " chairs · " + t.empty_seats + " empty"));
    appendVenueMetadata(holder, plan, t);
    // Per-table matches are recorded by the solver, unlike a general rule's
    // plan-wide contribution. Never spread a plan-wide score among tables.
    const patterns=patternsAt.get(t.table_id) || [];
    if (patterns.length) {
      const effects=el("section","table-rule-effects");
      effects.append(el("h4","","Recorded table patterns"),el("p","muted","Scale compares the recorded patterns across all tables."),renderScoreLegend());
      const entries=el("ul");
      for(const match of patterns) {
        const item=conditionRow(match.rule_id);
        item.append(el("span","rule-visual-label",displayRuleName(rulesById.get(match.rule_id))+": "+match.description+" "),
          renderScoreBadge(match.points,{maxMagnitude:tablePatternScale}));
        entries.append(item);
      }
      effects.append(entries);holder.append(effects);
    }
    const items = sorted(assignments.filter(a => a.table_id === t.table_id && matches(a)));
    // An overview of real referenced conditions at this table, without
    // asserting that the assignment explanations are a per-table score.
    const referenced=new Set(items.flatMap(a=>(a.reasons || []).map(r=>r.rule_id)).filter(id=>rulesById.has(id)));
    if (referenced.size) {
      const section=el("section","table-rule-references");
      section.append(el("h4","","Assignment condition references (not a table score)"));
      const entries=el("ul");
      for(const ruleId of referenced) {
        const rule=rulesById.get(ruleId), item=conditionRow(ruleId);
        item.append(el("span","rule-visual-label",displayRuleName(rule)));
        if (rule.mode==="hard") item.append(el("span","rule-requirement","Required"));
        entries.append(item);
      }
      section.append(entries);holder.append(section);
    }
    if (!items.length) holder.append(el("p", "muted", "No matching parties at this table."));
    else for (const a of items) holder.append(assignmentRow(a, true));
    return holder;
  }

  if (state.view === "floor") {
    const active = floors.includes(state.focusedFloor) ? state.focusedFloor : floors[0] || "";
    const switcher = choice("Floor", floors.map(f => [f, floorName(f)]),
      active, value => { state.focusedFloor = value; state.focusedTableId = ""; refresh(); }, "plan-floor-select");
    area.append(switcher);
    const activeTags = venueTagLabel("Floor", floorTags(plan, active));
    if (activeTags) area.append(el("p", "muted venue-attributes", activeTags));
    const layout = (plan.layout?.floors || []).find(f => f.zone_id === active);
    if (layout) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.id = "working-floor-svg";
      svg.setAttribute("viewBox", "0 0 " + layout.width + " " + layout.height);
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", "Interactive floor layout for " + floorName(active));
      appendRoomMarkers(svg, layout.room_markers || []);
      for (const drawing of layout.tables || []) {
        const table = tableOf(plan, drawing.table_id);
        const group = document.createElementNS(svg.namespaceURI, "g");
        group.setAttribute("data-table-id", drawing.table_id);
        group.setAttribute("role", "button");
        group.setAttribute("tabindex", "0");
        const tableTags = venueTagLabel("Table", table?.properties);
        const patternCount=(patternsAt.get(drawing.table_id)||[]).length;
        const tableInfo=[tableTags,patternCount?patternCount+" recorded table pattern"+(patternCount===1?"":"s"):""].filter(Boolean).join(" · ");
        group.setAttribute("aria-label", "Focus " + tableLabel(plan, drawing.table_id) +
          (tableInfo ? " · " + tableInfo : ""));
        if (tableInfo) {
          const metadata = document.createElementNS(svg.namespaceURI, "title");
          metadata.textContent = tableInfo;
          group.append(metadata);
        }
        group.setAttribute("class", state.focusedTableId === drawing.table_id ? "focused" : "");
        const shape = document.createElementNS(svg.namespaceURI,
          drawing.shape === "circle" ? "circle" : drawing.shape === "ellipse" ? "ellipse" : "rect");
        if (drawing.shape === "rectangle") {
          ["x","y","width","height"].forEach(k => shape.setAttribute(k, drawing[k]));
        } else {
          shape.setAttribute("cx", drawing.x + drawing.width / 2);
          shape.setAttribute("cy", drawing.y + drawing.height / 2);
          shape.setAttribute("rx", drawing.width / 2);
          shape.setAttribute("ry", drawing.height / 2);
          if (drawing.shape === "circle") { shape.removeAttribute("rx"); shape.removeAttribute("ry");
            shape.setAttribute("r", Math.min(drawing.width, drawing.height) / 2); }
        }
        const title = document.createElementNS(svg.namespaceURI, "text");
        title.setAttribute("x", drawing.x + drawing.width / 2);
        title.setAttribute("y", drawing.y + drawing.height / 2);
        title.setAttribute("text-anchor", "middle");
        title.textContent = (table?.name || drawing.table_id) + " · " + (table?.occupied || 0) +
          "/" + (table?.capacity || 0);
        group.append(shape, title);
        const focus = () => { state.focusedTableId = drawing.table_id; refresh(); };
        group.addEventListener("click", focus);
        group.addEventListener("keydown", e => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();focus();
            const active=[...document.querySelectorAll(".working-floor-map [data-table-id]")]
              .find(item=>item.getAttribute("data-table-id")===drawing.table_id);
            active?.focus();
          } else if (["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) {
            e.preventDefault();
            const groups=[...svg.querySelectorAll('[data-table-id]')];
            const at=groups.indexOf(group);
            const next=groups[at+(["ArrowLeft","ArrowUp"].includes(e.key)?-1:1)];
            next?.focus();
          } else if (e.key==="Escape" && state.focusedTableId) {
            e.preventDefault();
            state.focusedTableId="";refresh();
            document.querySelector("#plan-floor-select")?.focus();
          }
        });
        svg.append(group);
      }
      area.append(el("div", "working-floor-map"));
      area.lastChild.append(svg);
    }
    const tables = (plan.tables || []).filter(t => t.zone_id === active &&
      (!state.focusedTableId || state.focusedTableId === t.table_id));
    area.append(clicker("Show all floor tables", () => { state.focusedTableId = ""; refresh(); }, "quiet small"));
    for (const t of tables) area.append(tableSection(t, "floor"));
  } else if (state.view === "table" || state.view === "groups-table" || state.view === "cards") {
    const tables = [...(plan.tables || [])].filter(t => !state.workspaceFloor ||
      t.zone_id === state.workspaceFloor);
    const grid = el("div", state.view === "cards" ? "working-card-grid" : "working-table-grid");
    for (const t of tables) grid.append(tableSection(t, state.view));
    area.append(grid);
  } else if (["people", "people-floor", "groups"].includes(state.view)) {
    const items = sorted(assignments.filter(matches));
    if (state.view === "people-floor") {
      for (const floor of floors) {
        const section = el("section", "working-table-section");
        section.append(el("h3", "", floorName(floor)));
        const label = venueTagLabel("Floor", floorTags(plan, floor));
        if (label) section.append(el("p", "muted venue-attributes", label));
        const matching = items.filter(a => floorOf(plan, a) === floor);
        for (const a of matching) section.append(assignmentRow(a, true));
        if (!matching.length) section.append(el("p", "muted", "No matching people."));
        area.append(section);
      }
    } else {
      for (const a of items) area.append(assignmentRow(a, state.view === "people"));
      if (!items.length) area.append(el("p", "empty", "No entries match these filters."));
    }
  }
  return area;
}
