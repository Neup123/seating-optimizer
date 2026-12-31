/* V2 rule editor. The mechanism registry is provided by /v2/rules/catalog.
 * This module only constructs rule data; all validation and scoring belong to the API.
 */
const OPS = ["==", "!=", "<", "<=", ">", ">=", "in"];
const CATEGORY_NAMES = {intra:"Within a family", inter:"Between people / families",
  table:"Table composition", venue:"Venue & placement", stage:"Priority order"};
// The editor groups mechanisms by what the operator is describing. A table
// pattern is a table-wide condition, even though its API scoring engine is inter.
function ruleCategory(rule) {
  return rule.engine==="inter" && rule.mechanism==="table_pattern" ? "table" : rule.engine;
}
const POLARITY_LABELS = {reward:"Reward",penalty:"Penalty"};
const HARD_PAIR_POLARITY = new Set(["criterion_pairs","own_attribute_grouping"]);
const HARD_POLARITY_LABELS = {reward:"Require matching pairs together",penalty:"Forbid unwanted mixing"};
const MODE_LABELS = {soft:"Weighted preference",hard:"Required",staged:"Ranked placements",mark:"Seating order"};
const OPERATORS = {"==":"is","!=":"is not","<":"below","<=":"at most",">":"above",">=":"at least","in":"is one of"};
const FIELD_LABELS = Object.freeze({
  name:"Guest name", language:"Language", mobility:"Mobility needs", party_size:"Family size",
  "youngest_age(family)":"Youngest family member’s age",
  "oldest_age(family)":"Oldest family member’s age",
  small_group_priority:"Small-party priority"
});
const ANY_VALUE = "Any known value";
const POINTS_TRADEOFF = "More points make this preference count more; they never override a requirement.";
function fieldLabel(key) {
  if (Object.hasOwn(FIELD_LABELS,key)) return FIELD_LABELS[key];
  const aggregate = /^(min|max|any)\((.+)\)$/.exec(key);
  if (aggregate) {
    const labels = {min:"Lowest",max:"Highest",any:"Any family member’s"};
    return labels[aggregate[1]] + " " + fieldLabel(aggregate[2]).toLocaleLowerCase();
  }
  const normalized = key.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").trim();
  return normalized.charAt(0).toUpperCase()+normalized.slice(1);
}
function allowsAnyValue(c) {
  return c.op==="==" && !c.field?.startsWith("any(");
}
function criterionText(c) {
  if (!c?.field) return "Choose a field";
  const label=fieldLabel(c.field);
  if (c.value == null) return label + ": " + (allowsAnyValue(c)?ANY_VALUE.toLowerCase():"choose a value");
  const value = Array.isArray(c.value)?(c.value.length?c.value.join(", "):"choose values"):String(c.value);
  return label + " " + (OPERATORS[c.op] || "matches") + " " + value;
}
export const SPLIT_TERM_LABELS = {
  extra_portions:"Extra table portions",
  portion_capacity:"Chairs at adjacent portion tables",
  mixed_portions:"Portions sharing with another family"
};
const TERM_UNITS = {
  split_term:"per additional table occupied by a family",
  split_mixing_term:"per other party sharing a split family's table",
  own_attribute_grouping:"per matching or mixed pair of guests",
  pair_relation:"for the relationship between the two families",
  criterion_pairs:"per matching or mixed pair of guests",
  table_pattern:"per table where all conditions match",
  companionship:"per family alone on a floor when other floors are used",
  placement_by_criterion:"per matching guest on a preferred floor",
  property_need:"per matching guest at a table missing the property",
  property_fit:"per matching family placed at a table with the property",
  holes_term:"per empty chair at an occupied table"
};
function polarities(spec) {
  // A v2 catalog is fetched from the API; do not guess a mechanism's scoring policy.
  return Array.isArray(spec?.polarities) ? spec.polarities : [];
}
function newRuleId(state) {
  // Imported IDs can coexist with the local counter.
  let id;
  do { id = "rule-" + state.nextRule++; } while (state.rules.some(r=>r.id===id));
  return id;
}
const LABELS = {
  split_quality:"Family split quality",
  split_term:"Keep a family together", split_mixing_term:"Avoid mixing split families with other parties", own_attribute_grouping:"Group a family by attribute",
  pair_relation:"Place two families together / apart", criterion_pairs:"Connect matching people",
  table_pattern:"Table occupancy pattern", companionship:"Avoid solitary placement",
  placement_by_criterion:"Place matching guests on floors", tiered_placement:"Placement preference tiers",
  property_need:"Require / prefer a table property", holes_term:"Avoid empty seats",
  property_fit:"Reward a matching table property", locked_assignment:"Lock a family to a table",
  priority_mark:"Mark a family's seating priority"
};
export function displayRuleName(rule) {
  if (typeof rule?.name === "string" && rule.name.trim()) return rule.name.trim();
  if (!rule?.mechanism) return "Unnamed consideration";
  const title = LABELS[rule.mechanism] || rule.mechanism.replaceAll("_", " ");
  if (rule.criterion?.field) return title + ": " + criterionText(rule.criterion);
  if (rule.property) return title + ": " + fieldLabel(rule.property);
  return title;
}
/** Human explanation for the operator; machine fields stay in advanced diagnostics. */
export function describeRuleEffect(rule) {
  if (rule?.description?.trim()) return rule.description.trim();
  if (!rule) return "No saved rule details are available.";
  const effect = rule.mode === "hard" ? "Required" :
    rule.mode === "staged" ? "Placement priority" :
    rule.polarity === "penalty" ? "Avoid" : "Prefer";
  const label = LABELS[rule.mechanism] || String(rule.mechanism || "consideration").replaceAll("_", " ");
  const c = rule.criterion;
  const when = c?.field ? " · " + criterionText(c) : "";
  return effect + ": " + label + when + ".";
}
const NEEDS_CRITERION = new Set(["own_attribute_grouping","criterion_pairs",
  "placement_by_criterion","property_need","property_fit"]);
const NUMERIC = value => value !== null && value !== "" && value !== undefined &&
  !Array.isArray(value) && !Number.isNaN(Number(value)) && typeof value !== "boolean";
const scalar = value => typeof value === "boolean" ? value :
  NUMERIC(value) ? Number(value) : value;

function node(tag, cls = "", label) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (label !== undefined) n.textContent = String(label);
  return n;
}
function labelled(name, control) {
  const holder = node("label", "compact-field");
  // Select option text can otherwise become part of the computed label.
  if (!control.hasAttribute("aria-label") && !control.hasAttribute("aria-labelledby"))
    control.setAttribute("aria-label",name);
  holder.append(node("span", "", name), control);
  return holder;
}
function pick(label, choices, current, change, id) {
  const s = node("select");
  if (id) s.id = id;
  for (const [value, title] of choices) {
    const option = node("option", "", title);
    option.value = String(value); s.append(option);
  }
  if (current !== undefined && current !== null) s.value = String(current);
  s.addEventListener("change", () => change(s.value));
  return labelled(label, s);
}
function choose(label, choices, current, change, id, empty) {
  // A missing value is a real option, never an apparent selection of the first row.
  const selected=String(current ?? "");
  const options=[["",empty || "Choose "+label.toLowerCase()],...choices];
  if(selected && !options.some(([value])=>String(value)===selected))
    options.push([selected,"Unavailable "+label.toLowerCase()]);
  return pick(label,options,selected,change,id);
}
function edit(label, value, change, type = "text") {
  const field = node("input");
  field.type = type;
  field.value = String(value ?? "");
  field.addEventListener("change", () => change(field.value));
  return labelled(label, field);
}
function button(symbol, title, click, css = "icon-button", id) {
  const b = node("button", css, symbol);
  b.type = "button"; b.title = title; b.setAttribute("aria-label", title);
  if (id) b.id = id;
  b.addEventListener("click", click);
  return b;
}
function line(...items) {
  const el = node("div", "control-row");
  el.append(...items); return el;
}
function unique(values) {
  return [...new Set(values.map(value => JSON.stringify(value)))].map(value=>JSON.parse(value));
}
export function observedFields(guests) {
  const columns = new Map();
  for (const guest of guests || []) {
    const entries = [["name",guest.name], ...Object.entries(guest.attributes || {})];
    for (const [key,value] of entries) {
      if (!columns.has(key)) columns.set(key, []);
      if (value !== undefined && value !== null && value !== "")
        columns.get(key).push(value);
    }
  }
  const result = [...columns].map(([field, values]) => ({
    field, values:unique(values).sort((a,b)=>String(a).localeCompare(String(b))),
    numeric:values.length > 0 && values.every(NUMERIC)
  }));
  result.push({field:"party_size",values:unique(
    Object.values((guests || []).reduce((acc,g)=>{
      const id=g.group_id || "guest:"+g.id;
      acc[id]=(acc[id] || 0)+1; return acc;
    },{}))),numeric:true});
  for (const numeric of result.filter(item=>item.numeric && item.field!=="party_size")) {
    for (const aggregate of ["min","max","any"]) result.push({
      field:aggregate+"("+numeric.field+")",values:numeric.values.map(scalar),numeric:true,family:true
    });
    if (numeric.field==="age") {
      result.push({field:"youngest_age(family)",values:numeric.values.map(scalar),numeric:true,family:true});
      result.push({field:"oldest_age(family)",values:numeric.values.map(scalar),numeric:true,family:true});
    }
  }
  return result;
}
export function tablePropertyVocabulary(tables) {
  return [...new Set((tables || []).flatMap(t=>t.properties || []).filter(Boolean))].sort();
}
function rulePropertyVocabulary(tables, current) {
  // The small-party marker is a first-class table flag, not an ordinary tag.
  // Keep the venue editor's shared tag vocabulary unchanged.
  const values=tablePropertyVocabulary(tables);
  if ((tables || []).some(t=>t.small_group_priority)) values.push("small_group_priority");
  if(current) values.push(current);
  return [...new Set(values)].sort();
}
function parties(guests) {
  const found = new Map();
  for (const guest of guests || []) {
    const id = guest.group_id || "guest:"+guest.id;
    if (!found.has(id)) {
      const family = guest.group_name || (guest.name || "").replace(/ \(\d+\/\d+\)$/,"") || "Unnamed family";
      found.set(id,family);
    }
  }
  return [...found].map(([id,name])=>[id,name]);
}
function makeFamilyCriterion() {
  return {subject:"family",field:"party_size",op:"==",value:null};
}
function makeCriterion(scope) {
  return {subject:"guest",field:"",op:"==",value:null,...(scope?{scope}:{})};
}
export function createGenericRule(spec, state) {
  const mechanism=spec.mechanism;
  const mode=spec.modes.includes("soft")?"soft":spec.modes[0];
  const rule={id:newRuleId(state),name:LABELS[mechanism] || mechanism,
    description:"",enabled:false,engine:spec.engine,mechanism,mode,
    polarity:mode==="soft"?(polarities(spec)[0] || null):null,
    weight:mode==="soft"?5:null};
  if (mechanism==="split_quality") {
    rule.split_terms=spec.default_split_terms.map(term=>({...term}));
    rule.weight=null;
    rule.polarity=null;
  }
  if (NEEDS_CRITERION.has(mechanism)) rule.criterion=makeCriterion(
    mechanism==="criterion_pairs"?"across":mechanism==="own_attribute_grouping"?"within":undefined);
  if (mechanism==="property_fit") rule.criterion=makeFamilyCriterion();
  if (mechanism==="pair_relation") {
    rule.targets=["",""];
    rule.relation="together";
  }
  if (mechanism==="table_pattern") rule.conditions=[
    {fact:"empty_seats",op:"==",value:1}];
  if (mechanism==="companionship") rule.exclusions=[];
  if (mechanism==="placement_by_criterion") rule.zones=[];
  if (mechanism==="tiered_placement") {
    rule.target="";
    rule.tiers=[{zones:[],tables:[]}];
  }
  if (mechanism==="property_need" || mechanism==="property_fit") rule.property="";
  if (mechanism==="locked_assignment") {
    rule.target="";rule.table="";
  }
  if (mechanism==="priority_mark") {
    rule.selector="direct"; rule.target="";rule.grade=1;
  }
  return rule;
}
function summary(rule,state) {
  const c=rule.criterion;
  const partyNames = new Map(parties(state.guests));
  const partyName = id=>partyNames.get(id) || state.guests.find(g=>g.id===id || g.name===id)?.name || "Unavailable family";
  if (rule.targets) return rule.targets.every(Boolean)?
    rule.targets.map(partyName).join(rule.relation==="apart"?" apart from ":" with "):"Choose two families";
  if (rule.mechanism==="locked_assignment" && (!rule.target || !rule.table))
    return "Choose a family and table";
  if (rule.target && rule.selector!=="criterion")
    return partyName(rule.target)+(rule.table?" → "+(state.tables.find(t=>t.id===rule.table)?.name || rule.table):"");
  if (rule.conditions) return rule.conditions.length+" table condition"+(rule.conditions.length===1?"":"s")+" · all must match";
  const parts=[];
  if (c || NEEDS_CRITERION.has(rule.mechanism)) parts.push(criterionText(c));
  if (["property_need","property_fit"].includes(rule.mechanism))
    parts.push(rule.property?"Table property: "+fieldLabel(rule.property):"Choose a table property");
  if (rule.mechanism==="placement_by_criterion")
    parts.push(rule.zones?.length?rule.zones.map(id=>state.zones.find(z=>z.id===id)?.name || "Unavailable floor").join(", "):
      "Choose at least one floor");
  if (rule.mechanism==="priority_mark") parts.push("Grade "+rule.grade);
  return parts.join(" · ") || TERM_UNITS[rule.mechanism] || LABELS[rule.mechanism] || rule.mechanism.replaceAll("_"," ");
}
function criterionIssue(c, guests) {
  if (!c?.field?.trim()) return "Choose a criterion field.";
  if (!guests.length) return "Import guests to choose the criterion.";
  if (c.op==="in" && !c.value?.length) return "Select at least one criterion value.";
  if (c.value == null && !allowsAnyValue(c)) return "Choose a criterion value for this comparison.";
  return "";
}
// Lightweight completeness hints for missing selections only. The API remains
// responsible for decision semantics, schema/domain validation and scoring.
function incompleteRule(rule,state,spec) {
  if (rule.mechanism==="split_quality") {
    const terms=rule.split_terms;
    if (terms?.length!==3 || new Set(terms.map(term=>term.metric)).size!==3 ||
        terms.some(term=>!Object.hasOwn(SPLIT_TERM_LABELS,term.metric) ||
          !Object.hasOwn(POLARITY_LABELS,term.polarity) ||
          !Number.isInteger(term.weight) || term.weight<1 || term.weight>1000000 ||
          ![1,2,3].includes(term.priority))) return "Configure all three split-quality terms.";
    return "";
  }
  if (rule.mode==="soft" && (!polarities(spec).includes(rule.polarity) || !Number.isSafeInteger(rule.weight) || rule.weight<1))
    return "Choose a scoring effect and a positive point weight.";
  if (rule.mode==="hard" && HARD_PAIR_POLARITY.has(rule.mechanism) &&
      !polarities(spec).includes(rule.polarity)) return "Choose a relationship requirement.";
  if (NEEDS_CRITERION.has(rule.mechanism) || rule.mechanism==="priority_mark" && rule.selector==="criterion") {
    const issue=criterionIssue(rule.criterion,state.guests);
    if(issue) return issue;
  }
  for(const condition of rule.conditions || []) {
    if(condition.fact!=="count") continue;
    const issue=criterionIssue(condition.criterion,state.guests);
    if(issue) return issue;
  }
  if (rule.mechanism==="pair_relation" && (!rule.targets?.[0] || !rule.targets?.[1] || rule.targets[0]===rule.targets[1]))
    return "Choose two different families.";
  if (["property_need","property_fit"].includes(rule.mechanism) && !rule.property) return "Choose a table property.";
  if (rule.mechanism==="placement_by_criterion" && !rule.zones?.length) return "Select at least one floor.";
  if (rule.mechanism==="locked_assignment" && (!rule.target || !rule.table)) return "Choose a family and table.";
  if (rule.mechanism==="tiered_placement" && (!rule.target || !rule.tiers?.length || rule.tiers.some(t=>!t.zones?.length && !t.tables?.length)))
    return "Choose a family and at least one location in every tier.";
  if (rule.mechanism==="priority_mark" && rule.selector==="direct" && !rule.target) return "Choose a family.";
  if ((rule.mechanism==="property_fit" || rule.mechanism==="priority_mark" && rule.selector==="criterion") &&
      rule.criterion?.subject!=="family") return "Select a family criterion, such as party size.";

  return "";
}
function valuePicker(criterion, field, changed, key) {
  const values=field?.values || [];
  const available=unique(values.map(scalar));
  if (criterion.op==="in") {
    const chosen=Array.isArray(criterion.value)?criterion.value:[];
    const holder=node("fieldset","value-set");
    holder.append(node("legend","","Values"));
    if (!available.length) holder.append(node("span","muted","Import guest data or add a custom value"));
    for (const value of unique([...available, ...chosen])) {
      const label=node("label","check-inline");
      const box=node("input");box.type="checkbox";box.checked=chosen.some(v=>String(v)===String(value));
      box.addEventListener("change",()=>{
        const next=box.checked?[...chosen,value]:chosen.filter(v=>String(v)!==String(value));
        if(next.length) changed("value",next);
        else {box.checked=true;}
      });
      label.append(box,node("span","",String(value)));holder.append(label);
    }
    const advanced=node("details","advanced-value");
    advanced.append(node("summary","","Add custom value"));
    const custom=node("input");custom.type=field?.numeric?"number":"text";
    custom.setAttribute("aria-label","New custom criterion value");
    advanced.append(line(custom,button("+","Add custom criterion value",()=>{
      const raw=custom.value.trim();
      if(!raw) return;
      const next=field?.numeric?Number(raw):raw;
      if(field?.numeric && !Number.isFinite(next)) return;
      changed("value",unique([...chosen,next]));
    },"icon-button")));
    holder.append(advanced);
    return holder;
  }
  const options=available.map(v=>[JSON.stringify(v),String(v)]);
  options.unshift(["null",allowsAnyValue(criterion)?ANY_VALUE:"Choose a value"]);
  // Operators with a strict numeric domain permit an advanced threshold, with explicit marking.
  const threshold=field?.numeric && ["<","<=",">",">="].includes(criterion.op);
  const current=JSON.stringify(criterion.value);
  if (current !== undefined && current !== "null" && !options.some(([v])=>v===current))
    options.push([current,"Custom: "+String(criterion.value)]);
  const selected=pick("Value",options,current || "null",value=>changed("value",JSON.parse(value)),key);
  const holder=node("div","value-picker");
  holder.append(selected);
  const advanced=node("details","advanced-value");
  advanced.append(node("summary","",threshold?"Advanced threshold":"Add custom value"));
  advanced.append(edit(threshold?"Numeric threshold":"Custom value",criterion.value,value=>{
    if (threshold || field?.numeric) {
      if (NUMERIC(value)) changed("value",Number(value));
    } else if (value.trim()) changed("value",value.trim());
  },threshold || field?.numeric?"number":"text"));
  holder.append(advanced);
  return holder;
}
function criterionEditor(criterion, state, changed, options={}) {
  const all=observedFields(state.guests);
  const fields=options.guestOnly?all.filter(f=>!f.family && f.field!=="party_size"):
    options.familyOnly?all.filter(f=>f.family||f.field==="party_size"):all;
  if (criterion.field && !fields.some(f=>f.field===criterion.field))
    fields.push({field:criterion.field,values:[criterion.value].filter(x=>x!==null),numeric:NUMERIC(criterion.value)});
  const field=fields.find(f=>f.field===criterion.field);
  const control=node("fieldset","criteria-editor");
  const key=name=>name+(options.idSuffix || "");
  control.append(node("legend","","Criterion"));
  const set=(key,value)=>{const next={...criterion,[key]:value};changed(next);};
  const row=line(choose("Field",fields.map(f=>[f.field,fieldLabel(f.field)]),criterion.field,value=>{
    const selected=fields.find(f=>f.field===value);
    const updated={subject:selected?.family||value==="party_size"?"family":"guest",
      field:value,op:"==",value:null};
    if (options.scope && updated.subject==="guest" && criterion.scope) updated.scope=criterion.scope;
    changed(updated);
  },key("criterion-field"),"Choose a field"),pick("Operator",OPS.filter(op=>field?.numeric || !["<","<=",">",">="].includes(op))
      .map(op=>[op,OPERATORS[op]]),criterion.op,value=>{
        const next={...criterion,op:value};
        if(value==="in") next.value=Array.isArray(next.value)?next.value:[next.value].filter(v=>v!==null);
        else if(Array.isArray(next.value)) next.value=next.value[0] ?? null;
        if (["<","<=",">",">="].includes(value) && !NUMERIC(next.value))
          next.value=null;
        changed(next);
      },key("criterion-op")));
  if (options.scope && criterion.subject==="guest")
    row.append(pick("Pair scope",[["within","Within families"],["across","Across families"],
      ...(options.allScope?[["all","All guest pairs"]]:[])],
      criterion.scope || (options.allScope?"all":"within"),value=>{
        const next={...criterion};
        if(value==="all") delete next.scope; else next.scope=value;
        changed(next);
      },key("criterion-scope")));
  const valueControl=valuePicker(criterion,field,(key,value)=>set(key,value),key("criterion-value"));
  const advancedField=node("details","advanced-value");
  advancedField.append(node("summary","","Add custom criterion field"));
  advancedField.append(edit("Attribute key",criterion.field,value=>{
    const fieldName=value.trim();
    if (!fieldName) return;
    changed({...criterion,field:fieldName,subject:options.familyOnly?"family":"guest",value:null,op:"=="});
  }));
  // A single scalar value belongs on the same baseline as field and operator.
  // Multi-value pickers have an independent row for their checkbox series.
  if (criterion.op === "in") control.append(row,valueControl);
  else { row.append(valueControl); control.append(row); }
  if(!options.familyOnly) control.append(advancedField);
  return control;
}
function multi(label,choices,values,change) {
  const fieldset=node("fieldset","multi-picker");fieldset.append(node("legend","",label));
  const selected=values||[];
  if (!choices.length) fieldset.append(node("span","muted","No options yet"));
  for (const [value,title] of choices) {
    const tag=node("label","check-inline");
    const check=node("input");check.type="checkbox";check.value=String(value);check.checked=selected.includes(value);
    check.addEventListener("change",()=>change(check.checked?[...selected,value]:selected.filter(x=>x!==value)));
    tag.append(check,node("span","",title));fieldset.append(tag);
  }
  return fieldset;
}
function mechanismFields(rule,state,changed) {
  const region=node("div","rule-fields");
  const commit=(field,value)=>{rule[field]=value;changed();};
  const namedParties=parties(state.guests);
  const locations=state.zones.map(z=>[z.id,z.name]);
  const floorNames=new Map(locations);
  const tables=state.tables.map(t=>[t.id,(t.name || t.id)+" · "+(floorNames.get(t.zone_id) || "Unnamed floor")]);
  const criterion=(options)=>criterionEditor(rule.criterion || makeCriterion(),
    state,value=>commit("criterion",value),options);
  const fromGroups=()=>choose("Family",namedParties,rule.target,
    value=>commit("target",value),"rule-target","Choose a family");
  switch(rule.mechanism) {
    case "split_quality":
      region.append(node("p","muted","Priority 1 is evaluated first. Terms at the same priority are added together. Chairs and sharing are counted only for split families."));
      for (const term of rule.split_terms || []) {
        const label=SPLIT_TERM_LABELS[term.metric];
        const fields=node("fieldset","split-term");
        fields.append(node("legend","",label),line(
          pick(label+" effect",Object.entries(POLARITY_LABELS),term.polarity,value=>{
            term.polarity=value;changed();
          }),
          edit(label+" points",term.weight,value=>{
            if (/^[1-9]\d*$/.test(value) && Number(value)<=1000000) {
              term.weight=Number(value);changed();
            }
          },"number"),
          pick(label+" priority",[[1,"1 · First"],[2,"2 · Second"],[3,"3 · Third"]],term.priority,value=>{
            term.priority=Number(value);changed();
          })));
        region.append(fields);
      }
      break;
    case "own_attribute_grouping":
    case "criterion_pairs":
      region.append(criterion({guestOnly:true,scope:true,allScope:rule.mechanism==="criterion_pairs"}));break;
    case "placement_by_criterion":
      region.append(criterion(),multi(rule.mode==="hard"?"Allowed floors":"Preferred floors",locations,rule.zones,v=>commit("zones",v)));break;
    case "property_fit":
    case "property_need":
      region.append(criterion(rule.mechanism==="property_fit"?{familyOnly:true}:{}),
        choose("Table property",rulePropertyVocabulary(state.tables,rule.property)
        .map(p=>[p,fieldLabel(p)]),rule.property,v=>commit("property",v),"rule-property","Choose a table property"));break;
    case "pair_relation":
      region.append(line(choose("First family",namedParties,rule.targets?.[0],v=>{
        commit("targets",[v,rule.targets?.[1] || ""]);
      },undefined,"Choose a family"),choose("Second family",namedParties,rule.targets?.[1],v=>{
        commit("targets",[rule.targets?.[0] || "",v]);
      },undefined,"Choose a different family"),pick("Relation",[["together","Together"],["apart","Apart"]],rule.relation,v=>commit("relation",v))));
      if(rule.relation==="together") region.append(node("p","muted rule-unit",
        "Together means the same table when the linked families fit. An oversized linked group may use connected adjacent tables."));
      break;
    case "tiered_placement": {
      region.append(fromGroups());
      (rule.tiers||[]).forEach((tier,index)=>{
        const tierRow=node("fieldset","tier-row");tierRow.append(node("legend","","Tier "+(index+1)));
        tierRow.append(multi("Floors",locations,tier.zones,v=>{tier.zones=v;changed();}),
          multi("Tables",tables,tier.tables,v=>{tier.tables=v;changed();}));
        tierRow.append(line(
          button("↑","Move tier up",()=>{if(index){[rule.tiers[index-1],rule.tiers[index]]=
            [rule.tiers[index],rule.tiers[index-1]];changed();}}),
          button("↓","Move tier down",()=>{if(index<rule.tiers.length-1){
            [rule.tiers[index],rule.tiers[index+1]]=[rule.tiers[index+1],rule.tiers[index]];changed();}}),
          button("×","Remove tier",()=>{if(rule.tiers.length>1){rule.tiers.splice(index,1);changed();}})
        ));region.append(tierRow);
      });
      region.append(button("+","Add placement tier",()=>{rule.tiers.push({zones:[],tables:[]});changed();},
        "secondary small"));break;
    }
    case "locked_assignment":
      region.append(line(fromGroups(),choose("Table",tables,rule.table,v=>commit("table",v),
        "rule-table","Choose a table")));break;
    case "priority_mark": {
      const grades=state.rules.filter(r=>r.mechanism==="priority_mark")
        .map(r=>r.grade || 1);
      const highest=Math.max(1,...grades,rule.grade || 1);
      const choices=Array.from({length:highest+1},(_,i)=>[i+1,"Grade "+(i+1)]);
      region.append(line(pick("Selector",[["direct","One family"],["criterion","Matching families"]],
        rule.selector,value=>{
          rule.selector=value;
          if(value==="criterion"&&!rule.criterion)rule.criterion=makeFamilyCriterion();
          changed();
        }),pick("Grade",choices,
        rule.grade||1,value=>commit("grade",Number(value)))));
      region.append(rule.selector==="criterion"?criterion({familyOnly:true}):fromGroups());
      region.append(node("p","muted rule-unit","Unmarked families are placed first, then grade 1, grade 2, and so on. Only you can decide who is not seated."));
      break;
    }
    case "companionship":
      region.append(multi("Exempt families",namedParties,rule.exclusions,
        value=>commit("exclusions",value)));break;
    case "table_pattern":
      region.append(node("p","muted rule-composition-hint","All conditions below must match the same table. Each matching table counts once."));
      (rule.conditions||[]).forEach((condition,index)=>{
        const available=[["groups_at_table","Groups at table"],["occupied_seats","Occupied chairs"],
          ["empty_seats","Empty chairs"],["count","Count matching guests"]];
        const fields=line(pick("Table fact",available,condition.fact,value=>{
          condition.fact=value;
          if(value==="count")condition.criterion=makeCriterion();
          else delete condition.criterion;changed();
        }),pick("Comparison",OPS.slice(0,-1).map(op=>[op,OPERATORS[op]]),condition.op,value=>{
          condition.op=value;changed();
        }),edit("Count",condition.value,value=>{
          if(/^\d+$/.test(value)) {condition.value=Number(value);changed();}
        },"number"),button("×","Remove condition",()=>{
          if(rule.conditions.length>1){rule.conditions.splice(index,1);changed();}
        }));
        fields.classList.add("pattern-condition-row");
        if(index) region.append(node("span","condition-join","AND"));
        region.append(fields);
        if(condition.fact==="count")region.append(criterionEditor(condition.criterion || makeCriterion(),
          state,value=>{condition.criterion=value;changed();},{guestOnly:true,idSuffix:index?"-condition-"+index:""}));
      });
      region.append(button("＋ Add condition","Add table condition",()=>{
        rule.conditions.push({fact:"occupied_seats",op:">=",value:1});changed();
      },"secondary small"));break;
    default:break;
  }
  return region;
}
export function ruleCounts(rules) {
  const active = rules.filter(rule => rule.enabled !== false).length;
  return active + " active · " + (rules.length - active) + " inactive";
}
export function renderGenericRules(state, actions) {
  const {changed,announce,optimize,viewPlan,hasCurrentScore=false}=actions;
  const outer=node("div","rules-v2");
  const catalog=Array.isArray(state.catalog)?state.catalog:[];
  if(!catalog.length) return node("p","problem","The v2 rule catalog is unavailable. Retry loading.");
  const builder=node("section","card rule-creation");
  builder.append(node("h2","","Create a rule"));
  const frame=node("div","new-rule-form compact-frame");
  const categories=Object.entries(CATEGORY_NAMES).filter(([category])=>catalog.some(c=>ruleCategory(c)===category));
  // Restore older sessions whose builder selection was stored as the engine
  // (inter/table_pattern). Rule data itself is never rewritten or reclassified.
  const selected=catalog.find(c=>c.mechanism===state.ruleMechanism &&
    (c.engine===state.ruleEngine || ruleCategory(c)===state.ruleEngine));
  if(selected)state.ruleEngine=ruleCategory(selected);
  if(!categories.some(([category])=>category===state.ruleEngine))state.ruleEngine=categories[0]?.[0];
  const mechanisms=catalog.filter(c=>ruleCategory(c)===state.ruleEngine);
  if(!mechanisms.some(m=>m.mechanism===state.ruleMechanism))
    state.ruleMechanism=mechanisms[0]?.mechanism;
  frame.append(line(pick("Applies to",categories,
    state.ruleEngine,value=>{state.ruleEngine=value;state.ruleMechanism="";changed(false);},
    "new-rule-engine"),pick("Rule type",mechanisms.map(m=>[m.mechanism,LABELS[m.mechanism]||m.mechanism]),
    state.ruleMechanism,value=>{state.ruleMechanism=value;changed(false);},"new-rule-mechanism"),
    button("＋ Add rule","Add this rule as an inactive draft",()=>{
      const spec=catalog.find(m=>ruleCategory(m)===state.ruleEngine && m.mechanism===state.ruleMechanism);
      if(!spec)return;
      const newRule=createGenericRule(spec,state);
      state.rules.push(newRule);state.expandedRuleId=newRule.id;state.ruleQuery="";
      changed(false);announce("Added inactive draft: "+newRule.name+". Configure the rule, then enable it.");
    },"primary small","add-rule")));
  builder.append(frame);outer.append(builder);
  if(optimize) {
    const current=hasCurrentScore && state.plan;
    const stale=state.planStale || state.restoredAfterFailure;
    const status=node("section","card rule-plan-status");
    const info=node("div","rule-plan-info");
    info.append(node("h2","",current?"Current seating result":stale?"Seating result needs recalculation":"Seating result"));
    info.append(node("p","muted",current?
      "Score: "+(current.total_score??"—")+" · "+String(current.status).toUpperCase():
      stale?"Rules or other inputs changed. Previous points are not current.":
      "Optimize to see how active rules affect the seating."));
    const nav=line();
    if(current || state.lastGoodPlan || state.plan)
      nav.append(button("View plan","View seating plan",viewPlan,"secondary small","rules-view-plan"));
    const solve=button(state.solving?"Optimizing…":"Optimize seating","Optimize seating with the current active rules",optimize,"primary small","optimize-rules");
    const readiness=!state.guests.length?"Import guests first.":!state.tables.length || !state.zones.length?"Configure the venue first.":"";
    solve.disabled=Boolean(readiness || state.solving);
    nav.append(solve);
    status.append(info,nav);
    if(readiness) status.append(node("p","muted",readiness));
    outer.append(status);
  }
  const list=node("section","rules-list");
  list.append(line(node("h2","","Your rules"),node("span","pill",ruleCounts(state.rules))));
  if (state.rules.length) {
    const search=node("input");search.type="search";search.id="rule-search";
    search.placeholder="Find a rule";search.setAttribute("aria-label","Filter rules");
    search.value=state.ruleQuery || "";
    search.addEventListener("input",()=>{
      const caret=search.selectionStart;
      state.ruleQuery=search.value;changed(false);
      const next=document.getElementById("rule-search");
      next?.focus();if(next && caret!==null)next.setSelectionRange(caret,caret);
    });
    list.append(search);
  }
  if(!state.rules.length)list.append(node("p","empty","No rules yet. Add one above, or optimize without preferences. Capacity is always enforced."));
  const filter=(state.ruleQuery || "").trim().toLocaleLowerCase();
  let visibleCount=0;
  state.rules.forEach((rule,index)=>{
    if(filter && ![rule.name,rule.description,rule.mechanism,summary(rule,state)]
      .some(value=>String(value||"").toLocaleLowerCase().includes(filter))) return;
    visibleCount++;
    // Existing v2 sessions may already contain migrated instances with empty names.
    if (!rule.name?.trim()) rule.name = displayRuleName(rule);
    const spec=catalog.find(c=>c.engine===rule.engine&&c.mechanism===rule.mechanism);
    const open=state.expandedRuleId===rule.id;
    const item=node("article","rule-accordion"+(rule.enabled===false?" muted-rule":""));
    item.dataset.ruleId=rule.id;
    const head=node("div","rule-accordion-head");
    const expander=button(open?"⌄":"›",open?"Close rule editor":"Edit "+rule.name,()=>{
      state.expandedRuleId=open?null:rule.id;changed(false);
    },"icon-button expand-rule");
    expander.setAttribute("aria-expanded",String(open));
    expander.addEventListener("keydown",event=>{
      if(event.key==="ArrowDown" || event.key==="ArrowUp"){
        event.preventDefault();
        const expanders=[...document.querySelectorAll(".expand-rule")];
        const index=expanders.indexOf(expander);
        expanders[index+(event.key==="ArrowDown"?1:-1)]?.focus();
      }else if(event.key==="Escape" && open){
        event.preventDefault();
        state.expandedRuleId=null;
        changed(false);
        const restored=[...document.querySelectorAll(".rule-accordion")].find(
          node=>node.dataset.ruleId===rule.id);
        restored?.querySelector(".expand-rule")?.focus();
      }
    });
    const headline=node("div","rule-headline");
    headline.append(node("strong","",rule.name || "Unnamed consideration"),
      node("span","rule-summary",summary(rule,state)));
    const category=ruleCategory(rule);
    const badge=node("span","badge",CATEGORY_NAMES[category]||category);
    const compound=rule.mechanism==="split_quality";
    const weightText=compound?"Ranked terms":rule.mode==="soft"?((rule.polarity==="penalty"?"−":"+")+rule.weight+" pts"):MODE_LABELS[rule.mode]||rule.mode;
    const weight=node("span","rule-weight-label",weightText);
    const issue=incompleteRule(rule,state,spec);
    if(rule.enabled===false) headline.append(node("span","rule-row-state",issue?"Draft · incomplete":"Inactive"));
    else if(issue) headline.append(node("span","rule-row-state problem","Needs attention"));
    if(hasCurrentScore && rule.enabled!==false && rule.mode==="soft") {
      const entry=state.plan.score_breakdown?.find(e=>e.rule_id===rule.id);
      if(entry) {
        const points=Number(entry.points);
        const result=node("span","rule-result-points", "Result: "+(points>0?"+":"")+points+" pts");
        result.dataset.ruleId=rule.id;
        headline.append(result);
      }
    }
    if(hasCurrentScore && rule.enabled!==false) {
      const field=state.plan.criterion_states?.find(c=>c.rule_id===rule.id && (!c.observed || !c.compatible));
      if(field?.message) headline.append(node("span","rule-row-state problem","Check criterion field"));
    }
    const switchLabel=node("label","rule-switch");
    const checkbox=node("input");checkbox.type="checkbox";checkbox.checked=rule.enabled!==false;
    checkbox.setAttribute("aria-label","Enable "+rule.name);checkbox.id="rule-enabled-"+index;
    checkbox.title="Include "+rule.name+" in optimization";
    checkbox.disabled=rule.enabled===false && Boolean(issue);
    checkbox.addEventListener("change",()=>{
      if(checkbox.checked && issue) {checkbox.checked=false;announce(issue,true);return;}
      rule.enabled=checkbox.checked;changed();
      announce((rule.enabled?"Enabled ":"Disabled ")+rule.name+".");
    });
    switchLabel.append(checkbox);
    const remove=button("🗑","Remove "+rule.name,()=>{
      if(state.pendingRuleDeleteId!==rule.id){
        state.pendingRuleDeleteId=rule.id;changed(false);return;
      }
      state.rules.splice(index,1);state.pendingRuleDeleteId=null;
      if(open)state.expandedRuleId=null;changed(rule.enabled!==false);
    },"icon-button danger-icon","delete-rule-"+index);
    remove.addEventListener("keydown",event=>{
      if(event.key==="Escape" && state.pendingRuleDeleteId===rule.id){
        event.preventDefault();state.pendingRuleDeleteId=null;changed(false);
      }
    });
    head.append(expander,headline,badge,weight,switchLabel,remove);
    item.append(head);
    if(state.pendingRuleDeleteId===rule.id){
      const confirm=line(
        node("span","problem","Remove "+rule.name+"? This cannot be undone."),
        button("✓","Confirm removal",()=>{
          state.rules.splice(index,1);
          state.pendingRuleDeleteId=null;
          if(open)state.expandedRuleId=null;
          changed(rule.enabled!==false);
          announce("Removed "+rule.name+". "+ruleCounts(state.rules)+".");
        },"danger small icon-button","confirm-rule-delete-"+index),
        button("×","Cancel removal",()=>{
          state.pendingRuleDeleteId=null;changed(false);
        },"quiet small icon-button","cancel-rule-delete-"+index)
      );
      item.append(confirm);
    }
    if(open){
      const body=node("div","rule-accordion-body");
      const changedRule=()=>{
        // Never silently remove an existing requirement. Only the operator's
        // Enable switch changes activation; the API still validates active rules.
        const active=rule.enabled!==false;
        const missing=active?incompleteRule(rule,state,spec):"";
        changed(active);
        if (missing) announce("Fix this active rule before optimizing. "+missing,true);
      };
      if (issue) body.append(node("p","problem rule-input-hint",issue));
      if(hasCurrentScore && rule.enabled!==false) {
        for(const field of state.plan.criterion_states || []) {
          if(field.rule_id===rule.id && field.message && (!field.observed || !field.compatible))
            body.append(node("p","problem rule-input-hint",field.message));
        }
      }
      else if(rule.enabled===false) body.append(node("span","draft-status","Inactive draft. Enable when ready to apply."));
      const settings=line(edit("Name",rule.name,value=>commitName(value)),
        edit("Note",rule.description || "",value=>{rule.description=value;changed(false);}));
      function commitName(value){rule.name=value.trim()||LABELS[rule.mechanism];changed(false);}
      if (!compound) settings.append(pick("Mode",(spec?.modes || [rule.mode]).map(m=>[m,MODE_LABELS[m]||m]),
        rule.mode,value=>{
          rule.mode=value;
          rule.weight=value==="soft"?(rule.weight||5):null;
          rule.polarity=value==="soft" || value==="hard" && HARD_PAIR_POLARITY.has(rule.mechanism)?
            (polarities(spec).includes(rule.polarity)?rule.polarity:polarities(spec)[0]||null):null;
          changedRule();
        },"rule-mode-"+index),
        ...(rule.mode==="soft" || rule.mode==="hard" && HARD_PAIR_POLARITY.has(rule.mechanism)?[
          pick(rule.mode==="hard"?"Relationship requirement":"Scoring effect",
            polarities(spec).map(x=>[x,(rule.mode==="hard"?HARD_POLARITY_LABELS:POLARITY_LABELS)[x]]),
            rule.polarity,value=>{rule.polarity=value;changedRule();},"rule-polarity-"+index),
        ]:[]),
        ...(rule.mode==="soft"?[
          pick("Weight",[[1,"Light · 1 point"],[5,"Normal · 5 points"],[25,"Strong · 25 points"],
              ...( [1,5,25].includes(rule.weight)?[]:[[rule.weight,"Custom · "+rule.weight]])],
            rule.weight,value=>{rule.weight=Number(value);changedRule();},"rule-weight-"+index)
        ]:[]));
      body.append(settings);
      if(rule.mode==="soft" && !compound){
        const advanced=node("details","advanced-value");
        advanced.append(node("summary","","Advanced weight"),edit("Points",rule.weight,value=>{
          if(/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))){
            rule.weight=Number(value);changedRule();
          }
        },"number"));
        body.append(advanced);
        const unit=rule.mechanism==="pair_relation"?
          (rule.polarity==="penalty"?"for an unmet relationship":"for a fulfilled relationship"):
          HARD_PAIR_POLARITY.has(rule.mechanism)?
          (rule.polarity==="penalty"?"per unlike-value pair sharing a table (with at least one selected guest)":
            "per selected same-value pair sharing a table"):
          TERM_UNITS[rule.mechanism]||"per scored term";
        const priority = rule.mechanism==="split_term"?
          " Split-count minimization is attempted before ordinary preferences.":
          rule.mechanism==="holes_term"?" Empty chairs are a fill-efficiency preference.":
          "";
        body.append(node("p","muted rule-unit",(rule.polarity==="penalty"?"Subtract":"Add")+" "+rule.weight+
          (rule.weight===1?" point ":" points ")+unit+"."+priority+" "+POINTS_TRADEOFF));
      }
      body.append(mechanismFields(rule,state,changedRule));
      const tools=line(button("⧉ Duplicate","Duplicate "+rule.name+" as an inactive draft",()=>{
        const copy=JSON.parse(JSON.stringify(rule));
        copy.id=newRuleId(state);copy.name=rule.name+" (copy)";copy.enabled=false;
        delete copy.legacy_source;
        state.rules.splice(index+1,0,copy);state.expandedRuleId=copy.id;state.ruleQuery="";
        changed(false);announce("Duplicated "+rule.name+" as an inactive draft.");
      },"secondary small","duplicate-rule-"+index));
      body.append(tools);
      item.append(body);
    }
    list.append(item);
  });
  if (state.rules.length && !visibleCount) list.append(node("p","empty","No matching rules."));
  outer.append(list);return outer;
}
