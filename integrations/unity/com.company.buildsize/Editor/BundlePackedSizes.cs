using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEditor.Build;
using UnityEditor.Build.Reporting;
using UnityEngine;

namespace BuildSize.Editor
{
    // Player 开始时 GetLatestReport 已指向 Player，需在旧的 Bundle 报告被释放前读取。
    public sealed class BundlePackedSizes : BuildPlayerProcessor
    {
        const int MaxRecords = 100000;
        const string SessionKey = "BuildSize.BundlePackedSizes";
        static readonly Dictionary<(string Hash, string EncryptedSource), Dictionary<string, long>> Sizes = new();
        static string capturedRunId;
        static string capturedTarget;
        public override int callbackOrder => 0;

        [Serializable]
        sealed class Snapshot
        {
            public string RunId;
            public string Target;
            public Bundle[] Bundles;
        }

        [Serializable]
        sealed class Bundle
        {
            public string Hash;
            public string EncryptedSource;
            public string[] Paths;
            public long[] Bytes;
        }

        static bool Enabled(out string runId)
        {
            runId = Environment.GetEnvironmentVariable("BUILDSIZE_RUN_ID");
            return Guid.TryParseExact(runId, "D", out _)
                && !string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("BUILDSIZE_REPORT_DIR"));
        }

        /// <summary>在本次 Bundle 流程成功后、开始构建 Player 前保存已核验的序列化大小。</summary>
        public static bool CaptureAfterBuild(BuildTarget target, string outputDirectory, DateTime startedUtc)
        {
            if (!Enabled(out string runId)) return false;
            try
            {
                Sizes.Clear();
                capturedRunId = null;
                SessionState.EraseString(SessionKey);
                var report = BuildReport.GetLatestReport();
                if (!report) throw new InvalidDataException();
                var summary = report.summary;
                if (summary.buildType != BuildType.AssetBundle || summary.result != BuildResult.Succeeded
                    || summary.platform != target || summary.buildStartedAt < startedUtc
                    || new DirectoryInfo(summary.outputPath).FullName != new DirectoryInfo(outputDirectory).FullName)
                    throw new InvalidDataException();
                int remaining = MaxRecords;
                Capture(report, ref remaining);
                if (Sizes.Count == 0) throw new InvalidDataException();

                // Guru 在 Bundle 与 Player 之间可能重载程序集，只在本次 Editor 会话内传递快照。
                var snapshot = new Snapshot
                {
                    RunId = runId,
                    Target = target.ToString(),
                    Bundles = Sizes.Select(pair => new Bundle
                    {
                        Hash = pair.Key.Hash,
                        EncryptedSource = pair.Key.EncryptedSource,
                        Paths = pair.Value.Keys.ToArray(),
                        Bytes = pair.Value.Values.ToArray(),
                    }).ToArray(),
                };
                string json = JsonUtility.ToJson(snapshot);
                if (System.Text.Encoding.UTF8.GetByteCount(json) > BoundedJson.MaxBytes)
                    throw new InvalidDataException();
                SessionState.SetString(SessionKey, json);
                Sizes.Clear();
                return true;
            }
            catch (Exception error)
            {
                Sizes.Clear();
                Debug.LogWarning("[BuildSize] Bundle 构建报告采集失败：" + error.GetType().Name);
                return false;
            }
        }

        internal static bool Restore(string runId, string target)
        {
            if (capturedRunId == runId && capturedTarget == target && Sizes.Count > 0) return true;
            Sizes.Clear();
            capturedRunId = null;
            try
            {
                string json = SessionState.GetString(SessionKey, "");
                if (string.IsNullOrEmpty(json)) return false;
                var snapshot = JsonUtility.FromJson<Snapshot>(json);
                if (snapshot.RunId != runId || snapshot.Target != target) return false;
                foreach (var bundle in snapshot.Bundles)
                {
                    var values = new Dictionary<string, long>(StringComparer.Ordinal);
                    for (int index = 0; index < bundle.Paths.Length; index++)
                        values.Add(bundle.Paths[index], bundle.Bytes[index]);
                    string source = string.IsNullOrEmpty(bundle.EncryptedSource) ? null : bundle.EncryptedSource;
                    Sizes.Add((bundle.Hash, source), values);
                }
                capturedRunId = runId;
                capturedTarget = target;
                return Sizes.Count > 0;
            }
            catch (Exception error)
            {
                Sizes.Clear();
                Debug.LogWarning("[BuildSize] Bundle 大小快照读取失败：" + error.GetType().Name);
                return false;
            }
        }

        public override void PrepareForBuild(BuildPlayerContext context)
        {
            if (!Enabled(out string runId)) return;
            var target = context.BuildPlayerOptions.target;
            if (Restore(runId, target.ToString())) return;
            capturedRunId = runId;
            capturedTarget = target.ToString();
            try
            {
                int remaining = MaxRecords;
                foreach (var report in Resources.FindObjectsOfTypeAll<BuildReport>())
                {
                    var summary = report.summary;
                    if (UnityEditor.EditorUtility.IsPersistent(report)
                        || summary.buildType != BuildType.AssetBundle || summary.result != BuildResult.Succeeded
                        || summary.platform != target) continue;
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
