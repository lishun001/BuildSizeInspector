"""配置仅追加版本，比较冻结配置；findings 在 fencing 事务内写入。"""

from collections import defaultdict
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from buildsize.db.models import (
    AnalysisRevision,
    ApkEntryRow,
    Comparison,
    FindingRow,
    Project,
    RuleConfigRow,
    UnityChangeRow,
    UnityContainerRow,
    UnityRecordRow,
)
from buildsize.domain.apk import ApkSnapshot
from buildsize.domain.contracts import BuildMeta
from buildsize.rules.config import RuleSettings
from buildsize.rules.engine import (
    DUPLICATE_IGNORED_PREFIX,
    RES_EXCLUSION_RULE_VERSION,
    UNITY_DUPLICATE_RULE_VERSION,
    RuleInput,
    evaluate,
    is_unity_duplicate_path,
)
from buildsize.services.bundles import registered_paths
from buildsize.services.common import fingerprint

DUPLICATE_PATH_LIMIT = 50
SOURCE_PATH_LIMIT = 20


def current_settings(db: Session, project: Project) -> RuleSettings:
    if project.rules_version == 0:
        return RuleSettings(
            fixed_baseline_id=str(project.fixed_baseline_id) if project.fixed_baseline_id else None
        )
    row = db.scalar(
        select(RuleConfigRow).where(
            RuleConfigRow.project_id == project.id, RuleConfigRow.version == project.rules_version
        )
    )
    assert row is not None
    return RuleSettings.model_validate(row.payload)


def freeze_rules(db: Session, comparison: Comparison, project: Project) -> None:
    comparison.rules_version = project.rules_version
    comparison.rules_snapshot = current_settings(db, project).model_dump(mode="json")


def unity_resource_paths(db: Session, revision: AnalysisRevision) -> set[str]:
    paths = registered_paths(revision)
    for container_paths in db.scalars(
        select(UnityContainerRow.apk_paths).where(
            UnityContainerRow.revision_id == revision.id, UnityContainerRow.mapping_state == "exact"
        )
    ):
        paths.update(container_paths)
    return paths


def _entry_resources(
    db: Session, revision: AnalysisRevision, paths: set[str]
) -> dict[str, dict[str, Any]]:
    # 只接受冻结修订中的精确容器映射。路径相同的多个序列化对象共用一条来源。
    by_path: dict[str, dict[str, set[str]]] = defaultdict(dict)
    truncated: set[str] = set()
    apk_path = UnityContainerRow.apk_paths[0].as_string()
    query = (
        select(apk_path, UnityRecordRow.source_path, UnityRecordRow.asset_type)
        .select_from(UnityContainerRow)
        .join(UnityRecordRow, UnityRecordRow.container_id == UnityContainerRow.id)
        .where(
            UnityContainerRow.revision_id == revision.id,
            UnityContainerRow.mapping_state == "exact",
            apk_path.in_(paths),
            UnityRecordRow.source_path.is_not(None),
            UnityRecordRow.source_path != "",
        )
        .order_by(UnityContainerRow.container_index, UnityRecordRow.record_index)
        .execution_options(yield_per=500)
    )

    def add_source(path: str, source: str, asset_type: str | None) -> None:
        resources = by_path[path]
        if len(resources) >= SOURCE_PATH_LIMIT and source not in resources:
            truncated.add(path)
            return
        types = resources.setdefault(source, set())
        if asset_type:
            types.add(asset_type)

    for path, source, asset_type in db.execute(query):
        add_source(path, source, asset_type)

    bundles = {
        bundle["apk_path"]: bundle
        for bundle in (revision.summary or {}).get("asset_bundles", ())
        if bundle["apk_path"] in paths
    }
    for path, bundle in bundles.items():
        for source in bundle["asset_paths"]:
            add_source(path, source, None)
    return {
        path: {
            "bundle_name": bundles[path]["name"] if path in bundles else None,
            "resources": [
                {"path": source, "types": sorted(types)} for source, types in by_path[path].items()
            ],
            "resources_truncated": path in truncated,
        }
        for path in paths
    }


def duplicate_evidence(
    db: Session, revision: AnalysisRevision, versions: dict[str, str | None]
) -> dict[str, dict[str, Any]]:
    # 一次读取本页重复组，按各自生成时的规则过滤。展示截断不影响整组计量。
    unity_paths = (
        unity_resource_paths(db, revision)
        if UNITY_DUPLICATE_RULE_VERSION in versions.values()
        else set()
    )
    query = (
        select(
            ApkEntryRow.content_sha256,
            ApkEntryRow.normalized_path,
            ApkEntryRow.category,
            ApkEntryRow.is_directory,
            ApkEntryRow.uncompressed_bytes,
            ApkEntryRow.compressed_bytes,
        )
        .where(
            ApkEntryRow.revision_id == revision.id, ApkEntryRow.content_sha256.in_(versions.keys())
        )
        .order_by(ApkEntryRow.entry_index)
        .execution_options(yield_per=500)
    )
    groups: dict[str, dict[str, Any]] = {}
    for digest, path, category, directory, size, compressed in db.execute(query):
        version = versions[digest]
        if version in {RES_EXCLUSION_RULE_VERSION, UNITY_DUPLICATE_RULE_VERSION} and (
            directory or not size
        ):
            continue
        if version == UNITY_DUPLICATE_RULE_VERSION and not is_unity_duplicate_path(
            path, category, unity_paths
        ):
            continue
        if version == RES_EXCLUSION_RULE_VERSION and path.startswith(DUPLICATE_IGNORED_PREFIX):
            continue
        group = groups.setdefault(
            digest,
            {
                "entries": [],
                "entry_count": 0,
                "total_compressed_bytes": 0,
                "smallest": compressed,
            },
        )
        group["entry_count"] += 1
        group["total_compressed_bytes"] += compressed
        group["smallest"] = min(group["smallest"], compressed)
        if len(group["entries"]) < DUPLICATE_PATH_LIMIT:
            group["entries"].append({"path": path, "compressed_bytes": compressed})

    paths = {entry["path"] for group in groups.values() for entry in group["entries"]}
    resources = _entry_resources(db, revision, paths) if paths else {}
    for group in groups.values():
        group["paths"] = [entry["path"] for entry in group["entries"]]
        group["paths_truncated"] = group["entry_count"] > len(group["paths"])
        group["max_saving_bytes"] = group["total_compressed_bytes"] - group.pop("smallest")
        for entry in group["entries"]:
            entry.update(resources[entry["path"]])
    return groups


def persist_findings(
    db: Session,
    comparison: Comparison,
    base: ApkSnapshot | None,
    target: ApkSnapshot,
    old_meta: BuildMeta | None,
    new_meta: BuildMeta,
    revision: AnalysisRevision,
    coverage: dict[str, str],
    unity_summary: dict[str, Any],
) -> None:
    if comparison.rules_snapshot is None:
        # 旧比较没有历史配置证据，重算时使用并记录当前版本，不能假装存在旧配置。
        project = db.get(Project, comparison.project_id)
        assert project is not None
        freeze_rules(db, comparison, project)
    settings = RuleSettings.model_validate(comparison.rules_snapshot)
    if comparison.base_revision_id:
        old_revision = db.get(AnalysisRevision, comparison.base_revision_id)
        if old_revision:
            coverage = {
                **coverage,
                **{
                    "base." + key: state
                    for key, state in (old_revision.summary or {}).get("coverage", {}).items()
                    if key != "android_metadata"
                },
            }
    assets: list[dict[str, Any]] = []
    importers: list[dict[str, Any]] = []
    for row in db.scalars(
        select(UnityChangeRow).where(UnityChangeRow.comparison_id == comparison.id)
    ):
        (assets if row.kind == "asset" else importers).append(row.details)
    value = RuleInput(
        str(revision.id),
        str(comparison.base_revision_id) if base else None,
        base,
        target,
        old_meta,
        new_meta,
        comparison.comparable,
        coverage,
        assets,
        importers,
        unity_summary,
        reported_unity_paths=(
            frozenset(unity_resource_paths(db, revision))
            if target.duplicate_content
            else frozenset()
        ),
    )
    counts: dict[str, int] = {}
    total = 0
    for item in evaluate(value, settings):
        total += 1
        counts[item.rule_id] = counts.get(item.rule_id, 0) + 1
        if total <= 5000:
            db.add(
                FindingRow(
                    comparison_id=comparison.id,
                    finding_key=fingerprint([item.rule_id, item.subject.model_dump()]),
                    rule_id=item.rule_id,
                    confidence=item.confidence,
                    severity=item.severity,
                    subject_key=item.subject.key,
                    payload=item.model_dump(mode="json"),
                    review_state="unreviewed",
                    review_version=0,
                )
            )
    summary = dict(comparison.summary or {})
    summary.update(
        finding_count=total,
        stored_finding_count=min(total, 5000),
        findings_truncated=total > 5000,
        finding_counts=counts,
        rules_version=comparison.rules_version,
        quality_gate=("WARN" if counts.get("APK_GROWTH_THRESHOLD") else "PASS")
        if comparison.comparable and base
        else "SKIPPED",
        absolute_budget_gate="NOT_CONFIGURED"
        if settings.absolute_budget_bytes is None
        else "WARN"
        if counts.get("APK_ABSOLUTE_BUDGET")
        else "PASS",
    )
    comparison.summary = summary
