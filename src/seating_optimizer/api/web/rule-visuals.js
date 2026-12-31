/* Shared presentation-only condition vocabulary. No scoring, constraints, or
 * unsafe operator-provided CSS/SVG enters these helpers. */
const COLOR_LABELS = Object.freeze({auto:"Automatic (condition scope)", family:"Family", table:"Table",
  floor:"Floor", global:"Across the event", neutral:"Neutral", blue:"Blue", teal:"Teal", green:"Green",
  amber:"Amber", rose:"Rose", purple:"Purple"});
const ICON_LABELS = Object.freeze({auto:"Automatic (condition type)", family:"Family", table:"Table",
  floor:"Floor", people:"People", pair:"Relationship", check:"Required", avoid:"Avoid", lock:"Lock",
  priority:"Priority", split:"Split", capacity:"Capacity", layout:"Placement", star:"Preference", info:"Information"});
const SCOPE_LABELS = Object.freeze({family:"Family condition", table:"Table condition", floor:"Floor condition",
  global:"Event-wide condition", neutral:"Unknown condition scope"});
const MECHANISMS = Object.freeze({
  split_term:["family","split"], split_quality:["family","split"], split_mixing_term:["family","split"],
  own_attribute_grouping:["global","people"], criterion_pairs:["global","people"],
  pair_relation:["global","pair"], table_pattern:["table","table"], companionship:["floor","people"],
  placement_by_criterion:["floor","layout"], tiered_placement:["family","priority"],
  holes_term:["table","capacity"], locked_assignment:["family","lock"], priority_mark:["family","priority"],
  // Historical v1 configurations use the same presentation vocabulary while
  // the existing migration path converts their rule data into v2.
  attribute_grouping:["global","people"], zone_restriction:["floor","layout"],
  pair:["global","pair"], capacity:["table","capacity"], fill_efficiency:["table","capacity"],
  pin:["family","lock"], global_pattern:["table","table"], split_penalty:["family","split"],
  split_mixing_penalty:["family","split"], small_group_priority:["table","table"],
  low_priority:["family","priority"], zone_companionship:["floor","people"]
});
// All paths are fixed trusted stroke geometry, never markup from saved config.
const PATHS = Object.freeze({
  family:"M3 19v-3a4 4 0 0 1 4-4h3a4 4 0 0 1 4 4v3 M12 12a4 4 0 0 1 5 4v3 M5 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0 M13 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  table:"M3 5h18v7H3z M6 12v7 M18 12v7 M12 12v5",
  floor:"M3 4h18v16H3z M3 11h10 M13 4v7 M13 15v5 M13 15h8",
  people:"M2 19v-2a4 4 0 0 1 4-4h2a4 4 0 0 1 4 4v2 M12 13h4a4 4 0 0 1 4 4v2 M4 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0 M14 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  pair:"M9 15l-2 2a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0 M15 9l2-2a3.5 3.5 0 0 1 5 5l-4 4a3.5 3.5 0 0 1-5 0 M8 16l8-8",
  check:"M4 12l5 5L20 6", avoid:"M20.5 12a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0 M6 6l12 12",
  lock:"M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3 M12 14v3",
  priority:"M5 18V6 M3 8l2-2 2 2 M12 18v-8 M10 12l2-2 2 2 M19 18v-4 M17 16l2-2 2 2",
  split:"M12 20V12 M12 12l-7-7 M12 12l7-7 M5 10V5h5 M14 5h5v5",
  capacity:"M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h4",
  layout:"M4 4h16v16H4z M4 10h16 M10 4v6 M14 10v10",
  star:"M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9z",
  info:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 11v6 M12 7h.01"
});
function options(labels) { return Object.entries(labels).map(([value,label])=>({value,label})); }
export function ruleColorOptions() { return options(COLOR_LABELS); }
export function ruleIconOptions() { return options(ICON_LABELS); }
function selected(value, labels) { return typeof value==="string" && Object.hasOwn(labels,value) ? value : "auto"; }
export function rulePresentation(rule) {
  const mechanism = rule?.mechanism || rule?.shape;
  let inferred = typeof mechanism==="string" && Object.hasOwn(MECHANISMS,mechanism) ? MECHANISMS[mechanism] : ["neutral","info"];
  if (["property_need","property_fit","table_property_need"].includes(mechanism)) {
    const scope = rule?.property_scope === "floor" ? "floor" : "table";
    inferred = [scope, rule?.property_match === "absent" ? "avoid" : scope];
  }
  const [scope, automaticIcon] = inferred;
  const savedColor = selected(rule?.color,COLOR_LABELS);
  const savedIcon = selected(rule?.icon,ICON_LABELS);
  const color = savedColor === "auto" ? scope : savedColor;
  const icon = savedIcon === "auto" ? automaticIcon : savedIcon;
  return {color,icon,colorLabel:COLOR_LABELS[color],iconLabel:ICON_LABELS[icon],scopeLabel:SCOPE_LABELS[scope]};
}
function el(tag,css,text) {
  const node=document.createElement(tag); if(css)node.className=css;
  if(text!==undefined)node.textContent=String(text); return node;
}
export function renderRuleIcon(icon,{label}={}) {
  if (typeof icon!=="string" || !Object.hasOwn(PATHS,icon)) icon="info";
  const holder = el("span","rule-icon");
  holder.dataset.ruleIcon=icon;
  if (label) {holder.setAttribute("role","img");holder.setAttribute("aria-label",label);}
  else holder.setAttribute("aria-hidden","true");
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 24 24"); svg.setAttribute("fill","none");
  svg.setAttribute("stroke","currentColor"); svg.setAttribute("stroke-width","1.8");
  svg.setAttribute("stroke-linecap","round");svg.setAttribute("stroke-linejoin","round");
  svg.setAttribute("aria-hidden","true"); svg.setAttribute("focusable","false");
  const path=document.createElementNS(svg.namespaceURI,"path");path.setAttribute("d",PATHS[icon]);
  svg.append(path);holder.append(svg);return holder;
}
/** Return a common absolute maximum for a comparable set, without re-scoring. */
export function scoreScale(values) {
  let maximum=0;
  for(const value of values || []) if(typeof value==="number" && Number.isFinite(value))
    maximum=Math.max(maximum,Math.abs(value));
  return maximum;
}
export function planScoreScale(scores) {
  return scoreScale((scores || []).flatMap(entry=>[entry.points,...Object.values(entry.terms || {})]));
}
export function formatSignedPoints(value,unit="points") {
  if(typeof value!=="number" || !Number.isFinite(value)) return "Score unavailable";
  const display=String(Object.is(value,-0)?0:value);
  return (value>0?"+":"")+display+" "+(unit==="pts"?"pts":Math.abs(value)===1?"point":"points");
}
/** Centered loss/gain scale with logarithmic compression, using one absolute
 * maximum for comparable values. The minimum visible 10% mark for tiny
 * nonzero values prevents million-point preferences from hiding small losses.
 * The signed number, not the compressed bar length, is the exact score. */
export function renderScoreBadge(points,{maxMagnitude,label,unit="points"}={}) {
  const available=typeof points==="number" && Number.isFinite(points);
  const sign=!available?"unknown":points>0?"positive":points<0?"negative":"zero";
  const magnitude=available?Math.abs(points):0;
  const maximum=Math.max(magnitude,typeof maxMagnitude==="number" && Number.isFinite(maxMagnitude)?Math.abs(maxMagnitude):0);
  const ratio=maximum>0 && magnitude>0?Math.max(0.1,Math.log1p(magnitude)/Math.log1p(maximum)):0;
  const holder=el("span","rule-score-badge");holder.dataset.scoreSign=sign;
  holder.dataset.scoreLevel=String(Math.ceil(ratio*5));
  const meaning=sign==="positive"?"gain":sign==="negative"?"loss":sign==="zero"?"no net change":"unavailable";
  const aria=(label?label+": ":"")+formatSignedPoints(points,unit)+" · "+meaning+
    (maximum?"; compressed scale maximum "+maximum+" points in either direction":"");
  holder.setAttribute("role","img");holder.setAttribute("aria-label",aria);holder.title=aria;
  const track=el("span","rule-score-track");track.setAttribute("aria-hidden","true");
  for(const [side,activeSign] of [["negative","negative"],["positive","positive"]]) {
    const half=el("span","rule-score-half is-"+side);
    const fill=el("span","rule-score-fill");fill.style.width=(sign===activeSign?ratio*100:0)+"%";
    half.append(fill); track.append(half);
  }
  const value=el("span","rule-score-value",formatSignedPoints(points,unit));
  value.setAttribute("aria-hidden","true"); holder.append(value,track);return holder;
}
export function renderScoreLegend() {
  return el("p","rule-score-legend","Loss (−) ← zero → gain (+). Longer bars mean larger effects within this group; compressed scale keeps small nonzero scores visible. Exact points are shown, not linear bar ratios.");
}
export function styleRuleRow(row,rule) {
  const presentation=rulePresentation(rule);
  row.classList.add("rule-visual-row");row.dataset.ruleColor=presentation.color;
  row.prepend(renderRuleIcon(presentation.icon,{label:presentation.scopeLabel+" · "+presentation.iconLabel}));
  return row;
}
