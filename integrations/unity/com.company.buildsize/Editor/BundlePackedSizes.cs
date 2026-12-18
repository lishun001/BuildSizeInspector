using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;

namespace BuildSize.Editor
{
    // Player 开始时 GetLatestReport 已指向 Player，需在旧的 Bundle 报告被释放前读取。
    public sealed class BundlePackedSizes : BuildPlayerProcessor
    {
        const int MaxRecords = 100000;
        static readonly Dictionary<(string Hash, string EncryptedSource), Dictionary<string, long>> Sizes = new();
        static string capturedRunId;
        public override int callbackOrder => 0;

        public override void PrepareForBuild(BuildPlayerContext context)
        {
            Sizes.Clear();
            capturedRunId = Environment.GetEnvironmentVariable("BUILDSIZE_RUN_ID");
            if (!Guid.TryParseExact(capturedRunId, "D", out _)
                || string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("BUILDSIZE_REPORT_DIR"))) return;
            try
            {
                int remaining = MaxRecords;
                foreach (var report in Resources.FindObjectsOfTypeAll<BuildReport>())
                {
                    var summary = report.summary;
                    if (UnityEditor.EditorUtility.IsPersistent(report)
                        || summary.buildType != BuildType.AssetBundle || summary.result != BuildResult.Succeeded
                        || summary.platform != context.BuildPlayerOptions.target) continue;
                    Capture(report, ref remaining);
                }
            }
            catch (Exception error)
            {
                Sizes.Clear();
                Debug.LogWarning("[BuildSize] Bundle 资源大小采集失败：" + error.GetType().Name);
            }
        }

        static void Capture(BuildReport report, ref int remaining)
        {
            var files = report.GetFiles();
            // 在同一报告里精确关联 Bundle 输出及其 CAB、.resS、.resource 子文件。
            var children = files.ToLookup(file => Path.GetDirectoryName(Path.GetFullPath(file.path)), StringComparer.Ordinal);
            var names = files.ToLookup(file => Path.GetFileName(file.path), StringComparer.Ordinal);
            var packed = report.packedAssets.ToLookup(item => item.shortPath, StringComparer.Ordinal);
            var summary = report.summary;
            foreach (var output in files.Where(file => file.role == CommonRoles.assetBundle))
            {
                var file = new FileInfo(output.path);
                // Unity 6 报告中的时间已是 UTC，重复转换会引入本机时区偏移。
                if (!file.Exists || (file.Attributes & FileAttributes.ReparsePoint) != 0
                    || (ulong)file.Length != output.size
                    || file.LastWriteTimeUtc < summary.buildStartedAt
                    || file.LastWriteTimeUtc > summary.buildEndedAt) continue;
                var sizes = new Dictionary<string, long>(StringComparer.Ordinal);
                foreach (var container in children[file.FullName])
                {
                    string name = Path.GetFileName(container.path);
                    if (names[name].Count() != 1 || packed[name].Count() != 1)
                    {
                        sizes.Clear();
                        break;
                    }
                    foreach (var item in packed[name].Single().contents)
                    {
                        if (--remaining < 0) throw new InvalidDataException("Bundle 记录超过采集上限");
                        string path = item.sourceAssetPath;
                        if (string.IsNullOrEmpty(path)) continue;
                        sizes.TryGetValue(path, out long previous);
                        sizes[path] = BoundedJson.Number((ulong)previous + item.packedSize);
                    }
                }
                if (sizes.Count == 0) continue;
                Sizes[(BoundedJson.Sha256(file.FullName), null)] = sizes;
                // YooAsset 2.1 的加密产物必须同时匹配原始输出路径和最终文件摘要。
                if (file.Directory.Name != "OutputCache") continue;
                var encrypted = new FileInfo(file.FullName + ".encrypt");
                if (encrypted.Exists && (encrypted.Attributes & FileAttributes.ReparsePoint) == 0
                    && encrypted.LastWriteTimeUtc >= file.LastWriteTimeUtc)
                    Sizes[(BoundedJson.Sha256(encrypted.FullName), file.FullName)] = sizes;
            }
        }

        internal static Dictionary<string, object> ForAssets(string runId, string hash, string encryptedSource, string[] assets)
        {
            if (capturedRunId != runId || !Sizes.TryGetValue((hash, encryptedSource), out var sizes)) return null;
            return assets.Where(sizes.ContainsKey).ToDictionary(path => path, path => (object)sizes[path],
                StringComparer.Ordinal);
        }
    }
}
