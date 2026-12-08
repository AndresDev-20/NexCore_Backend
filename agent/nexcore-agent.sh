#!/usr/bin/env bash
# NexCore · agente de monitoreo de servidores (Fase 29)
#
# Envía a NexCore, cada vez que se ejecuta (cron cada 5 minutos):
# CPU, memoria, disco de /, carga y tiempo encendido. Solo eso: no lee
# archivos de las aplicaciones, ni procesos, ni datos de los usuarios.
#
# Requisitos: Linux con bash, curl, awk y df (ya vienen en Ubuntu/Debian).
# Configuración: /etc/nexcore-agent.env (o NEXCORE_AGENT_CONFIG), con permisos 600:
#   NEXCORE_URL=https://nexcore.tudominio.com/api/v1
#   NEXCORE_MONITOR_ID=<id del monitor>
#   NEXCORE_MONITOR_SECRET=<secreto>
# Uso:  nexcore-agent          (envía un reporte; es lo que corre el cron)
#       nexcore-agent --test   (muestra lo que envía y la respuesta)
set -euo pipefail

VERSION="1.0.0"
CONFIG="${NEXCORE_AGENT_CONFIG:-/etc/nexcore-agent.env}"
TEST=0
[ "${1:-}" = "--test" ] && TEST=1

fail() { echo "nexcore-agent: $*" >&2; exit 2; }

[ -r "$CONFIG" ] || fail "no se puede leer $CONFIG"
# Se lee el archivo como datos (no se ejecuta).
conf() { sed -n "s/^$1=//p" "$CONFIG" | tail -n 1 | tr -d '\r"' ; }
URL="$(conf NEXCORE_URL)"
ID="$(conf NEXCORE_MONITOR_ID)"
SECRET="$(conf NEXCORE_MONITOR_SECRET)"
[ -n "$URL" ] || fail "falta NEXCORE_URL en $CONFIG"
[ -n "$ID" ] || fail "falta NEXCORE_MONITOR_ID en $CONFIG"
[ -n "$SECRET" ] || fail "falta NEXCORE_MONITOR_SECRET en $CONFIG"
case "$URL" in
  https://*) ;;
  http://*) [ "$(conf NEXCORE_ALLOW_HTTP)" = "1" ] || fail "NEXCORE_URL debe usar https (el secreto viaja en cada reporte)" ;;
  *) fail "NEXCORE_URL no es una URL" ;;
esac
command -v curl >/dev/null || fail "falta curl"

# CPU: dos lecturas de /proc/stat con 1 segundo de diferencia.
read_cpu() { awk '/^cpu /{ idle=$5+$6; total=0; for (i=2;i<=NF;i++) total+=$i; print total, idle }' /proc/stat; }
read -r t1 i1 < <(read_cpu)
sleep 1
read -r t2 i2 < <(read_cpu)
CPU="$(awk -v dt=$((t2 - t1)) -v di=$((i2 - i1)) 'BEGIN { if (dt <= 0) print "0.00"; else printf "%.2f", (dt - di) * 100 / dt }')"

# MemAvailable existe desde Linux 3.14; en kernels anteriores se estima con MemFree + Buffers + Cached.
read -r MEM_TOTAL MEM_AVAILABLE < <(awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2; has=1} /^MemFree:/{f=$2} /^Buffers:/{b=$2} /^Cached:/{c=$2} END{ if (!has) a=f+b+c; if (a>t) a=t; print t+0, a+0 }' /proc/meminfo)
# Campos contados desde el final: el nombre del sistema de archivos puede tener espacios.
read -r DISK_TOTAL DISK_USED < <(df -P -k / | awk 'NR==2 {print $(NF-4)+0, $(NF-3)+0}')
read -r LOAD1 LOAD5 LOAD15 _ < /proc/loadavg
UPTIME="$(cut -d. -f1 /proc/uptime)"
HOST="$(hostname 2>/dev/null | tr -cd 'A-Za-z0-9.-' | cut -c1-253)"

JSON=$(printf '{"agentVersion":"%s","hostname":"%s","cpuPct":%s,"memTotalKb":%s,"memAvailableKb":%s,"diskTotalKb":%s,"diskUsedKb":%s,"load1":%s,"load5":%s,"load15":%s,"uptimeSeconds":%s}' \
  "$VERSION" "$HOST" "$CPU" "$MEM_TOTAL" "$MEM_AVAILABLE" "$DISK_TOTAL" "$DISK_USED" "$LOAD1" "$LOAD5" "$LOAD15" "$UPTIME")

# El secreto va en un archivo temporal privado (no en la línea de comandos, que otros usuarios pueden ver).
umask 077
HEADERS="$(mktemp)"
BODY="$(mktemp)"
trap 'rm -f "$HEADERS" "$BODY"' EXIT
printf 'Authorization: Bearer %s.%s\nContent-Type: application/json\nUser-Agent: nexcore-agent/%s\n' "$ID" "$SECRET" "$VERSION" > "$HEADERS"

[ "$TEST" = "1" ] && echo "Enviando: $JSON"
CODE="$(curl -sS --max-time 20 -o "$BODY" -w '%{http_code}' -H @"$HEADERS" --data "$JSON" "${URL%/}/monitoring/agent/report" || echo 000)"

if [ "$TEST" = "1" ]; then
  echo "Respuesta $CODE: $(cat "$BODY")"
fi
case "$CODE" in
  2*) exit 0 ;;
  *) [ "$TEST" = "1" ] || echo "nexcore-agent: NexCore respondió $CODE" >&2; exit 1 ;;
esac
