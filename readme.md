# LiveKit 虚拟人物通话 Demo

基于 [LiveKit](https://livekit.io/) 的实时音视频通话示例：用户在 Web 端发起通话，后端 Avatar Bot 将本地 MP4 视频循环推流至房间，作为「虚拟人物」与用户进行双向音视频互动。

## 功能概览

- **Web 前端**：Next.js 应用，支持开启/挂断通话，展示本地摄像头与虚拟人物画面
- **Avatar Server**：Express 服务，负责启动/停止 Avatar Bot，将 MP4 解码后推流至 LiveKit 房间
- **LiveKit Server**：自托管 WebRTC 信令与媒体转发服务（Docker 部署）

## 项目结构

```
livekit/
├── docker-compose.yml      # LiveKit 自托管服务
├── livekit.yaml            # LiveKit 配置（开发 / 本机）
├── livekit.lan.yaml.example # 局域网部署配置示例
├── server/                 # Avatar Bot 后端
│   ├── src/
│   │   ├── index.ts        # HTTP API（/join、/leave、/health）
│   │   └── avatar-bot.ts   # LiveKit 房间连接 + FFmpeg 推流
│   └── .env.example
└── web/                    # Next.js 前端
    ├── src/
    │   ├── app/api/session/route.ts  # 创建会话、签发 Token
    │   └── components/avatar/chat-room.tsx
    └── .env.example
```

## 架构流程

```
用户浏览器 ──POST /api/session──▶ Next.js
                                    │
                                    ├── 签发 LiveKit Token
                                    └── POST /join ──▶ Avatar Server
                                                          │
                                                          └── Avatar Bot 加入房间
                                                               └── FFmpeg 循环推流 MP4

用户浏览器 ◀──── WebRTC（音视频）────▶ LiveKit Server ◀────▶ Avatar Bot
```

## 前置条件

### 通用

| 依赖 | 版本要求 | 说明 |
|------|----------|------|
| Node.js | 18+ | 运行 server 与 web |
| pnpm | 推荐 | 包管理（也可使用 npm） |
| Docker | 最新稳定版 | 运行 LiveKit 自托管服务 |

### Server 专用

| 依赖 | 说明 |
|------|------|
| **LiveKit 自托管服务** | 必须。可通过根目录 `docker compose up -d` 启动，或自行部署 [LiveKit Server](https://docs.livekit.io/home/self-hosting/deployment/) |
| **FFmpeg** | 必须。用于解码 MP4 并输出原始音视频帧；同时需要 `ffprobe`（通常随 FFmpeg 一起安装） |

#### 安装 FFmpeg

**macOS（Homebrew）**

```bash
brew install ffmpeg
```

**Ubuntu / Debian**

```bash
sudo apt update && sudo apt install -y ffmpeg
```

**验证安装**

```bash
ffmpeg -version
ffprobe -version
```

#### 虚拟人物视频

Server 默认读取 `server/../sample.mp4`（即项目根目录下的 `sample.mp4`）。请自行准备一段 MP4 视频，或通过环境变量 `VIDEO_PATH` 指定路径。

## 快速开始

### 1. 启动 LiveKit 自托管服务

```bash
# 在项目根目录
docker compose up -d
```

默认监听：

| 端口 | 用途 |
|------|------|
| 7880 | WebSocket 信令 |
| 7881 | RTC TCP |
| 7882/udp | RTC UDP |
| 50000–50100/udp | 媒体端口范围 |

API Key / Secret 见 `livekit.yaml` 中的 `keys` 配置（默认 `devkey` / `secret_dev_key_12345789012345678`）。

### 2. 配置并启动 Avatar Server

```bash
cd server
cp .env.example .env
pnpm install
pnpm dev    # 开发模式（热重载）
# 或
pnpm start  # 生产模式
```

服务默认监听 `http://localhost:3001`。

### 3. 配置并启动 Web 前端

```bash
cd web
cp .env.example .env
pnpm install
pnpm dev
```

浏览器访问 [http://localhost:3000](http://localhost:3000)，点击「开始通话」即可。

## 环境变量

### server/.env

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `LIVEKIT_URL` | `ws://127.0.0.1:7880` | LiveKit WebSocket 地址 |
| `LIVEKIT_API_KEY` | `devkey` | API Key，需与 `livekit.yaml` 一致 |
| `LIVEKIT_API_SECRET` | — | API Secret，需与 `livekit.yaml` 一致 |
| `PORT` | `3001` | Avatar Server HTTP 端口 |
| `VIDEO_PATH` | `../sample.mp4` | 虚拟人物 MP4 路径（相对 server 工作目录） |
| `VIDEO_WIDTH` | 自动探测 | 输出视频宽度 |
| `VIDEO_HEIGHT` | 自动探测 | 输出视频高度 |
| `VIDEO_FPS` | 自动探测 | 输出帧率 |
| `VIDEO_MAX_BITRATE` | `4000000` | WebRTC 视频最大码率（bps） |

### web/.env

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `LIVEKIT_URL` | `ws://127.0.0.1:7880` | LiveKit WebSocket 地址 |
| `LIVEKIT_API_KEY` | `devkey` | API Key |
| `LIVEKIT_API_SECRET` | — | API Secret |
| `AVATAR_SERVER_URL` | `http://localhost:3001` | Avatar Server 地址 |

> 也可改用 [LiveKit Cloud](https://cloud.livekit.io/)：将上述三个 `LIVEKIT_*` 变量替换为 Cloud 项目的值即可，无需自托管 Docker 服务。

## API 说明

### Web — `POST /api/session`

创建通话会话：生成房间名与用户 Token，并通知 Avatar Server 加入房间。

**响应示例**

```json
{
  "token": "eyJ...",
  "url": "ws://127.0.0.1:7880",
  "roomName": "room-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
  "identity": "user-xxxxxxxx"
}
```

### Avatar Server

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/health` | 健康检查，返回活跃房间数 |
| `POST` | `/join` | 启动 Avatar Bot 加入指定房间 |
| `POST` | `/leave` | 停止指定房间的 Avatar Bot |

**`/join` 请求体**

```json
{ "roomName": "room-xxx" }
```

## 局域网部署

若需让同一局域网内的其他设备访问：

1. 复制 `livekit.lan.yaml.example` 为 `livekit.yaml`
2. 将 `rtc.node_ip` 改为宿主机局域网 IP（如 `192.168.1.100`）
3. 重启 LiveKit：`docker compose down && docker compose up -d`
4. 将 `server/.env` 与 `web/.env` 中的 `LIVEKIT_URL` 改为 `ws://<局域网IP>:7880`
5. Web 端通过 `http://<局域网IP>:3000` 访问

## 常见问题

**点击「开始通话」后报错 / 无法连接**

- 确认 LiveKit 容器已启动：`docker compose ps`
- 确认 `LIVEKIT_*` 三处配置（`livekit.yaml`、`server/.env`、`web/.env`）一致
- 确认 Avatar Server 已运行且 `AVATAR_SERVER_URL` 可达

**虚拟人物画面不显示**

- 确认 `VIDEO_PATH` 指向的 MP4 文件存在
- 确认 FFmpeg 已安装且在 PATH 中
- 查看 Avatar Server 日志是否有 `[ffmpeg]` 或 `[avatar-bot]` 报错

**音频无声音**

- Avatar Bot 会尝试从 MP4 提取音频轨；若 MP4 无音轨或解码失败，会降级为仅视频推流（日志中有 `audio publish failed` 提示）

## 技术栈

| 模块 | 技术 |
|------|------|
| 前端 | Next.js 16、React 19、livekit-client、Tailwind CSS |
| 后端 | Express、@livekit/rtc-node、livekit-server-sdk |
| 媒体 | FFmpeg / ffprobe |
| 基础设施 | LiveKit Server（Docker） |

## 参考文档

- [LiveKit 自托管部署](https://docs.livekit.io/home/self-hosting/deployment/)
- [LiveKit Client SDK（JS）](https://docs.livekit.io/home/client/connect/)
- [LiveKit Server SDK（Node）](https://docs.livekit.io/home/server/generating-tokens/)
