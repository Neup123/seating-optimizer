"""Vector floor-map and printable table-card renderers.

Layout geometry is data in Plan.layout; this module needs no HTTP or UI.
SVG pages are portable for future editor clients. PDF pages are vector prints.
"""
from __future__ import annotations

from collections import defaultdict
from html import escape
from io import BytesIO
from pathlib import Path
from typing import Literal

from pydantic import Field
from reportlab.lib.pagesizes import A4, A5, landscape
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont

from .models import FloorLayout, Model, Plan, TableDrawing, VenueLayout
from .display import (floor_attributes, floor_name, party_header, party_lines, party_totals,
                      venue_attribute_label)


class SvgFloorPage(Model):
    zone_id: str
    svg: str


class SvgFloorBundle(Model):
    pages: list[SvgFloorPage] = Field(default_factory=list)


def _placed(plan: Plan) -> tuple[VenueLayout, dict[str, list]]:
    if plan.status not in ("optimal", "feasible"):
        raise ValueError("Printable seating exports require a feasible plan")
    if plan.layout is None:
        raise ValueError("Floor-map export requires plan.layout with floor geometry")
    table_zone = {table.table_id: table.zone_id for table in plan.tables}
    drawings = {}
    for floor in plan.layout.floors:
        for drawing in floor.tables:
            if drawing.table_id not in table_zone:
                raise ValueError(f"Drawing {drawing.table_id} does not match a plan table")
            if table_zone[drawing.table_id] != floor.zone_id:
                raise ValueError(f"Drawing {drawing.table_id} is on the wrong floor")
            drawings[drawing.table_id] = drawing
    missing = set(table_zone) - set(drawings)
    if missing:
        raise ValueError("Missing floor layout positions for tables: " + ", ".join(sorted(missing)))
    assignments = defaultdict(list)
    for assignment in plan.assignments:
        if assignment.table_id not in table_zone:
            raise ValueError(f"Assignment {assignment.group_id} has unknown table")
        assignments[assignment.table_id].append(assignment)
    return plan.layout, assignments


def _map_font(drawing: TableDrawing, line_count: int, longest: int) -> float:
    """Choose a readable size without silently dropping assigned groups."""
    available_width = drawing.width * (0.65 if drawing.shape != "rectangle" else 0.88)
    room_height = max(0, drawing.height - 14)
    size = min(11.0, available_width / max(1, longest) / 0.59,
               room_height / max(1, line_count) / 1.22)
    if size < 2.5:
        raise ValueError(f"Table {drawing.table_id} is too small to print all groups; enlarge its drawing")
    return size


def _table_labels(assignments: dict, table_id: str, totals: dict[str, int]) -> list[tuple[str, str]]:
    return [
        (assignment.group_id, party_header(assignment, totals))
        for assignment in assignments[table_id]
    ]


def render_floor_svg(plan: Plan) -> SvgFloorBundle:
    """One full SVG page per floor, with labelled geometries and group identities."""
    layout, assignments = _placed(plan)
    totals = party_totals(plan)
    pages = []
    table_by_id = {table.table_id: table for table in plan.tables}
    for floor in layout.floors:
        floor_tags = venue_attribute_label("Floor", floor_attributes(plan, floor.zone_id))
        chunks = [
            f'<svg xmlns="http://www.w3.org/2000/svg" role="img" '
            f'width="{floor.width:g}" height="{floor.height:g}" '
            f'viewBox="0 0 {floor.width:g} {floor.height:g}" '
            f'data-zone-id="{escape(floor.zone_id, quote=True)}">',
            f'<title>Floor {escape(floor_name(plan, floor.zone_id))} — session {escape(plan.session_id)}</title>',
        ]
        if floor_tags:
            chunks.append(f'<desc>{escape(floor_tags)}</desc>')
        chunks.append(f'<rect width="{floor.width:g}" height="{floor.height:g}" fill="white"/>')
        for (x1, y1), (x2, y2) in floor.room_markers:
            chunks.append(f'<line x1="{x1:g}" y1="{y1:g}" x2="{x2:g}" y2="{y2:g}" '
                          'stroke="#64748b" stroke-width="1.5" stroke-dasharray="7 5"/>')
        for drawing in floor.tables:
            table_id = escape(drawing.table_id, quote=True)
            x, y, width, height = drawing.x, drawing.y, drawing.width, drawing.height
            cx, cy = x + width / 2, y + height / 2
            chunks.append(f'<g data-table-id="{table_id}">')
            table_tags = venue_attribute_label("Table", table_by_id[drawing.table_id].properties)
            if table_tags:
                chunks.append(f'<desc>{escape(table_tags)}</desc>')
            if drawing.shape == "rectangle":
                chunks.append(f'<rect x="{x:g}" y="{y:g}" width="{width:g}" height="{height:g}" '
                              f'fill="#f7f9fc" stroke="#253858" stroke-width="1.5"/>')
            else:
                chunks.append(f'<ellipse cx="{cx:g}" cy="{cy:g}" rx="{width/2:g}" ry="{height/2:g}" '
                              f'fill="#f7f9fc" stroke="#253858" stroke-width="1.5"/>')
            chunks.append(f'<text x="{cx:g}" y="{y+11:g}" text-anchor="middle" '
                          f'font-size="10" font-family="sans-serif" font-weight="bold">'
                          f'{escape(drawing.table_id)}</text>')
            labels = _table_labels(assignments, drawing.table_id, totals)
            font = _map_font(drawing, len(labels), max((len(label) for _, label in labels), default=1))
            for i, (group_id, label) in enumerate(labels):
                y_at = y + 15 + font * 1.22 * (i + 1)
                chunks.append(f'<text data-group-id="{escape(group_id, quote=True)}" '
                              f'x="{cx:g}" y="{y_at:g}" text-anchor="middle" '
                              f'font-size="{font:g}" font-family="sans-serif">'
                              f'{escape(label)}</text>')
            chunks.append("</g>")
        chunks.append("</svg>")
        pages.append(SvgFloorPage(zone_id=floor.zone_id, svg="\n".join(chunks)))
    return SvgFloorBundle(pages=pages)


def _pdf_font() -> str:
    """Use a Unicode-capable system font when present; never package font files."""
    candidates = [
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf"),
    ]
    for path in candidates:
        if path.is_file():
            if "SeatingPrint" not in pdfmetrics.getRegisteredFontNames():
                pdfmetrics.registerFont(TTFont("SeatingPrint", str(path)))
            return "SeatingPrint"
    return "Helvetica"


def _check_pdf_text(texts: list[str], font: str) -> None:
    if font == "Helvetica" and any(ord(char) > 255 for text in texts for char in text):
        raise ValueError("Unicode guest names require a Unicode TrueType font on the server; SVG remains available")


def _draw_outline(doc: canvas.Canvas, floor: FloorLayout, drawing: TableDrawing, *, margin: float) -> tuple[float, float]:
    x = margin + drawing.x
    y = margin + floor.height - drawing.y - drawing.height
    if drawing.shape == "rectangle":
        doc.roundRect(x, y, drawing.width, drawing.height, 2, fill=0, stroke=1)
    else:
        doc.ellipse(x, y, x + drawing.width, y + drawing.height, fill=0, stroke=1)
    return x + drawing.width / 2, y + drawing.height


def render_floor_pdf(plan: Plan) -> bytes:
    """Vector PDF: exactly one page per floor, using the same geometry as SVG."""
    layout, assignments = _placed(plan)
    totals = party_totals(plan)
    font_name = _pdf_font()
    labels = [
        party_header(assignment, totals)
        for assignment in plan.assignments
    ] + [table.table_id for table in plan.tables]
    _check_pdf_text(labels + [floor_name(plan, floor.zone_id) for floor in layout.floors], font_name)
    output = BytesIO()
    doc = canvas.Canvas(output, pageCompression=1)
    margin = 36
    for floor in layout.floors:
        metadata = _floor_metadata_lines(plan, floor, font_name)
        header_extra = 11 * len(metadata)
        # Keep the map's coordinates/scale identical; add a small metadata
        # legend above the existing canvas instead of squeezing table labels.
        doc.setPageSize((floor.width + 2 * margin, floor.height + 2 * margin + 24 + header_extra))
        doc.setTitle(f"Seating floor maps — {plan.session_id}")
        title_y = floor.height + margin + 22 + header_extra
        doc.setFont(font_name, 13)
        doc.drawString(margin, title_y, f"Floor: {floor_name(plan, floor.zone_id)} — {plan.session_id}")
        if metadata:
            doc.setFont(font_name, 9)
            for index, line in enumerate(metadata, start=1):
                doc.drawString(margin, title_y - index * 11, line)
        doc.saveState()
        doc.setStrokeColorRGB(0.39, 0.45, 0.55)
        doc.setLineWidth(1.5)
        doc.setDash(7, 5)
        for (x1, y1), (x2, y2) in floor.room_markers:
            doc.line(margin + x1, margin + floor.height - y1,
                     margin + x2, margin + floor.height - y2)
        doc.restoreState()
        for drawing in floor.tables:
            center, top = _draw_outline(doc, floor, drawing, margin=margin)
            doc.setFont(font_name, 10)
            doc.drawCentredString(center, top - 11, drawing.table_id)
            guests = _table_labels(assignments, drawing.table_id, totals)
            font_size = _map_font(drawing, len(guests), max((len(label) for _, label in guests), default=1))
            doc.setFont(font_name, font_size)
            for index, (_, label) in enumerate(guests):
                doc.drawCentredString(center, top - 15 - font_size * 1.22 * (index + 1), label)
        doc.showPage()
    doc.save()
    return output.getvalue()


def _wrap_card(text: str, font: str, font_size: float, max_width: float) -> list[str]:
    """Wrap without dropping names; preserve original text with each space split."""
    words = text.split(" ")
    lines, line = [], ""
    for word in words:
        if pdfmetrics.stringWidth(word, font, font_size) > max_width:
            raise ValueError(f"Card contains a word too long to print at {font_size:g}pt: {word[:40]}")
        candidate = (line + " " + word).strip()
        if line and pdfmetrics.stringWidth(candidate, font, font_size) > max_width:
            lines.append(line)
            line = word
        else:
            line = candidate
    if line:
        lines.append(line)
    return lines


def _optional_metadata_lines(labels: list[str], font: str, width: float, limit: int) -> list[str]:
    """Fit bounded venue labels or explicitly point to full exports.

    A verbose tag is optional metadata, not permission to hide a name or
    make an otherwise printable card fail. JSON/HTML keep complete tags.
    """
    lines = []
    omitted = False
    for label in filter(None, labels):
        try:
            _check_pdf_text([label], font)
            wrapped = _wrap_card(" ".join(label.split()), font, 9, width)
        except ValueError:
            omitted = True
            continue
        if len(lines) + len(wrapped) > limit:
            omitted = True
            continue
        lines.extend(wrapped)
    if omitted:
        fallback = next((message for message in (
            "More venue attributes: see table list / JSON", "See venue JSON",
        ) if pdfmetrics.stringWidth(message, font, 9) <= width), "")
        if fallback:
            lines = lines[:max(0, limit - 1)] + [fallback]
    return lines


def _floor_metadata_lines(plan: Plan, floor: FloorLayout, font: str) -> list[str]:
    labels = [venue_attribute_label("Floor", floor_attributes(plan, floor.zone_id))]
    labels.extend(f"{table.table_id}: {venue_attribute_label('Table', table.properties)}"
                  for table in plan.tables if table.zone_id == floor.zone_id and table.properties)
    return _optional_metadata_lines(labels, font, floor.width, 6)


def _card_metadata_lines(plan: Plan, table, font: str, width: float) -> list[str]:
    return _optional_metadata_lines([
        venue_attribute_label("Floor", floor_attributes(plan, table.zone_id)),
        venue_attribute_label("Table", table.properties),
    ], font, width, 2)


def _fit_card(entries: list[str], font: str, max_font: int, width: float, height: float):
    for fontsize in range(max_font, 9, -1):
        try:
            lines = [line for entry in entries for line in
                     _wrap_card(entry, font, fontsize, width)]
        except ValueError:
            continue
        if len(lines) * fontsize * 1.3 <= height:
            return fontsize, lines
    return None


def _draw_card_metadata(doc, center_x: float, bottom: float, lines: list[str], font: str) -> None:
    if lines:
        doc.setFont(font, 9)
        for index, line in enumerate(lines):
            doc.drawCentredString(center_x, bottom + (len(lines) - 1 - index) * 11, line)


def render_table_cards_pdf(plan: Plan, *, cards_per_page: int = 1) -> bytes:
    """Print one A5 card by default, or an A4 cut-ready grid of 2 or 4 cards."""
    if cards_per_page not in (1, 2, 4):
        raise ValueError("cards_per_page must be 1, 2 or 4")
    if plan.status not in ("optimal", "feasible"):
        raise ValueError("Table cards require a feasible plan")
    font = _pdf_font()
    totals = party_totals(plan)
    all_labels = [line for a in plan.assignments for line in party_lines(a, totals)]
    _check_pdf_text(all_labels + [floor_name(plan, table.zone_id) for table in plan.tables], font)
    cards = defaultdict(list)
    for group in plan.assignments:
        cards[group.table_id].append(group)
    table_ids = {t.table_id for t in plan.tables}
    if set(cards) - table_ids:
        raise ValueError("Cannot export cards with assignments to unknown tables")
    output = BytesIO()
    doc = canvas.Canvas(output, pagesize=landscape(A5), pageCompression=1)
    width, height = landscape(A5)
    if cards_per_page == 1:
        for table in plan.tables:
            doc.setPageSize((width, height))
            doc.setTitle(f"Table cards — {plan.session_id}")
            doc.setLineWidth(1)
            doc.roundRect(14, 14, width - 28, height - 28, 8)
            doc.setFont(font, 24)
            doc.drawCentredString(width / 2, height - 43, f"Table {table.table_id}")
            doc.setFont(font, 12)
            doc.drawCentredString(width / 2, height - 59,
                                  f"Zone {floor_name(plan, table.zone_id)} | {table.occupied}/{table.capacity} chairs")
            groups = cards[table.table_id]
            entries = [line for group in groups for line in party_lines(group, totals)]
            if not entries:
                entries = ["No assigned groups"]
            metadata = _card_metadata_lines(plan, table, font, width - 70)
            reserve = 11 * len(metadata) + 8 if metadata else 0
            fitted = _fit_card(entries, font, 18, width - 70, height - 95)
            if fitted is None:
                raise ValueError(f"Table {table.table_id} has too much text for one printable card at 10pt or larger")
            fontsize, lines = fitted
            if len(lines) * fontsize * 1.3 > height - 95 - reserve:
                # Preserve the original printable names and their size.
                metadata = []
            doc.setFont(font, fontsize)
            start_y = height - 85
            for line in lines:
                doc.drawString(35, start_y, line)
                start_y -= fontsize * 1.3
            _draw_card_metadata(doc, width / 2, 20, metadata, font)
            doc.showPage()
    else:
        # Two landscape A5 signs fit on portrait A4; four smaller cards
        # occupy an A4 landscape 2 x 2 cutting grid.
        cols = 1 if cards_per_page == 2 else 2
        rows = 2
        page_width, page_height = A4 if cards_per_page == 2 else landscape(A4)
        cell_width, cell_height = page_width / cols, page_height / rows

        for index, table in enumerate(plan.tables):
            slot = index % cards_per_page
            if slot == 0:
                if index:
                    doc.showPage()
                doc.setPageSize((page_width, page_height))
                doc.setTitle(f"Table cards — {plan.session_id}")
                # Light dotted cutting guides between the bordered cards.
                doc.saveState()
                doc.setStrokeColorRGB(0.65, 0.65, 0.65)
                doc.setLineWidth(0.5)
                doc.setDash(3, 3)
                doc.line(0, cell_height, page_width, cell_height)
                if cols == 2:
                    doc.line(cell_width, 0, cell_width, page_height)
                doc.restoreState()
            col = slot % cols
            row = slot // cols
            doc.saveState()
            doc.translate(col * cell_width, page_height - (row + 1) * cell_height)
            doc.setLineWidth(0.9)
            doc.roundRect(10, 10, cell_width - 20, cell_height - 20, 5)
            center_x = cell_width / 2
            doc.setFont(font, 24 if cards_per_page == 2 else 20)
            doc.drawCentredString(center_x, cell_height - 39, f"Table {table.table_id}")
            doc.setFont(font, 12 if cards_per_page == 2 else 11)
            doc.drawCentredString(center_x, cell_height - 56,
                                  f"Zone {floor_name(plan, table.zone_id)} | {table.occupied}/{table.capacity} chairs")
            groups = cards[table.table_id]
            entries = [line for group in groups for line in party_lines(group, totals)]
            if not entries:
                entries = ["No assigned groups"]
            available_width = cell_width - 50
            start_y = cell_height - 76
            metadata = _card_metadata_lines(plan, table, font, available_width)
            reserve = 11 * len(metadata) + 6 if metadata else 0
            max_font = 18 if cards_per_page == 2 else 16
            fitted = _fit_card(entries, font, max_font, available_width, start_y - 22)
            if fitted is None:
                raise ValueError(f"Table {table.table_id} has too much text for {cards_per_page} cards per page at 10pt or larger. Choose fewer cards per page.")
            fontsize, lines = fitted
            if len(lines) * fontsize * 1.3 > start_y - 22 - reserve:
                metadata = []
            doc.setFont(font, fontsize)
            for line in lines:
                doc.drawString(25, start_y, line)
                start_y -= fontsize * 1.3
            _draw_card_metadata(doc, center_x, 15, metadata, font)
            doc.restoreState()
        if plan.tables:
            doc.showPage()
    doc.save()
    return output.getvalue()
