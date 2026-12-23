"""从已授权比较的冻结修订读取可复核事实，模型不参与计量。"""

import json
import re
from collections import Counter, defaultdict
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from buildsize.analyzers.unity_report import preview_settings
from buildsize.comparison.bundles import compare_bundle_resources, match_bundle_changes
from buildsize.db.models import (
    AnalysisRevision,
    ApkEntryRow,
    Build,
    ChangeRecord,
    Comparison,
    FindingRow,
    Project,
    UnityChangeRow,
    UnityContainerRow,
    UnityRecordRow,
)
from buildsize.domain.errors import BuildSizeError
from buildsize.services import git_evidence as git
from buildsize.services.ai_model import Selection
from buildsize.services.bundles import bundle_files, registered_paths
from buildsize.services.rules import duplicate_evidence

Fact = dict[str, Any]


def trend(db: Session, comparison: Comparison, target: AnalysisRevision, limit: int) -> list[Fact]:
    build = db.get(Build, comparison.target_build_id)
    assert build is not None
    points = []
    if target.compatibility_key and build.build_completed_at:
        rows = db.execute(
            select(
                Build.id,
                Build.ci_build_number,
                AnalysisRevision.id,
                AnalysisRevision.apk_file_bytes,
                AnalysisRevision.summary["apk"]["categories"],
            )
            .join(AnalysisRevision, Build.current_analysis_id == AnalysisRevision.id)
            .where(
                Build.project_id == comparison.project_id,
                Build.build_completed_at < build.build_completed_at,
                AnalysisRevision.compatibility_key == target.compatibility_key,
                AnalysisRevision.status.in_(["READY", "PARTIAL"]),
                AnalysisRevision.apk_file_bytes.is_not(None),
            )
            .order_by(Build.build_completed_at.desc(), Build.id.desc())
            .limit(limit - 1)
        )
        points = [
            {
                "build_id": str(b),
                "number": number,
                "revision": str(rev),
                "bytes": size,
                "categories": categories or [],
            }
            for b, number, rev, size, categories in rows
        ][::-1]
    points.append(
        {
            "build_id": str(build.id),
            "number": build.ci_build_number,
            "revision": str(target.id),
            "bytes": target.apk_file_bytes,
            "categories": (target.summary or {}).get("apk", {}).get("categories", []),
        }
    )
    return points


def _matches(query: Selection, title: str, status: str, delta: int | None) -> bool:
    keyword = query.keyword.casefold()
    aliases = {
        "texture2d": (".png", ".jpg", ".jpeg", ".psd", ".tga", ".webp"),
        "audioclip": (".wav", ".mp3", ".ogg", ".aiff"),
    }
    if keyword not in title.casefold() and not any(
        ext in title.casefold() for ext in aliases.get(keyword, ())
    ):
        return False
    if query.min_bytes and (delta is None or abs(delta) < query.min_bytes):
        return False
    return {
        "any": True,
        "added": status in {"ADDED", "ADDED_TO_BUILD"},
        "removed": status in {"REMOVED", "REMOVED_FROM_BUILD"},
        "growth": delta is not None and delta > 0,
        "shrink": delta is not None and delta < 0,
    }[query.direction]


def _ranked(rows: list[Fact], limit: int) -> list[Fact]:
    # 两个方向分别取样，保留等大改动和缺少大小的进出包证据。
    counts: Counter[str] = Counter()
    selected = []
    for row in sorted(rows, key=lambda r: (-abs(r["delta_bytes"] or 0), r["title"])):
        delta = row["delta_bytes"]
        direction = (
            "removed"
            if row["status"] in {"REMOVED", "REMOVED_FROM_BUILD"}
            else ("growth" if delta and delta > 0 else "shrink" if delta and delta < 0 else "other")
        )
        if counts[direction] < limit:
            counts[direction] += 1
            selected.append(row)
    return selected


def _dependencies(bundles: list[Fact], keyword: str) -> list[Fact]:
    owners: dict[str, set[str]] = defaultdict(set)
    users: dict[str, set[str]] = defaultdict(set)
    bundle_users: dict[str, set[str]] = defaultdict(set)
    for bundle in bundles:
        package = bundle["apk_path"].rpartition("/")[0]
        name = package + "/" + bundle["name"]
        for path in bundle["asset_paths"]:
            owners[path].add(name)
        for dependency in bundle.get("dependencies") or []:
            bundle_users[package + "/" + dependency].add(name)
        for asset, dependencies in (bundle.get("asset_dependencies") or {}).items():
            for dependency in dependencies:
                users[dependency].add(asset)
    rows = []
    for kind, mapping in (
        ("跨包同路径", owners),
        ("资源依赖", users),
        ("Bundle 依赖", bundle_users),
    ):
        matches = []
        for path, references in mapping.items():
            if kind == "跨包同路径" and len(references) < 2:
                continue
            if (
                keyword
                and keyword not in path.casefold()
                and not any(keyword in r.casefold() for r in references)
            ):
                continue
            matches.append((path, references))
        for path, refs in sorted(matches, key=lambda x: (-len(x[1]), x[0]))[:4]:
            rows.append(
                {
                    "kind": "dependencies",
                    "title": path,
                    "status": kind,
                    "count": len(refs),
                    "references": sorted(refs)[:4],
                }
            )
    return rows


def _git(
    db: Session, comparison: Comparison, paths: dict[str, str], guids: dict[str, str], keyword: str
) -> list[Fact]:
    summary = git.summary(db, comparison)
    repos = git.ranges(db, comparison, summary)
    if not repos:
        return [
            {
                "kind": "git",
                "title": "缺少与所选基线匹配的 Git 差异",
                "status": summary.get("git_evidence_status", "missing"),
            }
        ]
    project = db.get(Project, comparison.project_id)
    assert project
    roots = {r.repo_key: r.unity_root for r in git.settings(project).repositories}
    # 导入记录可能变化而序列化字节不变。只投影关联键，不载入导入设置原文。
    imports = (
        select(
            UnityChangeRow.source_guid,
            UnityChangeRow.details["old"]["source_path"].as_string(),
            UnityChangeRow.details["new"]["source_path"].as_string(),
        )
        .where(
            UnityChangeRow.comparison_id == comparison.id,
            UnityChangeRow.kind == "importer",
            UnityChangeRow.status == "CHANGED",
        )
        .execution_options(yield_per=500)
    )
    for guid, old, new in db.execute(imports):
        if guid:
            guids.setdefault(guid, "导入记录有变化")
        for path in (old, new):
            if path:
                paths.setdefault(path, "导入记录有变化")
    counts = git.counts(db, repos)
    totals = []
    hits: list[Fact] = []
    candidates: list[Fact] = []
    samples: list[Fact] = []
    for repo in repos:
        root = roots.get(repo.repo_key, "")
        prefix = root + "/" if root and root != "." else ""
        matched = 0
        for change in git.files(db, repo):
            names = list(dict.fromkeys(p for p in (change.old_path, change.new_path) if p))
            if keyword and not any(keyword in name.casefold() for name in [repo.repo_key, *names]):
                continue
            clean = [p.removesuffix(".meta") for p in names]
            exact = next(
                (
                    p.removeprefix(prefix)
                    for p in clean
                    if (not prefix or p.startswith(prefix)) and p.removeprefix(prefix) in paths
                ),
                None,
            )
            reason = paths.get(exact or "") or guids.get(change.source_guid or "")
            related = reason is not None
            candidate = (
                not related
                and not root
                and any(re.sub(r"^.+?/(?=Assets/|Packages/)", "", p) in paths for p in clean)
            )
            if related:
                matched += 1
            bucket = hits if related else candidates if candidate else samples
            if len(bucket) < 8:
                bucket.append(
                    {
                        "kind": "git",
                        "title": " → ".join(names),
                        "repo": repo.repo_key,
                        "status": change.status,
                        "resource_match": related,
                        "path_candidate": candidate,
                        "resource_path": exact,
                        "link_reason": reason,
                        "base": repo.base_revision,
                        "head": repo.head_revision,
                        "range_status": repo.range_status,
                    }
                )
        totals.append(
            {
                "kind": "git",
                "title": repo.repo_key,
                "repo": repo.repo_key,
                "status": summary["git_evidence_status"],
                "base": repo.base_revision,
                "head": repo.head_revision,
                "commit_count": len(repo.commit_ids),
                "file_count": counts[repo.repo_key],
                "git_source": summary.get("git_source", "ci"),
                "matched_files": matched,
                "commits": repo.commit_ids[:5],
                "range_status": repo.range_status,
            }
        )
    return (totals[:6] + hits + candidates + samples)[:14]


def _source_links(db: Session, revision: AnalysisRevision, facts: list[Fact], field: str) -> None:
    assets = {f["title"] for f in facts if f.get("metric") == "unity_packed_bytes"}
    if not assets:
        return
    links: dict[str, set[str]] = defaultdict(set)
    query = (
        select(UnityRecordRow.source_path, UnityContainerRow.apk_paths)
        .join(UnityContainerRow, UnityContainerRow.id == UnityRecordRow.container_id)
        .where(
            UnityContainerRow.revision_id == revision.id,
            UnityContainerRow.mapping_state == "exact",
            UnityRecordRow.source_path.in_(assets),
        )
        .execution_options(yield_per=500)
    )
    for path, apks in db.execute(query):
        links[path].update(apks)
    for fact in facts:
        if fact.get("metric") == "unity_packed_bytes" and fact["title"] in links:
            fact[field] = sorted(links[fact["title"]])[:6]


def _overview(
    db: Session,
    comparison: Comparison,
    base: AnalysisRevision | None,
    target: AnalysisRevision,
    query: Selection,
) -> list[Fact]:
    summary = comparison.summary or {}
    facts: list[Fact] = [
        {
            "kind": "summary",
            "title": "APK 实测",
            "metric": "apk_file_bytes",
            "old_bytes": summary.get("old_apk_bytes"),
            "new_bytes": summary.get("new_apk_bytes"),
            "delta_bytes": summary.get("delta_apk_bytes"),
            "status": comparison.status,
            "comparable": comparison.comparable,
            "growth_bytes": summary.get("positive_growth_bytes"),
            "shrink_bytes": summary.get("negative_shrink_bytes"),
        }
    ]
    for item in summary.get("categories", []):
        if item["delta_bytes"]:
            facts.append(
                {
                    "kind": "category",
                    "title": item["category"],
                    "metric": "apk_overhead_bytes"
                    if item["category"] == "apk_overhead"
                    else "zip_compressed_bytes",
                    **item,
                }
            )
    points = trend(db, comparison, target, query.builds)
    first = points[0]
    last = points[-1]
    categories = [
        {c["category"]: c["compressed_bytes"] for c in p.pop("categories")} for p in points
    ]
    facts.append(
        {
            "kind": "trend",
            "title": "同兼容组 APK 历史",
            "points": points,
            "metric": "apk_file_bytes",
            "delta_bytes": last["bytes"] - first["bytes"] if len(points) > 1 else None,
        }
    )
    if len(points) > 1:
        shifts = {
            k: categories[-1].get(k, 0) - categories[0].get(k, 0)
            for k in categories[0].keys() | categories[-1].keys()
        }
        facts[-1]["category_changes"] = {k: v for k, v in sorted(shifts.items()) if v}
    for change in summary.get("config_changes", [])[:10]:
        if change["field"] == "content_policy.scene_guids":
            facts.append(
                {
                    "kind": "config",
                    "title": "场景清单变化（数量）",
                    "before": len(change["old"]) if change["old"] is not None else None,
                    "after": len(change["new"]) if change["new"] is not None else None,
                }
            )
            continue
        facts.append(
            {
                "kind": "config",
                "title": change["field"],
                "before": change["old"],
                "after": change["new"],
            }
        )
    for side, rev in [("基线", base), ("目标", target)]:
        if rev is None:
            continue
        data = rev.summary or {}
        coverage = data.get("coverage", {})
        reports = data.get("asset_bundles", [])
        facts.append(
            {
                "kind": "coverage",
                "title": side + "采集覆盖",
                "unity": coverage.get("unity_report"),
                "importers": coverage.get("asset_importers"),
                "bundles_with_sizes": sum(bool(r.get("asset_packed_bytes")) for r in reports),
                "bundles_with_dependencies": sum(
                    "dependencies" in r or "asset_dependencies" in r for r in reports
                ),
                "verified_manifests": len(reports),
                "unity_comparison": summary.get("unity_analysis_status"),
            }
        )
    return facts


def _changes(
    db: Session,
    comparison: Comparison,
    base: AnalysisRevision,
    target: AnalysisRevision,
    query: Selection,
    paths: dict[str, str],
    guids: dict[str, str],
) -> dict[str, list[Fact]]:
    # 查询只从当前比较的索引选取，模型提供的路径只用于字面子串过滤。
    groups: dict[str, list[Fact]] = {"apk": [], "unity": [], "bundle": []}
    known = registered_paths(base) | registered_paths(target)
    before = bundle_files(db, base, known)
    after = bundle_files(db, target, known)
    target_members = {path for item in after.values() for path in item.asset_paths or ()}
    complete_manifests = all(item.asset_paths is not None for item in after.values())
    for bundle in match_bundle_changes(before, after):
        title = bundle.bundle.name
        if _matches(query, title + " " + bundle.bundle.path, bundle.status, bundle.delta_bytes):
            groups["bundle"].append(
                {
                    "kind": "bundle",
                    "title": title,
                    "metric": "zip_compressed_bytes",
                    "status": bundle.status,
                    "old_path": bundle.old.path if bundle.old else None,
                    "new_path": bundle.new.path if bundle.new else None,
                    "old_bytes": bundle.old.compressed_bytes if bundle.old else 0,
                    "new_bytes": bundle.new.compressed_bytes if bundle.new else 0,
                    "delta_bytes": bundle.delta_bytes,
                    "added": len(bundle.added_assets) if bundle.added_assets is not None else None,
                    "removed": len(bundle.removed_assets)
                    if bundle.removed_assets is not None
                    else None,
                }
            )
        for resource in compare_bundle_resources(bundle, ""):
            if resource.status in {"UNKNOWN", "SAME_SIZE"}:
                paths.setdefault(
                    resource.path,
                    "Bundle 清单匹配，单项大小未知"
                    if resource.status == "UNKNOWN"
                    else "Bundle 清单匹配，序列化大小相同",
                )
                continue
            paths[resource.path] = "Bundle 内资源清单或序列化大小有变化"
            if _matches(
                query, resource.path + " " + title, resource.status, resource.delta_packed_bytes
            ):
                groups["unity"].append(
                    {
                        "kind": "unity",
                        "title": resource.path,
                        "bundle": title,
                        "still_listed": (
                            resource.path in target_members
                            if complete_manifests or resource.path in target_members
                            else None
                        )
                        if resource.status == "REMOVED"
                        else None,
                        "metric": "bundle_packed_bytes",
                        "status": resource.status,
                        "old_bytes": resource.old_packed_bytes,
                        "new_bytes": resource.new_packed_bytes,
                        "delta_bytes": resource.delta_packed_bytes,
                    }
                )
    changes = (
        select(ChangeRecord)
        .where(
            ChangeRecord.comparison_id == comparison.id,
            ChangeRecord.layer == "apk_entry",
            ChangeRecord.status != "UNCHANGED",
        )
        .execution_options(yield_per=500)
    )
    for entry in db.scalars(changes):
        if entry.object_key in before or entry.object_key in after:
            continue
        if _matches(
            query, entry.object_key + " " + entry.category, entry.status, entry.delta_bytes
        ):
            groups["apk"].append(
                {
                    "kind": "apk",
                    "title": entry.object_key,
                    "status": entry.status,
                    "metric": "zip_compressed_bytes",
                    "old_bytes": entry.old_bytes,
                    "new_bytes": entry.new_bytes,
                    "delta_bytes": entry.delta_bytes,
                    "category": entry.category,
                }
            )
    assets = (
        select(UnityChangeRow)
        .where(
            UnityChangeRow.comparison_id == comparison.id,
            UnityChangeRow.kind == "asset",
            UnityChangeRow.status != "UNCHANGED",
        )
        .execution_options(yield_per=500)
    )
    for row in db.scalars(assets):
        asset = row.details
        for path in asset["old_paths"] + asset["new_paths"]:
            paths[path] = "Unity 资源记录有变化"
        if row.source_guid:
            guids[row.source_guid] = "Unity 资源记录有变化"
        name = next(iter(asset["new_paths"] or asset["old_paths"]), row.asset_type or "未归属")
        if _matches(query, name + " " + (row.asset_type or ""), row.status, row.delta_packed_bytes):
            groups["unity"].append(
                {
                    "kind": "unity",
                    "title": name,
                    "status": row.status,
                    "metric": "unity_packed_bytes",
                    "asset_type": row.asset_type,
                    "guid": row.source_guid,
                    "old_bytes": row.old_packed_bytes,
                    "new_bytes": row.new_packed_bytes,
                    "delta_bytes": row.delta_packed_bytes,
                }
            )
    return groups


def _add_samples(
    db: Session,
    comparison: Comparison,
    base: AnalysisRevision,
    target: AnalysisRevision,
    query: Selection,
    groups: dict[str, list[Fact]],
    facts: list[Fact],
) -> None:
    scope = query.scope
    for kind, rows in groups.items():
        if (
            scope in {"overview", "optimization", "trend", "git"}
            or scope == kind
            or (kind == "bundle" and scope == "apk")
            or (kind == "unity" and scope == "bundle")
        ):
            sample = _ranked(rows, 8 if scope == kind else 3)
            facts.append(
                {
                    "kind": "scope",
                    "title": kind,
                    "matched": len(rows),
                    "shown": len(sample),
                    "directions": dict(Counter(r["status"] for r in rows)),
                }
            )
            facts.extend(sample)
    _source_links(db, base, facts, "base_apk_paths")
    _source_links(db, target, facts, "target_apk_paths")
    selected: dict[str, list[Fact]] = defaultdict(list)
    for fact in facts:
        if fact.get("guid"):
            selected[fact["guid"]].append(fact)
    if selected:
        for change_row in db.scalars(
            select(UnityChangeRow).where(
                UnityChangeRow.comparison_id == comparison.id,
                UnityChangeRow.kind == "importer",
                UnityChangeRow.source_guid.in_(selected.keys()),
            )
        ):
            change = change_row.details
            for side in ("old", "new"):
                settings = change[side]
                values = preview_settings(settings["importer_type"], settings["settings"])
                for resource in selected[change["source_guid"]]:
                    if values:
                        resource[side + "_settings"] = values


def _rules(db: Session, comparison: Comparison, target: AnalysisRevision) -> list[Fact]:
    facts: list[Fact] = []
    findings = db.scalars(
        select(FindingRow)
        .where(
            FindingRow.comparison_id == comparison.id,
            FindingRow.rule_id.in_(
                [
                    "DUPLICATE_ENTRY_CONTENT",
                    "APK_GROWTH_THRESHOLD",
                    "APK_ABSOLUTE_BUDGET",
                    "REPORT_DATA_INCOMPLETE",
                    "ABI_SET_CHANGED",
                ]
            ),
        )
        .order_by(FindingRow.rule_id, FindingRow.finding_key)
        .limit(6)
    ).all()
    versions = {
        r.subject_key.removeprefix("content_sha256:"): r.payload["rule_version"]
        for r in findings
        if r.rule_id == "DUPLICATE_ENTRY_CONTENT"
    }
    duplicates = duplicate_evidence(db, target, versions) if versions else {}
    for finding in findings:
        fact = {
            "kind": "finding",
            "title": finding.payload["title"],
            "rule": finding.rule_id,
            "finding_id": str(finding.id),
            "subject": finding.subject_key,
            "detail": finding.payload["explanation"][:350],
        }
        duplicate = duplicates.get(finding.subject_key.removeprefix("content_sha256:"))
        if duplicate:
            fact.update(
                total_compressed_bytes=duplicate["total_compressed_bytes"],
                max_saving_bytes=duplicate["max_saving_bytes"],
                references=list(
                    dict.fromkeys(
                        source["path"]
                        for entry in duplicate["entries"]
                        for source in entry["resources"]
                    )
                )[:5],
            )
        facts.append(fact)
    return facts


def evidence(db: Session, comparison: Comparison, query: Selection) -> list[Fact]:
    target = db.get(AnalysisRevision, comparison.target_revision_id)
    base = (
        db.get(AnalysisRevision, comparison.base_revision_id)
        if comparison.base_revision_id
        else None
    )
    if (
        not target
        or target.status not in {"READY", "PARTIAL"}
        or (comparison.base_revision_id and (not base or base.status not in {"READY", "PARTIAL"}))
    ):
        raise BuildSizeError("ANALYSIS_NOT_AVAILABLE", "分析修订不可用")
    facts = _overview(db, comparison, base, target, query)
    paths: dict[str, str] = {}
    guids: dict[str, str] = {}
    if base:
        groups = _changes(db, comparison, base, target, query, paths, guids)
        _add_samples(db, comparison, base, target, query, groups, facts)
    scope = query.scope
    keyword = query.keyword.casefold()
    if scope in {"overview", "optimization", "dependencies", "bundle"}:
        facts.extend(_dependencies((target.summary or {}).get("asset_bundles", []), keyword))
    if scope in {"overview", "git", "unity", "bundle", "trend"}:
        # 让匹配范围及最相关的文件在大比较中也能进入有界的模型输入。
        git_facts = _git(db, comparison, paths, guids, keyword if scope == "git" else "")
        facts[1:1] = git_facts[:3]
        facts.extend(git_facts[3:])
    facts.extend(_rules(db, comparison, target))
    if scope in {"overview", "optimization"} and query.direction == "any":
        # 大文件即使没有增量也可排查，文件总长不能直接当作可节省量。
        candidates = select(ApkEntryRow).where(
            ApkEntryRow.revision_id == target.id,
            ApkEntryRow.is_directory.is_(False),
            ApkEntryRow.compressed_bytes >= max(query.min_bytes, 1),
        )
        if query.keyword:
            candidates = candidates.where(
                ApkEntryRow.normalized_path.icontains(query.keyword, autoescape=True)
            )
        for entry in db.scalars(
            candidates.order_by(ApkEntryRow.compressed_bytes.desc(), ApkEntryRow.entry_index).limit(
                5
            )
        ):
            facts.append(
                {
                    "kind": "largest",
                    "title": entry.normalized_path,
                    "metric": "zip_compressed_bytes",
                    "new_bytes": entry.compressed_bytes,
                    "category": entry.category,
                }
            )
    return [{"id": i, **fact} for i, fact in enumerate(facts, 1)]


def model_facts(facts: list[Fact]) -> list[Fact]:
    # 只送展示证据的必要字段，定位键、下载链接与内部 ID 保留在服务端。
    selected = []
    budget = 30000
    for fact in facts:
        safe = {
            key: value
            for key, value in fact.items()
            if key
            not in {
                "finding_id",
                "guid",
                "subject",
                "old_path",
                "new_path",
                "base",
                "head",
                "commits",
            }
        }
        if "points" in safe:
            safe["points"] = [{"number": p["number"], "bytes": p["bytes"]} for p in safe["points"]]
        raw = json.dumps(safe, ensure_ascii=False, separators=(",", ":"))
        if len(raw.encode()) > min(budget, 4800) or re.search(
            r"(?i)://|bearer\s|(?:token|password|secret|api[_-]?key)\s*[:=]|\b(?:sk-|bsi_)[\w-]{8,}|[<>]",
            raw,
        ):
            continue
        selected.append(safe)
        budget -= len(raw.encode())
    return selected
