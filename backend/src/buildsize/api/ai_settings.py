"""系统级 AI 配置只允许经运维单独授权的 Web 用户访问。"""

from typing import Any

from fastapi import APIRouter, Request, Response

from buildsize.api.dependencies import DB, Auth, mutation
from buildsize.api.rules import check_version
from buildsize.db.models import AISettings, AuditEvent, User
from buildsize.domain.errors import BuildSizeError
from buildsize.services import ai_model
from buildsize.services.ai_settings import Draft, candidate, cipher, view

router = APIRouter(prefix="/api/v1/settings/ai")


def settings(db: DB, actor: Auth, request: Request) -> AISettings:
    user = db.get(User, actor.user_id) if actor.user_id else None
    if not user or not user.can_manage_ai:
        raise BuildSizeError("NOT_FOUND", "资源不存在或无权访问")
    if request.method != "GET":
        mutation(request, actor)
    row = db.get(AISettings, 1, with_for_update=request.method == "PUT")
    assert row
    if request.method != "GET":
        check_version(request.headers.get("if-match"), row.version)
    return row


@router.get("")
def get_settings(db: DB, actor: Auth, request: Request, response: Response) -> dict[str, Any]:
    row = settings(db, actor, request)
    response.headers["ETag"] = f'"{row.version}"'
    return view(row, request.app.state.config)


@router.put("")
def save(draft: Draft, db: DB, actor: Auth, request: Request, response: Response) -> dict[str, Any]:
    row = settings(db, actor, request)
    config = request.app.state.config
    cfg = candidate(row, config, draft, testing=False)
    row.base_url, row.model = cfg.ai_base_url, cfg.ai_model
    row.key_ciphertext = (
        cipher(cfg, row.base_url).encrypt(cfg.ai_api_key.encode()).decode()
        if cfg.ai_api_key
        else None
    )
    row.enabled, row.automatic = draft.enabled, draft.automatic
    row.version += 1
    db.add(
        AuditEvent(
            actor=str(actor.user_id),
            action="ai.settings.update",
            object_id=str(row.version),
            request_id=request.state.request_id,
        )
    )
    response.headers["ETag"] = f'"{row.version}"'
    result = view(row, config)
    db.commit()
    return result


@router.post("/test")
def test_connection(draft: Draft, db: DB, actor: Auth, request: Request) -> dict[str, bool]:
    row = settings(db, actor, request)
    cfg = candidate(row, request.app.state.config, draft, testing=True)
    db.rollback()
    result = ai_model.complete(cfg, '连接测试。只返回 JSON 对象 {"ok":true}。', {})
    if result.get("ok") is not True:
        raise BuildSizeError("AI_RESPONSE", "模型未返回预期的 JSON 测试结果")
    return {"ok": True}
