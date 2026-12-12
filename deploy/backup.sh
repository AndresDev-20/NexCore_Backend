#!/usr/bin/env bash
# NexCore · copia de seguridad diaria (Fase 30.3; ver deploy/README.md, paso 13).
#
# 1. Base de datos (mysqldump consistente, sin bloquear) y documentos subidos
#    (STORAGE_DIR), cada uno verificado antes de darlo por bueno.
# 2. Rotación local en ~/respaldos/nexcore: 7 diarias, 4 semanales (domingos) y
#    6 mensuales (día 1).
# 3. Copia CIFRADA fuera del servidor en Google Drive (carpeta NexCore-respaldos)
#    con rclone crypt: diarias 30 días y mensuales 12 meses.
#
# La clave de MySQL se lee de ~/.nexcore-my.cnf (600), nunca de la línea de
# comandos. NO se usa ~/.my.cnf (rompería los respaldos de los otros proyectos).
#
# El cifrado usa la clave de ~/.nexcore-backup-key (600). El remoto cifrado se
# arma con variables de entorno: NO se toca ~/.config/rclone/rclone.conf, que
# comparten los otros proyectos. Sin esa clave, la copia local se hace igual y
# el script termina con error para que se note en el registro.
#
# Uso: deploy/backup.sh             (lo corre el cron)
#      deploy/backup.sh --check     (revisa MySQL, la clave y Drive; no copia)
set -euo pipefail
umask 077

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${NEXCORE_BACKUP_DIR:-$HOME/respaldos/nexcore}"
MYCNF="${NEXCORE_MYSQL_CNF:-$HOME/.nexcore-my.cnf}"
KEYFILE="${NEXCORE_BACKUP_KEY:-$HOME/.nexcore-backup-key}"
DRIVE_BASE="${NEXCORE_DRIVE_REMOTE:-gdrive:NexCore-respaldos}"
KEEP_DAILY=7
KEEP_WEEKLY=4
KEEP_MONTHLY=6
DRIVE_DAILY_DAYS=30
DRIVE_MONTHLY_DAYS=372 # 12 meses
STAMP="$(date +%F_%H%M)"

env_value() { sed -n "s/^$1=//p" "$APP_DIR/.env" | tail -n 1 | tr -d '\r"'; }
DB_NAME="$(env_value DB_NAME)"
STORAGE_DIR="$(env_value STORAGE_DIR)"
log() { echo "[$(date '+%F %T')] $*"; }

[ -n "$DB_NAME" ] || { echo "backup: falta DB_NAME en $APP_DIR/.env" >&2; exit 2; }
[ -r "$MYCNF" ] || { echo "backup: falta $MYCNF con el usuario y la clave de MySQL" >&2; exit 2; }

# Remoto cifrado (rclone crypt sobre la carpeta de Drive), solo en este proceso.
crypt_ready() {
  [ -r "$KEYFILE" ] || return 1
  local key
  key="$(head -n 1 "$KEYFILE" | tr -d '\r\n')"
  [ "${#key}" -ge 32 ] || { log "La clave de $KEYFILE es muy corta (mínimo 32 caracteres)"; return 1; }
  export RCLONE_CONFIG_NEXCORECRYPT_TYPE=crypt
  export RCLONE_CONFIG_NEXCORECRYPT_REMOTE="$DRIVE_BASE"
  export RCLONE_CONFIG_NEXCORECRYPT_FILENAME_ENCRYPTION=standard
  export RCLONE_CONFIG_NEXCORECRYPT_DIRECTORY_NAME_ENCRYPTION=false
  RCLONE_CONFIG_NEXCORECRYPT_PASSWORD="$(rclone obscure "$key")"
  RCLONE_CONFIG_NEXCORECRYPT_PASSWORD2="$(rclone obscure "nexcore-salt:$key")"
  export RCLONE_CONFIG_NEXCORECRYPT_PASSWORD RCLONE_CONFIG_NEXCORECRYPT_PASSWORD2
}

if [ "${1:-}" = "--check" ]; then
  echo "Base: $DB_NAME · documentos: ${STORAGE_DIR:-(sin STORAGE_DIR)} · destino: $DEST"
  echo "Local: $KEEP_DAILY diarias, $KEEP_WEEKLY semanales, $KEEP_MONTHLY mensuales · Drive: diarias $DRIVE_DAILY_DAYS días, mensuales 12 meses"
  mysql --defaults-file="$MYCNF" -e "SELECT 1" "$DB_NAME" >/dev/null && echo "MySQL: conexión correcta"
  if crypt_ready; then
    rclone mkdir nexcorecrypt: && rclone lsd nexcorecrypt: >/dev/null && echo "Drive cifrado: correcto ($DRIVE_BASE)"
  else
    echo "Drive cifrado: FALTA la clave $KEYFILE (ver deploy/README.md, paso 13)"
  fi
  exit 0
fi

mkdir -p "$DEST/diarias" "$DEST/semanales" "$DEST/mensuales"

# 1. Base de datos, verificada.
DB_FILE="$DEST/diarias/nexcore_db_$STAMP.sql.gz"
mysqldump --defaults-file="$MYCNF" --single-transaction --quick --no-tablespaces --triggers \
  --default-character-set=utf8mb4 "$DB_NAME" | gzip > "$DB_FILE.part"
gzip -t "$DB_FILE.part"
zcat "$DB_FILE.part" | tail -n 1 | grep -q "Dump completed" || { log "ERROR: el volcado de la base quedó incompleto"; rm -f "$DB_FILE.part"; exit 1; }
mv "$DB_FILE.part" "$DB_FILE"

# 2. Documentos subidos, verificados.
DOCS_FILE=""
if [ -n "$STORAGE_DIR" ] && [ -d "$STORAGE_DIR" ]; then
  DOCS_FILE="$DEST/diarias/nexcore_docs_$STAMP.tar.gz"
  tar -czf "$DOCS_FILE.part" -C "$(dirname "$STORAGE_DIR")" "$(basename "$STORAGE_DIR")"
  tar -tzf "$DOCS_FILE.part" >/dev/null
  mv "$DOCS_FILE.part" "$DOCS_FILE"
fi
log "Copia local: $(basename "$DB_FILE") ($(du -h "$DB_FILE" | cut -f1))${DOCS_FILE:+ y $(basename "$DOCS_FILE") ($(du -h "$DOCS_FILE" | cut -f1))}"

# 3. Semanal (domingo) y mensual (día 1): enlaces duros, no ocupan espacio extra.
promote() { for f in "$DB_FILE" ${DOCS_FILE:+"$DOCS_FILE"}; do ln -f "$f" "$DEST/$1/$(basename "$f")"; done; }
[ "$(date +%u)" = "7" ] && promote semanales
[ "$(date +%d)" = "01" ] && promote mensuales

# 4. Rotación local: se quedan las N copias más recientes de cada tipo.
prune() { # carpeta, prefijo, cuántas (find no falla si no hay nada, a diferencia de ls con pipefail)
  find "$DEST/$1" -maxdepth 1 -name "$2_*" -printf '%T@ %p\n' | sort -rn | tail -n +"$(($3 + 1))" | cut -d' ' -f2- | xargs -r rm -f
}
for kind in nexcore_db nexcore_docs; do
  prune diarias "$kind" "$KEEP_DAILY"
  prune semanales "$kind" "$KEEP_WEEKLY"
  prune mensuales "$kind" "$KEEP_MONTHLY"
done
# Respaldos del formato anterior (antes de 30.3), en la raíz del destino.
find "$DEST" -maxdepth 1 -name 'nexcore_*' -mtime +14 -delete

# 5. Copia cifrada en Drive.
if ! crypt_ready; then
  log "ERROR: no se subió a Drive: falta la clave de cifrado $KEYFILE. La copia local sí quedó."
  exit 3
fi
rclone copy "$DEST/diarias" nexcorecrypt:diarias --max-age 2d --retries 3 --low-level-retries 10
if [ "$(date +%d)" = "01" ]; then
  rclone copy "$DEST/mensuales" nexcorecrypt:mensuales --max-age 2d --retries 3
fi
rclone delete nexcorecrypt:diarias --min-age "${DRIVE_DAILY_DAYS}d" --retries 3
rclone delete nexcorecrypt:mensuales --min-age "${DRIVE_MONTHLY_DAYS}d" --retries 3
log "Copia cifrada en Drive ($DRIVE_BASE): $(rclone lsf nexcorecrypt:diarias | wc -l) diarias, $(rclone lsf nexcorecrypt:mensuales 2>/dev/null | wc -l) mensuales"
