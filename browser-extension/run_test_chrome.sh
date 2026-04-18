#!/bin/zsh

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"

CHROME_APP="/Applications/Google Chrome.app"
PROFILE_DIR="/tmp/m3u8-extension-test"
EXTENSION_DIR="$SCRIPT_DIR"
TEST_PAGE="file://$SCRIPT_DIR/test-page.html"
WINDOW_MODE="${1:-regular}"

if [[ ! -d "$CHROME_APP" ]]; then
  echo "Google Chrome 未安装在 /Applications/Google Chrome.app" >&2
  exit 1
fi

rm -rf "$PROFILE_DIR"

extra_args=()
if [[ "$WINDOW_MODE" == "incognito" ]]; then
  extra_args+=(--incognito)
fi

open -na "$CHROME_APP" --args \
  --user-data-dir="$PROFILE_DIR" \
  --disable-extensions-except="$EXTENSION_DIR" \
  --load-extension="$EXTENSION_DIR" \
  --remote-debugging-port=9222 \
  --no-first-run \
  --no-default-browser-check \
  "${extra_args[@]}" \
  "$TEST_PAGE"

echo "已启动隔离的 Chrome 测试实例。"
echo "配置目录: $PROFILE_DIR"
echo "扩展目录: $EXTENSION_DIR"
if [[ "$WINDOW_MODE" == "incognito" ]]; then
  echo "窗口模式: 隐私模式"
else
  echo "窗口模式: 普通模式"
  echo "如需隐私模式，请运行: $SCRIPT_DIR/run_test_chrome.sh incognito"
fi