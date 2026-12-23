"""比较级公共报告和用户私有问答。事务仅用于排队、读取和发布。"""

import re
import uuid
from typing import Any

from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from buildsize.config import Config
from buildsize.db.models import AIRequest, Comparison, Job, Outbox
from buildsize.domain.errors import BuildSizeError
from buildsize.services import ai_model, ai_settings
from buildsize.services.ai_evidence import evidence, model_facts
from buildsize.services.common import aware, fingerprint

PROMPT_VERSION = "3"


def _key(comparison_id: uuid.UUID, user_id: uuid.UUID | None, key: str) -> str:
    return fingerprint(["ai", str(comparison_id), str(user_id), key])


def enqueue(
    db: Session,
    comparison: Comparison,
    config: Config,
    key: str,
    question: str | None = None,
    user_id: uuid.UUID | None = None,
) -> Job:
    if comparison.status not in {"COMPARED", "NO_BASELINE"}:
        raise BuildSizeError("ANALYSIS_NOT_AVAILABLE", "请等待比较完成")
    if question and re.search(
        r"(?i)://|bearer\s|(?:token|password|secret|api[_-]?key)\s*[:=]|\b(?:sk-|bsi_)[\w-]{8,}",
        question,
    ):
        raise BuildSizeError("INVALID_REQUEST", "提问请去除网址、密钥或凭据")
    identity = _key(comparison.id, user_id, key)
    existing = db.scalar(select(Job).where(Job.idempotency_key == identity))
    if existing:
        previous = db.get(AIRequest, existing.id)
        if previous is None or previous.question != question:
            raise BuildSizeError("BUILD_IDENTITY_CONFLICT", "请求标识已用于其他问题")
        return existing
    active = db.scalar(
        select(Job)
        .join(AIRequest, AIRequest.job_id == Job.id)
        .where(
            AIRequest.comparison_id == comparison.id,
            AIRequest.user_id == user_id,
            Job.state.in_(["RUNNING", "QUEUED"]),
        )
    )
    if active:
        if question:
            raise BuildSizeError("ANALYSIS_NOT_AVAILABLE", "请等待上一条问题完成")
        return active
    job = Job(
        build_id=comparison.target_build_id,
        analysis_revision_id=comparison.target_revision_id,
        comparison_id=comparison.id,
        kind="ai",
        state="QUEUED",
        idempotency_key=identity,
    )
    db.add(job)
    db.flush()
    db.add(
        AIRequest(
            job_id=job.id,
            comparison_id=comparison.id,
            user_id=user_id,
            question=question,
            model=config.ai_model,
            settings_version=config.ai_settings_version,
        )
    )
    db.add(Outbox(job_id=job.id, payload={"job_id": str(job.id)}))
    return job


def view(request: AIRequest, job: Job) -> dict[str, Any]:
    return {
        "id": str(job.id),
        "state": job.state,
        "question": request.question,
        "model": request.model,
        "created_at": aware(job.created_at).isoformat(),
        "error_code": job.error_code,
        "result": request.result,
    }


def history(db: Session, comparison: Comparison, user_id: uuid.UUID) -> dict[str, Any]:
    query = (
        select(AIRequest, Job)
        .join(Job, Job.id == AIRequest.job_id)
        .where(AIRequest.comparison_id == comparison.id)
        .order_by(Job.created_at.desc(), Job.id.desc())
    )
    reports = query.where(AIRequest.question.is_(None))
    latest = db.execute(reports.limit(1)).first()
    successful = (
        latest
        if latest and latest[1].state == "SUCCEEDED"
        else db.execute(reports.where(Job.state == "SUCCEEDED").limit(1)).first()
    )
    questions = db.execute(query.where(AIRequest.user_id == user_id).limit(10)).all()
    return {
        "report": view(*successful) if successful else None,
        "generation": view(*latest) if latest and latest[1].state != "SUCCEEDED" else None,
        "messages": [view(*row) for row in reversed(questions)],
    }


def generate(engine: Engine, config: Config, job_id: uuid.UUID) -> dict[str, Any]:
    with Session(engine) as db:
        config = ai_settings.current(db, config)
        task = db.get(AIRequest, job_id)
        if (
            not task
            or task.model != config.ai_model
            or not config.ai_enabled
            or task.settings_version != config.ai_settings_version
        ):
            raise BuildSizeError("AI_DISABLED", "模型未配置或配置已变化")
        question = task.question
        job = db.get(Job, job_id)
        assert job is not None
        automatic = not question and job.idempotency_key == _key(
            task.comparison_id, None, "automatic"
        )
        history_turns = []
        if question:
            previous = db.scalars(
                select(AIRequest)
                .join(Job, Job.id == AIRequest.job_id)
                .where(
                    AIRequest.comparison_id == task.comparison_id,
                    AIRequest.user_id == task.user_id,
                    Job.state == "SUCCEEDED",
                )
                .order_by(Job.created_at.desc())
                .limit(3)
            ).all()
            for turn in reversed(previous):
                if turn.result:
                    history_turns.append(
                        {
                            "question": (turn.question or "")[:260],
                            "answer": " ".join(i["text"] for i in turn.result["items"])[:460],
                        }
                    )
        comparison_id = task.comparison_id
    selection = ai_model.plan(config, question, history_turns) if question else ai_model.Selection()
    with Session(engine) as db:
        if (
            question
            and ai_settings.current(db, config).ai_settings_version != task.settings_version
        ):
            raise BuildSizeError("AI_DISABLED", "模型配置已变化，请重新提问")
        comparison = db.get(Comparison, comparison_id)
        if comparison is None:
            raise BuildSizeError("ANALYSIS_NOT_AVAILABLE", "比较不可用")
        facts = evidence(db, comparison, selection)
        supplied = model_facts(facts)
        signature = fingerprint([PROMPT_VERSION, config.ai_base_url, config.ai_model, supplied])
        cached = None
        if automatic:
            # 手动重建同一对比也会产生新 ID。只复用输入完全一致的分析文本，证据链接重新绑定。
            previous_report = db.scalar(
                select(AIRequest)
                .join(Job, Job.id == AIRequest.job_id)
                .join(Comparison, Comparison.id == AIRequest.comparison_id)
                .where(
                    Comparison.project_id == comparison.project_id,
                    Comparison.base_revision_id == comparison.base_revision_id,
                    Comparison.target_revision_id == comparison.target_revision_id,
                    AIRequest.question.is_(None),
                    AIRequest.model == task.model,
                    Job.state == "SUCCEEDED",
                )
                .order_by(Job.created_at.desc())
                .limit(1)
            )
            if (
                previous_report
                and previous_report.result
                and previous_report.result.get("signature") == signature
            ):
                cached = previous_report.result
    if cached:
        items, omitted = cached["items"], cached["omitted"]
    else:
        items, omitted = ai_model.interpret(config, supplied, question, history_turns)
    citations = {n for item in items for n in item["evidence"]}
    return {
        "items": items,
        "evidence": [f for f in facts if f["id"] in citations],
        "selection": selection.model_dump(),
        "prompt_version": PROMPT_VERSION,
        "signature": signature,
        "cached": cached is not None,
        "evidence_count": len(supplied),
        "git_supplement": any(row.get("git_source") == "supplement" for row in supplied),
        "omitted": omitted,
    }
