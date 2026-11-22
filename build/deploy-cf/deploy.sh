#!/usr/bin/env bash
# 官网重新部署：把 dianyou-site 同步到部署包并上传到 Cloudflare Pages
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="$ROOT/dianyou-site"
DST="$ROOT/build/site-deploy"
cd "$ROOT/build/deploy-cf"
cp -r "$SRC"/. "$DST"/
# 关键：本项目是 direct upload，正式域名 diangame.online 绑定的是 Production 环境，
# 而 Production 对应的分支名是 main（不是 master、也不是 production）。
# wrangler 从当前 git 分支推断会落到 master/preview 别名，正式域名不变。
# 用 --branch=main 才会更新 Production 环境，让正式域名生效。
./node_modules/.bin/wrangler pages deploy "$DST" --project-name=diangame --branch=main --commit-dirty=true
