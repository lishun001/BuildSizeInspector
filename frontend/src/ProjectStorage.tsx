import { useState } from "react";
import { Link } from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  InputNumber,
  Modal,
  Select,
  Space,
  Typography,
} from "antd";
import { api } from "./api";
import { Bytes, ErrorBox, useData } from "./components";
import type { Project } from "./types";

type Usage = {
  total_bytes: number;
  apk_bytes: number;
  file_count: number;
  missing_count: number;
  marked_bytes: number;
  next_cleanup_at: string | null;
};

type Plan = {
  plan_id: string;
  missing_count: number;
  mark_bytes: number;
  delete_bytes: number;
  mark_blobs: number;
  delete_blobs: number;
  expire_artifacts: number;
  expire_indices: number;
  expire_uploads: number;
  cancel_marks: number;
  build_count: number;
  builds: { build_id: string; build_number: string; variant: string }[];
};

function StorageBytes({ value }: { value: number }) {
  if (value === 0 || value >= 1048576 / 100) return <Bytes value={value} />;
  return (
    <Typography.Text
      className="number"
      title={`${value} bytes`}
      copyable={{ text: String(value) }}
    >
      &lt;0.01 MiB
    </Typography.Text>
  );
}

export function ProjectStorage({
  project,
  onAudit,
}: {
  project: Project;
  onAudit: () => void;
}) {
  const path = `/projects/${encodeURIComponent(project.key)}/storage`;
  const [refresh, setRefresh] = useState(0);
  const { data, loading, error } = useData<Usage>(path, refresh);
  const [scope, setScope] = useState<"old_apks" | "retention">("old_apks");
  const [days, setDays] = useState<number | null>(project.retention_days.apk);
  const [plan, setPlan] = useState<Plan>();
  const [done, setDone] = useState<Plan>();
  const [failure, setFailure] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const apkOnly = scope === "old_apks";
  const actionable =
    plan &&
    (plan.missing_count ||
      plan.expire_artifacts ||
      plan.mark_blobs ||
      plan.delete_blobs ||
      plan.cancel_marks ||
      plan.expire_uploads ||
      plan.expire_indices);
  async function cleanup(preview?: Plan) {
    setBusy(true);
    setFailure(undefined);
    setDone(undefined);
    try {
      const result = await api<Plan>(
        path + (preview ? "/apply/" + preview.plan_id : "/preview"),
        { method: "POST", body: apkOnly ? { scope, days } : { scope } },
      );
      if (preview) {
        setPlan(undefined);
        setDone(result);
      } else setPlan(result);
      onAudit();
    } catch (e) {
      setPlan(undefined);
      setFailure(e as Error);
    } finally {
      if (preview) setRefresh((n) => n + 1);
      setBusy(false);
    }
  }

  return (
    <Card
      title="项目磁盘占用"
      extra={
        <Button
          type="link"
          disabled={busy}
          loading={loading}
          onClick={() => setRefresh((n) => n + 1)}
        >
          刷新统计
        </Button>
      }
    >
      {error && <ErrorBox error={error} />}
      {loading && <span role="status">正在统计项目文件…</span>}
      {data && (
        <>
          <dl className="storage-usage">
            <div>
              <dt>合计 · {data.file_count} 个文件</dt>
              <dd>
                <StorageBytes value={data.total_bytes} />
              </dd>
            </div>
            <div>
              <dt>APK</dt>
              <dd>
                <StorageBytes value={data.apk_bytes} />
              </dd>
            </div>
            <div>
              <dt>报告及其他产物</dt>
              <dd>
                <StorageBytes value={data.total_bytes - data.apk_bytes} />
              </dd>
            </div>
          </dl>
          <p className="muted">
            按本项目已登记的文件长度统计，相同内容只计一次。数据库和临时文件不计入。
          </p>
          {data.missing_count > 0 && (
            <Alert
              type="warning"
              title={`另有 ${data.missing_count} 个登记文件缺失，未计入占用。`}
            />
          )}
          {data.next_cleanup_at && (
            <p>
              其中 <StorageBytes value={data.marked_bytes} /> 已标记待删除。
              {Date.parse(data.next_cleanup_at) <= Date.now()
                ? "已有文件满 24 小时，可重新预览清理。"
                : `最早可在 ${new Date(data.next_cleanup_at).toLocaleString()}（本地时间）重新预览清理。`}
            </p>
          )}
        </>
      )}
      {failure && <ErrorBox error={failure} />}
      {done && (
        <Alert
          type="success"
          title="清理计划已执行"
          description={
            <>
              {done.delete_blobs ? (
                <>
                  已删除 {done.delete_blobs} 个文件，合计{" "}
                  <StorageBytes value={done.delete_bytes} />。
                </>
              ) : (
                "本次未删除磁盘文件。"
              )}
              {done.missing_count > 0 &&
                `${done.missing_count} 个文件已缺失，仅更新登记状态。`}
              {done.expire_artifacts > 0 &&
                `${done.expire_artifacts} 份原始产物已过期。`}
              {done.expire_uploads > 0 &&
                `${done.expire_uploads} 次上传已过期。`}
              {done.expire_indices > 0 &&
                `已清除 ${done.expire_indices} 份旧索引。`}
              {done.cancel_marks > 0 &&
                `已取消 ${done.cancel_marks} 个删除标记。`}
              {done.mark_blobs > 0 && (
                <>
                  另有 <StorageBytes value={done.mark_bytes} /> 已标记，满 24
                  小时后需再次预览并确认删除。
                </>
              )}
            </>
          }
        />
      )}
      {project.role === "admin" && (
        <div className="storage-actions">
          <Space wrap>
            <Select
              aria-label="清理范围"
              value={scope}
              disabled={busy}
              onChange={setScope}
              options={[
                { value: "old_apks", label: "仅清理旧 APK" },
                { value: "retention", label: "按保留策略清理" },
              ]}
            />
            {apkOnly && (
              <Space>
                入库超过
                <InputNumber
                  aria-label="APK 入库天数"
                  min={1}
                  max={36500}
                  precision={0}
                  value={days}
                  onChange={setDays}
                  disabled={busy}
                />
                天
              </Space>
            )}
            <Button
              type="primary"
              onClick={() => cleanup()}
              loading={busy && !plan}
              disabled={
                !data || (apkOnly && (!days || days < 1 || days > 36500))
              }
            >
              预览清理
            </Button>
          </Space>
          <p className="muted">
            {apkOnly
              ? "保留报告、分析结果及各变体最新已分析的 APK。跳过固定基线、手动保护的构建、活跃任务和仍有其他引用的文件。"
              : "按下方保留策略处理过期产物、未完成上传和无引用的旧索引。"}
          </p>
        </div>
      )}
      <Modal
        open={!!plan}
        title={`清理预览 · ${project.name}`}
        onCancel={() => {
          if (!busy) setPlan(undefined);
        }}
        onOk={() => {
          if (actionable) void cleanup(plan);
        }}
        okText="确认清理"
        cancelText={actionable ? "取消" : "关闭"}
        okButtonProps={{ danger: true, disabled: !actionable }}
        confirmLoading={busy}
        cancelButtonProps={{ disabled: busy }}
        closable={!busy}
      >
        {plan && (
          <>
            <p>
              {apkOnly
                ? `仅清理入库超过 ${days} 天的旧 APK，保留报告、分析结果和版本对比。`
                : "按项目保留策略清理过期数据。"}
            </p>
            {actionable ? (
              <>
                <p>
                  {plan.delete_blobs ? (
                    <>
                      本次删除 {plan.delete_blobs} 个文件，合计{" "}
                      <StorageBytes value={plan.delete_bytes} />。
                    </>
                  ) : (
                    "本次不会立即释放磁盘空间。"
                  )}
                </p>
                {plan.mark_blobs > 0 && (
                  <p>
                    待标记 {plan.mark_blobs} 个文件，共{" "}
                    <StorageBytes value={plan.mark_bytes} />
                    。满 24 小时后再次预览并确认删除。
                  </p>
                )}
                {plan.missing_count > 0 && (
                  <p>
                    {plan.missing_count}{" "}
                    个文件已缺失，只更新登记状态，不计入待删除文件数量和大小。
                  </p>
                )}
                {!apkOnly && (
                  <p>
                    过期上传 {plan.expire_uploads} 个，清除旧索引{" "}
                    {plan.expire_indices} 份，取消删除标记 {plan.cancel_marks}{" "}
                    个。
                  </p>
                )}
                {plan.build_count > 0 && (
                  <details open>
                    <summary>
                      涉及 {plan.build_count} 次构建的产物
                      {plan.build_count > plan.builds.length &&
                        "（仅列前 20 个）"}
                    </summary>
                    <ul className="storage-builds">
                      {plan.builds.map((build) => (
                        <li key={build.build_id}>
                          <Link
                            to={`/builds/${build.build_id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            构建 #{build.build_number}
                          </Link>{" "}
                          · {build.variant}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <Alert
                  type="warning"
                  title="此操作不可撤销"
                  description={
                    plan.expire_artifacts > 0
                      ? `确认后，${plan.expire_artifacts} 份${apkOnly ? " APK" : "原始产物"}立即过期，无法再下载或用于重新分析。请先备份需要保留的文件。`
                      : "请确认已备份需要保留的数据。"
                  }
                />
              </>
            ) : (
              <Alert
                type="info"
                title="当前没有符合条件的数据"
                description="受保护的构建和宽限期内的文件会保留。"
              />
            )}
          </>
        )}
      </Modal>
    </Card>
  );
}
