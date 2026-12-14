"""项目原始产物按实际文件长度去重计量。预览只返回数量、大小和有限的构建明细。"""

import uuid
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from buildsize.config import Config
from buildsize.db.models import ArtifactBlob, AuditEvent, Build, BuildArtifact, Project
from buildsize.domain.errors import BuildSizeError
from buildsize.services.common import aware, fingerprint, now
from buildsize.services.retention import GC_GRACE, apply_plan, check_blob_key, plan
from buildsize.storage.local import BlobStorage


def file_size(storage: BlobStorage, blob: ArtifactBlob) -> int | None:
    check_blob_key(blob)
    try:
        with storage.read_path(blob.storage_key) as path:
            return path.stat().st_size
    except BuildSizeError as exc:
        if exc.code != "BLOB_UNAVAILABLE":
            raise
        return None


def usage(db: Session, project: Project, storage: BlobStorage) -> dict[str, Any]:
    apks = (
        select(BuildArtifact.blob_id)
        .join(Build)
        .where(Build.project_id == project.id, BuildArtifact.role == "apk")
    )
    query = (
        select(ArtifactBlob, ArtifactBlob.id.in_(apks))
        .where(ArtifactBlob.project_id == project.id, ArtifactBlob.deleted_at.is_(None))
        .execution_options(yield_per=500)
    )
    total = apk = marked = count = missing = 0
    earliest: datetime | None = None
    for blob, is_apk in db.execute(query):
        size = file_size(storage, blob)
        if size is None:
            missing += 1
            continue
        total += size
        count += 1
        if is_apk:
            apk += size
        if blob.gc_marked_at:
            marked += size
            deadline = aware(blob.gc_marked_at) + GC_GRACE
            earliest = min(earliest, deadline) if earliest else deadline
    return {
        "total_bytes": total,
        "apk_bytes": apk,
        "marked_bytes": marked,
        "file_count": count,
        "missing_count": missing,
        "next_cleanup_at": earliest.isoformat() if earliest else None,
    }


def summary(
    db: Session, project: Project, storage: BlobStorage, value: dict[str, Any]
) -> dict[str, Any]:
    marks = set(value["mark_blobs"])
    deletes = set(value["delete_blobs"])
    affected = set(value["expire_artifacts"])
    mark_bytes = delete_bytes = missing = 0
    targets = marks | deletes
    if targets:
        query = select(ArtifactBlob).where(ArtifactBlob.project_id == project.id)
        for blob in db.scalars(query.execution_options(yield_per=500)):
            if str(blob.id) not in targets:
                continue
            size = file_size(storage, blob)
            if size is None:
                missing += 1
                marks.discard(str(blob.id))
                deletes.discard(str(blob.id))
            elif str(blob.id) in marks:
                mark_bytes += size
            else:
                delete_bytes += size
    builds: list[dict[str, str]] = []
    seen = set()
    if affected or targets:
        rows = db.execute(
            select(
                Build.id,
                Build.ci_build_number,
                Build.variant,
                BuildArtifact.id,
                BuildArtifact.blob_id,
            )
            .join(BuildArtifact)
            .where(Build.project_id == project.id)
            .order_by(Build.created_at, Build.id, BuildArtifact.id)
            .execution_options(yield_per=500)
        )
        for bid, number, variant, aid, blob_id in rows:
            if bid not in seen and (str(aid) in affected or str(blob_id) in targets):
                seen.add(bid)
                if len(builds) < 20:
                    builds.append(
                        {"build_id": str(bid), "build_number": number, "variant": variant}
                    )
    return {
        **{
            key: len(value[key])
            for key in (
                "expire_artifacts",
                "expire_indices",
                "expire_uploads",
                "cancel_marks",
            )
        },
        "mark_blobs": len(marks),
        "delete_blobs": len(deletes),
        "missing_count": missing,
        "mark_bytes": mark_bytes,
        "delete_bytes": delete_bytes,
        "builds": builds,
        "build_count": len(seen),
    }


def cleanup(
    db: Session,
    project: Project,
    config: Config,
    storage: BlobStorage,
    actor: str,
    request_id: str,
    old_apk_days: int | None,
    plan_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    db.refresh(project, with_for_update=True)
    at = now()
    preview = None
    if plan_id is not None:
        preview = db.scalar(
            select(AuditEvent).where(
                AuditEvent.id == plan_id,
                AuditEvent.project_id == project.id,
                AuditEvent.actor == actor,
                AuditEvent.action == "retention.plan",
            )
        )
        if preview is None:
            raise BuildSizeError("NOT_FOUND", "清理预览不存在或无权访问")
        at = aware(preview.created_at)
        if at > now() or at < now() - timedelta(hours=24):
            raise BuildSizeError("RETENTION_PLAN_EXPIRED", "清理预览已过期，请重新预览")
    value = plan(db, config, project, at, old_apk_days=old_apk_days)
    result = summary(db, project, storage, value)
    digest = fingerprint([value["plan_sha256"], result])
    if preview:
        if digest != preview.object_id:
            raise BuildSizeError(
                "RETENTION_PLAN_CHANGED", "清理范围、文件或保护状态已变化，请重新预览"
            )
        apply_plan(db, storage, value)
    event = AuditEvent(
        project_id=project.id,
        actor=actor,
        request_id=request_id,
        action="retention.apply" if preview else "retention.plan",
        object_id=digest,
        created_at=now() if preview else at,
    )
    db.add(event)
    db.flush()
    return {**result, "plan_id": str(plan_id or event.id)}
