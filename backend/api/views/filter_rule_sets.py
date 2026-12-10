"""Register a list of advanced filter rules and get a short key for it.

``POST /api/filter-rule-sets/`` with ``{"rules": [{"type", "params"}, …]}``
returns ``{"key": <sha256 hex>}``. Data requests can then carry
``filter_rules_ref=<key>`` instead of the rules themselves
(``_filters._parse_filter_params`` resolves it), which keeps their request
line short however many variants or values a filter selects. See
``FilterRuleSet``.

The key is the hash of the normalized rules, so registering the same filter
again returns the same key and stores nothing new.
"""

import hashlib
import json

from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from totem_lib.ocel import FilterRuleError, normalize_rule

from ..models import FilterRuleSet
from ..view_preferences import MAX_FILTER_BYTES, TOO_LARGE

#: More rules than any filter bar or local filter would ever hold.
MAX_RULES = 200


def canonical_rules_json(rules) -> str:
    return json.dumps(rules, sort_keys=True, separators=(",", ":"))


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def filter_rule_sets(request):
    raw = request.data.get("rules") if isinstance(request.data, dict) else None
    if not isinstance(raw, list) or not raw:
        return Response({"error": "rules must be a non-empty list"}, status=status.HTTP_400_BAD_REQUEST)
    if len(raw) > MAX_RULES:
        return Response({"error": f"at most {MAX_RULES} rules"}, status=status.HTTP_400_BAD_REQUEST)
    try:
        rules = [normalize_rule(rule) for rule in raw]
    except FilterRuleError as exc:
        return Response({"error": f"Invalid filter: {exc}"}, status=status.HTTP_400_BAD_REQUEST)

    canonical = canonical_rules_json(rules)
    if len(canonical) > MAX_FILTER_BYTES:
        return Response(
            {
                "error": (
                    f"The filter is too large ({len(canonical)} bytes, at most "
                    f"{MAX_FILTER_BYTES}): too many variants or values are selected."
                ),
                "code": TOO_LARGE,
                "max_bytes": MAX_FILTER_BYTES,
            },
            status=status.HTTP_400_BAD_REQUEST,
        )
    key = hashlib.sha256(canonical.encode()).hexdigest()
    FilterRuleSet.objects.get_or_create(user=request.user, key=key, defaults={"rules": rules})
    return Response({"key": key}, status=status.HTTP_200_OK)
