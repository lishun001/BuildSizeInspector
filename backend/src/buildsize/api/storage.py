"""仅 Web 成员可读项目空间，仅管理员可预览和应用清理计划。"""

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Request
from pydantic import Field

from buildsize.api.builds import storage_for
from buildsize.api.dependencies import DB, Auth, mutation
from buildsize.auth.service import project_access
from buildsize.domain.contracts import ByteCount, Contract, RunId, Timestamp
from buildsize.domain.errors import BuildSizeError
from buildsize.services.project_storage import cleanup, usage

router = APIRouter(prefix="/api/v1/projects/{key}/storage")


class OldApks(Contract):
    scope: Literal["old_apks"]
    days: Annotated[int, Field(ge=1, le=36500)]


class Retention(Contract):
    scope: Literal["retention"]


class DiskUsage(Contract):
    total_bytes: ByteCount
    apk_bytes: ByteCount
    marked_bytes: ByteCount
    file_count: ByteCount
    missing_count: ByteCount
    next_cleanup_at: Timestamp | None


class PlannedBuild(Contract):
    build_id: RunId
    build_number: str
    variant: str


class CleanupSummary(Contract):
    plan_id: RunId
    missing_count: ByteCount
    mark_bytes: ByteCount
    delete_bytes: ByteCount
    mark_blobs: int
    delete_blobs: int
    expire_artifacts: int
    expire_uploads: int
    expire_indices: int
    cancel_marks: int
    builds: list[PlannedBuild]
    build_count: int


@router.get("", response_model=DiskUsage)
def project_usage(key: str, actor: Auth, db: DB, request: Request) -> dict[str, Any]:
    if actor.user_id is None:
        raise BuildSizeError("NOT_FOUND", "资源不存在或无权访问")
    return usage(db, project_access(db, actor, key), storage_for(request))


@router.post("/preview", response_model=CleanupSummary)
def preview(
    key: str, body: OldApks | Retention, actor: Auth, db: DB, request: Request
) -> dict[str, Any]:
    return run_cleanup(key, body, actor, db, request, None)


@router.post("/apply/{plan_id}", response_model=CleanupSummary)
def apply(
    key: str, plan_id: uuid.UUID, body: OldApks | Retention, actor: Auth, db: DB, request: Request
) -> dict[str, Any]:
    return run_cleanup(key, body, actor, db, request, plan_id)


def run_cleanup(
    key: str,
    body: OldApks | Retention,
    actor: Auth,
    db: DB,
    request: Request,
    plan_id: uuid.UUID | None,
) -> dict[str, Any]:
    mutation(request, actor)
    project = project_access(db, actor, key, admin=True)
    result = cleanup(
        db,
        project,
        request.app.state.config,
        storage_for(request),
        str(actor.user_id),
        request.state.request_id,
        body.days if isinstance(body, OldApks) else None,
        plan_id,
    )
    db.commit()
    return result
