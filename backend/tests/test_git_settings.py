"""项目 Git 配置、差异证据及模型可见范围。"""

import json

from test_ai import sample
from test_pipeline import admin_login, result, run, submission, submit
from test_pipeline import pipeline as pipeline

from buildsize.services.ai_evidence import model_facts

SETTINGS = "/api/v1/projects/demo-game/git-settings"
REPO = {"repo_key": "game", "unity_root": "Game", "web_url": "https://github.com/example/game"}
CONFIG = {"enabled": True, "repositories": [REPO]}


def test_git_config_permissions_and_versions(pipeline):
    h = pipeline
    assert h.client.get(SETTINGS).status_code == 401
    assert h.client.get(SETTINGS, headers=h.other_headers).status_code == 404
    viewer = admin_login(h, "viewer")
    assert h.client.put(SETTINGS, headers=viewer, json=CONFIG).status_code == 404
    headers = {**admin_login(h), "If-Match": '"0"'}
    assert h.client.get(SETTINGS).json()["version"] == 0
    assert h.client.put(SETTINGS, json=CONFIG).status_code == 403
    for extra in [
        {"unity_root": "../x"},
        {"unity_root": "/etc"},
        {"web_url": "https://user:abc@host/a"},
        {"web_url": "https://host/x?token=secret"},
        {"web_url": "javascript:alert(1)"},
    ]:
        response = h.client.put(
            SETTINGS, headers=headers, json={**CONFIG, "repositories": [{**REPO, **extra}]}
        )
        assert response.status_code == 422
    assert (
        h.client.put(
            SETTINGS, headers=headers, json={**CONFIG, "repositories": [REPO, REPO]}
        ).status_code
        == 422
    )
    saved = h.client.put(SETTINGS, headers=headers, json=CONFIG)
    assert saved.status_code == 200 and saved.json()["version"] == 1
    assert h.client.put(SETTINGS, headers=headers, json=CONFIG).status_code == 409
    assert h.client.get(SETTINGS).json()["repositories"] == [REPO]


def test_comparison_git_files_commits_and_model(pipeline):
    h = pipeline
    url = sample(h)
    path = url.removesuffix("/ai") + "/git"
    assert h.client.get(path, headers=h.other_headers).status_code == 404
    headers = admin_login(h)
    assert h.client.put(SETTINGS, headers={**headers, "If-Match": '"0"'}, json=CONFIG).is_success
    data = h.client.get(path).json()
    assert data["file_count"] == 1 and data["commit_count"] == 1
    assert any(row["repo_key"] == "game" and row["file_count"] == 1 for row in data["repositories"])
    assert data["items"][0]["new_path"] == "Assets/A.png.meta"
    assert h.client.get(path + "?repo_key=another").json()["items"] == []
    facts = h.client.get(url + "/evidence").json()["items"]
    git = [row for row in facts if row["kind"] == "git"]
    assert any(row.get("file_count") == 1 and row["commit_count"] == 1 for row in git)
    assert any(row.get("resource_match") for row in git)
    payload = json.dumps(model_facts(git))
    assert "Assets/A.png.meta" in payload and "3" * 40 not in payload and "https://" not in payload


def test_git_association_without_measured_growth(pipeline):
    h = pipeline
    url = sample(h, same_size=True)
    headers = {**admin_login(h), "If-Match": '"0"'}
    assert h.client.put(SETTINGS, headers=headers, json=CONFIG).status_code == 200
    facts = h.client.get(url + "/evidence").json()["items"]
    rows = {r["title"]: r for r in model_facts(facts) if r["kind"] == "git"}
    assert rows["Game/Assets/Shared.png"]["link_reason"] == "Bundle 清单匹配，单项大小未知"
    assert rows["Game/Assets/Level.prefab"]["link_reason"] == "Bundle 清单匹配，序列化大小相同"
    assert rows["Assets/A.png.meta"]["link_reason"] == "导入记录有变化"
    assert rows["game"]["matched_files"] == 3


def test_missing_git_is_not_zero(pipeline):
    h = pipeline
    for index in range(2):
        build, job = submit(h, *submission("git-" + str(index), age=120 - index * 30))
        run(h, job)
        comparison = result(h, build)["result"]["comparison_id"]
        data = h.client.get(f"/api/v1/comparisons/{comparison}/git", headers=h.headers).json()
        assert data["status"] == ("missing" if index else "NO_BASELINE")
        assert data["commit_count"] is None and data["file_count"] is None


def test_supplement_is_comparison_scoped_immutable_and_paginated(pipeline):
    import uuid

    import pytest
    from sqlalchemy.orm import Session
    from test_ci_pipeline import rewrite

    from buildsize.db.models import Comparison, Project
    from buildsize.domain.contracts import GitChanges
    from buildsize.services.git_evidence import supplement

    h = pipeline
    base, job = submit(h, *submission("old", age=120))
    run(h, job)
    manifest, raw = submission("new", age=60)
    meta = json.loads(raw["build_meta"])
    meta["repositories"][0].update(revision="f" * 40, dirty=True)
    rewrite(manifest, raw, "build_meta", meta)
    target, job = submit(h, manifest, raw)
    run(h, job)
    cid = result(h, target)["result"]["comparison_id"]
    url = f"/api/v1/comparisons/{cid}"

    def change(path):
        return dict(
            old_path=path, new_path=path, status="M", old_blob=None, new_blob=None, source_guid=None
        )

    repo = dict(
        repo_key="game",
        base_revision="1" * 40,
        head_revision="f" * 40,
        range_status="complete",
        is_ancestor=True,
        commit_ids=["f" * 40, "a" * 40],
        changes=[change("Game/Assets/Foo.png"), change("Game/X.cs")],
    )
    payload = dict(
        schema_version=1,
        run_id=manifest["run_id"],
        requested_base_build_id=base,
        repositories=[repo],
        warnings=[],
    )
    report = GitChanges.model_validate(payload)
    with Session(h.engine) as db, db.begin():
        project = db.get(Project, h.project_id)

        def apply(value):
            return supplement(db, project, uuid.UUID(cid), value)

        for invalid in [
            dict(run_id=str(uuid.uuid4())),
            dict(requested_base_build_id=str(uuid.uuid4())),
            dict(repositories=[dict(repo, base_revision="0" * 40)]),
        ]:
            with pytest.raises(ValueError):
                apply(GitChanges.model_validate({**payload, **invalid}))
        assert apply(report)
        db.flush()
        assert not apply(report)
        with pytest.raises(ValueError):
            apply(GitChanges.model_validate(dict(payload, repositories=[dict(repo, changes=[])])))
        assert db.get(Comparison, uuid.UUID(cid)).summary["git_evidence_status"] == "missing"
    admin_login(h)
    assert h.client.get(url).json()["result"]["git_evidence_status"] == "partial"
    view = h.client.get(url + "/git?limit=1").json()
    assert view["source"] == "supplement" and view["next_offset"] == view["next_commit_offset"] == 1
    second = h.client.get(url + "/git?limit=1&offset=1&commit_offset=1").json()
    assert second["items"][0]["new_path"] == "Game/X.cs"
    assert second["commits"][0]["id"] == "a" * 40
    facts = h.client.get(url + "/ai/evidence").json()["items"]
    assert any(
        row["kind"] == "git" and row["title"] == "Game/X.cs" and not row["resource_match"]
        for row in facts
    )
    assert not h.client.get(f"/api/v1/builds/{target}/git-changes").json()["items"]
