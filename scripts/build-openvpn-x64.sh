#!/bin/bash
# 交叉编译 x86_64 版 OpenVPN（静态链接 OpenSSL，仅依赖 libSystem）
# 产物：resources/openvpn/openvpn（单个二进制，无第三方 dylib）
set -e

PREFIX="$PWD/openvpn-x64-dist"
JOBS="$(sysctl -n hw.ncpu)"
mkdir -p "$PREFIX"

# 1. OpenSSL 3（x86_64 静态，无压缩）
echo "=== 编译 OpenSSL (x86_64) ==="
curl -fsSL https://github.com/openssl/openssl/releases/download/openssl-3.3.2/openssl-3.3.2.tar.gz | tar xz
cd openssl-3.3.2
./Configure darwin64-x86_64-cc no-shared no-comp --prefix="$PREFIX" --openssldir="$PREFIX/ssl"
make -j"$JOBS"
make install_sw
cd ..

# 2. OpenVPN 2.6.12（x86_64，静态 OpenSSL，禁用 LZO/LZ4/pkcs11/plugins）
echo "=== 编译 OpenVPN (x86_64) ==="
curl -fsSL https://swupdate.openvpn.org/community/releases/openvpn-2.6.12.tar.gz | tar xz
cd openvpn-2.6.12
./configure --host=x86_64-apple-darwin \
  --disable-shared --disable-plugins --disable-pkcs11 --disable-lzo --disable-lz4 \
  CFLAGS="-arch x86_64 -I$PREFIX/include" \
  LDFLAGS="-arch x86_64 -L$PREFIX/lib" \
  OPENSSL_CFLAGS="-I$PREFIX/include" OPENSSL_LIBS="-L$PREFIX/lib -lssl -lcrypto"
make -j"$JOBS"
cd ..

# 3. 输出单个二进制
mkdir -p resources/openvpn
cp openvpn-2.6.12/src/openvpn/openvpn resources/openvpn/openvpn
codesign --force --sign - resources/openvpn/openvpn

echo "=== 产物 ==="
file resources/openvpn/openvpn
otool -L resources/openvpn/openvpn || true
