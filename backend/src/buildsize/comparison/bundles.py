"""从 APK 条目和已核验的构建清单比较首包 Bundle。"""

import re
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Literal

BUNDLE_SUFFIXES = (".bundle", ".assetbundle", ".unity3d", ".ab")
YOO_PREFIX = "assets/yoo/"
YOO_HASH = re.compile(r"_[a-f0-9]{32}(?=\.[^./]+$)", re.IGNORECASE)


@dataclass(frozen=True)
class BundleFile:
    path: str
    name: str
    source: Literal["yooasset", "assetbundle"]
    content_sha256: str
    compressed_bytes: int
    compression_method: int
    asset_paths: frozenset[str] | None
    asset_packed_bytes: dict[str, int] = field(default_factory=dict)

    @property
    def identity(self) -> tuple[str, str]:
        return self.path.rpartition("/")[0], self.name


@dataclass(frozen=True)
class BundleChange:
    old: BundleFile | None
    new: BundleFile | None
    status: str
    added_assets: tuple[str, ...] | None
    removed_assets: tuple[str, ...] | None

    @property
    def key(self) -> str:
        return self.old.path if self.old else self.bundle.path

    @property
    def bundle(self) -> BundleFile:
        item = self.new or self.old
        assert item is not None
        return item

    @property
    def delta_bytes(self) -> int:
        return (self.new.compressed_bytes if self.new else 0) - (
            self.old.compressed_bytes if self.old else 0
        )


def match_bundle_changes(
    old: dict[str, BundleFile], new: dict[str, BundleFile]
) -> list[BundleChange]:
    # 先匹配包内全路径，再匹配唯一的构建名，重复名字的候选保留为增删。
    pairs: list[tuple[BundleFile | None, BundleFile | None]] = [
        (old[path], new[path]) for path in sorted(old.keys() & new.keys())
    ]
    old_unmatched = defaultdict[tuple[str, str], list[BundleFile]](list)
    new_unmatched = defaultdict[tuple[str, str], list[BundleFile]](list)
    for path in sorted(old.keys() - new.keys()):
        old_unmatched[old[path].identity].append(old[path])
    for path in sorted(new.keys() - old.keys()):
        new_unmatched[new[path].identity].append(new[path])
    for identity in sorted(old_unmatched.keys() | new_unmatched.keys()):
        before, after = old_unmatched[identity], new_unmatched[identity]
        if len(before) == len(after) == 1:
            pairs.append((before[0], after[0]))
        else:
            pairs.extend((item, None) for item in before)
            pairs.extend((None, item) for item in after)

    changes = []
    for before_item, after_item in pairs:
        before_assets = before_item.asset_paths if before_item else frozenset()
        after_assets = after_item.asset_paths if after_item else frozenset()
        added = removed = None
        if before_assets is not None and after_assets is not None:
            added = tuple(sorted(after_assets - before_assets))
            removed = tuple(sorted(before_assets - after_assets))
        if before_item is None:
            status = "ADDED"
        elif after_item is None:
            status = "REMOVED"
        elif (
            before_item.path != after_item.path
            or before_item.content_sha256 != after_item.content_sha256
            or added
            or removed
        ):
            status = "MODIFIED"
        elif (
            before_item.compressed_bytes != after_item.compressed_bytes
            or before_item.compression_method != after_item.compression_method
        ):
            status = "PACKAGING_CHANGED"
        else:
            continue
        changes.append(BundleChange(before_item, after_item, status, added, removed))
    return changes


@dataclass(frozen=True)
class BundleResourceChange:
    path: str
    status: str
    old_packed_bytes: int | None
    new_packed_bytes: int | None
    delta_packed_bytes: int | None


def compare_bundle_resources(change: BundleChange, q: str) -> list[BundleResourceChange]:
    # 确认整包不存在时清单为空，包存在但未采集清单时成员关系未知。
    old, new = change.old, change.new
    before = old.asset_paths if old else frozenset()
    after = new.asset_paths if new else frozenset()
    query = q.casefold()
    rows = []
    for path in (before or frozenset()) | (after or frozenset()):
        if query and query not in path.casefold():
            continue
        previous = old.asset_packed_bytes.get(path) if old else None
        current = new.asset_packed_bytes.get(path) if new else None
        if before is not None and path not in before:
            status, delta = "ADDED", current
        elif after is not None and path not in after:
            status, delta = "REMOVED", -previous if previous is not None else None
        elif previous is not None and current is not None:
            delta = current - previous
            status = "SIZE_CHANGED" if delta else "SAME_SIZE"
        else:
            status, delta = "UNKNOWN", None
        rows.append(BundleResourceChange(path, status, previous, current, delta))
    return sorted(
        rows,
        key=lambda row: (
            row.delta_packed_bytes is None,
            -abs(row.delta_packed_bytes or 0),
            row.path,
        ),
    )
