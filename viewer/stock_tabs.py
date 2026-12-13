"""Stocks-tab visibility registry.

Every ``data-stocktab`` button in the Stocks view is registered here. Admins
always see every tab; these modes decide which tabs public users get. The
Dashboard tab stays public because it is the fallback when a hidden tab is
selected (deep link, restored state, or an admin flipping a mode mid-session).
"""

from __future__ import annotations

MODES = ("admin", "public")
LOCKED_PUBLIC = frozenset({"dashboard"})
GROUPS = {
    "overview": "Overview",
    "signals": "Signal families",
    "cammo": "Cammo",
    "systems": "Systems",
}

TABS = (
    {"id": "dashboard", "label": "Dashboard", "group": "overview",
     "description": "Universe breadth, distributions and the signal overview"},
    {"id": "twenty", "label": "20% Study", "group": "overview",
     "description": "Stocks that moved at least 20% over the selected horizon"},
    {"id": "roc", "label": "ROC", "group": "signals",
     "description": "RSI_ROC momentum ranking"},
    {"id": "pocket", "label": "Pocket Pivot", "group": "signals",
     "description": "Pocket pivots by 10/25/65/100/200-bar lookback"},
    {"id": "rs", "label": "RS", "group": "signals",
     "description": "Relative-strength rating"},
    {"id": "macd", "label": "MACD", "group": "signals",
     "description": "MACD alerts"},
)

TAB_BY_ID = {item["id"]: item for item in TABS}
TAB_IDS = tuple(item["id"] for item in TABS)
DEFAULT_MODES = {item["id"]: "public" for item in TABS}



def tab_rows(overrides: dict[str, str] | None = None) -> list[dict]:
    """Registry rows merged with the saved overrides (admin desk payload)."""
    overrides = overrides or {}
    out: list[dict] = []
    for item in TABS:
        row = dict(item)
        mode = overrides.get(item["id"]) or DEFAULT_MODES[item["id"]]
        if item["id"] in LOCKED_PUBLIC:
            mode = "public"
        row["mode"] = mode
        row["locked"] = item["id"] in LOCKED_PUBLIC
        row["groupLabel"] = GROUPS.get(item["group"], item["group"])
        out.append(row)
    return out


def mode_by_tab(overrides: dict[str, str] | None = None) -> dict[str, str]:
    return {row["id"]: row["mode"] for row in tab_rows(overrides)}


def validate_tab(tab: str, mode: str) -> None:
    if tab not in TAB_BY_ID:
        raise ValueError(f"unknown stocks tab: {tab}")
    if mode not in MODES:
        raise ValueError("mode must be admin or public")
    if tab in LOCKED_PUBLIC and mode != "public":
        raise ValueError(f"{tab} must stay public")


def allowed_tabs(user: dict, overrides: dict[str, str] | None = None) -> list[str]:
    """Tab ids this user may open. Admins always get every tab."""
    if user.get("role") == "admin":
        return list(TAB_IDS)
    modes = mode_by_tab(overrides)
    return [tab for tab in TAB_IDS if modes.get(tab) == "public"]


def is_tab_allowed(user: dict, tab: str,
                   overrides: dict[str, str] | None = None) -> bool:
    if user.get("role") == "admin":
        return True
    if tab not in TAB_BY_ID:
        return False
    return mode_by_tab(overrides).get(tab) == "public"
