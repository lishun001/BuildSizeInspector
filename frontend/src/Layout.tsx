import type { ReactNode } from "react";
import {
  Button,
  Space,
  Table,
  type TableColumnType,
  type TableProps,
} from "antd";
import { Link } from "react-router-dom";

export function Brand() {
  return (
    <>
      <span className="brand-mark" aria-hidden="true" />
      <span>
        BuildSize <small>Inspector</small>
      </span>
    </>
  );
}

export function Workspace({
  username,
  settingsPath,
  inSettings,
  onLogout,
  children,
}: {
  username: string;
  settingsPath?: string;
  inSettings: boolean;
  onLogout: () => void;
  children: ReactNode;
}) {
  return (
    <div className="shell">
      <aside className="sidebar">
        <Link className="brand" to="/projects">
          <Brand />
        </Link>
        <nav aria-label="主导航">
          <Link
            className="nav-link"
            to="/projects"
            aria-current={!inSettings ? "page" : undefined}
          >
            项目与构建
          </Link>
          {settingsPath && (
            <Link
              className="nav-link"
              to={settingsPath}
              aria-current={inSettings ? "page" : undefined}
            >
              系统设置
            </Link>
          )}
        </nav>
      </aside>
      <section className="body">
        <header className="app-topbar">
          <span className="app-title">构建体积分析平台</span>
          <Space className="account">
            <span className="account-name" title={username}>
              {username}
            </span>
            <Button onClick={onLogout}>退出登录</Button>
          </Space>
        </header>
        <main className="content">{children}</main>
      </section>
    </div>
  );
}

export function PageHeader({
  title,
  actions,
  inlineActions,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  inlineActions?: boolean;
  children?: ReactNode;
}) {
  return (
    <header
      className={inlineActions ? "page-head page-head-inline" : "page-head"}
    >
      <h1>{title}</h1>
      {actions && <div className="page-actions">{actions}</div>}
      {children && <div className="page-summary">{children}</div>}
    </header>
  );
}

// 同一份列定义兼顾大屏表头和小屏字段名，不复制表格内容与展开状态。
export function DataTable<T extends object>({
  columns,
  ...props
}: Omit<TableProps<T>, "columns" | "pagination" | "rowHoverable"> & {
  columns: TableColumnType<T>[];
}) {
  return (
    <Table<T>
      {...props}
      rowHoverable={false}
      pagination={false}
      className="record-table"
      classNames={{
        header: { wrapper: "record-head" },
        body: { wrapper: "record-body" },
        content: "record-content",
      }}
      columns={columns.map((col, index) => ({
        ...col,
        onCell: (row, rowIndex) => {
          const cell = col.onCell?.(row, rowIndex);
          const style = index === 0 ? "record-heading" : "record-field";
          return {
            ...cell,
            className: cell?.className ? style + " " + cell.className : style,
            "data-label": typeof col.title === "string" ? col.title : undefined,
          };
        },
      }))}
    />
  );
}
