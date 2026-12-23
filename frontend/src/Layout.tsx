import { useState, type ReactNode } from "react";
import {
  Button,
  Drawer,
  Table,
  type TableColumnType,
  type TableProps,
} from "antd";
import { Link, useLocation } from "react-router-dom";
import { Cube, Icon } from "./Visuals";

export function Brand() {
  return (
    <>
      <Cube logo />
      <span>BuildSize</span>
    </>
  );
}
export function Workspace({
  username,
  settingsPath,
  projectKey,
  onLogout,
  children,
}: {
  username: string;
  settingsPath?: string;
  projectKey?: string;
  onLogout: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { pathname, search, hash } = useLocation();
  const project = projectKey
    ? "/projects/" + encodeURIComponent(projectKey)
    : "/projects";
  const settings = pathname.startsWith("/settings/");
  const comparing =
    pathname.startsWith("/comparisons/") ||
    hash === "#compare" ||
    (pathname === "/projects" &&
      new URLSearchParams(search).get("select") === "compare");
  const compare = projectKey
    ? project + (pathname === project ? search : "") + "#compare"
    : "/projects?select=compare";
  const links = (
    <nav
      aria-label="主导航"
      className="main-links"
      onClick={() => setOpen(false)}
    >
      <Link
        to={project}
        aria-current={!settings && !comparing ? "page" : undefined}
      >
        <Icon name="overview" />
        项目概览
      </Link>
      <Link to={compare} aria-current={comparing ? "page" : undefined}>
        <Icon name="compare" />
        版本对比
      </Link>
      {settingsPath && (
        <Link to={settingsPath} aria-current={settings ? "page" : undefined}>
          <Icon name="settings" />
          系统设置
        </Link>
      )}
    </nav>
  );
  return (
    <div className="shell">
      <header className="app-topbar">
        <div className="navigation">
          <Button
            className="open-menu"
            aria-label="打开导航"
            aria-expanded={open}
            icon={<Icon name="menu" size={22} />}
            type="text"
            onClick={() => setOpen(true)}
          />
          <Link
            className="brand"
            aria-label="BuildSize 项目列表"
            to="/projects"
          >
            <Brand />
          </Link>
          {links}
          <div className="account">
            <span className="avatar" aria-hidden="true">
              {[...username][0]?.toUpperCase()}
            </span>
            <span className="account-name" title={username}>
              {username}
            </span>
            <Button
              type="text"
              className="logout"
              onClick={onLogout}
              aria-label="退出登录"
              icon={<Icon name="logout" />}
            >
              <span>退出登录</span>
            </Button>
          </div>
        </div>
      </header>
      <Drawer
        placement="left"
        size="min(320px,88vw)"
        title="BuildSize"
        className="nav-drawer"
        open={open}
        destroyOnHidden
        onClose={() => setOpen(false)}
      >
        {links}
        <Link
          className="project-index"
          to="/projects"
          onClick={() => setOpen(false)}
        >
          <Icon name="list" />
          项目列表
        </Link>
      </Drawer>
      <main className="content">{children}</main>
    </div>
  );
}

export function PageHeader({
  title,
  actions,
  children,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-head">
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
      className={props.scroll?.x ? "scroll-table" : "record-table"}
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
