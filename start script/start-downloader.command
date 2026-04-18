#!/bin/zsh

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
SERVER_URL="http://127.0.0.1:38491"
SERVER_PID=""

cleanup() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
  fi
}

trap cleanup INT TERM

if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 node，请先安装 Node.js。"
  echo "安装完成后重新运行本脚本。"
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "未检测到 npm，请先安装 Node.js 与 npm。"
  echo "安装完成后重新运行本脚本。"
  exit 1
fi

cd "$REPO_ROOT"
echo "项目目录: $REPO_ROOT"

if node -e "const http=require('node:http'); const req=http.get('$SERVER_URL/api/status', (res)=>process.exit(res.statusCode===200?0:1)); req.on('error', ()=>process.exit(1)); req.setTimeout(1500, ()=>{req.destroy(); process.exit(1);});" >/dev/null 2>&1; then
  echo "检测到本地下载器服务已经在运行。"
  echo "服务器地址: $SERVER_URL"
  exit 0
fi

echo "正在检查环境..."
echo "Node.js: $(node --version)"
echo "npm: $(npm --version)"
echo "正在启动本地下载器服务..."

npm run start:downloader &
SERVER_PID=$!

for _ in {1..30}; do
  if node -e "const http=require('node:http'); const req=http.get('$SERVER_URL/api/status', (res)=>process.exit(res.statusCode===200?0:1)); req.on('error', ()=>process.exit(1)); req.setTimeout(1500, ()=>{req.destroy(); process.exit(1);});" >/dev/null 2>&1; then
    echo "服务启动成功。"
    echo "服务器地址: $SERVER_URL"
    wait "$SERVER_PID"
    exit $?
  fi

  if ! kill -0 "$SERVER_PID" >/dev/null 2>&1; then
    wait "$SERVER_PID"
    exit $?
  fi

  sleep 1
done

echo "服务启动超时，请检查输出日志。"
cleanup
exit 1