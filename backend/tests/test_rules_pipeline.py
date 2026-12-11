import json
import uuid
from hashlib import sha256
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session
from test_pipeline import Harness, admin_login, result, run, submission, submit
from test_pipeline import pipeline as pipeline

from buildsize.db.models import AuditEvent, FindingRow, Job
from buildsize.domain.contracts import Finding


def test_rules_frozen_review_and_project_permissions(pipeline: Harness):
    h = pipeline
    old, job = submit(h, *submission("old", {"assets/x": b"a"}, age=120))
    run(h, job)
    path = "/api/v1/projects/demo-game/rules"
    current = h.client.get(path, headers=h.headers)
    assert current.status_code == 200 and current.headers["etag"] == '"0"'
    settings = current.json()["settings"]
    settings.update(growth_bytes=1, growth_basis_points=0, absolute_budget_bytes=1)
    assert (
        h.client.put(path, json=settings, headers={**h.headers, "If-Match": '"0"'}).status_code
        == 404
    )
    web = admin_login(h)
    assert h.client.put(path, json=settings, headers={**web, "If-Match": '"0"'}).status_code == 200
    assert h.client.put(path, json=settings, headers={**web, "If-Match": '"0"'}).status_code == 409
    assert h.client.put(path, json=settings, headers={"If-Match": '"1"'}).status_code == 403
    new, job = submit(
        h, *submission("new", {"assets/x": b"a" * 100, "lib/arm64-v8a/new.so": b"native"}, age=60)
    )
    run(h, job)
    comparison = result(h, new)["result"]["comparison_id"]
    value = h.client.get(f"/api/v1/comparisons/{comparison}", headers=h.headers).json()
    assert value["result"]["quality_gate"] == "WARN"
    listed = h.client.get(f"/api/v1/comparisons/{comparison}/findings?limit=1", headers=h.headers)
    assert listed.status_code == 200 and listed.json()["next_offset"] == 1
    item = listed.json()["items"][0]
    Finding.model_validate(item["finding"])
    assert (
        h.client.get(f"/api/v1/findings/{item['id']}", headers=h.other_headers).status_code == 404
    )
    detail = h.client.get(f"/api/v1/findings/{item['id']}", headers=h.headers).json()
    assert detail["evidence"][0]["sources"]
    review = f"/api/v1/findings/{item['id']}/review"
    assert (
        h.client.put(
            review, json={"review_state": "confirmed"}, headers={**h.headers, "If-Match": '"0"'}
        ).status_code
        == 404
    )
    assert (
        h.client.put(
            review, json={"review_state": "confirmed"}, headers={**web, "If-Match": '"0"'}
        ).status_code
        == 200
    )
    assert (
        h.client.put(
            review, json={"review_state": "rejected"}, headers={**web, "If-Match": '"0"'}
        ).status_code
        == 409
    )
    settings["growth_bytes"] = 100000000
    assert h.client.put(path, json=settings, headers={**web, "If-Match": '"1"'}).status_code == 200
    frozen = h.client.get(f"/api/v1/comparisons/{comparison}/findings", headers=h.headers).json()
    assert frozen["rules_version"] == 1 and frozen["rules_snapshot"]["growth_bytes"] == 1
    assert (
        h.client.get(f"/api/v1/comparisons/{comparison}", headers=h.headers).json()["result"]
        == value["result"]
    )
    with Session(h.engine) as db:
        row = db.get(FindingRow, uuid.UUID(item["id"]))
        assert row.payload["review_state"] == "unreviewed" and row.review_state == "confirmed"
        actions = db.scalars(select(AuditEvent.action)).all()
        assert "rules.update" in actions and "finding.review.confirmed" in actions
    # 创建时冻结配置，不以 Worker 启动时的新阈值重写队列里的比较。
    created = h.client.post(
        "/api/v1/comparisons",
        json={"base_build_id": old, "target_build_id": new},
        headers={**h.headers, "Idempotency-Key": str(uuid.uuid4())},
    ).json()["comparison_id"]
    settings["growth_bytes"] = 1
    assert h.client.put(path, json=settings, headers={**web, "If-Match": '"2"'}).status_code == 200
    with Session(h.engine) as db:
        job_id = db.scalar(select(Job.id).where(Job.comparison_id == uuid.UUID(created)))
    run(h, str(job_id))
    assert (
        h.client.get(f"/api/v1/comparisons/{created}", headers=h.headers).json()["result"][
            "quality_gate"
        ]
        == "PASS"
    )
    admin_login(h, "viewer")
    assert (
        h.client.put(
            path, json=settings, headers={**admin_login(h, "viewer"), "If-Match": '"3"'}
        ).status_code
        == 404
    )
    assert h.client.get("/api/v1/projects/demo-game/audit").status_code == 404


def test_trend_does_not_mix_groups_and_has_unknown_points(pipeline: Harness):
    h = pipeline
    old, job = submit(h, *submission("arm64", age=120))
    run(h, job)
    other, job = submit(h, *submission("other", age=90, settings={"development_build": True}))
    run(h, job)
    current, job = submit(h, *submission("new", age=60))
    run(h, job)
    result_page = h.client.get(
        "/api/v1/projects/demo-game/trend", params={"reference_build_id": old}, headers=h.headers
    ).json()
    assert {row["build_id"] for row in result_page["items"]} == {old, current}
    assert other not in {row["build_id"] for row in result_page["items"]}
    assert (
        h.client.get("/api/v1/projects/demo-game/trend", headers=h.other_headers).status_code == 404
    )
    assert (
        h.client.get(
            "/api/v1/projects/other-game/trend",
            params={"reference_build_id": old},
            headers=h.headers,
        ).status_code
        == 404
    )


def test_duplicate_findings_use_only_unity_resources(pipeline: Harness):
    h = pipeline
    _, job = submit(h, *submission("old", {"assets/original": b"old"}, age=120))
    run(h, job)
    report_path = Path(__file__).resolve().parents[2] / "examples/unity-report.json"
    report = json.loads(report_path.read_text())
    report.pop("run_id")
    report["containers"][0]["short_path"] = "assets/export/player-data"
    report["asset_bundles"] = [
        {
            "source": "custom",
            "name": "encrypted",
            "apk_path": "assets/custom/encrypted",
            "content_sha256": sha256(b"mixed").hexdigest(),
            "asset_paths": ["Assets/Test.png"],
        }
    ]
    target, job = submit(
        h,
        *submission(
            "new",
            {
                "res/drawable/browser_forward.png": b"icon",
                "res/drawable/sdk_forward.png": b"icon",
                "res/raw/mixed": b"mixed",
                "assets/bin/Data/player": b"mixed",
                "assets/export/player-data": b"mixed",
                "assets/yoo/GamePackage/level.bundle": b"mixed",
                "assets/yoo/GamePackage/manifest.hash": b"mixed",
                "assets/custom/encrypted": b"mixed",
                "assets/sdk/stats.bundle": b"mixed",
                "lib/arm64-v8a/sdk.so": b"mixed",
                "assets/bin/Data/single": b"single",
                "assets/sdk/single": b"single",
                "assets/custom/plain-a": b"UnityFS\0plain",
                "assets/custom/plain-b": b"UnityFS\0plain",
                "res/raw/plain": b"UnityFS\0plain",
            },
            age=60,
            reports={"unity_report": report},
        ),
    )
    run(h, job)
    comparison = result(h, target)["result"]["comparison_id"]
    url = f"/api/v1/comparisons/{comparison}"
    findings = h.client.get(
        f"{url}/findings?rule_id=DUPLICATE_ENTRY_CONTENT", headers=h.headers
    ).json()["items"]
    by_hash = {
        row["finding"]["subject"]["key"].removeprefix("content_sha256:"): row for row in findings
    }
    expected = {
        b"mixed": {
            "assets/bin/Data/player",
            "assets/export/player-data",
            "assets/yoo/GamePackage/level.bundle",
            "assets/custom/encrypted",
        },
        b"UnityFS\0plain": {"assets/custom/plain-a", "assets/custom/plain-b"},
    }
    assert set(by_hash) == {sha256(content).hexdigest() for content in expected}
    for content, paths in expected.items():
        item = by_hash[sha256(content).hexdigest()]
        assert item["finding"]["rule_version"] == "3"
        assert f"{len(paths)} 个条目" in item["finding"]["explanation"]
        assert f"合计压缩 {len(paths) * len(content)} bytes" in item["finding"]["explanation"]
        detail = h.client.get(f"/api/v1/findings/{item['id']}", headers=h.headers).json()
        source = detail["evidence"][0]["sources"][0]["value"]
        assert set(source["paths"]) == paths
        assert source["entry_count"] == len(paths)
    changes = h.client.get(f"{url}/changes?category=android_resource", headers=h.headers).json()
    assert {row["path"] for row in changes["items"]} == {
        "res/drawable/browser_forward.png",
        "res/drawable/sdk_forward.png",
        "res/raw/mixed",
        "res/raw/plain",
    }
    # 用同一 APK 填入旧版规则快照，验证历史证据仍沿用 v2 的范围。
    legacy_id = by_hash[sha256(b"mixed").hexdigest()]["id"]
    with Session(h.engine) as db:
        archived = db.get(FindingRow, uuid.UUID(legacy_id))
        assert archived is not None
        archived.payload = {**archived.payload, "rule_version": "2"}
        db.commit()
    legacy = h.client.get(f"/api/v1/findings/{legacy_id}", headers=h.headers).json()
    paths = legacy["evidence"][0]["sources"][0]["value"]["paths"]
    assert "assets/sdk/stats.bundle" in paths and "res/raw/mixed" not in paths


def test_concurrent_rule_updates_keep_one_version(pipeline: Harness):
    from concurrent.futures import ThreadPoolExecutor

    import pytest
    from sqlalchemy import func

    from buildsize.db.models import RuleConfigRow

    h = pipeline
    if h.engine.dialect.name != "postgresql":
        pytest.skip("NOT_VERIFIED：规则并发更新需 PostgreSQL 行锁")
    headers = {**admin_login(h), "If-Match": '"0"'}
    settings = h.client.get("/api/v1/projects/demo-game/rules").json()["settings"]

    def update(value):
        return h.client.put(
            "/api/v1/projects/demo-game/rules",
            json={**settings, "growth_bytes": value},
            headers=headers,
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as executor:
        assert sorted(executor.map(update, [10, 20])) == [200, 409]
    assert h.client.get("/api/v1/projects/demo-game/rules").json()["version"] == 1
    with Session(h.engine) as db:
        assert db.scalar(select(func.count()).select_from(RuleConfigRow)) == 1
