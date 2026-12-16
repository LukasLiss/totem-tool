import glob
import os

from django.db.models.signals import post_delete
from django.dispatch import receiver
from .examples import is_shared_example_log
from .models import EventLog, OcelEditorSession


@receiver(post_delete, sender=EventLog)
def delete_eventlog_file(sender, instance, **kwargs):
    """Automatically delete file from filesystem when EventLog is deleted."""
    # A shared example log belongs to every user's copy of that example.
    if instance.file and not is_shared_example_log(instance.file.name):
        instance.file.delete(save=False)

    # Cache invalidation is handled by versioned keys (see cache_utils.make_cache_key):
    # a deleted log's PK is never reused, so its cached entries can never be served
    # again and are reclaimed by MAX_ENTRIES culling. No explicit purge needed.

    # Evict the DuckDB connection from the process-local registry so stale
    # handles don't linger after the underlying file is gone.
    from .views._ocel_db import (
        _OCEL_DB_REGISTRY,
        _OCEL_DB_REGISTRY_LOCK,
        _OCEL_OBJECT_TYPES_REGISTRY,
    )
    pk = int(instance.pk)
    with _OCEL_DB_REGISTRY_LOCK:
        db = _OCEL_DB_REGISTRY.pop(pk, None)
        _OCEL_OBJECT_TYPES_REGISTRY.pop(pk, None)
    if db is not None:
        # Take the per-file lock so we never close the connection underneath
        # an algorithm that is still running a query on it (DuckDB can abort
        # the whole process in that case rather than raising).
        lock = getattr(db, "lock", None)
        try:
            if lock is not None:
                with lock:
                    db.conn.close()
            else:
                db.conn.close()
        except Exception:
            pass


@receiver(post_delete, sender=OcelEditorSession)
def delete_editor_session_files(sender, instance, **kwargs):
    """Remove the working copy (and any export scratch files) of a session."""
    pattern = os.path.join(instance.working_dir, f"{instance.id}*")
    for path in glob.glob(pattern):
        try:
            os.remove(path)
        except OSError:
            pass
