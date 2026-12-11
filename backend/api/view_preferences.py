"""Validation of stored view preferences (e.g. the OC-DFG layout options).

The backend stores these as opaque JSON objects: the frontend owns their
format, validates what it reads back and falls back to its defaults when an
entry is unusable. The backend only makes sure an entry is a JSON object (or
null) of bounded size, so one request cannot bloat a project or dashboard.
"""

import json

#: Upper bound of one stored preferences object, serialized.
MAX_PREFERENCES_BYTES = 16 * 1024

#: Upper bound of a stored filter. A filter is not a layout tweak: a variant or
#: value selection can list thousands of ids (process-area variant ids alone
#: are ~25 bytes each), so it gets a budget of its own.
MAX_FILTER_BYTES = 1024 * 1024

#: View-settings keys with a budget other than ``MAX_PREFERENCES_BYTES``.
#: ``global-filter`` must match ``GLOBAL_FILTER_KEY`` in ``project_bundle.py``.
_MAX_BYTES_BY_KEY = {"global-filter": MAX_FILTER_BYTES}

#: ``code`` of the 400 a too-large value gets, so the client can explain it.
TOO_LARGE = "too_large"


def max_bytes_for_key(key):
    """The size budget of one view-settings entry."""
    return _MAX_BYTES_BY_KEY.get(key, MAX_PREFERENCES_BYTES)


def preferences_problem(value, max_bytes=MAX_PREFERENCES_BYTES):
    """``(code, message)`` when ``value`` may not be stored, else ``(None, None)``.

    ``code`` is ``TOO_LARGE`` for an oversized value and ``"invalid"`` for
    anything that is not a JSON object.
    """
    if value is None:
        return None, None
    if not isinstance(value, dict):
        return "invalid", "must be a JSON object or null"
    try:
        size = len(json.dumps(value))
    except (TypeError, ValueError):
        return "invalid", "must be JSON"
    if size > max_bytes:
        return TOO_LARGE, f"is too large ({size} bytes, at most {max_bytes})"
    return None, None


def preferences_error(value, max_bytes=MAX_PREFERENCES_BYTES):
    """None when ``value`` may be stored, otherwise a message for a 400."""
    return preferences_problem(value, max_bytes)[1]


def clean_preferences(value):
    """``value`` if it may be stored, else None (= the defaults)."""
    return value if preferences_error(value) is None else None
