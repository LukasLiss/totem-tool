"""Start the OCPS backend with room for its deep pickles.

OCPS pickles long object chains (object model, simulation net, simulator);
with the default recursion limit and the 1 MB thread stacks of Windows its
saves fail on logs larger than its bundled example. Every ``pickle.dump`` in
this process therefore runs under a temporarily raised recursion limit, while
the global limit stays below 20000 so the retry loop in ``SimulationNet.save``
still runs. 255 MB is the largest thread stack Windows accepts and carries
pickle depths beyond 100000; loading needs no raised limit.

Usage (cwd = ``OCPS/backend``, which must be on ``PYTHONPATH``)::

    python ocps_server.py 5055
"""

import pickle
import sys
import threading

sys.setrecursionlimit(15000)
threading.stack_size(255 * 1024 * 1024)

DEEP_RECURSION_LIMIT = 500_000
_dump = pickle.dump


def _deep_dump(*args, **kwargs):
    limit = sys.getrecursionlimit()
    sys.setrecursionlimit(DEEP_RECURSION_LIMIT)
    try:
        return _dump(*args, **kwargs)
    finally:
        sys.setrecursionlimit(limit)


pickle.dump = _deep_dump

from app import app  # noqa: E402

if __name__ == "__main__":
    app.run(port=int(sys.argv[1]), threaded=True, use_reloader=False)
