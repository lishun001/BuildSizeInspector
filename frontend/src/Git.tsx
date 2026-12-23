import { useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { Button, Card, Form, Input, Select, Switch, Alert, Space } from "antd";
import { api, ApiError } from "./api";
import { ErrorBox, Loading, Pager, Status, useData } from "./components";

type Mapping = { repo_key: string; web_url: string; unity_root: string };
type Configuration = {
  version: number;
  enabled: boolean;
  repositories: Mapping[];
  detected: {
    repo_key: string;
    relative_path: string;
    revision: string;
    dirty: boolean;
  }[];
};

export function GitSettings({
  projects,
}: {
  projects: { key: string; name: string }[];
}) {
  const [params, setParams] = useSearchParams();
  const project =
    projects.find((p) => p.key === params.get("project")) || projects[0];
  const url = "/projects/" + encodeURIComponent(project.key) + "/git-settings";
  return (
    <>
      <Form layout="vertical">
        <Form.Item label="项目" htmlFor="git-project">
          <Select
            id="git-project"
            value={project.key}
            options={projects.map((p) => ({
              value: p.key,
              label: p.name + " · " + p.key,
            }))}
            onChange={(key) => setParams({ project: key })}
          />
        </Form.Item>
      </Form>
      <GitConfig key={url} url={url} />
    </>
  );
}

function GitConfig({ url }: { url: string }) {
  const [tick, reload] = useState(0);
  const { data, error } = useData<Configuration>(url, tick);
  if (error) return <ErrorBox error={error} retry={() => reload(tick + 1)} />;
  if (!data) return <Loading />;
  return <Editor initial={data} url={url} reload={() => reload(tick + 1)} />;
}

function Editor({
  initial,
  url,
  reload,
}: {
  initial: Configuration;
  url: string;
  reload: () => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [done, setDone] = useState(false);
  const [changed, setChanged] = useState(false);
  const [form] = Form.useForm();
  const rows = Form.useWatch("repositories", form) as Mapping[] | undefined;
  const mark = () => {
    setChanged(true);
    setError(undefined);
    setDone(false);
  };
  async function save({
    enabled,
    repositories,
  }: {
    enabled: boolean;
    repositories: Mapping[];
  }) {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api<Configuration>(url, {
        method: "PUT",
        headers: { "If-Match": '"' + saved.version + '"' },
        body: {
          enabled,
          repositories: repositories.map((r) => ({
            repo_key: r.repo_key.trim(),
            web_url: (r.web_url || "")
              .trim()
              .replace(/\/$/, "")
              .replace(/\.git$/, ""),
            unity_root: (r.unity_root || "").trim().replace(/\/$/, ""),
          })),
        },
      });
      setSaved(result);
      form.setFieldsValue(result);
      setDone(true);
      setChanged(false);
    } catch (e) {
      setError(e as Error);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card
      className="git-config"
      title="Git 配置"
      extra={
        <span className="muted">
          {changed
            ? "有未保存的修改"
            : saved.enabled
              ? "采集已开启"
              : "采集已关闭"}
        </span>
      }
    >
      <Form
        form={form}
        layout="vertical"
        disabled={busy}
        initialValues={initial}
        onValuesChange={mark}
        onFinish={save}
        autoComplete="off"
      >
        <div className="ai-setting-toggle">
          <div>
            <label htmlFor="git-enabled">采集提交和文件变更</label>
            <p>
              Jenkins
              从已检出的仓库读取比较范围，不上传源码。保存后在下一次上报时生效。
            </p>
          </div>
          <Form.Item noStyle name="enabled" valuePropName="checked">
            <Switch id="git-enabled" aria-label="采集提交和文件变更" />
          </Form.Item>
        </div>
        <h3>采集范围</h3>
        <p className="muted">
          不指定仓库时采集全部。添加后只采集列表中的仓库，标识须与 Jenkins
          上报一致。
        </p>
        <Form.List name="repositories">
          {(fields, { add, remove }) => (
            <>
              {saved.detected.map((d) => (
                <div key={d.repo_key} className="git-detected">
                  <div>
                    <strong>{d.repo_key}</strong> <code>{d.relative_path}</code>
                    <div className="muted">
                      最近构建 · {d.revision.slice(0, 10)}
                      {d.dirty ? " · 有未提交改动" : ""}
                    </div>
                  </div>
                  {rows?.some((r) => r?.repo_key === d.repo_key) ? (
                    <span className="muted">已选</span>
                  ) : (
                    <Button
                      onClick={() =>
                        add({
                          repo_key: d.repo_key,
                          web_url: "",
                          unity_root: "",
                        })
                      }
                    >
                      选择仓库
                    </Button>
                  )}
                </div>
              ))}
              {fields.map(({ name, key }) => (
                <div className="git-mapping" key={key}>
                  <div className="git-detected">
                    <strong>仓库 {name + 1}</strong>
                    <Button type="link" onClick={() => remove(name)}>
                      移除
                    </Button>
                  </div>
                  <Form.Item
                    label="仓库标识"
                    name={[name, "repo_key"]}
                    rules={[
                      {
                        required: true,
                        whitespace: true,
                        message: "填写仓库标识",
                      },
                      {
                        validator: (_, v) =>
                          rows?.filter((r) => r?.repo_key?.trim() === v?.trim())
                            .length === 1
                            ? Promise.resolve()
                            : Promise.reject(new Error("仓库标识不能重复")),
                      },
                    ]}
                  >
                    <Input placeholder="game" maxLength={128} />
                  </Form.Item>
                  <Form.Item
                    label="Unity 工程根目录"
                    name={[name, "unity_root"]}
                    extra="相对仓库的目录，例如 GemCrew。仓库根目录填 . ，留空时后缀相同仅作为候选。"
                  >
                    <Input
                      maxLength={512}
                      placeholder="Assets 所在的上级目录"
                    />
                  </Form.Item>
                  <Form.Item
                    label="仓库网页地址"
                    name={[name, "web_url"]}
                    extra="选填。用于打开提交详情，请使用不含凭据和参数的 HTTPS 地址。"
                  >
                    <Input
                      placeholder="https://github.com/owner/repo"
                      maxLength={512}
                    />
                  </Form.Item>
                </div>
              ))}
              <Button
                onClick={() =>
                  add({ repo_key: "", web_url: "", unity_root: "" })
                }
              >
                手动添加仓库
              </Button>
            </>
          )}
        </Form.List>
        {error && (
          <Alert
            type="error"
            showIcon
            title={error.message}
            action={
              error instanceof ApiError && error.status === 409 ? (
                <Button onClick={reload}>加载最新配置</Button>
              ) : undefined
            }
          />
        )}
        {done && <Alert type="success" showIcon title="Git 配置已保存" />}
        <div className="ai-settings-actions">
          <span className="muted">已采集的 Git 证据和已生成的报告会保留。</span>
          <Button
            type="primary"
            htmlType="submit"
            loading={busy}
            disabled={!changed}
          >
            保存 Git 配置
          </Button>
        </div>
      </Form>
    </Card>
  );
}

type Repo = {
  repo_key: string;
  base: string | null;
  head: string | null;
  web_url: string;
  dirty: boolean;
  range_status: string;
  file_count: number | null;
  commit_count: number | null;
};
type Changes = {
  status: string;
  source: string | null;
  file_count: number | null;
  commit_count: number | null;
  repositories: Repo[];
  items: {
    repo_key: string;
    status: string;
    old_path: string | null;
    new_path: string | null;
  }[];
  commits: { repo_key: string; id: string }[];
  next_offset: number | null;
  next_commit_offset: number | null;
};
const statuses: Record<string, string> = {
  A: "新增",
  M: "修改",
  D: "删除",
  R: "重命名",
  C: "复制",
  T: "类型改变",
  U: "未合并",
  X: "未知",
};
export function GitChanges({ id }: { id: string }) {
  const [files, setFiles] = useState(0);
  const [commits, setCommits] = useState(0);
  const { data, error } = useData<Changes>(
    `/comparisons/${id}/git?offset=${files}&commit_offset=${commits}&limit=25`,
  );
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const known = data.file_count != null;
  return (
    <Card
      title="提交与文件变更"
      className="git-changes"
      extra={<Status value={data.status} />}
    >
      {known ? (
        <p>
          <strong>
            {data.commit_count} 次提交 · {data.file_count} 个变更文件
          </strong>{" "}
          · {data.source === "supplement" ? "补充采集" : "构建时采集"}
        </p>
      ) : (
        <Alert
          type="info"
          showIcon
          title={
            data.status === "NO_BASELINE"
              ? "没有可比较的基线"
              : data.status === "mismatched_range"
                ? "采集范围与所选基线不匹配"
                : "未采集到此范围的 Git 变更"
          }
          description="无法统计提交或文件数量。请检查仓库设置和 Jenkins 检出历史。"
        />
      )}
      {data.repositories.map((r) => (
        <div className="git-detected" key={r.repo_key}>
          <div>
            <strong>{r.repo_key}</strong>{" "}
            <code title={r.base || ""}>{r.base?.slice(0, 12) || "未知"}</code> →{" "}
            <code title={r.head || ""}>{r.head?.slice(0, 12) || "未知"}</code>
          </div>
          <Status
            value={
              r.dirty && r.range_status === "complete"
                ? "partial"
                : r.range_status
            }
          />
        </div>
      ))}
      {data.repositories.some((r) => r.dirty) && (
        <p className="muted">
          构建时工作区有未提交改动。以下差异只覆盖已提交的内容。
        </p>
      )}
      {known && (
        <>
          <h3>提交记录</h3>
          <Space wrap>
            {data.commits.map((c) => {
              const url = data.repositories.find(
                (r) => r.repo_key === c.repo_key,
              )?.web_url;
              const content = (
                <code title={c.id}>
                  {c.repo_key} · {c.id.slice(0, 12)}
                </code>
              );
              return url ? (
                <a
                  key={c.repo_key + c.id}
                  target="_blank"
                  rel="noreferrer"
                  href={url + "/commit/" + c.id}
                >
                  {content}
                </a>
              ) : (
                <span key={c.repo_key + c.id}>{content}</span>
              );
            })}
          </Space>
          {(!!commits || data.next_commit_offset != null) && (
            <Pager
              offset={commits}
              next={data.next_commit_offset}
              onChange={setCommits}
            />
          )}
          <h3>文件差异</h3>
          {!data.items.length && <p>所选提交之间没有文件变化。</p>}
          {data.items.map((row, index) => (
            <div key={index} className="git-change-row">
              <span>{statuses[row.status] || row.status}</span>
              <span className="muted">{row.repo_key}</span>
              <code>
                {[
                  ...new Set([row.old_path, row.new_path].filter(Boolean)),
                ].join(" → ")}
              </code>
            </div>
          ))}
          {(!!files || data.next_offset != null) && (
            <Pager offset={files} next={data.next_offset} onChange={setFiles} />
          )}
          <p className="muted">
            文件变更只说明提交范围。
            <Link to="?tab=ai">查看 AI 分析和资源关联</Link>
          </p>
        </>
      )}
    </Card>
  );
}
