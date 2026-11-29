#!/bin/bash
# 把 OpenVPN 及其 dylib 依赖打包到 resources/openvpn/
# 用法: bundle-openvpn.sh [openvpn二进制路径]（默认 which openvpn）
set -e

BIN="${1:-$(which openvpn)}"
BUNDLE="resources/openvpn"
mkdir -p "$BUNDLE"

echo "openvpn: $BIN"
cp "$BIN" "$BUNDLE/openvpn"

# 递归复制 Homebrew/MacPorts 路径下的 dylib 依赖（多轮处理嵌套依赖）
for pass in 1 2 3 4 5; do
  for f in "$BUNDLE"/openvpn "$BUNDLE"/*.dylib; do
    [ -f "$f" ] || continue
    otool -L "$f" | awk '{print $1}' | grep -E '^/(opt/homebrew|usr/local|opt/local)/' > /tmp/deps.txt || true
    while read -r dep; do
      cp -n "$dep" "$BUNDLE/" 2>/dev/null || true
    done < /tmp/deps.txt
  done
done

# 修正 rpath 和 dylib 自身 id，改成 @executable_path（自包含）
for f in "$BUNDLE"/openvpn "$BUNDLE"/*.dylib; do
  [ -f "$f" ] || continue
  base="$(basename "$f")"
  install_name_tool -id "@executable_path/$base" "$f" 2>/dev/null || true
  otool -L "$f" | awk '{print $1}' | grep -E '^/(opt/homebrew|usr/local|opt/local)/' > /tmp/deps.txt || true
  while read -r dep; do
    install_name_tool -change "$dep" "@executable_path/$(basename "$dep")" "$f" || true
  done < /tmp/deps.txt
done

# ad-hoc 签名（arm64 必需）
for f in "$BUNDLE"/openvpn "$BUNDLE"/*.dylib; do
  [ -f "$f" ] || continue
  codesign --force --sign - "$f" 2>/dev/null || true
done

echo "=== bundled files ==="
ls -la "$BUNDLE"
echo "=== openvpn dependencies ==="
otool -L "$BUNDLE/openvpn" || true
