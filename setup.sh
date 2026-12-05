#!/usr/bin/env bash
# One-time setup: fetch the game engine, install the referee's one dependency, build the C++ starter bot.
set -euo pipefail
cd "$(dirname "$0")"

# The rules engine is youngmabel/mahjong-app, fetched at a pinned commit rather than copied into this
# repo (it has no license file, so we don't redistribute it). Bump ENGINE_COMMIT deliberately, then rerun.
ENGINE_REPO="https://github.com/youngmabel/mahjong-app.git"
ENGINE_COMMIT="cf45839f93507d8c5686bb396e0b5f498a425348"

if [ ! -d vendor/engine/.git ] || [ "$(git -C vendor/engine rev-parse HEAD)" != "$ENGINE_COMMIT" ]; then
  echo "==> Fetching engine at ${ENGINE_COMMIT:0:7}"
  rm -rf vendor/engine
  mkdir -p vendor/engine
  git -C vendor/engine init -q
  git -C vendor/engine remote add origin "$ENGINE_REPO"
  git -C vendor/engine fetch -q --depth 1 origin "$ENGINE_COMMIT"
  git -C vendor/engine checkout -q FETCH_HEAD
else
  echo "==> Engine already at ${ENGINE_COMMIT:0:7}"
fi

echo "==> Installing referee dependency (tsx)"
npm install --silent

echo "==> Building C++ starter bot"
${CXX:-g++} -std=c++17 -O2 -Wall -o bots/cpp/starter_bot bots/cpp/starter_bot.cpp

echo
echo "Ready. Try:  npm run demo"
