---
name: "BuildSize Inspector"
description: "Unity APK 包体分析工作台的深蓝主题"
colors:
  blue: "#1463ff"
  primary: "#1457dc"
  accent: "#23e4ff"
  accent-hover: "#90f6ff"
  accent-soft: "#11304a"
  increase: "#ff7886"
  decrease: "#45eab0"
  warning: "#ffc15a"
  canvas: "#060d1b"
  surface: "#0d1b31"
  surface-raised: "#122640"
  line: "#254567"
  text: "#f2f7ff"
  muted: "#aabbd3"
  field: "#09172a"
  secondary-button: "#10233d"
  link: "#4bb0dc"
  apk-native-library: "#3d8bff"
  apk-dex: "#27e3f5"
  apk-unity-data: "#a089ff"
  apk-builtin-bundle: "#48deb1"
  apk-android-resource: "#ffbc56"
  apk-manifest-and-metadata: "#96b8de"
  apk-other-assets: "#615dff"
  apk-other: "#fa82b3"
  apk-overhead: "#ff8c69"
typography:
  display:
    fontFamily: "Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "clamp(32px, 2.5vw, 38px)"
    fontWeight: 670
    lineHeight: 1.25
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "32px"
    fontWeight: 650
    lineHeight: 1.3
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "18px"
    fontWeight: 650
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "15px"
    fontWeight: 550
  note:
    fontFamily: "Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "13px"
    fontWeight: 400
  status:
    fontFamily: "Inter,-apple-system,BlinkMacSystemFont,\"Segoe UI\",\"PingFang SC\",\"Microsoft YaHei\",sans-serif"
    fontSize: "12px"
    fontWeight: 550
    lineHeight: "19px"
  code:
    fontFamily: "ui-monospace, \"SFMono-Regular\", Consolas, monospace"
    fontSize: "12px"
rounded:
  code: "4px"
  tag: "6px"
  control: "8px"
  panel: "14px"
spacing:
  icon: "8px"
  compact: "12px"
  mobile: "16px"
  section: "20px"
  panel: "22px"
  gutter: "clamp(16px, 3vw, 64px)"
components:
  button-compare:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    rounded: "{rounded.control}"
    padding: "0 15px"
    height: "41px"
    width: "100%"
  button-default:
    backgroundColor: "{colors.secondary-button}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "38px"
    padding: "0 15px"
  button-text:
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "38px"
  button-link:
    textColor: "{colors.link}"
    rounded: "{rounded.tag}"
    padding: "0"
  button-copy:
    textColor: "{colors.accent}"
    rounded: "{rounded.code}"
    padding: "0"
    width: "20px"
    height: "22px"
  filter:
    backgroundColor: "{colors.field}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    height: "38px"
    padding: "7px 11px"
  navigation-current:
    textColor: "{colors.accent}"
    typography: "{typography.label}"
    padding: "0 5px"
  status-warning:
    textColor: "{colors.warning}"
    typography: "{typography.status}"
    backgroundColor: "#382c21"
    rounded: "{rounded.tag}"
    padding: "1px 8px"
  summary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.panel}"
    padding: "20px 22px"
  path:
    backgroundColor: "#152c48"
    textColor: "#c0def9"
    typography: "{typography.code}"
    rounded: "{rounded.code}"
    padding: "2px 5px"
---

# BuildSize Inspector 设计规范

## Overview

**包体分析工作台**

深蓝画布上，用户先读 APK 实测值和净变化，再从构建号、图表和表格回查原始字节。亮青色标出可交互的位置和趋势线。辅助文字交代基线、配置与分析范围。

三层立方体出现在品牌标识和重点摘要中。数据密集的区域采用平整底色和细分隔线，让长路径、单位和相邻数值容易核对。

**信息层级**

- 摘要突出数值，旁边保留单位、来源和状态。
- 图例、扇区与表格按区域共用颜色。
- 状态有文字，增减有符号，缺失有说明。

## Colors

主题蓝由 Ant Design 深色算法转换为主按钮蓝。亮青用于当前导航、可跳转的构建号和趋势线，浅青用于悬停。普通面板以藏蓝衬托冷白正文，表头略亮，说明文字用灰蓝。

珊瑚红标记增长、失败或超阈值，薄荷绿标记减少或通过，琥珀黄标记部分分析。APK 区域色由分类标识决定，不随排序改变。

增减色只说明方向。是否超阈值以独立的判定文字为准。

## Typography

界面优先使用 Inter，中文回退到苹方或微软雅黑。摘要数值随视口变化，字重略高于标题。导航和指标名称用中等字重。比较数值使用等宽数字，路径与代码使用等宽字体，长路径允许换行。

摘要和明细中，数值和单位保持同一行。表格中的大小右对齐，复制操作保留原始 bytes。

## Layout

顶部导航含底边共 64px。主区居中，内容最大宽度 1760px，两边按视口留白。桌面摘要可分三列。图表与表单约为 72∶28，表单最窄 320px。环图与明细约为 28∶72，环图栏最窄 275px。

视口小于 1100px 时，图表与相邻面板上下排列，隐藏摘要立方体。小于 768px 时，主导航收进左侧抽屉，摘要改为单列，概览和对比的标题分别为 28px 和 26px。窄屏下版本对比标签栏、最近构建及增长明细在各自区域内横向滚动，保留表格列名。其他使用自适应布局的表格在容器窄于 740px 时改为逐条展示字段名和值。

## Elevation & Depth

画布右上有淡靛蓝渐变。面板以细边和不同明度区分层次，输入框比面板更深。当前导航的短线、主按钮、立方体与趋势末点有局部光晕。下拉层、提示和抽屉延续深色。

## Shapes

面板用大圆角与 1px 描边，控件、状态标签和代码底纹的圆角依次减小。线性图标使用圆角端点。摘要装饰与标识共用分层立方体，装饰不接收指针事件，辅助技术可跳过。

## Components

- **导航与标签**用亮青文字和底线指示当前项。键盘焦点用浅青轮廓标识。
- **表单**上下排列基线和目标。选择不完整时给出原因，提交按钮占满表单宽度，失败时保留选择并显示重试。刷新用描边按钮，查看路径用链接按钮。
- **摘要**按基线、目标、净变化排列。共同配置合并，差异配置可展开对读。部分分析标签同时给出文字和警示图标。
- **趋势图**用亮青折线、渐隐填充和水平虚线。末个有效点标出大小，同组才连线。图表关闭入场动画，系统要求减少动效时缩短控件过渡。
- **构成与增量**分开呈现。环图圆心显示目标 APK 实测总量，分类无法对账时保留明细并说明原因。净变化条共用刻度，零轴居中，左减右增。

## Do's and Don'ts

- 为无基线、未分析和未评估分别标明原因。
- 让图例和区域行在鼠标悬停或键盘聚焦时相互高亮。

- 缺失值保留为空，趋势线在缺口处断开。
- 不要把 Unity 序列化大小叠加到 APK 压缩变化中，也不要合计可能重叠的告警。
- 不要给表格正文加光晕，或用颜色代替状态文字。
