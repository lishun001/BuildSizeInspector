"""AI 使用合成构建和原有上传、Worker、授权入口。仅替换外部模型响应。"""

import json
import uuid
from dataclasses import replace
from hashlib import sha256

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_ci_pipeline import rewrite
from test_pipeline import admin_login, result, run, submission, submit
from test_pipeline import pipeline as pipeline
from test_unity_pipeline import reports

from buildsize.db.models import AIRequest, Job
from buildsize.domain.errors import BuildSizeError
from buildsize.jobs.worker import execute_job
from buildsize.services import ai_model


def sample(h, *, same_size=False):
    build = None
    for index in range(2):
        payload = reports(
            size=100 if index or same_size else 250, format="ASTC_6x6" if index else "RGBA32"
        )
        files = {
            "assets/sound.bin": b"s" * (50 if index else 250),
            "assets/level.bundle": b"level" + bytes([index]),
            "assets/ui.bundle": b"ui",
        }
        if not index:
            files["assets/old.json"] = b"old"
        else:
            files["lib/arm64-v8a/libsample.so"] = b"native" * 240
            payload["git_changes"] = {}
        payload["unity_report"]["asset_bundles"] = [
            {
                "source": "yooasset",
                "apk_path": path,
                "name": path[7:],
                "content_sha256": sha256(files[path]).hexdigest(),
                "asset_paths": [name, "Assets/Shared.png"],
                "asset_packed_bytes": {name: 240 if index or same_size else 40},
                "dependencies": ["ui.bundle"] if name.endswith("prefab") else [],
                "asset_dependencies": {name: ["Assets/Shared.png"]},
            }
            for path, name in [
                ("assets/level.bundle", "Assets/Level.prefab"),
                ("assets/ui.bundle", "Assets/Menu.png"),
            ]
        ]
        manifest, raw = submission("ai-" + str(index), files, reports=payload, age=120 - index * 30)
        if index:
            meta = json.loads(raw["build_meta"])
            meta["repositories"][0]["revision"] = "3" * 40
            rewrite(manifest, raw, "build_meta", meta)
            git = {
                "schema_version": 1,
                "run_id": manifest["run_id"],
                "requested_base_build_id": build,
                "warnings": [],
                "repositories": [
                    {
                        "repo_key": "game",
                        "base_revision": "1" * 40,
                        "head_revision": "3" * 40,
                        "range_status": "complete",
                        "is_ancestor": True,
                        "commit_ids": ["3" * 40],
                        "changes": [
                            {
                                "status": "M",
                                "old_path": "Assets/A.png.meta",
                                "new_path": "Assets/A.png.meta",
                                "source_guid": "a" * 32,
                                "old_blob": None,
                                "new_blob": None,
                            }
                        ],
                    }
                ],
            }
            if same_size:
                changes = git["repositories"][0]["changes"]
                for path in ("Game/Assets/Level.prefab", "Game/Assets/Shared.png"):
                    changes.append(dict(changes[0], old_path=path, new_path=path, source_guid=None))
            rewrite(manifest, raw, "git_changes", git)
        build, job = submit(h, manifest, raw)
        run(h, job)
    comparison = result(h, build)["result"]["comparison_id"]
    return f"/api/v1/comparisons/{comparison}/ai"


def enabled(h):
    h.config = replace(h.config, ai_model="sample-model", ai_api_key="fixture-token")
    h.client.app.state.config = h.config


def test_evidence_and_disabled_model(pipeline):
    h = pipeline
    url = sample(h)
    assert h.client.get(url, headers=h.headers).status_code == 404
    headers = admin_login(h)
    assert h.client.get(url).json()["enabled"] is False
    response = h.client.post(url, json={}, headers=headers)
    assert response.status_code == 503
    facts = h.client.get(url + "/evidence").json()["items"]
    assert any(f.get("delta_bytes") == -200 for f in facts)
    assert any(f.get("status") == "REMOVED" for f in facts)
    assert any(f.get("delta_bytes") == 1440 for f in facts)
    assert any(
        f.get("delta_bytes") == -300 and f["new_settings"]["android"]["format"] == "ASTC_6x6"
        for f in facts
    )
    assert any(f.get("metric") == "bundle_packed_bytes" and f["delta_bytes"] == 200 for f in facts)
    assert any(f.get("resource_match") and f["repo"] == "game" for f in facts)
    assert any(f.get("status") == "跨包同路径" and f["count"] == 2 for f in facts)
    assert any(f.get("status") == "资源依赖" and f["count"] == 2 for f in facts)
    assert any(len(f.get("points", [])) == 2 for f in facts)


def test_auto_report_history_questions_and_failure_isolation(pipeline, monkeypatch):
    h = pipeline
    enabled(h)
    url = sample(h)
    calls = []

    def respond(cfg, instruction, context):
        calls.append(context)
        assert "fixture-token" not in json.dumps(context)
        if "facts" not in context:
            return {"scope": "apk", "direction": "added", "min_bytes": 1000}
        section = "answer" if context["question"] else "summary"
        return {"items": [{"text": "检查引擎配置", "section": section, "evidence": [1]}]}

    monkeypatch.setattr(ai_model, "complete", respond)
    headers = admin_login(h)
    status = h.client.get(url).json()
    auto = status["generation"]["id"]
    assert status["generation"]["state"] == "QUEUED"
    with Session(h.engine) as db:
        assert len(db.scalars(select(AIRequest)).all()) == 2
    run(h, auto)
    assert execute_job(h.engine, h.config, uuid.UUID(auto)) == "IGNORED"
    done = h.client.get(url).json()
    assert done["report"]["result"]["items"][0]["evidence"] == [1]
    comparison = h.client.get(url.removesuffix("/ai")).json()
    duplicate = h.client.post(
        "/api/v1/comparisons",
        json={key: comparison[key] for key in ("base_build_id", "target_build_id")},
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    ).json()["comparison_id"]
    with Session(h.engine) as db:
        job = db.scalar(
            select(Job).where(Job.comparison_id == uuid.UUID(duplicate), Job.kind == "comparison")
        )
        job_id = str(job.id)
    run(h, job_id)
    repeated = f"/api/v1/comparisons/{duplicate}/ai"
    run(h, h.client.get(repeated).json()["generation"]["id"])
    assert h.client.get(repeated).json()["report"]["result"]["cached"]
    assert len(calls) == 1
    admin_key = {**headers, "Idempotency-Key": str(uuid.uuid4())}
    assert h.client.post(url, json={}, headers={"origin": h.config.origin}).status_code == 403
    task = h.client.post(url, json={}, headers=admin_key).json()
    assert h.client.post(url, json={}, headers=admin_key).json() == task
    viewer = {**admin_login(h, "viewer"), "Idempotency-Key": str(uuid.uuid4())}
    assert h.client.post(url, json={}, headers=viewer).status_code == 404
    assert h.client.post(url, json={"question": "token=secret"}, headers=viewer).status_code == 422
    ask = h.client.post(url, json={"question": "新增大文件？"}, headers=viewer)
    assert ask.status_code == 202
    assert h.client.post(url, json={"question": "其他问题"}, headers=viewer).status_code == 409
    run(h, ask.json()["job_id"])
    assert h.client.get(url).json()["messages"][0]["result"]["selection"]["min_bytes"] == 1000
    assert any(f["title"].endswith("libsample.so") for f in calls[-1]["facts"])
    admin_login(h)
    assert h.client.get(url).json()["messages"] == []
    monkeypatch.setattr(
        ai_model,
        "complete",
        lambda *args: {"items": [{"text": "假证据", "section": "summary", "evidence": [999]}]},
    )
    with pytest.raises(BuildSizeError) as exc:
        run(h, task["job_id"])
    assert exc.value.code == "AI_RESPONSE"
    failed = h.client.get(url).json()
    assert failed["report"] == done["report"] and failed["generation"]["state"] == "FAILED"
    assert h.client.get(url.removesuffix("/ai")).json()["status"] == "COMPARED"
    with Session(h.engine) as db:
        assert db.get(Job, uuid.UUID(auto)).state == "SUCCEEDED"


def test_model_selection_and_evidence_boundaries():
    from pydantic import ValidationError

    from buildsize.services.ai_evidence import model_facts

    with pytest.raises(ValidationError):
        ai_model.Selection.model_validate({"sql": "SELECT 1"})
    with pytest.raises(ValidationError):
        ai_model.Selection.model_validate({"builds": 31})
    facts = [
        {"id": 1, "kind": "apk", "title": "assets/example", "delta_bytes": 1048576},
        {"id": 2, "kind": "unity", "title": "Assets/Icon.png", "guid": "a" * 32},
        {"id": 3, "kind": "git", "title": "https://example.invalid/?key=x"},
        {"id": 4, "kind": "config", "title": "token=foo"},
    ]
    sent = model_facts(facts)
    assert [f["id"] for f in sent] == [1, 2] and "guid" not in sent[1]
    item = ai_model.Insight(section="growth", text="增长了 1 MiB", evidence=[1])
    assert ai_model._consistent(item, sent[:1])
    assert not ai_model._consistent(item, sent)
    assert not ai_model._consistent(item.model_copy(update={"text": "增长 4 MiB"}), sent[:1])
    assert not ai_model._consistent(item.model_copy(update={"section": "shrink"}), sent[:1])
    sent[1]["target_apk_paths"] = ["assets/example"]
    assert ai_model._consistent(item, sent)


def test_no_baseline_and_incompatible_trend(pipeline):
    h = pipeline
    old, job = submit(h, *submission("prev", age=120, settings={"development_build": True}))
    run(h, job)
    new, job = submit(h, *submission("new", age=60))
    run(h, job)
    comparison = result(h, new)["result"]["comparison_id"]
    admin_login(h)
    data = h.client.get(f"/api/v1/comparisons/{comparison}/ai/evidence").json()["items"]
    assert data[0]["delta_bytes"] is None and data[0]["status"] == "NO_BASELINE"
    trend = next(f for f in data if f["kind"] == "trend")
    assert [p["build_id"] for p in trend["points"]] == [new]
    assert trend["delta_bytes"] is None


def test_invalid_summary_does_not_discard_verified_findings(monkeypatch):
    monkeypatch.setattr(
        ai_model,
        "complete",
        lambda *args: {
            "items": [
                {"section": "summary", "text": "缩减 9 MB", "evidence": [1]},
                {"section": "shrink", "text": "资源移出", "evidence": [2]},
                {"section": "growth", "text": "无效方向", "evidence": [2]},
            ]
        },
    )
    facts = [
        {"kind": "summary", "id": 1, "delta_bytes": -123},
        {"kind": "apk", "id": 2, "title": "assets/test", "delta_bytes": -123},
    ]
    items, omitted = ai_model.interpret(None, facts, None, [])
    assert omitted == 2 and len(items) == 2
    assert items[0]["confidence"] == "observed" and "123 字节" in items[0]["text"]
    assert items[1]["evidence"] == [2]


def test_retry_unit_mismatch_keeps_size_display_in_evidence(monkeypatch):
    prompts = []

    def respond(cfg, instruction, context):
        prompts.append(instruction)
        text = "APK 增长 1 MB，增幅 10%" if len(prompts) == 1 else "APK 整体增大"
        return {"items": [{"section": "summary", "text": text, "evidence": [1]}]}

    monkeypatch.setattr(ai_model, "complete", respond)
    facts = [{"kind": "summary", "id": 1, "delta_bytes": 1048576}]
    items, omitted = ai_model.interpret(None, facts, None, [])
    assert len(prompts) == 2 and all("禁止写出大小数值、单位或百分比" in p for p in prompts)
    assert omitted == 0 and items[0]["text"] == "APK 整体增大"
