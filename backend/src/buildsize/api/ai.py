"""比较页的只读证据、AI 报告和个人对话。"""

import uuid
from typing import Any

from fastapi import APIRouter, Header, Request
from pydantic import Field

from buildsize.api.builds import comparison_access, idempotency
from buildsize.api.dependencies import DB, Auth, mutation
from buildsize.auth.service import project_access
from buildsize.db.models import Comparison, Project
from buildsize.domain.contracts import Contract
from buildsize.domain.errors import BuildSizeError
from buildsize.services import ai, ai_settings
from buildsize.services.ai_evidence import evidence
from buildsize.services.ai_model import Selection
from buildsize.services.builds import audit

router = APIRouter(prefix="/api/v1/comparisons/{comparison_id}/ai")


class Prompt(Contract):
    question: str | None = Field(default=None, min_length=1, max_length=1000)


def access(db: DB, actor: Auth, comparison_id: uuid.UUID) -> Comparison:
    if actor.user_id is None:
        raise BuildSizeError("NOT_FOUND", "资源不存在或无权访问")
    comparison = comparison_access(db, actor, comparison_id)
    if comparison.status not in {"COMPARED", "NO_BASELINE"}:
        raise BuildSizeError("ANALYSIS_NOT_AVAILABLE", "请等待比较完成")
    return comparison


@router.get("")
def report(comparison_id: uuid.UUID, actor: Auth, db: DB, request: Request) -> dict[str, Any]:
    comparison = access(db, actor, comparison_id)
    assert actor.user_id
    config = ai_settings.current(db, request.app.state.config)
    return {
        "enabled": config.ai_enabled,
        "model": config.ai_model or None,
        **ai.history(db, comparison, actor.user_id),
    }


@router.get("/evidence")
def facts(comparison_id: uuid.UUID, actor: Auth, db: DB) -> dict[str, Any]:
    comparison = access(db, actor, comparison_id)
    return {"items": evidence(db, comparison, Selection())}


@router.post("", status_code=202)
def submit(
    comparison_id: uuid.UUID,
    body: Prompt,
    actor: Auth,
    db: DB,
    request: Request,
    idempotency_key: str | None = Header(None),
) -> dict[str, Any]:
    comparison = access(db, actor, comparison_id)
    mutation(request, actor)
    config = ai_settings.current(db, request.app.state.config)
    question = body.question.strip() if body.question is not None else None
    if question == "":
        raise BuildSizeError("INVALID_REQUEST", "问题不能为空")
    if question is None:
        project = db.get(Project, comparison.project_id)
        assert project
        project_access(db, actor, project.key, admin=True)
    if not config.ai_enabled:
        raise BuildSizeError("AI_DISABLED", "未配置模型，仍可查阅本次比较证据")
    db.refresh(comparison, with_for_update=True)
    job = ai.enqueue(
        db,
        comparison,
        config,
        idempotency(idempotency_key),
        question,
        actor.user_id if question else None,
    )
    audit(
        db,
        actor,
        comparison.project_id,
        "ai.ask" if question else "ai.generate",
        job.id,
        request.state.request_id,
    )
    result = {"job_id": str(job.id), "state": job.state}
    db.commit()
    return result
