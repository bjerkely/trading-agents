"""Hardcoded accounts (viewer/users.json, gitignored) + legacy import CLI.

Format:
    {"<username>": {"password": "...", "role": "admin"|"user",
                    "workspace": "<shared key>",
                    "disabled": false,
                    "sections": ["sa", "runs", ...],
                    "share_analyses": "all"|"own"|["<username>", ...]}, ...}

Logins with the same ``workspace`` share watchlists, notes and the earnings
news archive; missing workspace defaults to the login name. ``sections``
limits which views a user may open (absent = all). ``share_analyses`` limits
whose analyses a user may read: "all" (default), "own", or an allowlist.
Passwords are compared with a constant-time compare; nothing is stored in git
(users.example.json serves as the template). Not internet-hardened - see docs.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import shutil
import sys
import tempfile
import threading
from pathlib import Path

USERS_FILE = Path(__file__).resolve().parent / "users.json"
ROLES = {"admin", "user"}
SECTION_KEYS = ("sa", "runs", "industries", "watchlists", "news")
SHARE_ALL = "all"
SHARE_OWN = "own"
USERNAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")
WORKSPACE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

# Serialises admin edits (read-modify-write) inside this process. The viewer
# runs one process; manual edits are still picked up on the next request.
_WRITE_LOCK = threading.Lock()


class UsersError(ValueError):
    """Invalid accounts file content or admin mutation."""


def _read_sections(value) -> list[str] | None:
    """Lenient read: unknown keys are dropped, None means all views."""
    if value is None:
        return None
    if isinstance(value, str):
        if value.strip().lower() in ("", SHARE_ALL):
            return None
        value = [value]
    if not isinstance(value, list):
        return None
    chosen: set[str] = set()
    for raw in value:
        key = str(raw).strip()
        if key == SHARE_ALL:
            return None
        if key in SECTION_KEYS:
            chosen.add(key)
    return [key for key in SECTION_KEYS if key in chosen]


def _read_share(value):
    """Lenient read: unknown values fall back to own-only, not all."""
    if value is None:
        return SHARE_ALL
    if isinstance(value, str):
        text = value.strip().lower()
        if text in ("", SHARE_ALL):
            return SHARE_ALL
        if text == SHARE_OWN:
            return SHARE_OWN
        return SHARE_OWN
    if isinstance(value, list):
        names: list[str] = []
        for raw in value:
            name = str(raw).strip()
            if name and name not in names:
                names.append(name)
        return names or SHARE_OWN
    return SHARE_OWN


def _sanitize(v: dict) -> dict:
    quota = v.get("quota_runs")
    if quota is None:
        quota = v.get("quota_runs_week")      # legacy key
    try:
        quota = int(quota) if quota is not None else None
    except (TypeError, ValueError):
        quota = None
    window = v.get("quota_window_hours")
    try:
        window = float(window) if window is not None else None
    except (TypeError, ValueError):
        window = None
    return {
        "password": str(v.get("password", "")),
        "role": v.get("role") if v.get("role") in ROLES else "user",
        "quota_runs": quota,
        "quota_window_hours": window,
        "workspace": str(v.get("workspace") or "").strip(),
        "disabled": bool(v.get("disabled")),
        "sections": _read_sections(v.get("sections")),
        "share_analyses": _read_share(v.get("share_analyses")),
    }


def load_users() -> dict[str, dict]:
    try:
        data = json.loads(USERS_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(data, dict):
        return {}
    users: dict[str, dict] = {}
    for username, value in data.items():
        if not isinstance(value, dict):
            continue
        entry = _sanitize(value)
        # Logins with the same workspace share watchlists and the earnings
        # archive. Default: each account is its own workspace.
        entry["workspace"] = entry["workspace"] or username
        users[username] = entry
    return users


def verify(username: str, password: str) -> dict | None:
    users = load_users()
    entry = users.get(username)
    if not entry or entry.get("disabled"):
        return None
    if not hmac.compare_digest(entry["password"], password):
        return None
    return {"username": username, "role": entry["role"],
            "workspace": entry["workspace"],
            "quota_runs": entry.get("quota_runs"),
            "quota_window_hours": entry.get("quota_window_hours"),
            "sections": entry.get("sections"),
            "share_analyses": entry.get("share_analyses", SHARE_ALL)}


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# --------------------------------------------------------------- admin writes


def _normalize_sections(value) -> list[str] | None:
    """Strict write validation: a list of known keys, or None for all."""
    if value is None:
        return None
    if isinstance(value, str):
        if value.strip().lower() in ("", SHARE_ALL):
            return None
        raise UsersError("sections must be a list")
    if not isinstance(value, list):
        raise UsersError("sections must be a list")
    chosen: set[str] = set()
    for raw in value:
        key = str(raw).strip()
        if key == SHARE_ALL:
            return None
        if key not in SECTION_KEYS:
            raise UsersError(f"unknown section: {key}")
        chosen.add(key)
    if not chosen:
        raise UsersError("at least one section is required")
    return [key for key in SECTION_KEYS if key in chosen]


def _normalize_share(value, usernames: set[str]) -> str | list[str]:
    if value is None:
        return SHARE_ALL
    if isinstance(value, str):
        text = value.strip().lower()
        if text in ("", SHARE_ALL):
            return SHARE_ALL
        if text == SHARE_OWN:
            return SHARE_OWN
        raise UsersError("share_analyses must be all, own or a list of users")
    if not isinstance(value, list):
        raise UsersError("share_analyses must be all, own or a list of users")
    names: list[str] = []
    for raw in value:
        name = str(raw).strip()
        if not name or name not in usernames:
            continue                          # prune stale references
        if name not in names:
            names.append(name)
    return names or SHARE_OWN


def _normalize_users(data: dict) -> dict[str, dict]:
    if not isinstance(data, dict) or not data:
        raise UsersError("accounts file must contain at least one account")
    usernames = set(data)
    normalized: dict[str, dict] = {}
    for username, value in data.items():
        name = str(username).strip()
        if not USERNAME_RE.match(name):
            raise UsersError(f"invalid username: {username!r}")
        if not isinstance(value, dict):
            raise UsersError(f"account {name}: entry must be an object")
        password = value.get("password")
        if not isinstance(password, str) or not password:
            raise UsersError(f"account {name}: password is required")
        role = value.get("role", "user")
        if role not in ROLES:
            raise UsersError(f"account {name}: invalid role")
        workspace = str(value.get("workspace") or "").strip() or name
        if not WORKSPACE_RE.match(workspace):
            raise UsersError(f"account {name}: invalid workspace")
        quota = value.get("quota_runs")
        if quota in (None, ""):
            quota = None
        else:
            try:
                quota = int(quota)
            except (TypeError, ValueError):
                raise UsersError(f"account {name}: invalid quota_runs") from None
            if quota < 0:
                raise UsersError(f"account {name}: quota_runs must be >= 0")
        window = value.get("quota_window_hours")
        if window in (None, ""):
            window = None
        else:
            try:
                window = float(window)
            except (TypeError, ValueError):
                raise UsersError(f"account {name}: invalid quota_window_hours") from None
            if window <= 0:
                raise UsersError(f"account {name}: quota_window_hours must be > 0")
        normalized[name] = {
            "password": password,
            "role": role,
            "quota_runs": quota,
            "quota_window_hours": window,
            "workspace": workspace,
            "disabled": bool(value.get("disabled")),
            "sections": _normalize_sections(value.get("sections")),
            "share_analyses": _normalize_share(value.get("share_analyses"),
                                               usernames),
        }
    if not any(u["role"] == "admin" and not u["disabled"]
               for u in normalized.values()):
        raise UsersError("at least one enabled admin is required")
    return normalized


def _serialize(users: dict[str, dict]) -> dict:
    out: dict[str, dict] = {}
    for name, entry in users.items():
        item = {"password": entry["password"], "role": entry["role"]}
        if entry.get("workspace") and entry["workspace"] != name:
            item["workspace"] = entry["workspace"]
        if entry.get("quota_runs") is not None:
            item["quota_runs"] = entry["quota_runs"]
        if entry.get("quota_window_hours") is not None:
            item["quota_window_hours"] = entry["quota_window_hours"]
        if entry.get("sections") is not None:
            item["sections"] = entry["sections"]
        if entry.get("share_analyses") not in (None, SHARE_ALL):
            item["share_analyses"] = entry["share_analyses"]
        if entry.get("disabled"):
            item["disabled"] = True
        out[name] = item
    return out


def _read_raw() -> dict:
    try:
        data = json.loads(USERS_FILE.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise UsersError("accounts file not found") from None
    except OSError as exc:
        raise UsersError(f"cannot read accounts file: {exc}") from None
    except json.JSONDecodeError as exc:
        raise UsersError(f"accounts file is not valid JSON: {exc}") from None
    if not isinstance(data, dict):
        raise UsersError("accounts file must contain an object")
    return data


def _write_users(users: dict[str, dict]) -> None:
    payload = json.dumps(_serialize(users), indent=2) + "\n"
    parent = USERS_FILE.parent
    parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".users-", suffix=".json", dir=parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, USERS_FILE)
        try:
            dir_fd = os.open(parent, os.O_RDONLY)
        except OSError:
            dir_fd = None
        if dir_fd is not None:
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)
    finally:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass


def save_users(users: dict) -> dict[str, dict]:
    """Validate and atomically replace the accounts file."""
    normalized = _normalize_users(users)
    with _WRITE_LOCK:
        _write_users(normalized)
    return normalized


def update_users(callback):
    """Run ``callback(raw_dict)`` under the write lock, then persist.

    The callback may mutate ``raw`` in place and raise UsersError to abort.
    Validation and persistence happen only if it returns normally.
    """
    with _WRITE_LOCK:
        raw = _read_raw()
        result = callback(raw)
        normalized = _normalize_users(raw)
        _write_users(normalized)
        return result


def effective_sections(entry: dict) -> list[str]:
    """Views a sanitized account may open; admins always get everything."""
    if entry.get("role") == "admin":
        return list(SECTION_KEYS)
    sections = entry.get("sections")
    return list(sections) if sections is not None else list(SECTION_KEYS)


def merge_watchlists(source: str, target: str, data_root: Path,
                     delete_source: bool = False) -> int:
    """Merge source watchlists into a shared-workspace target."""
    from .db import Store

    store = Store(data_root / "app.db")
    try:
        report = store.merge_watchlists(source, target,
                                        delete_source=delete_source)
    finally:
        store.close()
    print(f"[users] merged {source} -> {target}: "
          f"{report['lists']} list(s), {report['items']} item(s)")
    if delete_source:
        print(f"[users] removed source rows for {source}")
    return 0


def import_legacy(username: str, src: Path, data_root: Path) -> int:
    """Copy a pre-multiuser runtime data dir into a user's per-user root."""
    dst = data_root / "users" / username / "data"
    if not src.exists():
        print(f"[users] source not found: {src}", file=sys.stderr)
        return 1
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.exists():
        print(f"[users] already imported: {dst}", file=sys.stderr)
        return 1
    shutil.copytree(src, dst)
    print(f"[users] imported {src} -> {dst}")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap_args = sys.argv[1:] if argv is None else argv
    if len(ap_args) >= 3 and ap_args[0] == "import-legacy":
        return import_legacy(ap_args[1], Path(ap_args[2]),
                             Path(__file__).resolve().parent.parent / "data")
    if len(ap_args) >= 4 and ap_args[0] == "merge-watchlists":
        source, target = ap_args[1], ap_args[2]
        delete_source = "--delete-source" in ap_args[3:]
        return merge_watchlists(
            source, target,
            Path(__file__).resolve().parent.parent / "data",
            delete_source=delete_source)
    print("usage: python -m viewer.users import-legacy <username> <runtime-data-src>\n"
          "       python -m viewer.users merge-watchlists <source> <target> "
          "[--delete-source]", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
