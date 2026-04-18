# HLS Capture Downloader 落地方案

## 1. 目标

构建一个可实际交付的版本，满足以下核心需求：

- Chrome 插件自动识别页面中的 m3u8 下载地址
- 插件自动同步地址和必要请求上下文给本地下载器
- 下载器提供独立 UI，可查看下载列表、任务状态和进度
- 最多同时执行 5 个下载任务
- 每个下载任务内部最多 10 个分片并发线程
- 默认在可选清晰度场景下自动选择最高画质
- 支持直接 media playlist 和 master playlist
- 支持常见 HLS AES-128 解密

## 2. 推荐技术方案

### 2.1 总体架构

采用三层结构：

1. Chrome 插件
2. 本地下载器桌面应用
3. 下载核心与任务调度服务

整体数据流：

1. Chrome 插件在页面请求中识别 m3u8
2. 插件提取 URL、Referer、Origin、Cookie、User-Agent、页面标题等上下文
3. 插件通过本地 HTTP API 自动推送到下载器
4. 下载器创建任务并进入队列
5. 下载核心解析 m3u8，选择最高画质，下载分片，解密并合并输出
6. 下载器 UI 实时显示任务列表和任务进度

### 2.2 技术选型

推荐方案：

- 插件：Chrome Manifest V3
- 桌面应用：Electron + React + TypeScript
- 下载核心：Node.js + TypeScript
- 本地通信：localhost HTTP + WebSocket
- 数据持久化：SQLite
- 媒体处理：ffmpeg

选择这个方案的原因：

- 当前已有 Chrome 插件和 Node 下载原型，延续成本最低
- Electron 可快速做出稳定桌面 UI
- Node 侧更容易复用现有 m3u8 下载代码
- HTTP + WebSocket 比 Native Messaging 更容易调试和迭代
- SQLite 足够支撑任务记录、设置、历史和断点信息

不推荐首版采用的方案：

- 插件直接负责完整下载：并发、文件合并、稳定性都不理想
- Native Messaging 作为唯一通信方式：部署与调试复杂度更高
- Tauri + Rust 作为首版：体积更小，但会显著拉高首版实现复杂度

## 3. 模块拆分

### 3.1 Chrome 插件

职责：

- 监听网络请求
- 自动识别 m3u8 和媒体相关请求
- 去重并缓存候选地址
- 自动推送新地址到本地下载器
- 提供简洁状态页，显示同步状态和最近捕获记录

插件内部模块：

1. request-capture

- 监听 webRequest
- 提取 m3u8 URL 和请求上下文

1. capture-store

- 本地保存最近候选记录
- URL 去重

1. sync-client

- 调本地下载器 API
- 管理 token、重试、失败提示

1. popup-ui

- 展示最近捕获地址
- 显示“已同步 / 同步失败 / 已创建任务”状态

### 3.2 桌面应用 UI

职责：

- 展示下载任务列表
- 展示任务详细信息和进度
- 控制开始、暂停、取消、删除
- 配置下载目录、并发数、自动导入规则

UI 内部模块：

1. task-list page
2. task-detail drawer
3. settings page
4. downloader-status bar

### 3.3 下载核心服务

职责：

- 接收来自插件的任务创建请求
- 解析 playlist
- master playlist 自动选最高质量
- 下载分片
- AES-128 解密
- 合并 ts
- ffmpeg remux mp4
- 更新任务状态和进度

核心模块：

1. task-manager
2. playlist-resolver
3. variant-selector
4. segment-downloader
5. decryptor
6. merger
7. ffmpeg-service
8. persistence-service

## 4. 通信设计

### 4.1 插件 -> 下载器

使用本地 HTTP API：

- 地址：<http://127.0.0.1:38491>
- 认证：首次启动桌面应用生成本地 token，插件保存后附带在请求头

推荐接口：

1. POST /api/tasks
创建下载任务

请求体：

```json
{
  "url": "https://example.com/master.m3u8",
  "sourcePageUrl": "https://example.com/player",
  "sourceTitle": "Example Video",
  "headers": {
    "Referer": "https://example.com/player",
    "Origin": "https://example.com",
    "User-Agent": "Mozilla/5.0",
    "Cookie": "session=xxx"
  },
  "autoStart": true,
  "quality": "best"
}
```

1. GET /api/tasks
获取任务列表

1. GET /api/tasks/:id
获取任务详情

1. POST /api/tasks/:id/pause
暂停任务

1. POST /api/tasks/:id/resume
恢复任务

1. DELETE /api/tasks/:id
取消并删除任务

### 4.2 下载器 -> UI

使用 WebSocket 推送状态变更：

- ws://127.0.0.1:38491/ws

推送内容：

- 任务创建
- 状态变化
- 下载进度
- 错误信息
- 完成通知

## 5. 下载逻辑设计

### 5.1 playlist 解析

支持两类输入：

1. media playlist

- 直接解析分片列表

1. master playlist

- 解析所有 EXT-X-STREAM-INF
- 自动选择最高分辨率
- 若分辨率相同，则选择更高带宽

### 5.2 下载调度模型

全局调度要求：

- 最多 5 个下载任务同时运行

单任务内部要求：

- 最多 10 个分片并发下载

实现建议：

- 全局任务层：TaskQueue，concurrency = 5
- 任务内部层：SegmentQueue，concurrency = 10

调度示意：

- TaskQueue 控制哪些下载任务进入运行态
- 每个任务拥有独立 SegmentQueue
- SegmentQueue 负责具体分片并发抓取

### 5.3 下载流程

1. 拉取 m3u8
2. 判断 master 或 media playlist
3. 若是 master，自动选择最高质量子清单
4. 解析分片与 key
5. 下载 key
6. 按 10 线程并发下载分片
7. 如有 AES-128，则逐片解密
8. 分片按顺序拼接 ts
9. 调 ffmpeg remux 输出 mp4
10. 更新状态为 completed

### 5.4 错误与重试策略

建议：

- 单个分片失败最多重试 3 次
- 429 / 5xx 使用指数退避
- 连续失败达到阈值则任务进入 failed
- 用户可手动 resume 继续未完成分片

### 5.5 输出目录结构

```text
downloads/
  final/
    video-name.mp4
  temp/
    <task-id>/
      playlist.m3u8
      key.bin
      segments/
      merged.ts
  logs/
    <task-id>.log
```

## 6. 数据模型

### 6.1 下载任务表 download_tasks

字段建议：

- id
- source_url
- source_page_url
- source_title
- file_name
- quality_mode
- status
- progress
- total_segments
- downloaded_segments
- failed_segments
- output_path
- created_at
- updated_at

### 6.2 任务上下文表 task_headers

字段建议：

- task_id
- referer
- origin
- user_agent
- cookie
- authorization

### 6.3 设置表 app_settings

字段建议：

- download_dir
- max_concurrent_tasks，默认 5
- per_task_segment_concurrency，默认 10
- auto_import_enabled
- auto_start_download
- auto_select_best_quality

## 7. UI 方案

### 7.1 整体布局

桌面应用建议采用单页表格布局：

- 主体区域是一张任务表
- 一行代表一个下载任务
- 所有核心信息都直接在行内展示

底部固定状态栏：

- 当前运行任务数
- 全局下载速度
- 可用磁盘空间提示

### 7.2 页面结构

#### A. 任务列表页

展示字段：

- 文件名
- 来源站点
- 状态
- 分辨率
- 进度条
- 已下载大小 / 总大小
- 下载速度
- 剩余时间
- 输出路径
- 行内操作

顶部操作区：

- 新建任务
- 搜索任务
- 状态筛选
- 设置入口

行内操作建议：

- 下载中：暂停、删除
- 暂停中：恢复、删除
- 已完成：打开文件夹、删除
- 失败：重试、删除

#### B. 设置页

配置项：

- 默认下载目录
- 最大并发任务数，默认 5
- 单任务分片线程数，默认 10
- 自动同步插件新任务
- 自动开始下载
- 下载完成后提醒

### 7.3 插件 UI 方案

插件 popup 保持轻量：

- 最近捕获的 m3u8 列表
- 自动同步状态
- 当前下载器连接状态
- 最近创建的下载任务简况

默认行为：

- 识别到新 m3u8 后自动推送下载器
- 若本地下载器未启动，则提示“下载器离线”

## 8. 可用版本定义

### V1 可交付范围

必须完成：

- 插件自动识别 m3u8
- 自动同步到本地下载器
- 桌面应用可显示下载列表
- 下载进度实时更新
- 全局 5 个并发任务
- 单任务 10 个分片线程
- master playlist 自动选最高画质
- AES-128 支持
- 输出 mp4

可以延后：

- 断点续传持久化优化
- 登录态复杂站点的自动 Cookie 管理
- 批量导入 URL
- 深度日志分析视图

## 9. 风险点

1. 某些站点分片请求必须带完整 Cookie 和 Referer
2. 个别站点使用 DRM，不属于当前方案支持范围
3. 某些站点使用 blob/MSE 拼装，不一定能直接从网络层拿到最终 m3u8
4. 高并发下磁盘写入和 ffmpeg 调用要避免阻塞 UI 线程

## 10. 开发建议

推荐按以下顺序推进：

1. 先完成本地下载核心服务
2. 再完成桌面 UI 与 WebSocket 状态联动
3. 最后接插件自动同步

这样可以先把最难的下载链路和并发调度跑通，再接入自动发现能力。
