import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import App from "./App";
import "./style.css";
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        token: {
          colorPrimary: "#126d68",
          colorInfo: "#246689",
          colorWarning: "#985713",
          colorLink: "#126b65",
          colorLinkHover: "#0d544e",
          colorText: "#1c3039",
          colorTextSecondary: "#536a74",
          colorTextPlaceholder: "#5c717a",
          colorBorder: "#899ea6",
          colorBorderSecondary: "#dce6e9",
          borderRadius: 8,
          borderRadiusLG: 12,
          controlHeight: 36,
          fontFamily:
            'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
        },
        components: {
          Card: {
            headerHeight: 50,
            headerPadding: 20,
            bodyPadding: 20,
          },
          Table: {
            headerBg: "#eef4f5",
            headerSplitColor: "#dce6e9",
            rowHoverBg: "#f2f8f8",
            cellPaddingBlock: 12,
            cellPaddingInline: 12,
          },
          Descriptions: { labelColor: "#536a74" },
          Tabs: { horizontalItemGutter: 24 },
        },
      }}
    >
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ConfigProvider>
  </React.StrictMode>,
);
