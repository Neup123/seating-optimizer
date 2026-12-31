"""Focused passive attribute storage/import/presentation contracts."""
from __future__ import annotations

import base64
from io import BytesIO
import json

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook
from pydantic import ValidationError

from seating_optimizer.api.app import app
from seating_optimizer.attributes import (
    attribute_token_keys, attribute_values, normalize_attribute_value,
    split_attribute_values,
)
from seating_optimizer.generic_solver import GenericProblem, GenericVenueConfiguration
from seating_optimizer.importer import import_registrations, preview_registrations
from seating_optimizer.layout_io import import_layout, import_layout_files
from seating_optimizer.models import (
    FloorLayout, Guest, Plan, Problem, Table, TableDrawing, TableUsage,
    VenueConfiguration, VenueLayout, Zone,
)


def test_passive_text_tokens_keep_first_spelling_and_scalar_types():
    assert split_attribute_values("  Greek , , North side, greek , Straße, STRASSE, ") == (
        "Greek", "North side", "Straße",
    )
    assert attribute_token_keys(" Greek, GREEK, north side ") == ("greek", "north side")
    assert attribute_values(False) == (False,)
    assert type(attribute_values(False)[0]) is bool
    assert type(attribute_values(1)[0]) is int
    assert type(attribute_values(1.0)[0]) is float
    assert attribute_values(None) == attribute_values(" , , ") == ()
    assert normalize_attribute_value("  Greek, greek,  ") == "Greek"

    guest = Guest(id="guest", name="Lastname, Firstname", attributes={
        "clan": "  A, b,,a  ",
        "age": 0, "needs_help": False, "rating": 1.5, "literal_number": "12",
        "empty": ", ,",
    })
    assert guest.name == "Lastname, Firstname"  # names are not attribute lists
    assert guest.attributes == {
        "clan": "A, b", "age": 0, "needs_help": False, "rating": 1.5, "literal_number": "12",
    }
    loaded = Guest.model_validate_json(guest.model_dump_json())
    assert type(loaded.attributes["age"]) is int
    assert type(loaded.attributes["needs_help"]) is bool
    assert type(loaded.attributes["rating"]) is float
    assert type(loaded.attributes["literal_number"]) is str
    assert loaded == guest


def test_csv_registration_values_are_canonical_and_shared_on_every_member():
    csv = b'Name,Size,Vocab,Unmapped,Absent\nOne family,2," Greek, English, greek, "," quiet,QUIET ",",,"\n'
    result = import_registrations(csv, "custom.csv", mapping={"Vocab": "attribute.lang"})
    assert not result.has_errors, result.issues
    assert result.rows_imported == 1 and len(result.guests) == 2
    assert all(guest.attributes == {"lang": "Greek, English", "Unmapped": "quiet"}
               for guest in result.guests)
    assert attribute_token_keys(result.guests[0].attributes["lang"]) == ("greek", "english")
    # Preview is editable source text; same validation applies to final import.
    preview = preview_registrations(csv, "custom.csv", mapping={"Vocab": "attribute.lang"})
    assert preview.mapping == result.mapping
    assert not any(issue.severity == "error" for issue in preview.issues)


def test_xlsx_native_boolean_number_and_comma_text_are_not_coerced_to_strings():
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["Name", "Size", "Custom tags", "Native integer", "Native bool", "Native float"])
    sheet.append(["Guest", 1, " North, north, ,East ", 0, False, 2.5])
    target = BytesIO()
    workbook.save(target)
    result = import_registrations(target.getvalue(), "fixture.xlsx")
    assert not result.has_errors, result.issues
    attrs = result.guests[0].attributes
    assert attrs["Custom tags"] == "North, East"
    assert attrs["Native integer"] == 0 and type(attrs["Native integer"]) is int
    assert attrs["Native bool"] is False
    assert attrs["Native float"] == 2.5 and type(attrs["Native float"]) is float


def test_import_mapping_never_overwrites_an_unmapped_effective_custom_key():
    source = b"Name,Size,Clan,Input\nFamily,1,Brown,Blue\n"
    mapping = {"Input": "attribute.Clan"}
    result = import_registrations(source, "custom.csv", mapping=mapping)
    assert result.has_errors and not result.guests
    assert any("Multiple columns supply custom attribute 'Clan'" in issue.message for issue in result.issues)
    preview = preview_registrations(source, "custom.csv", mapping=mapping)
    assert any(issue.severity == "error" and "custom attribute 'Clan'" in issue.message for issue in preview.issues)


def _venue():
    zones = [Zone(id="a", name="Garden Hall", properties=[" Quiet ", "Upstairs"]),
             Zone(id="b", name="Terrace")]
    tables = [Table(id="T1", zone_id="a", capacity=4, properties=["Accessible"]),
              Table(id="T2", zone_id="b", capacity=4)]
    layout = VenueLayout(floors=[
        FloorLayout(zone_id="a", width=300, height=200, properties=["quiet", "upstairs"],
                    tables=[TableDrawing(table_id="T1", x=1, y=1, width=50, height=50,
                                         properties=["Accessible"])]),
        FloorLayout(zone_id="b", width=300, height=200,
                    tables=[TableDrawing(table_id="T2", x=1, y=1, width=50, height=50)]),
    ])
    return zones, tables, layout


def test_floor_properties_are_optional_strict_lists_and_configuration_mirrors():
    zones, tables, layout = _venue()
    assert zones[0].properties == ["Quiet", "Upstairs"]
    assert zones[1].properties == layout.floors[1].properties == []
    for model, kwargs in (
        (Zone, {"id": "z", "name": "Z"}),
        (FloorLayout, {"zone_id": "z", "width": 10, "height": 10}),
        (TableUsage, {"table_id": "t", "zone_id": "z", "capacity": 4, "occupied": 0, "empty_seats": 4}),
    ):
        for invalid in (["Quiet", " quiet "], [" "]):
            with pytest.raises(ValidationError):
                model(**kwargs, properties=invalid)

    config = VenueConfiguration(name="Fixture", zones=zones, tables=tables, layout=layout)
    assert config.zones[0].properties == ["Quiet", "Upstairs"]
    assert VenueConfiguration.model_validate_json(config.model_dump_json()) == config
    v2 = GenericVenueConfiguration.model_validate({**config.model_dump(), "version": 2})
    assert GenericVenueConfiguration.model_validate_json(v2.model_dump_json()) == v2
    mismatch = config.model_dump()
    mismatch["layout"]["floors"][0]["properties"] = []
    with pytest.raises(ValidationError, match="property tags differ between solver zone and floor layout"):
        VenueConfiguration.model_validate(mismatch)
    with pytest.raises(ValidationError, match="property tags differ"):
        GenericVenueConfiguration.model_validate({**mismatch, "version": 2})
    # Old saved templates with no canonical floor property and an explicitly
    # empty geometry metadata list remain valid in both writing versions.
    old = config.model_dump()
    for zone, floor in zip(old["zones"], old["layout"]["floors"], strict=True):
        zone.pop("properties")
        floor["properties"] = []
    assert VenueConfiguration.model_validate(old).zones[0].properties == []
    assert GenericVenueConfiguration.model_validate({**old, "version": 2}).zones[0].properties == []


def test_missing_geometry_metadata_mirrors_canonical_floor_without_mutating_sources():
    zones, tables, layout = _venue()
    bare_floor = layout.floors[0].model_dump()
    bare_floor.pop("properties")
    legacy_layout = VenueLayout(floors=[FloorLayout.model_validate(bare_floor), layout.floors[1]])
    assert legacy_layout.floors[0].properties == []
    config = VenueConfiguration(name="Legacy geometry", zones=zones, tables=tables,
                                   layout=legacy_layout)
    assert config.layout.floors[0].properties == zones[0].properties
    assert legacy_layout.floors[0].properties == []  # no caller-object mutation
    problem = Problem(session_id="test", zones=zones, tables=tables,
                      guests=[Guest(id="g", name="Guest")], layout=legacy_layout)
    assert problem.zones[0].properties == ["Quiet", "Upstairs"]
    assert problem.layout.floors[0].properties == zones[0].properties
    generic = GenericProblem.from_v1(problem)
    assert generic.layout.floors[0].properties == generic.zones[0].properties
    contradictory = problem.model_dump()
    contradictory["layout"]["floors"][0]["properties"] = []
    with pytest.raises(ValidationError, match="property tags differ between solver zone and floor layout"):
        Problem.model_validate(contradictory)
    with pytest.raises(ValidationError, match="property tags differ"):
        GenericProblem.model_validate(contradictory)
    no_layout = Problem(session_id="test", zones=zones, tables=tables,
                        guests=[Guest(id="g", name="Guest")])
    assert no_layout.layout is None and no_layout.zones[0].properties == ["Quiet", "Upstairs"]


def test_geometry_import_fallback_preserves_missing_explicit_empty_clears_and_new_floors_allowed():
    zones, tables, layout = _venue()
    geometry = layout.model_dump(mode="json")
    geometry["floors"][0].pop("properties")
    geometry["floors"][1]["zone_id"] = "new-floor"
    raw = json.dumps(geometry).encode()
    imported = import_layout(raw, "geometry.json", zones=zones)
    assert imported.floors[0].properties == ["Quiet", "Upstairs"]
    assert imported.floors[1].zone_id == "new-floor" and imported.floors[1].properties == []
    assert import_layout_files([("geometry.json", raw)], zones=zones) == imported
    # Complete reference validation remains strict, unlike geometry-only fallback.
    with pytest.raises(ValueError, match="unknown zone"):
        import_layout(raw, "geometry.json", zones=zones, tables=tables)
    with pytest.raises(ValueError, match="Provide both zones and tables"):
        import_layout(raw, "geometry.json", tables=tables)
    geometry["floors"][0]["properties"] = []
    cleared = import_layout(json.dumps(geometry).encode(), "geometry.json", zones=zones)
    assert cleared.floors[0].properties == []
    assert zones[0].properties == ["Quiet", "Upstairs"]


def test_annotated_svg_floor_and_table_attributes_round_trip_and_old_geometry_fallback():
    zone = Zone(id="a", name="Hall", properties=["Previous"])
    content = (b'<svg data-zone-id="a" viewBox="0 0 200 200" data-properties=" Quiet, quiet,, Upper ">'
               b'<g data-table-id="T1" data-properties="Accessible, accessible, Window">'
               b'<rect x="10" y="10" width="50" height="50"/></g></svg>')
    layout = import_layout(content, "floor.svg", zones=[zone])
    assert layout.floors[0].properties == ["Quiet", "Upper"]
    assert layout.floors[0].tables[0].properties == ["Accessible", "Window"]
    assert import_layout(layout.model_dump_json().encode(), "roundtrip.json") == layout
    old = (b'<svg data-zone-id="a" viewBox="0 0 200 200">'
           b'<g data-table-id="T1"><rect width="50" height="50"/></g></svg>')
    assert import_layout(old, "old.svg", zones=[zone]).floors[0].properties == ["Previous"]


def test_api_accepts_zone_only_geometry_import_and_preserves_output_tags():
    zones, _, layout = _venue()
    body = layout.model_dump(mode="json")
    body["floors"][0].pop("properties")
    request = {
        "files": [{"filename": "layout.json", "content_base64": base64.b64encode(
            json.dumps(body).encode()).decode()}],
        "zones": [zone.model_dump(mode="json") for zone in zones],
    }
    response = TestClient(app).post("/v1/layouts/import", json=request)
    assert response.status_code == 200, response.text
    assert response.json()["floors"][0]["properties"] == ["Quiet", "Upstairs"]
    old_plan = Plan(session_id="old", status="optimal")
    assert old_plan.zone_properties == {}
    usage = TableUsage(table_id="T1", zone_id="a", capacity=4, occupied=1, empty_seats=3,
                       properties=[" Accessible "])
    plan = Plan(session_id="new", status="optimal", zone_properties={"a": [" Quiet "]}, tables=[usage])
    loaded = Plan.model_validate_json(plan.model_dump_json())
    assert loaded.zone_properties == {"a": ["Quiet"]}
    assert loaded.tables[0].properties == ["Accessible"]
    assert loaded.tables[0].occupied == 1 and loaded.tables[0].empty_seats == 3
