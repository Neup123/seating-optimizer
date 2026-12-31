# Venue and guest attributes (issue #9)

A floor or table can carry **passive free-form tags** such as `accessible`,
`aisle-edge`, `quiet`, or `near-exit`. A guest can carry arbitrary scalar
attributes such as language, mobility, age, or registration-specific labels.
A tag has **no score, priority or weight of its own**. The optimizer only
consults attributes when an enabled rule references them. Unreferenced tags
do not affect scores, placements, or explanations.

## Portable JSON and the UI

Canonical venue tags are `Problem.zones[].properties` for floors/rooms and
`Problem.tables[].properties` for tables (optional string lists, default
`[]`). A complete portable layout mirrors these in
`layout.floors[].properties` and `layout.floors[].tables[].properties`.
The corresponding zone/table is the single authority for rule semantics;
geometry is not an independent scoring store. A floor property is not
automatically a property of all its tables. Choose the floor or table scope
in a rule. Full configuration validation checks both copies.

Text guest attributes remain scalar-compatible, so a custom field may carry
one or several comma-delimited values. For example
`" English, Greek, english "` is stored as `"English, Greek"`. Outer spaces
and empty components are removed; duplicate text tokens retain the first
spelling, using case-insensitive comparison. Numeric and boolean values keep
their types; missing values are not automatically false or zero. Attribute
keys are operator-defined, not a closed list of languages or needs. The
existing attribute names, values, and venue tags are offered as suggestions;
an operator can add a custom value. Enter or edit these attributes before
activating any relevant rule.

Example configuration data (a text attribute belongs on the guest record;
floor/table tags are their separate lists):

```json
{
  "zones": [
    {"id": "hall", "name": "Main hall", "properties": ["step-free"]}
  ],
  "tables": [
    {"id": "A", "zone_id": "hall", "capacity": 4,
     "properties": ["accessible", "aisle-edge"]},
    {"id": "B", "zone_id": "hall", "capacity": 6, "properties": ["quiet"]}
  ],
  "guests": [
    {"id": "one", "name": "Example guest",
     "attributes": {"language": "English, Greek", "mobility": "wheelchair"}}
  ],
  "layout": {"floors": [{
    "zone_id": "hall", "width": 400, "height": 300,
    "properties": ["step-free"],
    "tables": [
      {"table_id": "A", "x": 20, "y": 20, "width": 140, "height": 110,
       "properties": ["accessible", "aisle-edge"]},
      {"table_id": "B", "x": 220, "y": 20, "width": 140, "height": 110,
       "properties": ["quiet"]}
    ]
  }]}
}
```

The `/v1/layouts/import` endpoint accepts standalone JSON layout or numbered
SVG geometry. If geometry omits a known floor's properties, existing zones
may be supplied as a fallback; explicit imported values, including an empty
list, remain explicit edits. Supplying zones and tables also checks all
drawing references. Only a complete solve includes canonical Zone and Table
records. A directly submitted layout mirror is not an independent source of
rule facts. Templates saved/loaded through the configuration endpoints
include both canonical venue records and all geometry; guest records and
their private fields are not added to a guest-independent venue template.

Venue tags are trimmed and stored with their original capitalization.
Blank or duplicate case-insensitive tags are rejected in the API lists.

## Generic guest/family-to-venue rules

The v2 rule registry supports property rules with an explicit
`property_scope` of `table` (the compatibility default) or `floor`, and
`property_match` of `present` (the compatibility default) or `absent`.
Both are rule configuration, not hidden venue behavior. The match criterion
may select a guest scalar/text token, a family aggregate (for example
`party_size`, numeric `min/max/any(field)`, or textual
`any_tag(custom field)`) as supported by the generic rule catalog. A hard
venue requirement constrains every portion of a matching party, including
splits. A given property's meaning does not depend on its spelling in a
particular installation.

For example, require a step-free floor for a party with a member whose
mobility attribute includes the value wheelchair:

```json
{
  "id": "step-free-requirement",
  "name": "Step-free access",
  "engine": "venue",
  "mechanism": "property_need",
  "mode": "hard",
  "enabled": true,
  "criterion": {"subject": "guest", "field": "mobility",
                "op": "==", "value": "wheelchair"},
  "property_scope": "floor",
  "property_match": "present",
  "property": "step-free"
}
```

An explicit `absent` rule instead avoids a tagged floor or table. A soft
`property_need` charges its configured penalty for the affected guests when
the need is unmet; `property_fit` supports a configured positive placement
reward. These are not additional scores derived from tag presence. The
catalog may suggest historical condition drafts and parameters; drafts stay
inactive until the operator explicitly completes and enables them. There is
no default rule instance triggered merely by a venue, guest attribute, or
preset existing.

**Legacy compatibility:** version-1 `table_property_need` still has its
existing `attribute`, optional `value`, and `property` parameters. Its soft
rule earns points for a matching tagged table; its hard rule requires the
tag. The existing v1-to-v2 migration records the original rule in its
provenance and uses the established v2 `property_need` penalty for an unmet
need (the score baseline differs from a v1 reward). This change does not
introduce a new implicit score or silently rewrite legacy rule parameters.
Rules without the new v2 scope/match fields default to table presence.
Complete old venue files without any property fields remain valid.

## Solved plan and prints

A public solve or reassignment result snapshots the canonical facts in
`Plan.zone_properties` (by stable zone ID) and
`Plan.tables[].properties`, alongside `zone_names` and any optional
geometry. The output geometry mirrors the canonical tags without modifying
the original input. JSON retains the exact normalized guest scalars and
all venue data.

Text and operator HTML lists include labelled floor/table attributes when
present. Interactive table/floor views use the solved snapshot, not an
unsolved venue draft. SVG maps carry descriptive venue metadata without
crowding the drawings; PDF maps use a bounded legend, and table cards add
venue labels only where they fit without shrinking or omitting guest names.
Full metadata is always available in the JSON and HTML lists. Ordinary
printouts do **not** expose arbitrary guest attributes: select the desired
guest fields explicitly in the existing print settings. Rule explanations
remain restricted to the configured considerations that applied to the
placement.

Capacity remains a structural hard ceiling, and the software never chooses
who should remain unseated. Unmet hard rules require a human decision.
