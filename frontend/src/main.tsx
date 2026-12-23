import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ConfigProvider, theme } from "antd";
import zhCN from "antd/locale/zh_CN";
import App from "./App";
import "./style.css";
import "./dashboard.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: theme.darkAlgorithm,
        token: {
          colorPrimary: "#1463ff",
          colorPrimaryHover: "#2066ed",
          colorInfo: "#409aff",
          colorSuccess: "#45eab0",
          colorWarning: "#ffc15a",
          colorError: "#ff7886",
          colorLink: "#55cbff",
          colorLinkHover: "#91f6ff",
          colorLinkActive: "#90f6ff",
          colorText: "#f2f7ff",
          colorTextSecondary: "#aabbd3",
          colorTextDescription: "#aabbd3",
          colorTextPlaceholder: "#91a6c3",
          colorTextDisabled: "#8599b7",
          colorBgBase: "#060d1b",
          colorBgLayout: "#060d1b",
          colorBgContainer: "#0d1b31",
          colorBgElevated: "#12243e",
          colorBorder: "#385575",
          colorBorderSecondary: "#254567",
          colorSplit: "#223957",
          colorFillAlter: "#10233c",
          controlItemBgHover: "#173656",
          controlItemBgActive: "#123c64",
          colorBgSpotlight: "#193557",
          borderRadius: 8,
          borderRadiusLG: 14,
          controlHeight: 38,
          fontFamily:
            'Inter,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif',
        },
        components: {
          Card: {
            headerHeight: 54,
            headerFontSize: 18,
            headerPadding: 22,
            bodyPadding: 22,
          },
          Table: {
            headerBg: "#122640",
            headerColor: "#bfcee4",
            headerSplitColor: "transparent",
            rowHoverBg: "#152e4d",
            rowExpandedBg: "#091629",
            cellPaddingBlock: 11,
            cellPaddingInline: 14,
            borderColor: "#203854",
          },
          Descriptions: { labelColor: "#aabbd3" },
          Tabs: {
            horizontalItemGutter: 28,
            itemColor: "#aabbd3",
            inkBarColor: "#23e4ff",
            itemSelectedColor: "#23e4ff",
            itemHoverColor: "#81edff",
          },
          Select: {
            selectorBg: "#09172a",
            optionSelectedBg: "#143a61",
            optionSelectedColor: "#77edff",
          },
          Input: { colorBgContainer: "#09172a" },
          Button: {
            primaryShadow: "0 3px 15px rgba(20,99,255,.24)",
            defaultBg: "#10233d",
            defaultBorderColor: "#325274",
            defaultHoverColor: "#8df2ff",
            defaultHoverBorderColor: "#46adff",
            defaultActiveColor: "#90f6ff",
            defaultActiveBg: "#11304a",
          },
        },
      }}
    >
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </ConfigProvider>
  </React.StrictMode>,
);
