"""The only public package surface; everything here works without HTTP."""
from .exporters import render, render_json, render_table
from .list_exports import render_people_list_html, render_table_list_html, render_not_seated_list_html
from .layout_io import import_layout, import_layout_files
from .print_exports import SvgFloorBundle, SvgFloorPage, render_floor_pdf, render_floor_svg, render_table_cards_pdf
from .importer import ImportIssue, ImportResult, ImportPreview, default_aliases, detect_headers, import_registrations, preview_registrations
from .rule_catalog import RuleCatalog, RuleField, RuleShapeSpec, rule_catalog
from .models import (
    Assignment, Compromise, FloorLayout, Guest, ManualInstruction, NotSeatedGroup, Plan, PriorityMark, Problem, Reason, Rule,
    TableDrawing, VenueLayout, VenueConfiguration, validate_layout_references,
    ScoreItem, SolverConfig, Table, TableUsage, Zone,
)
from .solver import solve as _solve_legacy
from .generic_solver import (
    GenericProblem, GenericPlan, GenericVenueConfiguration, UnseatedReason,
    solve_generic as _solve_generic,
)
from .plan_presentation import add_venue_metadata, add_hard_rule_reasons, add_table_pattern_matches


def solve_legacy(problem: Problem) -> Plan:
    plan = _solve_legacy(problem)
    add_venue_metadata(plan, problem)
    return plan


def solve_generic(problem: GenericProblem | Problem) -> GenericPlan:
    # Normalize through the same existing v1 migration before solving.
    normalized = problem if isinstance(problem, GenericProblem) else GenericProblem.from_v1(problem)
    plan = _solve_generic(normalized)
    add_venue_metadata(plan, normalized)
    add_hard_rule_reasons(plan, normalized, normalized.rules)
    plan.validation_warnings.extend(add_table_pattern_matches(plan, normalized, normalized.rules))
    return plan


def solve(problem, *, engine="auto"):
    """Use v2 for GenericProblem, legacy for v1; engine overrides explicitly."""
    selected = ("generic" if isinstance(problem, GenericProblem) else "legacy") if engine == "auto" else engine
    if selected == "legacy":
        if isinstance(problem, GenericProblem):
            raise ValueError("Legacy solver requires v1 Problem, not GenericProblem")
        return solve_legacy(problem)
    if selected == "generic":
        return solve_generic(problem)
    raise ValueError(f"Unknown solver engine {selected!r}")
from .generic_rules import Criterion, GenericRule, mechanism_catalog, criterion_field_state, split_dominance_warnings
from .generic_evaluator import score_fixed_plan, hard_violations
from .rule_migration import migrate_instance, migrate_rules, migrate_configuration, reconstruct_v1_rules

__all__ = [
    "GenericProblem", "GenericPlan", "GenericVenueConfiguration", "UnseatedReason", "solve_generic", "solve_legacy",
    "Criterion", "GenericRule", "mechanism_catalog", "criterion_field_state", "split_dominance_warnings",
    "score_fixed_plan", "hard_violations", "migrate_instance", "migrate_rules", "migrate_configuration", "reconstruct_v1_rules",
    "Assignment", "Compromise", "Guest", "ManualInstruction", "NotSeatedGroup", "Plan", "PriorityMark", "Problem", "Reason", "Rule",
    "FloorLayout", "TableDrawing", "VenueLayout", "VenueConfiguration", "validate_layout_references",
    "import_layout", "import_layout_files", "SvgFloorBundle", "SvgFloorPage",
    "render_floor_pdf", "render_floor_svg", "render_table_cards_pdf",
    "ScoreItem", "SolverConfig", "Table", "TableUsage", "Zone", "solve",
    "render", "render_json", "render_table", "render_people_list_html", "render_table_list_html", "render_not_seated_list_html", "ImportIssue", "ImportResult",
    "default_aliases", "detect_headers", "import_registrations", "ImportPreview", "preview_registrations",
    "RuleCatalog", "RuleField", "RuleShapeSpec", "rule_catalog",
]
