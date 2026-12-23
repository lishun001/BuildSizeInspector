import { useState } from "react";
import { Alert, Button, Card, Form, Input, Switch } from "antd";
import { api, ApiError } from "./api";
import { ErrorBox, Loading, useData } from "./components";

const path = "/settings/ai";
type Settings = {
  version: number;
  base_url: string;
  model: string;
  key_configured: boolean;
  enabled: boolean;
  automatic: boolean;
};

export function AISettings() {
  const [refresh, setRefresh] = useState(0);
  const state = useData<Settings>(path, refresh);
  const reload = () => setRefresh((n) => n + 1);
  if (state.error) return <ErrorBox error={state.error} retry={reload} />;
  if (!state.data) return <Loading />;
  return <SettingsForm initial={state.data} reload={reload} />;
}

function SettingsForm({
  initial,
  reload,
}: {
  initial: Settings;
  reload: () => void;
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"test" | "save">();
  const [notice, setNotice] = useState<{
    type: "success" | "error";
    text: string;
    conflict?: boolean;
  }>();
  const changedUrl =
    draft.base_url.trim().replace(/\/$/, "") !== saved.base_url;
  const dirty =
    !!key ||
    draft.base_url !== saved.base_url ||
    draft.model !== saved.model ||
    draft.enabled !== saved.enabled ||
    draft.automatic !== saved.automatic;

  function edit(change: Partial<Settings>) {
    if (change.base_url !== undefined) setKey("");
    setDraft({ ...draft, ...change });
    setNotice(undefined);
  }

  async function submit(action: "test" | "save") {
    if (busy) return;
    const test = action === "test";
    const { model, base_url, enabled, automatic } = draft;
    setNotice(undefined);
    setBusy(action);
    try {
      const options = {
        body: {
          base_url: base_url.trim(),
          model: model.trim(),
          api_key: key.trim(),
          enabled,
          automatic,
        },
        headers: { "If-Match": '"' + saved.version + '"' },
      };
      if (test) {
        await api(path + "/test", { ...options, method: "POST" });
        setNotice({
          type: "success",
          text: dirty
            ? "连接成功。保存后新配置才会生效。"
            : "连接成功，模型已返回有效的 JSON。",
        });
      } else {
        const next = await api<Settings>(path, { ...options, method: "PUT" });
        setSaved(next);
        setDraft(next);
        setKey("");
        setNotice({
          type: "success",
          text: "配置已保存，新请求将使用最新设置。",
        });
      }
    } catch (error) {
      setNotice({
        type: "error",
        text: (error as Error).message,
        conflict: error instanceof ApiError && error.status === 409,
      });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section className="ai-config-page">
      <div className="page-head">
        <div>
          <h1>系统设置</h1>
          <p className="muted">以下设置对所有项目生效。保存后无需重启服务。</p>
        </div>
      </div>
      <Card
        title="AI 配置"
        extra={
          <span className="muted">
            {dirty
              ? "有未保存的修改"
              : saved.enabled
                ? "AI 已启用"
                : "AI 已关闭"}
          </span>
        }
      >
        <Form
          layout="vertical"
          disabled={!!busy}
          onFinish={() => submit("save")}
          autoComplete="off"
        >
          <div className="ai-setting-toggle">
            <div>
              <label htmlFor="ai-enable">启用 AI</label>
              <p>
                生成报告和问答时，模型服务会收到精简的构建证据和相关提问，调用可能产生费用。
              </p>
            </div>
            <Switch
              id="ai-enable"
              aria-label="启用 AI"
              checked={draft.enabled}
              onChange={(enabled) => edit({ enabled })}
            />
          </div>
          <div className="ai-setting-toggle">
            <div>
              <label htmlFor="ai-automatic">自动分析</label>
              <p>新比较完成后自动生成报告。关闭后仍可手动生成和提问。</p>
            </div>
            <Switch
              id="ai-automatic"
              aria-label="自动分析"
              checked={draft.enabled && draft.automatic}
              disabled={!draft.enabled || !!busy}
              onChange={(automatic) => edit({ automatic })}
            />
          </div>
          <Form.Item
            label="Base URL"
            htmlFor="ai-url"
            extra="填写公网 HTTPS 地址，系统会自动追加 /chat/completions。"
          >
            <Input
              id="ai-url"
              type="url"
              spellCheck={false}
              maxLength={512}
              value={draft.base_url}
              onChange={(event) => edit({ base_url: event.target.value })}
              placeholder="https://openrouter.ai/api/v1"
            />
          </Form.Item>
          <Form.Item label="模型名称" htmlFor="ai-model">
            <Input
              id="ai-model"
              spellCheck={false}
              maxLength={200}
              value={draft.model}
              onChange={(event) => edit({ model: event.target.value })}
              placeholder="填写服务商提供的模型 ID"
            />
          </Form.Item>
          <Form.Item
            label="API Key"
            htmlFor="ai-key"
            extra={
              changedUrl
                ? "服务地址已更改，请重新输入该地址的密钥。"
                : saved.key_configured
                  ? "已配置。留空会保留当前密钥。"
                  : "请输入模型服务的密钥。"
            }
          >
            <Input.Password
              id="ai-key"
              autoComplete="new-password"
              maxLength={2048}
              value={key}
              onChange={(event) => {
                setKey(event.target.value);
                setNotice(undefined);
              }}
              visibilityToggle={false}
              placeholder={
                saved.key_configured && !changedUrl
                  ? "••••••••••••"
                  : "输入 API Key"
              }
            />
          </Form.Item>
          <div aria-live="polite">
            {notice && (
              <Alert
                type={notice.type}
                showIcon
                title={notice.text}
                action={
                  notice.conflict ? (
                    <Button onClick={reload}>加载最新配置</Button>
                  ) : undefined
                }
              />
            )}
          </div>
          <div className="ai-settings-actions">
            <span className="muted">测试仅发送固定指令，不读取构建数据。</span>
            <Button loading={busy === "test"} onClick={() => submit("test")}>
              测试连接
            </Button>
            <Button
              type="primary"
              loading={busy === "save"}
              disabled={!!busy || !dirty}
              htmlType="submit"
            >
              保存配置
            </Button>
          </div>
        </Form>
      </Card>
    </section>
  );
}
