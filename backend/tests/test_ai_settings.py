"""独立系统权限、即时生效、受限出站及密钥保密。"""

import socket
import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_ai import enabled, sample
from test_pipeline import admin_login, run
from test_pipeline import pipeline as pipeline

from buildsize.db.models import AIRequest, AuditEvent, Job, User
from buildsize.domain.errors import BuildSizeError
from buildsize.services import ai_model

URL = "/api/v1/settings/ai"
BODY = {
    "base_url": "https://openrouter.ai/api/v1",
    "model": "demo/model",
    "enabled": True,
    "automatic": False,
}


def grant(h):
    with Session(h.engine) as db, db.begin():
        db.scalar(select(User).where(User.username == "admin")).can_manage_ai = True
    return {**admin_login(h), "If-Match": '"0"'}


def test_settings_privilege_and_no_key_disclosure(pipeline, monkeypatch):
    h = pipeline
    enabled(h)
    assert h.client.get(URL).status_code == 401
    for headers in [h.headers, admin_login(h, "viewer"), admin_login(h)]:
        assert h.client.get(URL, headers=headers).status_code == 404
        assert h.client.put(URL, headers=headers, json=BODY).status_code == 404
        assert h.client.post(URL + "/test", headers=headers, json=BODY).status_code == 404
    headers = grant(h)
    assert h.client.get("/api/v1/auth/me").json()["can_manage_ai"]
    original = h.client.get(URL)
    assert original.json()["key_configured"] and original.json()["automatic"]
    assert "fixture-token" not in original.text and "api_key" not in original.json()
    assert h.client.put(URL, json=BODY).status_code == 403
    assert h.client.post(URL + "/test", json=BODY).status_code == 403
    sent = []

    def respond(cfg, instruction, context):
        sent.append((cfg.ai_model, cfg.ai_api_key, cfg.ai_base_url, context))
        return {"ok": True}

    monkeypatch.setattr(ai_model, "complete", respond)
    monkeypatch.setattr(
        socket, "getaddrinfo", lambda *a, **k: [(0, 0, 0, "", ("93.184.216.34", 443))]
    )
    other = {**BODY, "base_url": "https://model.example.org/v1/"}
    for method, url in [(h.client.post, URL + "/test"), (h.client.put, URL)]:
        assert method(url, headers=headers, json=other).status_code == 422
    assert not sent
    draft = {**other, "api_key": "replacement-only"}
    test = h.client.post(URL + "/test", headers=headers, json=draft)
    assert test.status_code == 200 and "replacement-only" not in test.text
    assert sent == [("demo/model", "replacement-only", "https://model.example.org/v1", {})]
    assert h.client.get(URL).json() == original.json()
    saved = h.client.put(URL, headers=headers, json=draft)
    assert saved.status_code == 200 and "replacement-only" not in saved.text
    assert saved.json()["version"] == 1 and saved.json()["key_configured"]
    assert h.client.put(URL, headers=headers, json=BODY).status_code == 409
    headers["If-Match"] = '"1"'
    assert h.client.post(URL + "/test", headers=headers, json=other).status_code == 200
    assert sent[-1][1] == "replacement-only"
    from buildsize.db.models import AISettings

    with Session(h.engine) as db:
        encrypted = db.get(AISettings, 1).key_ciphertext
        assert encrypted and "replacement-only" not in encrypted
        assert db.scalar(select(AuditEvent).where(AuditEvent.action == "ai.settings.update"))
    assert (
        h.client.put(URL, headers=headers, json={**other, "api_key": "bad\nkey"}).status_code == 422
    )


def test_worker_reads_changes_without_restart(pipeline, monkeypatch):
    h = pipeline
    headers = grant(h)
    draft = {**BODY, "api_key": "saved-key"}
    assert h.client.put(URL, headers=headers, json=draft).status_code == 200
    url = sample(h)
    info = h.client.get(url).json()
    assert info["enabled"] and info["generation"] is None
    sent = []

    def reply(cfg, instruction, context):
        sent.append((cfg.ai_model, cfg.ai_api_key))
        return {"items": [{"section": "summary", "text": "查看证据", "evidence": [1]}]}

    monkeypatch.setattr(ai_model, "complete", reply)

    def request():
        return h.client.post(
            url, headers={**headers, "Idempotency-Key": str(uuid.uuid4())}, json={}
        )

    run(h, request().json()["job_id"])
    assert sent == [("demo/model", "saved-key")]
    headers["If-Match"] = '"1"'
    assert h.client.put(URL, headers=headers, json={**BODY, "automatic": True}).status_code == 200
    comparison = h.client.get(url.removesuffix("/ai")).json()
    h.client.post(
        "/api/v1/comparisons",
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
        json={k: comparison[k] for k in ("base_build_id", "target_build_id")},
    ).raise_for_status()
    with Session(h.engine) as db:
        run(
            h, str(db.scalar(select(Job.id).where(Job.kind == "comparison", Job.state == "QUEUED")))
        )
    with Session(h.engine) as db:
        queued = db.scalar(
            select(AIRequest.job_id)
            .join(Job, AIRequest.job_id == Job.id)
            .where(Job.state == "QUEUED")
        )
        assert queued
    headers["If-Match"] = '"2"'
    assert h.client.put(URL, headers=headers, json={**BODY, "enabled": False}).status_code == 200
    assert not h.client.get(url).json()["enabled"] and request().status_code == 503
    with pytest.raises(BuildSizeError) as exc:
        run(h, str(queued))
    assert exc.value.code == "AI_DISABLED"
    assert len(sent) == 1 and h.client.get(url).json()["report"]


def test_unsafe_destinations_rejected(pipeline, monkeypatch):
    h = pipeline
    headers = grant(h)
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(0, 0, 0, "", ("10.1.2.3", 443))])
    for value in [
        "http://bad.example",
        "https://user:p@bad.example",
        "https://127.0.0.1",
        "https://bad.example/v1?key=x",
        "https://bad.example/v1#part",
        "https://bad.example/../test",
        "https://bad.example/v1/chat/completions",
        "https://internal.example/v1",
    ]:
        draft = {**BODY, "base_url": value, "api_key": "do-not-echo"}
        response = h.client.put(URL, headers=headers, json=draft)
        assert response.status_code == 422 and "do-not-echo" not in response.text
        assert h.client.post(URL + "/test", headers=headers, json=draft).status_code == 422
    assert h.client.get(URL).json()["version"] == 0


def test_compatible_endpoint_no_redirect(pipeline, monkeypatch):
    h = pipeline
    headers = grant(h)
    draft = {**BODY, "api_key": "fixture-key", "base_url": "https://api.example.org/v1/"}
    calls = []

    class Connection:
        status = 200

        def __init__(self, host, address, timeout):
            assert host == "api.example.org" and address == "93.184.216.34"

        def request(self, method, path, body, headers):
            import json

            calls.append((method, path))
            assert headers["Authorization"] == "Bearer fixture-key"
            payload = json.loads(body)
            assert "reasoning" not in payload and payload["model"] == BODY["model"]

        def getresponse(self):
            return self

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def read(self, limit):
            return b'{"choices":[{"message":{"content":"{\\"ok\\":true}"}}]}'

        def close(self):
            pass

    monkeypatch.setattr(ai_model, "PinnedHTTPSConnection", Connection)
    monkeypatch.setattr(
        socket, "getaddrinfo", lambda *a, **k: [(0, 0, 0, "", ("93.184.216.34", 443))]
    )
    assert h.client.post(URL + "/test", headers=headers, json=draft).json() == {"ok": True}
    for code in (302, 401, 500):
        Connection.status = code
        failure = h.client.post(URL + "/test", headers=headers, json=draft)
        assert failure.status_code == 422 and "fixture-key" not in failure.text
    assert calls == [("POST", "/v1/chat/completions")] * 4


def test_only_local_grant_changes_access(pipeline, monkeypatch):
    from buildsize import admin

    h = pipeline
    monkeypatch.setattr(admin.Config, "from_env", lambda: h.config)
    admin_login(h)
    for command, status in [("grant-ai-admin", 200), ("revoke-ai-admin", 404)]:
        monkeypatch.setattr("sys.argv", ["buildsize-admin", command, "admin"])
        assert admin.main() == 0
        assert h.client.get(URL).status_code == status
