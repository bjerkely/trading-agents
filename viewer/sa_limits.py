"""US/Eastern wall-clock helpers and the SA council run limits.

Rules (shared by every user):

* At most ``daily_limit`` new council runs per calendar date in US/Eastern.
  Failed runs never consume a slot; cached responses are not runs at all.
* The first run of the day may start any time.  A second (or later) run only
  unlocks after the US market close (16:00 ET by default) so it can debate the
  completed session.
* At most ``session_limit`` runs per analyzed ``as_of`` session, so a closed
  session cannot be re-run on every following day.

The module is deliberately clock-injectable: tests pass a fixed ``datetime``
and never depend on the host timezone.
"""

from __future__ import annotations

import time
from datetime import datetime, time as dtime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

try:  # Linux ships tzdata; fall back to a fixed offset if it is missing.
    ET = ZoneInfo("America/New_York")
except ZoneInfoNotFoundError:  # pragma: no cover - unusual containers only
    ET = timezone(timedelta(hours=-5), "ET")

DEFAULT_DAILY_LIMIT = 2
DEFAULT_SESSION_LIMIT = 2
DEFAULT_CLOSE_HOUR = 16


def et_now(clock=None) -> datetime:
    """Current US/Eastern time from an optional epoch-seconds clock."""
    stamp = clock() if callable(clock) else (clock if clock is not None else time.time())
    return datetime.fromtimestamp(float(stamp), tz=timezone.utc).astimezone(ET)


def et_midnight(now: datetime) -> datetime:
    return datetime.combine(now.date(), dtime(0, 0), tzinfo=ET)


def et_close(now: datetime, close_hour: int = DEFAULT_CLOSE_HOUR) -> datetime:
    return datetime.combine(now.date(), dtime(int(close_hour), 0), tzinfo=ET)


def et_day_start(now: datetime) -> float:
    """Epoch seconds of ET midnight for the given day (DST-safe)."""
    return et_midnight(now).timestamp()


def iso_utc(moment: datetime | None) -> str | None:
    if moment is None:
        return None
    return moment.astimezone(timezone.utc).isoformat(timespec="seconds")


def evaluate_limits(
    now: datetime,
    used_today: int,
    used_session: int,
    daily_limit: int = DEFAULT_DAILY_LIMIT,
    session_limit: int = DEFAULT_SESSION_LIMIT,
    close_hour: int = DEFAULT_CLOSE_HOUR,
) -> dict:
    """Return the shared limit state plus a UI-friendly explanation."""
    close = et_close(now, close_hour)
    close_passed = now >= close
    can_start = True
    reason: str | None = None
    next_unlock: datetime | None = None

    if used_today >= daily_limit:
        can_start = False
        reason = "daily"
        next_unlock = et_midnight(now) + timedelta(days=1)
    elif used_session >= session_limit:
        can_start = False
        reason = "session"
    elif used_today >= 1 and not close_passed:
        can_start = False
        reason = "close"
        next_unlock = close

    return {
        "usedToday": int(used_today),
        "dailyLimit": int(daily_limit),
        "usedForSession": int(used_session),
        "sessionLimit": int(session_limit),
        "canStart": can_start,
        "reason": reason,
        "etDate": now.date().isoformat(),
        "etNow": iso_utc(now),
        "closeAt": iso_utc(close),
        "closePassed": close_passed,
        "nextUnlockAt": iso_utc(next_unlock),
    }


def describe_limits(limits: dict) -> str:
    """One short sentence for banners and button tooltips."""
    reason = limits.get("reason")
    if limits.get("canStart"):
        left = max(0, int(limits.get("dailyLimit", 2)) - int(limits.get("usedToday", 0)))
        if left == 0:
            return "Council unavailable"
        return f"{left} council run{'s' if left != 1 else ''} left today"
    if reason == "daily":
        return "Both council runs for today are used"
    if reason == "session":
        return "This session already has two council runs"
    if reason == "close":
        return "Second run unlocks after the US market close (16:00 ET)"
    return "Council unavailable"
