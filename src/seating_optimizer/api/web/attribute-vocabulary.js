/* One browser vocabulary for people, families, tables and floors.
 * Attributes are data, not implicit seating rules. Keep the existing scalar
 * guest JSON contract, and let the API validate all committed rule semantics.
 */
export const attributeKey = value => String(value).trim().toLowerCase()
  .replace(/ß/g, "ss").replace(/ς/g, "σ");

/** A typed comma-separated text input becomes unique tags, preserving the
 * first observed spelling. Existing tag arrays are not split a second time.
 * The server owns full Unicode case-folding and the final data validation.
 */
export function normalizeTags(value) {
  const entries = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const result = [];
  const seen = new Set();
  for (const entry of entries) {
    if (typeof entry !== "string") continue;
    const text = entry.trim(), key = attributeKey(text);
    if (!text || seen.has(key)) continue;
    seen.add(key); result.push(text);
  }
  return result;
}

export function attributeValues(value) {
  if (typeof value === "string") return normalizeTags(value);
  if (typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) return [value];
  return [];
}

export function normalizeAttributeValue(value) {
  if (typeof value === "string") return normalizeTags(value).join(", ");
  return attributeValues(value)[0] ?? "";
}

/** Text values are interoperable suggestions, not a built-in compatibility
 * condition. Numeric and boolean guest fields keep their scalar types and do
 * not automatically become venue tags.
 */
export function attributeVocabulary(state) {
  const people = (state?.guests || []).flatMap(guest =>
    Object.values(guest.attributes || {}).flatMap(attributeValues)).filter(value => typeof value === "string");
  const places = [...(state?.tables || []), ...(state?.zones || [])].flatMap(place => normalizeTags(place.properties || []));
  return normalizeTags([...places, ...people]).sort((a,b) => a.localeCompare(b));
}

/** Attach native keyboard-accessible suggestions while leaving the input
 * free to accept new values. All options are text nodes, never HTML.
 */
export function attachAttributeSuggestions(input, id, values) {
  const list = document.createElement("datalist");
  list.id = id;
  for (const value of [...new Set(values.map(value => String(value)))]) {
    if (!value) continue;
    const option = document.createElement("option");
    option.value = value;
    list.append(option);
  }
  input.setAttribute("list", id);
  input.setAttribute("autocomplete", "off");
  return list;
}
