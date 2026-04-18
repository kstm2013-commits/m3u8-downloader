# HLS Capture Downloader

一个包含浏览器扩展和本地下载器控制台的 HLS 调试工具，用于在页面加载过程中捕获播放清单请求，并将任务同步到本地下载器，适合排查自有或已授权站点的播放问题。

## 功能

- 监听浏览器请求，记录 HLS 命中和媒体相关请求
- 将最近 500 条记录保存到本地存储
- 在扩展弹窗里查看、复制、清空已捕获的地址，并显示命中原因、请求类型和 Content-Type
- 默认按 `m3u8` 筛选，并支持按关键词筛选和按 URL 去重显示
- 可限制为当前标签页请求

## 加载方式

1. 打开 Chrome 的扩展管理页：`chrome://extensions`
2. 开启“开发者模式”
3. 选择“加载已解压的扩展程序”
4. 选择 `browser-extension/` 目录

如果你想直接复现我刚才的自动化测试环境，可以运行：`./browser-extension/run_test_chrome.sh`

如果要直接打开隐私模式窗口，可以运行：`./browser-extension/run_test_chrome.sh incognito`

这个脚本会启动一个独立的 Chrome 临时实例，并通过 `--load-extension` 加载当前扩展。
注意这不是安装到你正在使用的默认 Chrome 配置里，所以不会自动出现在你平时那个窗口的 `chrome://extensions/` 中。

如果希望扩展在 Chrome 隐私模式中生效，还需要在对应扩展详情页手动打开“允许在隐身模式下运行”。这是 Chrome 的安全限制，不能由扩展自行开启。

## 使用方式

1. 打开扩展弹窗
2. 访问需要调试的页面并刷新
3. 扩展会自动记录媒体相关请求
4. 可在弹窗里用 `m3u8`、`mpd`、`ts`、`key`、`manifest` 等关键词筛选
5. 可勾选“仅当前标签页”缩小范围
6. 回到弹窗查看或复制结果

## 目录

- `browser-extension/manifest.json`: 扩展清单
- `browser-extension/service-worker.js`: 请求监听与存储
- `browser-extension/popup.html`: 弹窗结构
- `browser-extension/popup.css`: 弹窗样式
- `browser-extension/popup.js`: 弹窗交互
- `browser-extension/test-page.html`: 插件测试页
- `browser-extension/run_test_chrome.sh`: 独立 Chrome 测试启动脚本
- `start script/start-downloader.command`: macOS 启动本地下载器脚本
- `start script/start-downloader.bat`: Windows 启动本地下载器脚本
- `scripts/m3u8_downloader.js`: 一期最小 Node 下载器
- `downloader/server.js`: 本地下载器服务与表格 UI
- `downloader/public/`: 下载器前端页面

## 一期下载器

当前工作区包含一个一期最小单元下载器，目标是验证“单个 media playlist 或 master playlist + 自动选择最高画质 + AES-128 + 本地合并输出”这条链路。

特点：

- 支持直接 media playlist
- 如果遇到 master playlist，会自动选择最高分辨率，分辨率相同时再选更高带宽
- 支持 `#EXT-X-KEY:METHOD=AES-128`
- 顺序下载分片并直接拼成 `.ts`
- 如果系统安装了 `ffmpeg`，会额外尝试 remux 一个 `.mp4`

运行示例：

```bash
npm run download:m3u8 -- \
  --url "https://example.com/media/index.m3u8" \
  --file-name sample \
  --output-dir downloads \
  --max-segments 5
```

参数说明：

- `--url`: 目标 m3u8 地址
- `--file-name`: 输出文件名，不带扩展名
- `--output-dir`: 输出目录
- `--max-segments`: 仅下载前 N 个分片，便于快速测试；省略时下载全部
- `--skip-mp4`: 跳过 ffmpeg remux，只输出 ts

## 本地下载器服务

当前工作区包含一个可运行的本地下载器服务：

```bash
npm run start:downloader
```

如果你希望直接通过启动脚本运行：

- macOS：运行 `start script/start-downloader.command`
- Windows：运行 `start script/start-downloader.bat`

说明：

- 两个脚本都会先检查 Node.js 和 npm 是否可用，再自动定位到项目根目录启动服务
- 两个脚本都会在确认服务可访问后打印服务器地址：`http://127.0.0.1:38491`
- 如果本地服务已经在运行，脚本会直接提示当前服务器地址，不会重复启动
- macOS 下运行 `.command` 后，服务会在当前终端窗口内持续运行并输出日志
- Windows 下运行 `.bat` 后，会打开一个新的命令行窗口承载服务日志，当前窗口会在确认服务启动后打印服务器地址

启动后可在以下地址打开表格 UI：

```text
http://127.0.0.1:38491
```

当前版本特性：

- 单页表格 UI，一行一个任务
- 全局最多 5 个并发任务
- 每个任务最多 10 个分片并发下载
- 插件检测到 m3u8 后自动同步到本地服务
- 支持暂停、恢复、重试、删除、打开输出文件
- 支持任务详情面板和任务日志
- 支持本地设置：下载目录、并发数、自动导入、自动开始、重试次数
- 支持 WebSocket 实时推送状态
- 支持失败任务继续未完成分片

可用接口：

- GET /api/status
- GET /api/settings
- PUT /api/settings
- GET /api/tasks
- POST /api/tasks
- GET /api/tasks/:id
- GET /api/tasks/:id/logs
- POST /api/tasks/:id/pause
- POST /api/tasks/:id/resume
- POST /api/tasks/:id/open
- DELETE /api/tasks/:id

下载器解析与解密测试：

```bash
npm run test:downloader
```

## 限制

- 当前版本优先通过 URL、请求类型和响应头识别媒体/HLS 流，不会主动解析播放器脚本里的嵌套清单
- 仅记录浏览器里实际发出的请求
- 对受 DRM、签名鉴权、Service Worker 二次处理的流，仍需结合站点自身逻辑排查
