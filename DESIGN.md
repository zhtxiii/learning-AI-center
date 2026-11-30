# AI 工作台设计

## 系统结构

工作台是一个 Node.js 服务。浏览器通过本机 HTTP 或局域网 HTTPS 打开网页。Node.js 负责账户、项目、消息、附件、Agent 调度和预览入口。SQLite 保存账户、项目归属、消息历史和全局 Agent 设置，项目文件保存在宿主机目录中。

```mermaid
flowchart LR
    Browser["浏览器"]
    Server["Node.js 工作台"]
    DB[("SQLite<br/>账户、项目、设置与消息")]
    Files[("项目目录<br/>源码和附件")]
    Codex["Codex CLI<br/>app-server"]
    DSH["DeepSeek Harness<br/>Linux 沙盒"]
    Relay["宿主机模型转发"]
    Provider["DeepSeek 模型服务"]
    Preview["项目预览进程"]

    Browser -->|"网页、API 和 SSE"| Server
    Server --> DB
    Server -->|"按账户和项目定位"| Files
    Server -->|"JSON-RPC"| Codex
    Server -->|"启动任务并读取状态"| DSH
    Codex --> Files
    DSH --> Files
    DSH --> Relay --> Provider
    Server -->|"Unix Socket"| Preview
    Preview --> Files
```

## 项目隔离与数据

每个项目用 UUID 标识，目录是 `.workbench-data/workspaces/<用户 ID>/<项目 ID>/`。服务端先检查项目归属，再计算工作目录。文件浏览、附件、模型任务和预览都使用这个项目 ID。项目上传的资料保存在该项目的 `.workbench-uploads/` 目录。

侧栏以项目为唯一工作入口。数据库保留一个内部运行记录来关联项目消息和 Agent 的原生会话 ID。每个项目最多有一条这样的记录，项目首次打开时创建。旧版升级时，同一项目的消息按原顺序汇入一个历史记录。有多条旧会话的项目从项目历史重新建立原生会话。

Codex 使用自己的命名权限配置。DeepSeek Harness 和 Linux 预览进程使用 Bubblewrap。Agent 的模型凭据由宿主机处理。项目命令的直接联网和权限提升关闭。DeepSeek Harness 通过私有网络中的模型转发入口取得答复，宿主机只转发到配置的模型服务。

## 处理流程图

```mermaid
flowchart TD
    Open["用户打开项目"]
    Access{"登录有效且项目属于该账户？"}
    Deny["返回登录或资源错误"]
    Page["加载项目历史并连接 SSE"]
    Action{"选择操作"}
    Gate{"项目当前空闲？"}
    Busy["告知当前项目已有任务"]
    Agent["读取全局 Agent 设置"]
    Thread{"已有同一 Agent 的原生会话？"}
    Resume["在当前项目目录续接"]
    Init["在当前目录开始，附上项目近期消息"]
    Run["按本轮选择运行规划或执行任务"]
    Progress["通过 SSE 推送状态和文字"]
    Save["保存本轮结果"]
    Files["浏览当前项目文件或上传附件"]
    Preview["在当前目录启动预览进程"]
    Link["分配独立预览地址并返回链接"]

    Open --> Access
    Access -->|否| Deny
    Access -->|是| Page
    Page --> Action
    Action -->|发消息| Gate
    Gate -->|否| Busy
    Gate -->|是| Agent --> Thread
    Thread -->|是| Resume --> Run
    Thread -->|否| Init --> Run
    Run --> Progress --> Save
    Action -->|项目文件| Files
    Action -->|项目预览| Preview --> Link
```

### Agent 切换与规划

全局设置保存在 SQLite 的 `workbench_settings` 表。保存后，工作台向已连接的浏览器广播新设置。每轮任务启动时读取当前 Agent，正在运行的任务完成当前轮。切换 Agent 时，工作台为新 Agent 创建原生会话，并提供当前项目的近期消息。历史回复保留生成时的 Agent 标记。

规划模式随消息提交。Codex 使用原生规划模式，DeepSeek Harness 以只读权限挂载项目目录。确认方案后，取消勾选并发送执行指令。Codex 可在运行中发起结构化提问，工作台把回答送回同一任务。DeepSeek Harness 的文字通过模型流逐步显示，网页同时显示等待模型和执行项目操作等状态。

### 独立预览

一个项目同时运行一个预览。静态预览从项目内选定目录读取文件，前台 Web 服务则通过 Unix Socket 与工作台的预览网关通信。局域网模式下，每个运行的预览占用一个独立 HTTPS 端口。工作台生成预览链接，浏览器打开链接后获得对应预览的访问 Cookie。

切换到另一个项目不会结束已经启动的预览。「停止预览」只关闭当前项目的预览进程和监听端口。工作台重启后，各项目按需重新启动预览。

## 主要入口

| 浏览器操作 | 对应接口 |
| --- | --- |
| 查看或创建项目 | `GET /api/projects`、`POST /api/projects` |
| 接收项目消息和状态 | `GET /api/projects/<项目 ID>/events` |
| 执行或停止一轮任务 | `POST /api/projects/<项目 ID>/turn`、`POST /api/projects/<项目 ID>/stop` |
| 查看项目文件、管理附件 | `/api/projects/<项目 ID>/files`、`/api/projects/<项目 ID>/file`、`/api/projects/<项目 ID>/uploads` |
| 查询、启动或停止预览 | `/api/projects/<项目 ID>/preview`、`/api/projects/<项目 ID>/preview/stop` |
| 保存全局 Agent、接收配置变化 | `POST /api/settings`、`GET /api/settings/events` |

部署、证书信任和环境变量见 [README](README.md)。验收用例见 [项目需求与验收](prompt.txt)。
