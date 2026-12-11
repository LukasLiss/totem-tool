def _canonical_key(marker_group):
    """
    Order-independent sort key for a MarkerGroup, used to break ties between
    equally frequent groups: fewer markers first, then the sorted marker
    content (related activity, object type, cardinalities), then the marker
    keys. Two groups that compare equal under this key are equal groups.
    """
    markers = marker_group.markers
    content = sorted(
        (m.related_activity, m.object_type, m.min_count, m.max_count) for m in markers
    )
    keyed = sorted(
        (m.related_activity, m.object_type, m.min_count, m.max_count, m.marker_key)
        for m in markers
    )
    return (len(markers), content, keyed)


def filter4(input_marker_groups, output_marker_groups, threshold, activity_count):
    """
    Filters input_marker_groups and output_marker_groups by relative support, then
    recursively keeps only those MarkerGroups that remain connected.

    Every marker of a kept group that would otherwise be left without a
    counterpart is repaired by adding the most frequent compatible group of the
    related activity. Equally frequent candidates are resolved by a canonical
    key (see ``_canonical_key``), so the result is independent of the order of
    the input lists (e.g. after a JSON round trip).

    Parameters
    ----------
    input_marker_groups : Dict[str, List[OCCausalNet.MarkerGroup]]
        Input marker groups of the activities
    output_marker_groups : Dict[str, List[OCCausalNet.MarkerGroup]]
        Output marker groups of the activities
    threshold : float
        Minimum relative support = support_count / activity_count[activity]
    activity_count : Dict[str,int]
        Absolute frequency of each activity in the event log.

    Returns
    -------
    Tuple[
        Dict[str, List[OCCausalNet.MarkerGroup]],
        Dict[str, List[OCCausalNet.MarkerGroup]]
    ]
        (filtered_input_marker_groups, filtered_output_marker_groups)
    """

    def filterByTreshold(marker_groups, activity):
        """
        Filters a list of MarkerGroups by relative support.

        Parameters
        ----------
        marker_groups : List[OCCausalNet.MarkerGroup]
            The MarkerGroups to filter.
        activity : str
            Activity name whose frequency is used for relative support.

        Returns
        -------
        List[OCCausalNet.MarkerGroup]
            Those groups whose support_count / activity_count[activity] > threshold.
        """
        filteredMarkerGroups = [
            marker_group
            for marker_group in marker_groups
            if marker_group.support_count / activity_count[activity] > threshold
        ]
        return filteredMarkerGroups

    def getMostFrequent(marker_groups):
        """
        Returns the most frequent MarkerGroup in the list.

        Ties in support_count are broken by ``_canonical_key`` (fewest markers
        first, then marker content), never by list position, so the result
        does not depend on the order in which the marker groups are stored.

        Parameters
        ----------
        marker_groups : List[OCCausalNet.MarkerGroup]
            List of marker groups to examine.

        Returns
        -------
        OCCausalNet.MarkerGroup
            The one with the highest support_count.
        """
        if not marker_groups:
            raise Exception(
                "Invalid marker groups provided for some activity. Error: no candidate marker group"
            )
        return min(
            marker_groups,
            key=lambda marker_group: (-marker_group.support_count, _canonical_key(marker_group)),
        )

    def counterpart(marker_group, activity, side):
        """
        Yields, per marker of *marker_group* (a group of *activity* on *side*,
        "output" or "input"), the related activity and its most frequent group
        on the opposite side that holds a marker back to *activity* for the
        same object type. Related activities without groups on that side (the
        synthetic START_/END_ activities) are skipped.
        """
        other_groups = input_marker_groups if side == "output" else output_marker_groups
        for marker in marker_group.markers:
            related = marker.related_activity
            if related in other_groups:
                key = (side, related, activity, marker.object_type)
                if key not in best_counterpart:
                    candidates = [
                        x
                        for x in other_groups[related]
                        if (activity, marker.object_type)
                        in [(y.related_activity, y.object_type) for y in x.markers]
                    ]
                    best_counterpart[key] = getMostFrequent(candidates)
                yield best_counterpart[key], related

    # The counterpart depends only on the two activities, the object type and
    # the side, not on the marker group asking: computing it once per key
    # instead of once per marker took the filter on angular-github-commits
    # from minutes to seconds.
    best_counterpart = {}

    filtered = {
        "output": {act: [] for act in output_marker_groups.keys()},
        "input": {act: [] for act in input_marker_groups.keys()},
    }
    seen = {"output": set(), "input": set()}

    def add(marker_group, activity, side):
        """
        Keeps *marker_group* of *activity* on *side* and repairs its markers:
        every marker pulls in the most frequent counterpart group of its
        related activity on the other side, which in turn repairs its own
        markers, until nothing new is added.

        The traversal is depth-first like the recursive original (so the kept
        groups come out in the same order) but runs on an explicit stack: on
        large logs (windows-events) the repair chains are thousands of groups
        long and overflowed Python's recursion limit.
        """
        stack = []

        def keep(group, act, sd):
            if (act, group) in seen[sd]:
                return
            seen[sd].add((act, group))
            filtered[sd][act].append(group)
            stack.append((counterpart(group, act, sd), sd))

        keep(marker_group, activity, side)
        while stack:
            pending, sd = stack[-1]
            nxt = next(pending, None)
            if nxt is None:
                stack.pop()
                continue
            group, act = nxt
            keep(group, act, "input" if sd == "output" else "output")

    filtered_output_marker_groups = filtered["output"]
    filtered_input_marker_groups = filtered["input"]

    for act in filtered_output_marker_groups.keys():
        filteredMarkerGroups = filterByTreshold(output_marker_groups[act], act)
        for marker_group in filteredMarkerGroups:
            add(marker_group, act, "output")

    for act in filtered_input_marker_groups.keys():
        filteredMarkerGroups = filterByTreshold(input_marker_groups[act], act)
        for marker_group in filteredMarkerGroups:
            add(marker_group, act, "input")

    return filtered_input_marker_groups, filtered_output_marker_groups
