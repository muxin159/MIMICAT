#!/bin/sh
# MIMICAT 启动脚本:在文件管理器里双击,或终端执行 sh "启动 MIMICAT.sh"
cd "$(dirname "$0")" || exit 1
chmod +x MIMICAT chrome-sandbox 2>/dev/null
exec ./MIMICAT --no-sandbox "$@"
