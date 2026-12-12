"""Deterministic comparison of sellable inventory. No model, tools or file writes."""
from __future__ import annotations

import csv
import hashlib
import io
import json
import re
from collections import defaultdict
from datetime import datetime
from itertools import islice
from typing import Literal
from zipfile import ZipFile

from pydantic import BaseModel, ConfigDict, Field, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, str_max_length=512)


class Columns(StrictModel):
    sku: str = "SKU"
    location: str = "Location"
    quantity: str = "Quantity"
    unit: str = "Unit"
    date: str = "Date"
    supplier: str = ""

    @model_validator(mode="after")
    def distinct(self):
        names = self.model_dump()
        if not self.supplier:
            names.pop("supplier")
        if not all(names.values()) or len(set(names.values())) != len(names):
            raise ValueError("Map each required field to a different column.")
        return self


class Source(StrictModel):
    path: str = Field(min_length=1)
    sheet: str = ""
    columns: Columns = Field(default_factory=Columns)
    supplier: str = ""  # Optional fixed source identity when no supplier column is available.


class InventoryConfig(StrictModel):
    # Only this complete, deterministic recipe is eligible for report replay.
    # A version from an unsupported template must fail validation before any IO.
    template: Literal["inventory.v1"] = "inventory.v1"
    steps: tuple[Literal["read_reports"], Literal["map_fields"], Literal["compare_inventory"], Literal["verify_csv"]] = (
        "read_reports", "map_fields", "compare_inventory", "verify_csv",
    )
    sample: bool = False
    workspace_dir: str = Field(default="", max_length=4096)
    shop: Source = Field(default_factory=lambda: Source(path="shop-{date}.csv"))
    warehouse: Source = Field(default_factory=lambda: Source(path="warehouse-{date}.csv"))
    output_dir: str = "."
    rules: dict[str, int] = Field(default_factory=dict, max_length=500)


class Decision(StrictModel):
    value: int = Field(strict=True, ge=1, le=1_000_000)
    remember: bool = False


SAMPLE_DATES = ("2026-12-10", "2026-12-11")
MAX_BYTES = 10 * 1024 * 1024
MAX_ROWS = 10000


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def sample_bytes(side: str, day: str) -> bytes:
    if day not in SAMPLE_DATES:
        raise ValueError("Choose one of the two sample dates.")
    second = day == SAMPLE_DATES[1]
    if side == "shop":
        rows = [("0017", 6, "each"), ("TEA-06", 18 if second else 12, "each"),
                ("PEN-04", 8, "each"), ("LIN-02", 5, "each"), ("CUP-01", 4, "each")]
    else:
        rows = [("17", 6, "each"), ("TEA-06", 3 if second else 2, "case"),
                ("PEN-04", 8 if second else 0, "each"), ("LIN-02", 0 if second else 5, "each"),
                ("CUP-01", 3, "each"), ("CUP-01", 1, "each")]
    return ("SKU,Location,Quantity,Unit,Date\n" + "".join(
        f"{sku},WH1,{n},{unit},{day}\n" for sku, n, unit in rows
    )).encode()


def _rows(data: bytes, source: Source):
    if source.path.lower().endswith(".csv"):
        if source.sheet:
            raise ValueError("Leave the worksheet blank for CSV files.")
        yield from csv.reader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
        return
    if not source.path.lower().endswith(".xlsx") or not source.sheet:
        raise ValueError("Choose a UTF-8 CSV or specify the exact XLSX worksheet name.")
    from openpyxl import load_workbook

    with ZipFile(io.BytesIO(data)) as archive:
        if sum(entry.file_size for entry in archive.infolist()) > 50 * 1024 * 1024:
            raise ValueError("Expanded workbook exceeds 50 MB.")
    book = load_workbook(io.BytesIO(data), read_only=True, data_only=False, keep_links=False)
    try:
        if source.sheet not in book.sheetnames:
            raise ValueError(f"Worksheet '{source.sheet}' is missing.")
        sheet = book[source.sheet]
        sheet.reset_dimensions()
        for number, row in enumerate(sheet.iter_rows(), 1):
            values = []
            for cell in row:
                value = cell.value
                if cell.data_type in ("f", "e"):
                    raise ValueError(f"Row {number} contains a formula or error. Export values first.")
                if isinstance(value, datetime):
                    value = value.date()
                if isinstance(value, int) and re.fullmatch(r"0{2,32}", cell.number_format or ""):
                    value = str(value).zfill(len(cell.number_format))
                values.append("" if value is None else str(value))
            yield values
    finally:
        book.close()


def read_source(data: bytes, source: Source, day: str) -> list[dict]:
    """Keep row numbers and the unconverted cells for evidence, including unknown quantities."""
    try:
        rows = _rows(data, source)
        header = [v.strip() for v in next(rows, [])]
        columns = source.columns.model_dump()
        if not columns["supplier"]:
            columns.pop("supplier")
        for name in columns.values():
            if header.count(name) != 1:
                raise ValueError(f"Expected exactly one '{name}' column.")
        positions = {key: header.index(name) for key, name in columns.items()}
        result = []
        for number, row in enumerate(islice(rows, MAX_ROWS + 1), 2):
            if number > MAX_ROWS + 1:
                raise ValueError(f"Report exceeds {MAX_ROWS} rows.")
            if not any(v.strip() for v in row):
                continue
            if len(row) > len(header) and any(row[len(header):]):
                raise ValueError(f"Row {number} has unexpected extra columns.")
            values = {key: row[pos] if pos < len(row) else "" for key, pos in positions.items()}
            values.setdefault("supplier", source.supplier)
            if any(len(v) > 256 or "\0" in v for v in values.values()):
                raise ValueError(f"Row {number} contains an invalid or oversized value.")
            if values["date"].strip() != day:
                raise ValueError(f"Row {number} expected {day}, found {values['date'] or 'no date'}.")
            if any(not values[k].strip() or values[k] != values[k].strip()
                   for k in ("sku", "location", "unit", "supplier") if k in positions):
                raise ValueError(f"Row {number} has a missing or untrimmed key, unit or supplier.")
            result.append({"row": number, **values})
        if not result:
            raise ValueError("No inventory rows found.")
        return result
    except (UnicodeError, csv.Error) as exc:
        raise ValueError("Unreadable CSV. Export as UTF-8 with comma separators.") from exc
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("Cannot read this workbook. Check the file and worksheet.") from exc


def _index(rows):
    result = defaultdict(list)
    for row in rows:
        result[row["sku"], row["location"]].append(row)
    return result


def _numeric_candidates(index, other):
    result = defaultdict(list)
    for sku, location in index.keys() - other.keys():
        if re.fullmatch("[0-9]+", sku):
            result[sku.lstrip("0") or "0", location].append((sku, location))
    return result


def compare(config: InventoryConfig, shop_rows: list[dict], warehouse_rows: list[dict],
            decisions: dict[str, Decision]) -> list[dict]:
    shop, warehouse = _index(shop_rows), _index(warehouse_rows)
    aliases = {}
    left, right = _numeric_candidates(shop, warehouse), _numeric_candidates(warehouse, shop)
    for key in left.keys() & right.keys():
        if len(left[key]) == len(right[key]) == 1:
            aliases[left[key][0]] = right[key][0]
    scope = digest(config.model_dump(exclude={"rules", "output_dir"}))
    used = set()
    findings = []
    for key in sorted((shop.keys() | warehouse.keys()) - set(aliases.values())):
        a, b = shop.get(key, []), warehouse.get(aliases.get(key, key), [])
        item = {"sku": key[0], "location": key[1], "shop": a, "warehouse": b,
                "status": "review", "rules": [], "reason": ""}
        findings.append(item)
        if not a or not b:
            item["reason"] = "Missing shop row" if not a else "Missing warehouse row"
            continue
        if any(len({(r["unit"], r["supplier"]) for r in group}) > 1 for group in (a, b)):
            item["reason"] = "Mixed units or suppliers under the same key"
            continue
        if any(not re.fullmatch(r"[0-9]{1,15}", r["quantity"].strip()) for r in a + b):
            item["reason"] = "Unknown quantity. Check blank, negative or non-integer values."
            continue
        identity = [[r[k] for k in ("sku", "location", "supplier", "unit")] for r in (a[0], b[0])]

        def confirm(kind: str, label: str) -> int:
            rule_id = digest([scope, identity, kind])
            choice = decisions.get(rule_id)
            value = choice.value if choice else config.rules.get(rule_id)
            if value is not None and (not 1 <= value <= 1_000_000 or (kind != "pack" and value != 1)):
                raise ValueError("Invalid inventory rule.")
            used.add(rule_id)
            item["rules"].append({"id": rule_id, "kind": kind, "label": label, "value": value,
                                  "remember": choice.remember if choice else rule_id in config.rules})
            if not value:
                item["reason"] = label
            return value or 0

        if key in aliases and not confirm("alias", f"Match {key[0]} with {b[0]['sku']}?"):
            continue
        if (len(a) > 1 or len(b) > 1) and not confirm("lots", "Sum these rows as separate lots?"):
            continue
        factor = 1
        if a[0]["unit"] != b[0]["unit"]:
            factor = confirm("pack", f"How many {a[0]['unit']} per {b[0]['unit']}?")
            if not factor:
                continue
        listed, stored = (sum(int(r["quantity"]) for r in group) for group in (a, b))
        available = stored * factor
        item["status"] = ("risk" if listed > 0 and available == 0 else
                          "match" if listed == available else "difference")
        item["reason"] = f"Shop {listed} vs warehouse {stored} × {factor} = {available} {a[0]['unit']}"
    if decisions.keys() - used:
        raise ValueError("The report changed. Review the current source rows before applying decisions.")
    return findings
