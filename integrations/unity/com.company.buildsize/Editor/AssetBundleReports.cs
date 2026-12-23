using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEngine;

namespace BuildSize.Editor
{
    /// <summary>采集随 APK 发布的 AssetBundle 构建清单。</summary>
    public static class AssetBundleReports
    {
        const int MaxBundles = 10000;
        const int MaxAssetPaths = 100000;
        const int MaxPathLength = 1024;
        static readonly char[] InvalidPartChars = { '/', '\\', ':', '\0' };
        static readonly Dictionary<string, Entry> Custom = new(StringComparer.Ordinal);
        static string customRunId;
        static int customAssetCount;

        sealed class Entry
        {
            public string Path;
            public string Name;
            public string Source;
            public string Sha256;
            public string[] Assets;
            public string EncryptedSource;
            public string[] Dependencies;
            public Dictionary<string, object> AssetDependencies;

            public object ToJson(string runId, ref int measured)
            {
                var result = new Dictionary<string, object>
                {
                    { "apk_path", "assets/" + Path },
                    { "name", Name },
                    { "source", Source },
                    { "content_sha256", Sha256 },
                    { "asset_paths", Assets },
                };
                var sizes = BundlePackedSizes.ForAssets(runId, Sha256, EncryptedSource, Assets);
                if (Dependencies != null) result.Add("dependencies", Dependencies);
                if (AssetDependencies != null) result.Add("asset_dependencies", AssetDependencies);
                if (sizes != null && sizes.Count > 0)
                {
                    result.Add("asset_packed_bytes", sizes);
                    measured += sizes.Count;
                }
                return result;
            }
        }

        /// <summary>在成功构建并复制到 StreamingAssets 后，登记自定义包与构建清单。</summary>
        public static bool RegisterCustomBundle(string streamingPath, string bundleName, IEnumerable<string> assets)
        {
            string runId = Environment.GetEnvironmentVariable("BUILDSIZE_RUN_ID");
            if (!Guid.TryParseExact(runId, "D", out _)) return false;
            if (customRunId != runId)
            {
                customRunId = runId;
                Custom.Clear();
                customAssetCount = 0;
            }
            try
            {
                var record = CreateEntry(Application.streamingAssetsPath, streamingPath, bundleName, "custom", assets);
                Custom.TryGetValue(streamingPath, out var previous);
                int count = customAssetCount - (previous?.Assets.Length ?? 0) + record.Assets.Length;
                if (count > MaxAssetPaths || (previous == null && Custom.Count >= MaxBundles))
                    throw new InvalidDataException("Bundle 清单超过采集上限");
                Custom[streamingPath] = record;
                customAssetCount = count;
                return true;
            }
            catch (Exception error) when (IsCaptureError(error))
            {
                Debug.LogWarning("[BuildSize] 自定义 Bundle 清单采集失败：" + error.GetType().Name);
                return false;
            }
        }

        internal static List<object> Capture(string projectRoot, string target, string runId, List<string> warnings)
        {
            var rows = new Dictionary<string, Entry>(StringComparer.Ordinal);
            int assetCount = 0;
            int dependencyCount = 0;
            if (customRunId == runId)
            {
                foreach (var item in Custom) rows.Add(item.Key, item.Value);
                assetCount = customAssetCount;
            }
            string streaming = Path.Combine(projectRoot, "Assets", "StreamingAssets");
            string yoo = Path.Combine(streaming, "yoo");
            if (Directory.Exists(yoo))
            {
                try
                {
                    foreach (var package in Directory.EnumerateDirectories(yoo).Take(MaxBundles))
                    {
                        try
                        {
                            ReadYooPackage(projectRoot, target, streaming, package, rows, ref assetCount, ref dependencyCount);
                        }
                        catch (Exception error) when (IsCaptureError(error))
                        {
                            warnings.Add("BUILDSIZE_BUNDLE_REPORT_UNAVAILABLE: YooAsset " + error.GetType().Name);
                        }
                        if (rows.Count >= MaxBundles || assetCount >= MaxAssetPaths) break;
                    }
                }
                catch (Exception error) when (IsCaptureError(error))
                {
                    warnings.Add("BUILDSIZE_BUNDLE_REPORT_UNAVAILABLE: " + error.GetType().Name);
                }
            }
            bool captured = rows.Count > 0 && BundlePackedSizes.Restore(runId, target);
            int measured = 0;
            var result = new List<object>(rows.Count);
            foreach (var item in rows.OrderBy(item => item.Key, StringComparer.Ordinal))
                result.Add(item.Value.ToJson(runId, ref measured));
            if (measured < assetCount)
            {
                string reason = captured ? "PARTIAL_MAPPING" : "NO_REPORT";
                warnings.Add($"BUILDSIZE_BUNDLE_SIZES_{reason}: {measured}/{assetCount}");
            }
            if (dependencyCount > MaxAssetPaths) warnings.Add("BUILDSIZE_BUNDLE_DEPENDENCIES_PARTIAL");
            return result;
        }

        static void ReadYooPackage(string projectRoot, string target, string streaming, string package,
            Dictionary<string, Entry> rows, ref int assetCount, ref int dependencyCount)
        {
            string name = Path.GetFileName(package);
            if (!SafePart(name)) return;
            var pointers = Directory.EnumerateFiles(package, "*.version")
                .Where(path => path.EndsWith("_" + name + ".version", StringComparison.Ordinal))
                .Take(2)
                .ToArray();
            if (pointers.Length == 0) return;
            if (pointers.Length != 1 || new FileInfo(pointers[0]).Length > 1024)
                throw new InvalidDataException("YooAsset 版本文件无效");
            string version = File.ReadAllText(pointers[0]).Trim();
            if (!SafePart(version)) throw new InvalidDataException("YooAsset 版本号无效");

            string reportPath = Path.Combine(projectRoot, "Bundles", target, name, version, $"BuildReport_{name}_{version}.json");
            var info = new FileInfo(reportPath);
            if (!info.Exists || info.Length > BoundedJson.MaxBytes)
                throw new InvalidDataException("YooAsset 报告缺失或超过上限");
            var report = JsonUtility.FromJson<YooReport>(File.ReadAllText(reportPath));
            if (report?.Summary?.YooVersion?.StartsWith("2.1.", StringComparison.Ordinal) != true
                || report.Summary.BuildPackageName != name || report.Summary.BuildPackageVersion != version
                || report.BundleInfos == null || report.BundleInfos.Length > MaxBundles)
                throw new InvalidDataException("YooAsset 2.1 报告版本或包身份不匹配");

            var assets = (report.AssetInfos ?? Array.Empty<YooAssetInfo>())
                .Where(asset => asset != null && asset.AssetPath != null && asset.DependAssets != null)
                .ToLookup(asset => asset.MainBundleName, StringComparer.Ordinal);
            foreach (var bundle in report.BundleInfos)
            {
                if (bundle == null || !SafePart(bundle.FileName) || bundle.AllBuiltinAssets == null) continue;
                var file = new FileInfo(Path.Combine(package, bundle.FileName));
                if (!file.Exists || file.Length != bundle.FileSize) continue;
                string relative = $"yoo/{name}/{bundle.FileName}";
                if (rows.ContainsKey(relative)) continue;
                var entry = CreateEntry(streaming, relative, bundle.BundleName, "yooasset", bundle.AllBuiltinAssets);
                // 只采集报告声明的成员关系，保留未知与空依赖的区别。
                if (dependencyCount <= MaxAssetPaths)
                {
                    var members = new HashSet<string>(entry.Assets, StringComparer.Ordinal);
                    var references = assets[entry.Name].Where(asset => members.Contains(asset.AssetPath)).ToArray();
                    int count = (bundle.DependBundles?.Length ?? 0) + references.Sum(asset => asset.DependAssets.Length);
                    if (dependencyCount + count > MaxAssetPaths || bundle.DependBundles?.Length > MaxBundles
                        || (bundle.DependBundles ?? Array.Empty<string>()).Concat(references.SelectMany(a => a.DependAssets))
                            .Any(path => string.IsNullOrEmpty(path) || path.Length > MaxPathLength))
                        dependencyCount = MaxAssetPaths + 1;
                    else
                    {
                        dependencyCount += count;
                        entry.Dependencies = bundle.DependBundles;
                        if (references.Length > 0)
                            entry.AssetDependencies = references.GroupBy(a => a.AssetPath, StringComparer.Ordinal)
                                .ToDictionary(group => group.Key, group => (object)group.SelectMany(a => a.DependAssets)
                                    .Distinct(StringComparer.Ordinal).OrderBy(path => path, StringComparer.Ordinal).ToArray());
                    }
                }
                if (bundle.Encrypted && SafePart(bundle.BundleName))
                    entry.EncryptedSource = Path.Combine(projectRoot, "Bundles", target, name, "OutputCache", bundle.BundleName);
                if (rows.Count >= MaxBundles || assetCount + entry.Assets.Length > MaxAssetPaths)
                    throw new InvalidDataException("Bundle 清单超过采集上限");
                rows.Add(relative, entry);
                assetCount += entry.Assets.Length;
            }
        }

        static Entry CreateEntry(string streaming, string path, string name, string source, IEnumerable<string> assets)
        {
            if (string.IsNullOrWhiteSpace(path) || path.Length > MaxPathLength - "assets/".Length
                || !path.Split('/').All(SafePart)
                || string.IsNullOrWhiteSpace(name) || name.Length > MaxPathLength || assets == null)
                throw new InvalidDataException("Bundle 路径、名称或资源清单无效");
            var sourcePaths = assets.Take(MaxAssetPaths + 1).ToArray();
            if (sourcePaths.Length > MaxAssetPaths
                || sourcePaths.Any(item => string.IsNullOrWhiteSpace(item) || item.Length > MaxPathLength))
                throw new InvalidDataException("Bundle 资源路径无效或超过上限");
            return new Entry
            {
                Path = path,
                Name = name,
                Source = source,
                Sha256 = BoundedJson.Sha256(Path.Combine(streaming, path)),
                Assets = sourcePaths.Distinct(StringComparer.Ordinal).OrderBy(item => item, StringComparer.Ordinal).ToArray(),
            };
        }

        static bool SafePart(string value) => !string.IsNullOrWhiteSpace(value)
            && value != "." && value != ".." && value.IndexOfAny(InvalidPartChars) < 0;

        static bool IsCaptureError(Exception error) => error is IOException || error is InvalidDataException
            || error is UnauthorizedAccessException || error is ArgumentException;

        [Serializable]
        sealed class YooReport
        {
            public YooSummary Summary = null;
            public YooBundle[] BundleInfos = null;
            public YooAssetInfo[] AssetInfos = null;
        }

        [Serializable]
        sealed class YooAssetInfo
        {
            public string MainBundleName = null;
            public string AssetPath = null;
            public string[] DependAssets = null;
        }

        [Serializable]
        sealed class YooSummary
        {
            public string YooVersion = null;
            public string BuildPackageName = null;
            public string BuildPackageVersion = null;
        }

        [Serializable]
        sealed class YooBundle
        {
            public string BundleName = null;
            public string FileName = null;
            public long FileSize = 0;
            public bool Encrypted = false;
            public string[] AllBuiltinAssets = null;
            public string[] DependBundles = null;
        }
    }
}
