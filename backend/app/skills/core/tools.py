from __future__ import annotations

import ast
import json
import math
import operator
from datetime import datetime, timezone

from app.skills.core import system_controls

_BIN_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: lambda base, exponent: _bounded_pow(base, exponent),
}
_UNARY_OPS = {ast.UAdd: operator.pos, ast.USub: operator.neg}
_MATH_NAMES = {key: value for key, value in math.__dict__.items() if not key.startswith("_")}


# Python integers grow without bound, so one short expression could otherwise
# occupy the whole process.
_MAX_POWER_BITS = 100_000
_MAX_COMBINATORIC = 10_000


def _bounded_pow(base, exponent):
    if isinstance(base, int) and isinstance(exponent, int) and exponent > 0:
        if base.bit_length() * exponent > _MAX_POWER_BITS and abs(base) > 1:
            raise ValueError("The result is too large to calculate exactly. Use a float, for example 9.0**9.")
    return base ** exponent


def _eval_math_node(node: ast.AST):
    if isinstance(node, ast.Expression):
        return _eval_math_node(node.body)
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return node.value
    if isinstance(node, ast.BinOp) and type(node.op) in _BIN_OPS:
        return _BIN_OPS[type(node.op)](_eval_math_node(node.left), _eval_math_node(node.right))
    if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY_OPS:
        return _UNARY_OPS[type(node.op)](_eval_math_node(node.operand))
    if isinstance(node, ast.Name) and node.id in _MATH_NAMES and isinstance(_MATH_NAMES[node.id], (int, float)):
        return _MATH_NAMES[node.id]
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in _MATH_NAMES:
        fn = _MATH_NAMES[node.func.id]
        if not callable(fn):
            raise ValueError(f"'{node.func.id}' is not callable")
        if node.keywords:
            raise ValueError(f"Keyword arguments are not supported; pass {node.func.id}() arguments by position.")
        args = [_eval_math_node(arg) for arg in node.args]
        # The last argument sets the work: factorial(n), comb(n, k), perm(n, k).
        if node.func.id in {"factorial", "comb", "perm"} and args and args[-1] > _MAX_COMBINATORIC:
            raise ValueError(f"{node.func.id}() is limited to {_MAX_COMBINATORIC}.")
        return fn(*args)
    raise ValueError(f"Unsupported expression: {ast.dump(node, include_attributes=False)}")


def _calculator(expression: str) -> str:
    try:
        result = _eval_math_node(ast.parse(expression, mode="eval"))
        return str(result)
    except Exception as exc:
        return json.dumps({"status": "error", "error": f"Could not evaluate the expression: {exc}"}, ensure_ascii=False)


def _datetime_tool() -> str:
    from app.agent.scheduler import local_timezone_name

    local_now = datetime.now().astimezone()
    utc_now = datetime.now(timezone.utc)
    return json.dumps(
        {
            "local": local_now.isoformat(),
            # Scheduled tasks take an IANA name; Windows itself reports its own names.
            "timezone": local_timezone_name() or local_now.tzname(),
            "utc": utc_now.isoformat(),
            "epoch_seconds": int(local_now.timestamp()),
        }
    )

def register_tools(registry, settings) -> None:
    registry.extend(
        [
            {
                "name": "calculator",
                "description": "Evaluate a mathematical expression.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "expression": {
                            "type": "string",
                            "description": "Python-compatible math expression.",
                        }
                    },
                    "required": ["expression"],
                },
                "callable": _calculator,
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            },
            {
                "name": "datetime",
                "description": "Get the current date and time.",
                "parameters": {"type": "object", "properties": {}, "required": []},
                "callable": _datetime_tool,
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            },
            {
                "name": "system_volume",
                "description": "Get or adjust the Windows master output volume.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "action": {
                            "type": "string",
                            "enum": ["get", "set", "increase", "decrease", "mute", "unmute", "toggle_mute"],
                            "default": "get",
                        },
                        "level": {"type": "integer", "default": 50, "description": "Target level from 0 to 100 for set."},
                        "step": {"type": "integer", "default": 5, "description": "Adjustment size from 1 to 100."},
                    },
                    "required": [],
                },
                "callable": system_controls.system_volume,
                "domain": "desktop",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
                "metadata": {"parallel_safe": False, "resource_locks": ["system_audio"], "mutates_state": True, "risk_level": "medium"},
            },
            {
                "name": "screen_brightness",
                "description": "Get or adjust the Windows display brightness when the monitor exposes WMI brightness controls.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "action": {
                            "type": "string",
                            "enum": ["get", "set", "increase", "decrease"],
                            "default": "get",
                        },
                        "level": {"type": "integer", "default": 50, "description": "Target brightness from 0 to 100 for set."},
                        "step": {"type": "integer", "default": 10, "description": "Adjustment size from 1 to 100."},
                    },
                    "required": [],
                },
                "callable": system_controls.screen_brightness,
                "domain": "desktop",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
                "metadata": {"parallel_safe": False, "resource_locks": ["display_brightness"], "mutates_state": True, "risk_level": "medium"},
            },
            {
                "name": "desktop_configuration",
                "description": "Open common Windows Settings pages for display, sound, network, Bluetooth, power, notifications, apps, privacy, and date/time configuration.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "action": {"type": "string", "enum": ["open", "list_pages"], "default": "open"},
                        "page": {
                            "type": "string",
                            "enum": sorted(system_controls._SETTINGS_PAGES),
                            "default": "settings",
                        },
                    },
                    "required": [],
                },
                "callable": system_controls.desktop_configuration,
                "domain": "desktop",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
                "metadata": {"parallel_safe": False, "resource_locks": ["desktop"], "mutates_state": True, "risk_level": "low"},
            },
        ]
    )
