#!/usr/bin/env bash
# NexCore · respaldo diario (ver deploy/README.md, paso 13).
#
# Guarda la base de datos (consistente, sin bloquear) y los documentos
# subidos (STORAGE_DIR) en ~/respaldos/nexcore y borra los de más de 14 días.
# La clave de MySQL se lee de ~/.nexcore-my.cnf (permisos 600), nunca de la
# línea de comandos (que cualquiera ve con `ps`). NO se usa ~/.my.cnf: ese
# archivo lo leen todos los programas MySQL del usuario y tiene prioridad sobre
# MYSQL_PWD, así que rompería los respaldos de los otros proyectos del VPS.
#
# Uso: deploy/backup.sh            (lo corre el cron)
#      deploy/backup.sh --check    (solo revisa la configuración)
set -euo pipefail
umask 077

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${NEXCORE_BACKUP_DIR:-$HOME/respaldos/nexcore}"
KEEP_DAYS="${NEXCORE_BACKUP_DAYS:-14}"
STAMP="$(date +%F_%H%M)"
MYCNF="${NEXCORE_MYSQL_CNF:-$HOME/.nexcore-my.cnf}"

env_value() { sed -n "s/^$1=//p" "$APP_DIR/.env" | tail -n 1 | tr -d '\r"'; }
DB_NAME="$(env_value DB_NAME)"
STORAGE_DIR="$(env_value STORAGE_DIR)"

[ -n "$DB_NAME" ] || { echo "backup: falta DB_NAME en $APP_DIR/.env" >&2; exit 2; }
[ -r "$MYCNF" ] || { echo "backup: falta $MYCNF con el usuario y la clave de MySQL" >&2; exit 2; }
if [ "${1:-}" = "--check" ]; then
  echo "Base: $DB_NAME · documentos: ${STORAGE_DIR:-(sin STORAGE_DIR)} · destino: $DEST · se guardan $KEEP_DAYS días"
  mysql --defaults-file="$MYCNF" -e "SELECT 1" "$DB_NAME" >/dev/null && echo "MySQL: conexión correcta"
  exit 0
fi

mkdir -p "$DEST"
mysqldump --defaults-file="$MYCNF" --single-transaction --quick --no-tablespaces --default-character-set=utf8mb4 "$DB_NAME" \
  | gzip > "$DEST/nexcore_db_$STAMP.sql.gz.part"
mv "$DEST/nexcore_db_$STAMP.sql.gz.part" "$DEST/nexcore_db_$STAMP.sql.gz"

if [ -n "$STORAGE_DIR" ] && [ -d "$STORAGE_DIR" ]; then
  tar -czf "$DEST/nexcore_docs_$STAMP.tar.gz.part" -C "$(dirname "$STORAGE_DIR")" "$(basename "$STORAGE_DIR")"
  mv "$DEST/nexcore_docs_$STAMP.tar.gz.part" "$DEST/nexcore_docs_$STAMP.tar.gz"
fi

find "$DEST" -name 'nexcore_*' -mtime +"$KEEP_DAYS" -delete
echo "Respaldo listo: $DEST ($STAMP)"
