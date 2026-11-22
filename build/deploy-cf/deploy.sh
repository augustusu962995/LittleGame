#!/usr/bin/env bash
# 官网重新部署：把 dianyou-site 同步到部署包并上传到 Cloudflare Pages
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="$ROOT/dianyou-site"
DST="$ROOT/build/site-deploy"
cd "$ROOT/build/deploy-cf"
cp -r "$SRC"/. "$DST"/
./node_modules/.bin/wrangler pages deploy "$DST" --project-name=diangame --commit-dirty=true
