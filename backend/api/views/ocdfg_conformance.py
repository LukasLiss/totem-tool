"""OC-DFG conformance: check an event log against a stored OC-DFG asset.

``POST /api/files/<pk>/ocdfg_conformance/`` with ``{"asset_id": <int>}``.

The action lives on ``EventLogViewSet`` (mixed in from here) and follows the
OC alignments endpoints: the log is read under the per-file lock and the
global filter (``_filter_shadow``), the search runs afterwards without holding
the lock, and the computation is cancellable through the job API.

Method: Park, Adams & van der Aalst, *Conformance Checking and Performance
Analysis Using Object-Centric Directly-Follows Graphs*. See
docs/OCDFG_CONFORMANCE.md.
"""

from rest_framework import status
from rest_framework.decorators import action
from rest_framework.response import Response

from totem_lib.dfg.conformance import (
    AlignmentCancelled,
    OCDFGModelError,
    conformance_from_input,
    load_conformance_input,
    project_ocdfg_asset,
)

from ..jobs import JobCancelled, cancelled_response, job_scope
from ..models import EventLog, ProjectAsset
from ..serializers import OCDFGConformanceRequestSerializer
from ._filters import _parse_filter_params
from ._ocel_db import _filter_shadow, _with_ocel_db


class OCDFGConformanceActionsMixin:
    """``@action`` of ``EventLogViewSet`` for OC-DFG conformance checking."""

    @staticmethod
    def _resolve_ocdfg_asset(request, user_file, asset_id):
        """Load an OC-DFG asset of the log's project.

        Returns ``(asset, None)`` or ``(None, error_response)``. Each rung of
        the ladder has its own message so a client can tell "you cannot see
        this asset" from "this asset is the wrong kind".
        """
        try:
            asset = ProjectAsset.objects.get(pk=asset_id, project__users=request.user)
        except ProjectAsset.DoesNotExist:
            return None, Response(
                {"asset_id": "Model asset not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if asset.project_id != user_file.project_id:
            return None, Response(
                {"asset_id": "Model asset must belong to the event log project."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if asset.asset_type != ProjectAsset.AssetType.OCDFG:
            return None, Response(
                {"asset_id": "Model asset must have type OCDFG."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            project_ocdfg_asset(asset.content_json)
        except OCDFGModelError as exc:
            return None, Response(
                {"asset_id": f"Stored OC-DFG model is invalid: {exc}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return asset, None

    @action(detail=True, methods=["post"])
    def ocdfg_conformance(self, request, pk=None):
        """Check one stored OC-DFG asset against this event log."""
        request_serializer = OCDFGConformanceRequestSerializer(data=request.data)
        if not request_serializer.is_valid():
            return Response(
                request_serializer.errors, status=status.HTTP_400_BAD_REQUEST
            )

        try:
            user_file = self.get_queryset().get(pk=pk)
        except EventLog.DoesNotExist:
            return Response(
                {"error": "File not found"}, status=status.HTTP_404_NOT_FOUND
            )

        validated = request_serializer.validated_data
        asset, error = self._resolve_ocdfg_asset(
            request, user_file, validated["asset_id"]
        )
        if error is not None:
            return error

        # Conformance runs against the same view of the log the rest of the
        # tool shows: honor an active global filter. Parsed outside the
        # catch-all below so an unknown filter_rules_ref stays a 400.
        fp = _parse_filter_params(request)
        try:
            with job_scope(request, "OC-DFG conformance") as job:
                # Read the log under the per-file lock and the global filter...
                with _with_ocel_db(user_file, job) as db:
                    job.report(None, "Applying filters")
                    with _filter_shadow(db, fp):
                        data = load_conformance_input(
                            asset.content_json, db, progress=job.report
                        )
                # ...then search without holding it.
                result = conformance_from_input(
                    data,
                    max_objects=validated["max_objects"],
                    timeout_s=validated["timeout_s"],
                    should_cancel=lambda: job.cancelled,
                    progress=job.report,
                )
        except JobCancelled:
            return cancelled_response()
        except AlignmentCancelled:
            return cancelled_response()
        except OCDFGModelError as exc:
            return Response(
                {"asset_id": f"Stored OC-DFG model is invalid: {exc}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        except Exception as exc:
            return Response(
                {"error": f"Failed to calculate OC-DFG conformance: {exc}"},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        return Response(
            {
                "file_id": user_file.pk,
                "asset_id": asset.pk,
                "max_objects": validated["max_objects"],
                "timeout_s": validated["timeout_s"],
                **result.to_dict(),
            },
            status=status.HTTP_200_OK,
        )
