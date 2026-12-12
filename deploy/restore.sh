#!/usr/bin/env bash
# NexCore · restaurar una copia de seguridad (Fase 30.3; ver deploy/README.md, paso 13).
#
# Por defecto restaura en una base APARTE (nexcore_restore), nunca encima de
# la de producción, y la verifica: tablas, migraciones aplicadas y conteos de
# las tablas principales. Así se prueba que las copias sirven sin riesgo.
#
# Uso:
#   deploy/restore.sh --list                         copias locales y en Drive
#   deploy/restore.sh [ARCHIVO]                      restaura la base en nexcore_restore
#                                                    (sin ARCHIVO: la copia local más reciente)
#   deploy/restore.sh --from-drive NOMBRE            baja la copia cifrada de Drive y la restaura
#   deploy/restore.sh ARCHIVO --target OTRA_BASE     restaura en otra base aparte
#   deploy/restore.sh ARCHIVO --into-production      ENCIMA de producción: pide escribir el
#                                                    nombre de la base y saca antes una copia
#   deploy/restore.sh --docs ARCHIVO_DOCS DESTINO    extrae los documentos en DESTINO (vacío)
#
# La base aparte debe existir y el usuario de NexCore debe tener permisos en
# ella (la crea el administrador con sudo; ver deploy/README.md, paso 13).
set -euo pipefail
umask 077

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${NEXCORE_BACKUP_DIR:-$HOME/respaldos/nexcore}"
MYCNF="${NEXCORE_MYSQL_CNF:-$HOME/.nexcore-my.cnf}"
KEYFILE="${NEXCORE_BACKUP_KEY:-$HOME/.nexcore-backup-key}"
DRIVE_BASE="${NEXCORE_DRIVE_REMOTE:-gdrive:NexCore-respaldos}"
env_value() { sed -n "s/^$1=//p" "$APP_DIR/.env" | tail -n 1 | tr -d '\r"'; }
PROD_DB="$(env_value DB_NAME)"
TARGET="nexcore_restore"
FILE=""
FROM_DRIVE=""
INTO_PROD=0

die() { echo "restore: $*" >&2; exit 2; }
sql() { mysql --defaults-file="$MYCNF" -N -B "$@"; }

crypt_ready() {
  [ -r "$KEYFILE" ] || die "falta la clave de cifrado $KEYFILE"
  local key
  key="$(head -n 1 "$KEYFILE" | tr -d '\r\n')"
  export RCLONE_CONFIG_NEXCORECRYPT_TYPE=crypt
  export RCLONE_CONFIG_NEXCORECRYPT_REMOTE="$DRIVE_BASE"
  export RCLONE_CONFIG_NEXCORECRYPT_FILENAME_ENCRYPTION=standard
  export RCLONE_CONFIG_NEXCORECRYPT_DIRECTORY_NAME_ENCRYPTION=false
  RCLONE_CONFIG_NEXCORECRYPT_PASSWORD="$(rclone obscure "$key")"
  RCLONE_CONFIG_NEXCORECRYPT_PASSWORD2="$(rclone obscure "nexcore-salt:$key")"
  export RCLONE_CONFIG_NEXCORECRYPT_PASSWORD RCLONE_CONFIG_NEXCORECRYPT_PASSWORD2
}

case "${1:-}" in
  --list)
    echo "== Locales ($DEST)"
    find "$DEST" -name 'nexcore_*' -printf '%TY-%Tm-%Td %TH:%TM  %8k KB  %P\n' | sort -r
    if crypt_ready 2>/dev/null; then
      echo "== Drive cifrado ($DRIVE_BASE)"
      rclone lsl nexcorecrypt: | sort -k2,3 -r
    else
      echo "== Drive: sin la clave $KEYFILE no se pueden listar"
    fi
    exit 0
    ;;
  --docs)
    [ -n "${2:-}" ] && [ -n "${3:-}" ] || die "uso: --docs ARCHIVO_DOCS DESTINO"
    [ -f "$2" ] || die "no existe $2"
    mkdir -p "$3"
    [ -z "$(ls -A "$3")" ] || die "$3 no está vacío: elige una carpeta vacía y luego mueve los archivos"
    tar -tzf "$2" >/dev/null
    tar -xzf "$2" -C "$3"
    echo "Documentos extraídos en $3 ($(find "$3" -type f | wc -l) archivos)"
    exit 0
    ;;
esac

while [ $# -gt 0 ]; do
  case "$1" in
    --from-drive) FROM_DRIVE="${2:-}"; shift 2 ;;
    --target) TARGET="${2:-}"; shift 2 ;;
    --into-production) INTO_PROD=1; shift ;;
    -*) die "opción desconocida: $1" ;;
    *) FILE="$1"; shift ;;
  esac
done

[ -r "$MYCNF" ] || die "falta $MYCNF"
[ -n "$PROD_DB" ] || die "falta DB_NAME en $APP_DIR/.env"

if [ -n "$FROM_DRIVE" ]; then
  crypt_ready
  mkdir -p "$DEST/descargas"
  rclone copy "nexcorecrypt:$FROM_DRIVE" "$DEST/descargas/" --retries 3
  FILE="$DEST/descargas/$(basename "$FROM_DRIVE")"
  echo "Bajada y descifrada de Drive: $FILE"
fi
if [ -z "$FILE" ]; then
  FILE="$(find "$DEST" -name 'nexcore_db_*.sql.gz' -printf '%T@ %p\n' | sort -rn | head -n 1 | cut -d' ' -f2-)"
  [ -n "$FILE" ] || die "no hay copias locales de la base"
fi
[ -f "$FILE" ] || die "no existe $FILE"
case "$FILE" in *nexcore_db_*.sql.gz) ;; *) die "$FILE no es una copia de la base (nexcore_db_*.sql.gz)" ;; esac

echo "Verificando $FILE…"
gzip -t "$FILE"
zcat "$FILE" | tail -n 1 | grep -q "Dump completed" || die "la copia está incompleta (no termina en «Dump completed»)"

if [ "$INTO_PROD" = 1 ]; then
  TARGET="$PROD_DB"
  echo "ATENCIÓN: esto REEMPLAZA la base de producción «$PROD_DB» con $FILE."
  echo "Antes se saca una copia de la base actual. Detén la API si hay gente usándola (pm2 stop nexcore-api)."
  read -r -p "Escribe el nombre de la base para confirmar: " answer
  [ "$answer" = "$PROD_DB" ] || die "cancelado"
  bash "$APP_DIR/deploy/backup.sh" || echo "(la copia previa terminó con avisos; revisa el registro)"
else
  [ "$TARGET" != "$PROD_DB" ] || die "para restaurar encima de producción usa --into-production"
  sql -e "SELECT 1" "$TARGET" >/dev/null 2>&1 || die "la base «$TARGET» no existe o el usuario no tiene permisos (ver deploy/README.md, paso 13)"
  # Base aparte: se vacía antes de restaurar.
  tables="$(sql -e "SELECT GROUP_CONCAT(CONCAT('\`', table_name, '\`')) FROM information_schema.tables WHERE table_schema = '$TARGET'")"
  if [ -n "$tables" ] && [ "$tables" != "NULL" ]; then
    sql -e "SET FOREIGN_KEY_CHECKS = 0; DROP TABLE $tables; SET FOREIGN_KEY_CHECKS = 1;" "$TARGET"
  fi
fi

started=$(date +%s)
zcat "$FILE" | mysql --defaults-file="$MYCNF" --default-character-set=utf8mb4 "$TARGET"
echo "Restaurada en «$TARGET» en $(( $(date +%s) - started )) s."

echo "== Verificación"
echo "Tablas: $(sql -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$TARGET'")"
echo "Migraciones aplicadas: $(sql -e 'SELECT COUNT(*) FROM sequelize_meta' "$TARGET") (última: $(sql -e 'SELECT MAX(name) FROM sequelize_meta' "$TARGET"))"
for t in companies users clients projects receivables payables payments documents coffee_lots coffee_investments; do
  n="$(sql -e "SELECT COUNT(*) FROM \`$t\`" "$TARGET" 2>/dev/null || echo '—')"
  printf '  %-20s %s\n' "$t" "$n"
done
if [ "$TARGET" != "$PROD_DB" ]; then
  echo "== Comparación con producción ($PROD_DB)"
  for t in users clients projects payments; do
    a="$(sql -e "SELECT COUNT(*) FROM \`$t\`" "$PROD_DB" 2>/dev/null || echo '—')"
    b="$(sql -e "SELECT COUNT(*) FROM \`$t\`" "$TARGET" 2>/dev/null || echo '—')"
    printf '  %-12s producción %-8s copia %-8s\n' "$t" "$a" "$b"
  done
  echo "(La copia puede tener menos registros si se hizo antes de los últimos cambios.)"
fi
