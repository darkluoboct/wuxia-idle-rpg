#!/bin/sh
# 生成本地/预发联调使用的自签名 TLS 证书（仅用于测试，生产请使用正式 CA / Let's Encrypt 证书）
set -eu

CERT_DIR="${1:-deploy/certs}"
DOMAIN="${2:-localhost}"
mkdir -p "$CERT_DIR"

if [ -f "$CERT_DIR/fullchain.pem" ] && [ -f "$CERT_DIR/privkey.pem" ]; then
  echo "证书已存在：$CERT_DIR/fullchain.pem（如需重建请先删除旧文件）"
  exit 0
fi

if ! command -v openssl >/dev/null 2>&1; then
  echo "未找到 openssl，请安装 openssl 或在 Linux 环境运行：" >&2
  echo "  docker run --rm -v \"\$PWD/$CERT_DIR:/certs\" alpine/openssl req -x509 -nodes -days 365 -newkey rsa:2048 -keyout /certs/privkey.pem -out /certs/fullchain.pem -subj \"/CN=$DOMAIN\" -addext \"subjectAltName=DNS:$DOMAIN,IP:127.0.0.1\"" >&2
  exit 1
fi

openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout "$CERT_DIR/privkey.pem" \
  -out "$CERT_DIR/fullchain.pem" \
  -subj "/CN=$DOMAIN" \
  -addext "subjectAltName=DNS:$DOMAIN,IP:127.0.0.1"

chmod 600 "$CERT_DIR/privkey.pem"
chmod 644 "$CERT_DIR/fullchain.pem"
echo "已生成自签名测试证书：$CERT_DIR/fullchain.pem & $CERT_DIR/privkey.pem"
