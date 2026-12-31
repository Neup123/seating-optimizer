/* V2 rule editor. The mechanism registry is provided by /v2/rules/catalog.
 * This module only constructs rule data; all validation and scoring belong to the API.
 */
import { attributeKey, attributeValues, attributeVocabulary, normalizeTags, attachAttributeSuggestions } from "./attribute-vocabulary.js";
import { rulePresentation, ruleColorOptions, ruleIconOptions, renderRuleIcon, renderScoreBadge, renderScoreLegend, scoreScale, planScoreScale } from "./rule-visuals.js";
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
  name:"Guest name", party:"Specific family", language:"Language", mobility:"Mobility needs", party_size:"Family size",
  "youngest_age(family)":"Youngest family member’s age",
  "oldest_age(family)":"Oldest family member’s age",
  small_group_priority:"Small-party priority"
});
const ANY_VALUE = "Any known value";
const POINTS_TRADEOFF = "More points make this preference count more; they never override a requirement.";
function literalFieldLabel(key) {
  if(Object.hasOwn(FIELD_LABELS,key))return FIELD_LABELS[key];
  const normalized=String(key).replace(/([a-z0-9])([A-Z])/g,"$1 $2").replace(/[_-]+/g," ").trim();
  return normalized.charAt(0).toUpperCase()+normalized.slice(1);
}
function fieldLabel(key) {
  if (Object.hasOwn(FIELD_LABELS,key)) return FIELD_LABELS[key];
  const aggregate = /^(min|max|any|any_tag)\(([^\r\n\x00]+)\)$/.exec(key);
  if (aggregate) {
    const labels = {min:"Lowest",max:"Highest",any:"Any family member’s",any_tag:"Any family member’s"};
    // The string inside an aggregate is one exact imported field, not a
    // recursively parsed rule expression.
    return labels[aggregate[1]] + " " + literalFieldLabel(aggregate[2]).toLocaleLowerCase();
  }
  return literalFieldLabel(key);
}

function allowsAnyValue(c) {
  return c.op==="==" && c.field!=="party" && !c.field?.startsWith("any(");
}
const exactFamily = c => c?.subject==="guest" && c.field==="party" && c.op==="==";
function criterionText(c,state) {
  if (!c?.field) return "Choose a field";
  if (c.field==="party") {
    const ids=(Array.isArray(c.value)?c.value:[c.value]).filter(id=>typeof id==="string"&&id);
    if (!ids.length) return "Choose a family";
    const names=state?new Map(parties(state.guests)):null;
    const label=names?ids.map(id=>names.get(id)||"Unavailable family").join(", "):
      ids.length===1?"Selected family":"Selected families";
    if(exactFamily(c)) return label;
    // Keep imported inequality/list predicates visible and literal, rather
    // than misrepresenting them as a new single-family equality.
    return "Family "+(OPERATORS[c.op]||"matches")+" "+label;
  }
  const tagAggregate=/^any_tag\(([^\r\n\x00]+)\)$/.exec(c.field);
  const label=tagAggregate?"Recorded family "+literalFieldLabel(tagAggregate[1]).toLocaleLowerCase()+" values":fieldLabel(c.field);
  if (c.value == null) return label + ": " + (allowsAnyValue(c)?ANY_VALUE.toLowerCase():"choose a value");
  const value = Array.isArray(c.value)?(c.value.length?c.value.join(", "):"choose values"):String(c.value);
  // Inequality for a family's tag set means NO recorded member token matches;
  // do not describe it as some member having a different value.
  const wording=tagAggregate?({"==":"include","!=":"do not include",in:"include one of"}[c.op]||"match"):(OPERATORS[c.op]||"matches");
  return label + " " + wording + " " + value;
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
  property_need:"per matching guest at a place that conflicts with the condition",
  property_fit:"once per matching family if any occupied table satisfies the condition",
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
  property_need:"Require / prefer a place attribute", holes_term:"Avoid empty seats",
  property_fit:"Reward a matching place attribute", locked_assignment:"Lock a family to a table",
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
  if (!rule) return "No saved rule details are available.";
  if (propertyRule(rule)) return propertySummary(rule) + (rule.description?.trim()?". Note: "+rule.description.trim():".");
  if (rule.description?.trim()) return rule.description.trim();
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
const NUMERIC = value => (typeof value === "number" || typeof value === "string" &&
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim())) && Number.isFinite(Number(value));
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
function uniqueAttributeScalars(values) {
  const seen=new Set(), result=[];
  for(const value of values) {
    const key=typeof value==="string"?"text:"+attributeKey(value):JSON.stringify([typeof value,value]);
    if(!seen.has(key)){seen.add(key);result.push(value);}
  }
  return result;
}
export function observedFields(guests) {
  const columns = new Map();
  for (const guest of guests || []) {
    // Canonical built-in names/IDs are literal, not comma-separated tags.
    const entries = [["name",guest.name], ...Object.entries(guest.attributes || {}).filter(([key])=>!["name","party","party_size"].includes(key))];
    for (const [key,value] of entries) {
      if (!columns.has(key)) columns.set(key, []);
      if (value !== undefined && value !== null && value !== "") columns.get(key).push(value);
    }
  }
  const result = [...columns].map(([field, raws]) => {
    const isName=field==="name";
    const values=isName?unique(raws):uniqueAttributeScalars(raws.flatMap(attributeValues));
    return {field,values:values.sort((a,b)=>String(a).localeCompare(String(b))),
      // A comma-containing value is not a number merely because its tokens look numeric.
      numeric:!isName && raws.length>0 && raws.every(value=>NUMERIC(value)&&!(typeof value==="string"&&/^[+-]?0\d+$/.test(value.trim())))};
  });
  const sizes=new Map();
  for(const g of guests||[]){const id=g.group_id||"guest:"+g.id;sizes.set(id,(sizes.get(id)||0)+1);}
  result.push({field:"party_size",values:unique([...sizes.values()]),numeric:true});
  for (const source of [...result]) {
    if (source.field!=="name" && source.field!=="party_size" && source.field.trim()===source.field && !/[\r\n\x00]/.test(source.field)) {
      result.push({field:"any_tag("+source.field+")",values:source.values,numeric:false,family:true,tagAggregate:true});
    }
    if (!source.numeric || source.field==="party_size" || source.field.trim()!==source.field || /[\r\n\x00]/.test(source.field)) continue;
    for (const aggregate of ["min","max","any"]) result.push({
      field:aggregate+"("+source.field+")",values:source.values.map(scalar),numeric:true,family:true
    });
    if (source.field==="age") {
      result.push({field:"youngest_age(family)",values:source.values.map(scalar),numeric:true,family:true});
      result.push({field:"oldest_age(family)",values:source.values.map(scalar),numeric:true,family:true});
    }
  }
  return result.filter(entry=>entry.family || entry.field==="party_size" ||
    !/^(?:min|max|any|any_tag)\([^\r\n\x00]+\)$/.test(entry.field) && !["youngest_age(family)","oldest_age(family)"].includes(entry.field));
}
export function tablePropertyVocabulary(tables) {
  return normalizeTags((tables || []).flatMap(t=>t.properties || [])).sort();
}
function propertyRule(rule) { return ["property_need","property_fit"].includes(rule?.mechanism); }
function propertyScope(rule) { return rule.property_scope || "table"; }
function propertyMatch(rule) { return rule.property_match || "present"; }
function propertyPredicate(spec) {
  const available=spec?.property_predicate;
  const scopes=(Array.isArray(available?.scopes)?available.scopes:["table","floor"]).filter(v=>["table","floor"].includes(v));
  const matches=(Array.isArray(available?.matches)?available.matches:["present","absent"]).filter(v=>["present","absent"].includes(v));
  return {scopes,matches,scope:scopes.includes(available?.defaults?.property_scope)?available.defaults.property_scope:scopes.includes("table")?"table":scopes[0],
    match:matches.includes(available?.defaults?.property_match)?available.defaults.property_match:matches.includes("present")?"present":matches[0]};
}
function rulePropertyVocabulary(state, rule, includeCurrent=true) {
  const scope=propertyScope(rule);
  const places=scope==="floor"?(state.zones||[]):(state.tables||[]);
  const values=places.flatMap(place=>place.properties || []).filter(tag=>
    scope!=="table"||attributeKey(tag)!=="small_group_priority");
  // The legacy alias means the structural table flag, even if a passive
  // imported tag has the same spelling (including case variants). Floors use
  // the ordinary property-list semantics for that same name.
  if(scope==="table" && places.some(t=>t.small_group_priority===true)) values.push("small_group_priority");
  if(includeCurrent && rule.property) values.unshift(rule.property);
  return normalizeTags(values).sort();
}
function placePropertyLabel(rule,tag) {
  return propertyScope(rule)==="table"&&attributeKey(tag)==="small_group_priority"?
    "Small-party priority (legacy marker)":fieldLabel(tag);
}
function propertySummary(rule,state) {
  const scope=propertyScope(rule), match=propertyMatch(rule);
  const c=rule.criterion;
  const actor=exactFamily(c)&&c.value?"Family "+criterionText(c,state):
    c?.field?(c.subject==="family"||c.field==="party"?"Families where ":"Guests where ")+criterionText(c,state):"Choose who this rule applies to";
  const place=rule.property?(scope==="floor"?"floors":"tables")+" "+(match==="absent"?"without ":"with ")+placePropertyLabel(rule,rule.property):
    "choose a "+scope+" property";
  if(!rule.property || !c?.field || c.field==="party" && !c.value) return actor+" · "+place;
  if(rule.mode==="hard") return actor+" → must sit "+(scope==="floor"?"on ":"at ")+place;
  if(rule.mechanism==="property_fit") return actor+" → reward placements "+(scope==="floor"?"on ":"at ")+place;
  return actor+" → prefer "+place+" (penalize conflicts)";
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
  const result=[...found];
  const counts=new Map(),sequence=new Map();
  for(const [,name] of result)counts.set(name,(counts.get(name)||0)+1);
  for(const choice of result)if(counts.get(choice[1])>1){
    const name=choice[1],index=(sequence.get(name)||0)+1;sequence.set(name,index);
    choice[1]=name+" (group "+index+")";
  }
  return result;
}
function makeFamilyCriterion() {
  return {subject:"family",field:"party_size",op:"==",value:null};
}
function makeCriterion(scope) {
  return {subject:"guest",field:"",op:"==",value:null,...(scope?{scope}:{})};
}
export function createGenericRule(spec, state, preset=null) {
  const mechanism=spec.mechanism;
  const mode=spec.modes.includes("soft")?"soft":spec.modes[0];
  let rule={id:newRuleId(state),name:LABELS[mechanism] || mechanism,
    description:"",color:"auto",icon:"auto",enabled:false,engine:spec.engine,mechanism,mode,
    polarity:mode==="soft"?(polarities(spec)[0] || null):null,
    weight:mode==="soft"?5:null};
  if (mechanism==="split_quality") {
    rule.split_terms=spec.default_split_terms.map(term=>({...term}));
    rule.weight=null;
    rule.polarity=null;
  }
  if (NEEDS_CRITERION.has(mechanism)) rule.criterion=makeCriterion(
    mechanism==="criterion_pairs"?"across":mechanism==="own_attribute_grouping"?"within":undefined);
  if (mechanism==="property_fit") rule.criterion={subject:"family",field:"",op:"==",value:null};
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
  if (propertyRule(rule)) {
    const predicate=propertyPredicate(spec);
    rule.property="";rule.property_scope=predicate.scope;rule.property_match=predicate.match;
  }
  if (mechanism==="locked_assignment") {
    rule.target="";rule.table="";
  }
  if (mechanism==="priority_mark") {
    rule.selector="direct"; rule.target="";rule.grade=1;
  }
  if (preset?.rule && typeof preset.rule==="object" && !Array.isArray(preset.rule)) {
    // Presets are server-owned rule data, copied into a new editable draft.
    // A catalog example can never enable or reuse an actual event rule ID.
    const data=JSON.parse(JSON.stringify(preset.rule));
    const {id:_exampleId,enabled:_exampleActivation,legacy_source:_source,...values}=data;
    rule={...rule,...values,id:rule.id,engine:spec.engine,mechanism:spec.mechanism,enabled:false};
    rule.name=(typeof data.name==="string" && data.name.trim()) || preset.label || LABELS[mechanism];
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
  if(propertyRule(rule)) return propertySummary(rule,state);
  const parts=[];
  if (c || NEEDS_CRITERION.has(rule.mechanism)) parts.push(criterionText(c,state));
  if (rule.mechanism==="placement_by_criterion")
    parts.push(rule.zones?.length?rule.zones.map(id=>state.zones.find(z=>z.id===id)?.name || "Unavailable floor").join(", "):
      "Choose at least one floor");
  if (rule.mechanism==="priority_mark") parts.push("Grade "+rule.grade);
  return parts.join(" · ") || TERM_UNITS[rule.mechanism] || LABELS[rule.mechanism] || rule.mechanism.replaceAll("_"," ");
}
function criterionIssue(c, guests) {
  if (!c?.field?.trim()) return "Choose a criterion field.";
  if (!guests.length) return "Import or add guests to choose the criterion.";
  if(c.field==="party") {
    const selected=c.op==="in"&&Array.isArray(c.value)?c.value:[c.value];
    const current=new Set(parties(guests).map(([id])=>id));
    return selected.length&&selected.every(id=>typeof id==="string"&&id&&current.has(id))?"":"Choose existing families.";
  }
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
  if (propertyRule(rule)) {
    const predicate=propertyPredicate(spec),scope=propertyScope(rule),match=propertyMatch(rule);
    if(!predicate.scopes.includes(scope)||!predicate.matches.includes(match)) return "Choose a valid place and attribute condition.";
    if(!rule.property?.trim()) return "Choose a "+scope+" property.";
  }
  if (rule.mechanism==="placement_by_criterion" && !rule.zones?.length) return "Select at least one floor.";
  if (rule.mechanism==="locked_assignment" && (!rule.target || !rule.table)) return "Choose a family and table.";
  if (rule.mechanism==="tiered_placement" && (!rule.target || !rule.tiers?.length || rule.tiers.some(t=>!t.zones?.length && !t.tables?.length)))
    return "Choose a family and at least one location in every tier.";
  if (rule.mechanism==="priority_mark" && rule.selector==="direct" && !rule.target) return "Choose a family.";
  if ((rule.mechanism==="property_fit" || rule.mechanism==="priority_mark" && rule.selector==="criterion") &&
      rule.criterion?.subject!=="family" && !(rule.mechanism==="property_fit" && rule.criterion?.field==="party"))
    return "Select a family criterion, such as party size or any member's attribute.";

  return "";
}
function valuePicker(criterion, field, changed, key, state) {
  const values=field?.values || [];
  const party=field?.field==="party";
  const literal=party||field?.field==="name";
  const familyNames=party?new Map(parties(state.guests)):null;
  const display=value=>familyNames?(familyNames.get(value)||"Unavailable family"):String(value);
  const dedupe=literal?unique:uniqueAttributeScalars;
  // Numeric-looking imported text remains a text token for equality and
  // membership. Convert only a numeric aggregate, an ordered comparison, or
  // values already stored as numbers. '001' must not become the same label as '1'.
  const numericValue=Boolean(field?.numeric && (field.family||criterion.field==="party_size"||["<","<=",">",">="].includes(criterion.op)||values.length>0&&values.every(v=>typeof v==="number")) ||
    field?.tagAggregate&&values.length>0&&values.every(v=>typeof v==="number"));
  const available=dedupe(numericValue?values.map(scalar):values);
  const bool=available.length>0&&available.every(value=>typeof value==="boolean");
  const equal=(a,b)=>!literal && typeof a==="string" && typeof b==="string"?
    attributeKey(a)===attributeKey(b):JSON.stringify(a)===JSON.stringify(b);
  const suggested=(field?.numeric||bool||literal)?available:
    dedupe([...available,...attributeVocabulary(state)]);
  const convert=raw=>{
    const clean=raw.trim();
    if(!clean)return [];
    if(numericValue) return NUMERIC(clean)?[Number(clean)]:[];
    if(bool) return ["true","false"].includes(clean.toLowerCase())?[clean.toLowerCase()==="true"]:[];
    // The full built-in guest name is a literal, not a tag expression.
    return literal?[clean]:normalizeTags(clean);
  };
  const customInput=(label,current,onChange)=>{
    const input=node("input");input.type=numericValue?"number":"text";
    input.id=key+"-custom";input.value=String(current??"");
    input.setAttribute("aria-label",label);
    input.addEventListener("change",()=>onChange(input.value));
    const list=attachAttributeSuggestions(input,key+"-suggestions",suggested);
    return {input,holder:labelled(label,input),list};
  };
  if (criterion.op==="in") {
    const chosen=Array.isArray(criterion.value)?criterion.value:[];
    const holder=node("fieldset","value-set");
    holder.append(node("legend","","Values"));
    const feedback=node("p","problem");feedback.hidden=true;feedback.setAttribute("role","status");
    if (!available.length) holder.append(node("span","muted","Add guest attributes or type custom values"));
    for (const value of dedupe([...available, ...chosen])) {
      const label=node("label","check-inline");
      const box=node("input");box.type="checkbox";box.checked=chosen.some(v=>equal(v,value));
      box.addEventListener("change",()=>{
        const next=box.checked?dedupe([...chosen,value]):chosen.filter(v=>!equal(v,value));
        if(new Set(next.map(v=>typeof v)).size>1){
          box.checked=false;feedback.textContent="Select values of the same kind (text, number or true/false).";feedback.hidden=false;return;
        }
        changed("value",next);
      });
      label.append(box,node("span","",display(value)));holder.append(label);
    }
    if(party) return holder;
    const advanced=node("details","advanced-value");
    advanced.append(node("summary","","Choose or add custom values"));
    const custom=customInput("New custom criterion value","",()=>{});
    const addition=button("＋ Add","Add custom criterion value",()=>{
      const next=convert(custom.input.value);
      const combined=dedupe([...chosen,...next]);
      const kinds=new Set(combined.map(v=>typeof v));
      if(!next.length||kinds.size!==1){
        feedback.textContent="Choose or enter values of the same kind (text, number or true/false).";feedback.hidden=false;return;
      }
      changed("value",combined);
    },"secondary small");
    // Explicit list remains visible while typing a new comma-separated set.
    advanced.append(line(custom.holder,addition),custom.list,feedback);
    holder.append(advanced);
    return holder;
  }
  const options=available.map(v=>[JSON.stringify(v),display(v)]);
  options.unshift(["null",allowsAnyValue(criterion)?ANY_VALUE:"Choose a value"]);
  const threshold=field?.numeric && ["<","<=",">",">="].includes(criterion.op);
  const current=JSON.stringify(criterion.value);
  if (current !== undefined && current !== "null" && !options.some(([v])=>v===current))
    options.push([current,party?display(criterion.value):"Custom: "+String(criterion.value)]);
  const selected=pick("Value",options,current || "null",value=>changed("value",JSON.parse(value)),key);
  const holder=node("div","value-picker");
  holder.append(selected);
  if(party) return holder;
  const advanced=node("details","advanced-value");
  advanced.append(node("summary","",threshold?"Advanced threshold":"Choose or add custom value"));
  const feedback=node("p","problem");feedback.hidden=true;feedback.setAttribute("role","status");
  const custom=customInput(threshold?"Numeric threshold":"Custom value",criterion.value,raw=>{
    const parsed=convert(raw);
    if(parsed.length!==1){feedback.textContent="Enter one value for this comparison. Use 'is one of' for multiple values.";feedback.hidden=false;return;}
    changed("value",parsed[0]);
  });
  advanced.append(custom.holder,custom.list,feedback);
  holder.append(advanced);
  return holder;
}
function criterionEditor(criterion, state, changed, options={}) {
  const all=observedFields(state.guests);
  const fields=options.guestOnly?all.filter(f=>!f.family && f.field!=="party_size"):
    options.familyOnly?all.filter(f=>f.family||f.field==="party_size"):all;
  // Retain already-saved party-ID predicates. A new named-family rule still
  // uses the simpler explicit picker below, never a hidden comparison default.
  if(criterion.field==="party") fields.push({field:"party",values:parties(state.guests).map(([id])=>id),numeric:false});
  if (criterion.field && criterion.field!=="party" && !fields.some(f=>f.field===criterion.field))
    fields.push({field:criterion.field,values:[criterion.value].flat().filter(x=>x!==null),
      numeric:NUMERIC(criterion.value)&&criterion.subject!=="family" || criterion.field.startsWith("any(") || criterion.field.startsWith("min(") || criterion.field.startsWith("max(")});
  const field=fields.find(f=>f.field===criterion.field);
  const control=node("fieldset","criteria-editor");
  const key=name=>name+(options.idSuffix || "");
  control.append(node("legend","","Criterion"));
  if(options.allowExactFamily) {
    const direct=exactFamily(criterion),savedSet=criterion.field==="party"&&!direct;
    control.append(pick("Who should match",[["attribute","People or families by attribute"],["family","One specific family"],
      ...(savedSet?[["saved","Saved family comparison"]]:[])],
      direct?"family":savedSet?"saved":"attribute",value=>{
        if(value==="saved")return;
        changed(value==="family"?{subject:"guest",field:"party",op:"==",value:null}:
          {subject:options.familyOnly?"family":"guest",field:"",op:"==",value:null});
      },key("criterion-match-mode")));
    if(direct) {
      control.append(choose("Family",parties(state.guests),criterion.value,
        value=>changed({subject:"guest",field:"party",op:"==",value:value||null}),key("criterion-party"),"Choose a family"));
      control.append(node("p","muted",options.exactFamilyHint||"The rule matches members of that exact family."));
      return control;
    }
  }
  const set=(key,value)=>{const next={...criterion,[key]:value};changed(next);};
  const row=line(choose("Field",fields.map(f=>[f.field,fieldLabel(f.field)]),criterion.field,value=>{
    const selected=fields.find(f=>f.field===value);
    const updated={subject:value!=="party"&&(selected?.family||value==="party_size"||options.familyOnly)?"family":"guest",
      field:value,op:"==",value:null};
    if (options.scope && updated.subject==="guest" && criterion.scope) updated.scope=criterion.scope;
    changed(updated);
  },key("criterion-field"),"Choose a field"),pick("Operator",OPS.filter(op=>field?.numeric || !["<","<=",">",">="].includes(op))
      .map(op=>[op,OPERATORS[op]]),criterion.op,value=>{
        const next={...criterion,op:value};
        if(value==="in") next.value=Array.isArray(next.value)?next.value:[next.value].filter(v=>v!==null);
        else if(Array.isArray(next.value)) next.value=next.value[0] ?? null;
        if (["<","<=",">",">="].includes(value)) next.value=NUMERIC(next.value)?Number(next.value):null;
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
  const valueControl=valuePicker(criterion,field,(key,value)=>set(key,value),key("criterion-value"),state);
  const advancedField=node("details","advanced-value");
  advancedField.append(node("summary","",options.familyOnly?"Choose or add a family attribute":"Add custom criterion field"));
  const knownFields=[...new Set((state.guests||[]).flatMap(g=>Object.keys(g.attributes||{})))].sort();
  const problem=node("p","problem");problem.hidden=true;problem.setAttribute("role","status");
  const custom=edit("Attribute key",criterion.field?.startsWith("any_tag(")?criterion.field.slice(8,-1):criterion.field,value=>{
    const typed=value.trim();
    const matches=knownFields.filter(field=>attributeKey(field)===attributeKey(typed));
    const fieldName=knownFields.includes(typed)||matches.length!==1?typed:matches[0];
    if(matches.length>1&&!knownFields.includes(typed)){
      problem.textContent="Choose the exact spelling of the existing attribute.";problem.hidden=false;return;
    }
    if(/[\r\n\x00]/.test(fieldName)||!options.familyOnly&&/^(min|max|any|any_tag)\(.+\)$/.test(fieldName)||["name","party","party_size"].includes(fieldName)){
      problem.textContent="Enter an attribute field name rather than a built-in rule expression.";problem.hidden=false;return;
    }
    changed({...criterion,field:fieldName&&options.familyOnly?"any_tag("+fieldName+")":fieldName,
      subject:options.familyOnly?"family":"guest",value:null,op:"=="});
  });
  const customInput=custom.querySelector("input");customInput.id=key("criterion-custom-field");
  advancedField.append(custom,attachAttributeSuggestions(customInput,key("criterion-custom-fields"),knownFields),problem);
  if(options.familyOnly) advancedField.append(node("p","muted","Matches any member of a family with the selected attribute."));
  if (criterion.op === "in") control.append(row,valueControl);
  else { row.append(valueControl); control.append(row); }
  if(criterion.field!=="party")control.append(advancedField);
  else control.append(node("p","muted","This comparison uses exact family identities, not similar names or attribute values."));
  if(criterion.field?.startsWith("any_tag(") || criterion.subject==="guest" && criterion.field && !["name","party"].includes(criterion.field))
    control.append(node("p","muted","For attributes, ‘is’ means includes that recorded value; ‘is not’ means none of the recorded values match. Missing values never match."));
  if(criterion.field && criterion.field!=="party"&&!all.some(item=>item.field===criterion.field))
    control.append(node("p","muted","This attribute is not recorded on the current guests; the rule will match no one yet."));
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
    case "property_need": {
      const spec=(state.catalog || []).find(item=>item.engine===rule.engine&&item.mechanism===rule.mechanism);
      const predicate=propertyPredicate(spec);
      region.append(criterion({familyOnly:rule.mechanism==="property_fit",allowExactFamily:true,
        exactFamilyHint:rule.mechanism==="property_fit"?
          "Earn the reward once for this family if any occupied portion satisfies the place condition.":
          rule.mode==="hard"?"Every occupied portion of this family must satisfy the place condition.":
          "Count the penalty for each family member at a place that conflicts with the condition."}));
      const scope=propertyScope(rule);
      const scopePicker=pick("Place",predicate.scopes.map(item=>[item,item==="floor"?"Floor":"Table"]),scope,value=>{
        rule.property_scope=value;rule.property="";changed();
      },"rule-property-scope");
      const matchPicker=pick("Place attribute condition",predicate.matches.map(item=>[item,item==="present"?"Has the attribute":"Does not have the attribute"]),
        propertyMatch(rule),v=>commit("property_match",v),"rule-property-match");
      const name=scope==="floor"?"Floor property":"Table property";
      const known=rulePropertyVocabulary(state,rule);
      const select=choose(name,known.map(tag=>[tag,scope==="table"&&attributeKey(tag)==="small_group_priority"?
        "Small-party priority":fieldLabel(tag)]),rule.property,v=>commit("property",v),
        "rule-property","Choose a "+scope+" property");
      region.append(line(scopePicker,matchPicker,select));
      const problem=node("p","problem");problem.hidden=true;problem.setAttribute("role","status");
      const custom=edit("Or type a new place attribute",rule.property||"",raw=>{
        // An existing literal tag can contain a comma; preserve it exactly.
        const existing=known.find(value=>attributeKey(value)===attributeKey(raw));
        if(existing){commit("property",existing);return;}
        const tokens=normalizeTags(raw);
        if(tokens.length>1){problem.textContent="Choose one place attribute per condition.";problem.hidden=false;return;}
        commit("property",tokens[0]||"");
      });
      const input=custom.querySelector("input");input.id="rule-property-custom";
      region.append(custom,attachAttributeSuggestions(input,"rule-property-suggestions",normalizeTags([...known,...attributeVocabulary(state)])),problem,
        node("p","muted rule-composition-hint",propertySummary(rule,state)));
      if(scope==="table"&&attributeKey(rule.property||"")==="small_group_priority")
        region.append(node("p","muted","Small-party priority is the existing table marker, not an ordinary attribute tag. Configure the marker in the table editor."));
      if(rule.property&&!rulePropertyVocabulary(state,rule,false).some(tag=>attributeKey(tag)===attributeKey(rule.property)))
        region.append(node("p","muted",propertyMatch(rule)==="absent"?
          "No "+scope+" currently has this attribute, so the absence condition is satisfied everywhere for now.":
          "No "+scope+" currently has this attribute. Assign it in the venue map before expecting a match; a requirement may otherwise have no valid place."));
      break;
    }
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
  const selectedSpec=mechanisms.find(m=>m.mechanism===state.ruleMechanism);
  const presets=(Array.isArray(selectedSpec?.presets)?selectedSpec.presets:[]).filter(example=>
    typeof example?.id==="string"&&example.id&&typeof example.label==="string"&&example.label&&
    example.rule&&typeof example.rule==="object"&&!Array.isArray(example.rule)&&
    (!example.rule.mechanism||example.rule.mechanism===selectedSpec.mechanism)&&
    (!example.rule.engine||example.rule.engine===selectedSpec.engine));
  if(!presets.some(preset=>preset.id===state.rulePresetId))state.rulePresetId="";
  const selectedPreset=presets.find(preset=>preset.id===state.rulePresetId);
  const controls=line(pick("Applies to",categories,
    state.ruleEngine,value=>{state.ruleEngine=value;state.ruleMechanism="";state.rulePresetId="";changed(false);},
    "new-rule-engine"),pick("Rule type",mechanisms.map(m=>[m.mechanism,LABELS[m.mechanism]||m.mechanism]),
    state.ruleMechanism,value=>{state.ruleMechanism=value;state.rulePresetId="";changed(false);},"new-rule-mechanism"));
  if(presets.length)controls.append(choose("Start from example",presets.map(preset=>[preset.id,preset.label]),state.rulePresetId,
    value=>{state.rulePresetId=value;changed(false);},"new-rule-preset","Custom rule (no example)"));
  controls.append(button("＋ Add rule","Add this rule as an inactive draft",()=>{
    const spec=catalog.find(m=>ruleCategory(m)===state.ruleEngine && m.mechanism===state.ruleMechanism);
    if(!spec)return;
    const newRule=createGenericRule(spec,state,selectedPreset);
    state.rules.push(newRule);state.expandedRuleId=newRule.id;state.ruleQuery="";state.rulePresetId="";
    changed(false);announce("Added inactive draft: "+newRule.name+". Configure the rule, then enable it.");
  },"primary small","add-rule"));
  frame.append(controls);
  if(selectedPreset?.description)frame.append(node("p","muted",selectedPreset.description));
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
    const readiness=!state.guests.length?"Import or add guests first.":!state.tables.length || !state.zones.length?"Configure the venue first.":"";
    solve.disabled=Boolean(readiness || state.solving);
    nav.append(solve);
    status.append(info,nav);
    if(readiness) status.append(node("p","muted",readiness));
    outer.append(status);
  }
  const list=node("section","rules-list");
  list.append(line(node("h2","","Your rules"),node("span","pill",ruleCounts(state.rules))));
  if(state.rules.some(rule=>rule.mode==="soft"))list.append(renderScoreLegend());
  const weightMagnitude=scoreScale(state.rules.filter(rule=>rule.mode==="soft").map(rule=>rule.weight));
  const resultMagnitude=planScoreScale(state.plan?.score_breakdown || []);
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
    const appearance=rulePresentation(rule);
    item.dataset.ruleId=rule.id;
    item.dataset.ruleColor=appearance.color;
    item.dataset.ruleIcon=appearance.icon;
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
    const titleLine=node("div","rule-title-line");
    const cardIcon=node("span","rule-card-icon");
    cardIcon.append(renderRuleIcon(appearance.icon,{label:appearance.scopeLabel+" · "+appearance.iconLabel}));
    titleLine.append(cardIcon,node("strong","",rule.name || "Unnamed consideration"));
    headline.append(titleLine,node("span","rule-summary",summary(rule,state)));
    if(typeof rule.description==="string"&&rule.description.trim()) {
      const description=node("span","rule-description-summary",rule.description.trim());
      description.title=rule.description.trim();headline.append(description);
    }
    const category=ruleCategory(rule);
    const badge=node("span","badge",CATEGORY_NAMES[category]||category);
    // Scope remains text-accessible even when the owner selects a custom
    // background and a different icon; preserve existing category labels.
    badge.title=appearance.scopeLabel;badge.setAttribute("aria-label",(CATEGORY_NAMES[category]||category)+" · "+appearance.scopeLabel);
    const compound=rule.mechanism==="split_quality";
    const hasWeight=typeof rule.weight==="number"&&Number.isFinite(rule.weight)&&rule.weight>0;
    const hasEffect=polarities(spec).includes(rule.polarity)&&Object.hasOwn(POLARITY_LABELS,rule.polarity);
    const weightText=compound?"Ranked terms":rule.mode==="soft"?
      (!hasEffect?"Choose scoring effect":hasWeight?((rule.polarity==="penalty"?"−":"+")+rule.weight+" pts"):"Choose points"):
      MODE_LABELS[rule.mode]||rule.mode;
    const weight=node("span","rule-weight-label");
    if(!compound&&rule.mode==="soft"&&hasEffect&&hasWeight) {
      const signed=(rule.polarity==="penalty"?-1:1)*rule.weight;
      weight.append(renderScoreBadge(signed,{maxMagnitude:weightMagnitude,unit:"pts",label:"Preference weight"}));
    }else weight.textContent=weightText;
    const issue=incompleteRule(rule,state,spec);
    if(rule.enabled===false) headline.append(node("span","rule-row-state",issue?"Draft · incomplete":"Inactive"));
    else if(issue) headline.append(node("span","rule-row-state problem","Needs attention"));
    if(hasCurrentScore && rule.enabled!==false && rule.mode==="soft") {
      const entry=state.plan.score_breakdown?.find(e=>e.rule_id===rule.id);
      if(entry) {
        const points=typeof entry.points==="number"&&Number.isFinite(entry.points)?entry.points:undefined;
        const result=node("span","rule-result-points");
        result.append(document.createTextNode("Result: "),renderScoreBadge(points,{maxMagnitude:resultMagnitude,unit:"pts",label:"Current result"}));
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
      const description=edit("Description",rule.description || "",value=>{rule.description=value;changed(false);});
      description.querySelector("input").id="rule-description-"+index;
      description.querySelector("input").placeholder="Explain why this condition is useful";
      const settings=line(edit("Name",rule.name,value=>commitName(value)),description);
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
      const metadata=node("section","rule-metadata");
      metadata.append(node("p","muted rule-appearance-preview","Appearance · "+appearance.scopeLabel+" · "+appearance.colorLabel+" · "+appearance.iconLabel));
      const colors=ruleColorOptions(),icons=ruleIconOptions();
      metadata.append(line(pick("Card color / background",colors.map(option=>[option.value,option.label]),
        colors.some(option=>option.value===rule.color)?rule.color:"auto",value=>{
          if(colors.some(option=>option.value===value)){rule.color=value;changed(false);}
        },"rule-color-"+index),pick("Rule icon",icons.map(option=>[option.value,option.label]),
        icons.some(option=>option.value===rule.icon)?rule.icon:"auto",value=>{
          if(icons.some(option=>option.value===value)){rule.icon=value;changed(false);}
        },"rule-icon-"+index)),node("p","muted","Appearance and description are labels only. They do not affect scoring or change whether a rule is active."));
      body.append(metadata);
      if(rule.mode==="soft" && !compound){
        const advanced=node("details","advanced-value");
        const pointsField=edit("Points",rule.weight,value=>{
          if(/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))){
            rule.weight=Number(value);changedRule();
          }
        },"number");pointsField.querySelector("input").id="rule-custom-points-"+index;
        advanced.append(node("summary","","Advanced weight"),pointsField);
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
        body.append(node("p","muted rule-unit",hasEffect&&hasWeight?
          (rule.polarity==="penalty"?"Subtract":"Add")+" "+rule.weight+
          (rule.weight===1?" point ":" points ")+unit+"."+priority+" "+POINTS_TRADEOFF:
          "Choose the scoring effect and positive weight. "+POINTS_TRADEOFF));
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
