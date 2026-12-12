# Desplegar NexCore en el VPS

Guía para montar NexCore en el VPS de Nexoon **sin tocar los proyectos de Carlos ni de Armando**, con el mismo esquema que ellos: API en Node + MySQL con PM2, Nginx con HTTPS y las pantallas en Netlify.

Datos de este despliegue:

| Qué | Valor |
|-----|-------|
| Dominio | `nexoondev.io` (como `carlos-api.nexoondev.io`) |
| API (en el VPS) | `nexcore-api.nexoondev.io` |
| Pantallas (en Netlify) | `nexcore.nexoondev.io` |
| Repositorio del backend | `AndresDev-20/NexCore_Backend` |

> **Importante: las pantallas deben usar un subdominio de `nexoondev.io`, no `algo.netlify.app`.** La sesión de NexCore vive en una cookie protegida (`SameSite=Strict`) que el navegador solo envía si las pantallas y la API son del mismo dominio. Con `netlify.app` la sesión se perdería al recargar y cada 15 minutos.

Archivos de esta carpeta: `ecosystem.config.js` (PM2), `nginx-nexcore-api.conf` (Nginx) y `backup.sh` (respaldo diario). En el frontend, `netlify.toml` ya trae la compilación, las rutas y los encabezados de seguridad.

---

## 1. Entrar al VPS y revisar versiones

```bash
ssh nexoon@2.25.224.160
node -v            # debe ser v20 o superior
mysql --version    # debe ser MySQL 8 (si dice MariaDB, avisa antes de seguir)
```

## 2. Puerto libre

```bash
pm2 ls
ls ~/apps
sudo ss -tlnp | grep -E ':80[0-9]{2}'
```

Carlos usa el 8080 y Armando el 8081. NexCore usa el **8082** si no aparece ocupado (si lo está, usa otro y cámbialo también en `.env` y en el archivo de Nginx).

## 3. Apuntar los dominios

En el panel del dominio:

| Tipo | Nombre | Valor |
|------|--------|-------|
| A | `nexcore-api` | `2.25.224.160` |
| CNAME | `nexcore` | lo indica Netlify en el paso 12 (algo como `tu-sitio.netlify.app`) |

Pruébalo con `ping nexcore-api.nexoondev.io` (puede tardar de minutos a horas).

## 4. Base de datos y su usuario

```bash
openssl rand -base64 24     # clave de MySQL: guárdala en tu gestor de contraseñas
sudo mysql
```

```sql
CREATE DATABASE nexcore CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'nexcore'@'localhost' IDENTIFIED BY 'LA_CLAVE';
GRANT ALL PRIVILEGES ON nexcore.* TO 'nexcore'@'localhost';
FLUSH PRIVILEGES;
EXIT;
```

El usuario `nexcore` solo ve su base: no puede ver ni tocar las de Carlos y Armando.

## 5. Bajar el código

Llave solo para este repositorio (de solo lectura):

```bash
ssh-keygen -t ed25519 -f ~/.ssh/nexcore_deploy -N ""
cat ~/.ssh/nexcore_deploy.pub
```

En GitHub: repositorio `NexCore_Backend` → Settings → Deploy keys → Add deploy key. Pega la llave y **no** marques permiso de escritura. Luego `nano ~/.ssh/config` y agrega al final:

```
Host github-nexcore
  HostName github.com
  User git
  IdentityFile ~/.ssh/nexcore_deploy
```

```bash
mkdir -p ~/apps/nexcore && cd ~/apps/nexcore
git clone git@github-nexcore:AndresDev-20/NexCore_Backend.git .
```

## 6. Instalar dependencias

```bash
cd ~/apps/nexcore
npm ci --omit=dev
```

(Incluye `sequelize-cli`, que hace falta para las migraciones.)

## 7. Carpeta de documentos y `.env`

Los documentos que suben los usuarios van **fuera** del código (así `git pull` nunca los toca):

```bash
mkdir -p ~/data/nexcore/storage
chmod 700 ~/data ~/data/nexcore ~/data/nexcore/storage
```

Genera los secretos y guárdalos en tu gestor de contraseñas (sin ellos no se pueden recuperar las licencias ni las sesiones):

```bash
openssl rand -base64 48        # JWT_SECRET
npm run keys:license           # LICENSE_SIGNING_SEED, LICENSE_SECRETS_KEY y la llave pública para los productos
```

`nano .env` con este contenido (cambia los valores en mayúsculas):

```
NODE_ENV=production
PORT=8082
TZ=America/Bogota
CORS_ORIGIN=https://nexcore.nexoondev.io
APP_URL=https://nexcore.nexoondev.io
TRUST_PROXY=1

DB_HOST=127.0.0.1
DB_PORT=3306
DB_USERNAME=nexcore
DB_PASSWORD=LA_CLAVE
DB_NAME=nexcore
DB_SSL=false

JWT_SECRET=EL_SECRETO_DE_48_BYTES
JWT_ACCESS_EXPIRES_IN=15m
REFRESH_TOKEN_DAYS=7

STORAGE_DIR=/home/nexoon/data/nexcore/storage
UPLOAD_MAX_MB=20

LICENSE_SIGNING_SEED=LA_SEMILLA_DE_KEYS_LICENSE
LICENSE_SECRETS_KEY=LA_LLAVE_DE_KEYS_LICENSE

MONITORING_ALLOW_PRIVATE_TARGETS=false

# Solo para crear el primer usuario (paso 8); después se borra ADMIN_PASSWORD.
ADMIN_USERNAME=tu.usuario
ADMIN_FULL_NAME=Tu Nombre
ADMIN_EMAIL=tu@correo.com
ADMIN_PASSWORD=UNA_CLAVE_TEMPORAL_CON_LETRAS_Y_NUMEROS

# Correo: vacío = apagado (ver docs/DEVELOPMENT.md, «Correo (SMTP)»)
SMTP_HOST=
```

Guarda con Ctrl+O y Enter; sal con Ctrl+X. Protégelo:

```bash
chmod 600 .env
```

`TRUST_PROXY=1` es necesario detrás de Nginx: así NexCore ve la IP real de cada usuario (límite de intentos de inicio de sesión, auditoría). Si falta una variable obligatoria o un secreto es el de ejemplo, la API no arranca y dice cuál.

## 8. Tablas y datos iniciales

```bash
npm run db:migrate
npm run db:seed
```

`db:seed` crea la empresa, permisos, roles, monedas, categorías, métodos de pago y tu superadministrador (con `ADMIN_*`). Solo se aplica una vez: correrlo de nuevo no duplica nada.

Después **borra la línea `ADMIN_PASSWORD`** del `.env` (`nano .env`). En el primer ingreso NexCore te pedirá cambiar esa clave.

## 9. Arrancar con PM2

```bash
pm2 start deploy/ecosystem.config.js
pm2 save
curl http://127.0.0.1:8082/api/v1/health
pm2 logs nexcore-api --lines 50
```

La salud debe responder con `"status":"ok"` y la base conectada. El proceso se llama `nexcore-api` y es **uno solo** (los procesos programados corren dentro).

## 10. Nginx

```bash
sudo cp deploy/nginx-nexcore-api.conf /etc/nginx/sites-available/nexcore-api
sudo nano /etc/nginx/sites-available/nexcore-api     # revisa el dominio (y el puerto si no es 8082)
sudo ln -s /etc/nginx/sites-available/nexcore-api /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

⚠️ Si `nginx -t` marca error, **no recargues**: corrige primero. Usa `reload`, nunca `restart`.

## 11. HTTPS

```bash
sudo certbot --nginx -d nexcore-api.nexoondev.io
```

Prueba `https://nexcore-api.nexoondev.io/api/v1/health` en el navegador.

## 12. Pantallas en Netlify

1. Sube el frontend a su repositorio (por ejemplo `NexCore_Frontend`).
2. Netlify → Add new site → Import from GitHub → ese repositorio. Si el repositorio es solo el frontend, deja **Base directory** vacío (si es todo el proyecto, pon `Frontend`). La compilación y la carpeta `dist` ya las define `netlify.toml`.
3. Environment variables: `VITE_API_URL=https://nexcore-api.nexoondev.io/api/v1` (con `/api/v1` al final).
4. Domain management → Add a domain → `nexcore.nexoondev.io`. Netlify te da el valor del CNAME del paso 3 y activa HTTPS solo.
5. Vuelve a desplegar (Deploys → Trigger deploy) para que tome la variable.
6. Confirma en el VPS que `CORS_ORIGIN` y `APP_URL` del `.env` son exactamente `https://nexcore.nexoondev.io` y recarga:

```bash
pm2 reload nexcore-api --update-env
```

Abre `https://nexcore.nexoondev.io`, entra con tu usuario y cambia la clave temporal.

## 13. Respaldo diario (base de datos y documentos)

La clave de MySQL va en un archivo privado, no en el cron (en el cron la vería cualquiera con `ps`). **No uses `~/.my.cnf`**: lo leen todos los programas MySQL de tu usuario y tiene prioridad sobre `MYSQL_PWD`, así que rompería los respaldos de Carlos y Armando.

```bash
nano ~/.nexcore-my.cnf
```

```
[client]
user=nexcore
password="LA_CLAVE"
host=127.0.0.1
```

```bash
chmod 600 ~/.nexcore-my.cnf
mkdir -p ~/respaldos/nexcore
bash ~/apps/nexcore/deploy/backup.sh --check
bash ~/apps/nexcore/deploy/backup.sh
ls -lh ~/respaldos/nexcore
crontab -e
```

Agrega esta línea (3:15 a. m., después de Carlos a las 2:30 y Armando a las 2:45):

```
15 3 * * * bash /home/nexoon/apps/nexcore/deploy/backup.sh >> /home/nexoon/respaldos/nexcore/respaldo.log 2>&1
```

Cada noche (Fase 30.3):

- `diarias/nexcore_db_FECHA.sql.gz` (la base, verificada: el volcado debe terminar en «Dump completed») y `diarias/nexcore_docs_FECHA.tar.gz` (los documentos, verificados).
- Rotación local: 7 diarias; los domingos pasan a `semanales/` (quedan 4) y el día 1 a `mensuales/` (quedan 6). Son enlaces duros: no ocupan espacio de más.
- Copia **cifrada** en Google Drive, carpeta `NexCore-respaldos` (con el remoto `gdrive:` que ya existe): diarias 30 días y mensuales 12 meses. Google solo ve archivos cifrados, con nombres cifrados.

### 13.1 La clave de cifrado (una sola vez)

Sin esta clave las copias de Drive **no se pueden abrir**. Guárdala también fuera del VPS (en tu gestor de contraseñas): si el VPS se pierde, es lo único que permite recuperar las copias.

```bash
umask 077
openssl rand -base64 48 | tr -d '\n=/+' | cut -c1-48 > ~/.nexcore-backup-key
chmod 600 ~/.nexcore-backup-key
cat ~/.nexcore-backup-key   # cópiala a tu gestor de contraseñas
bash ~/apps/nexcore/deploy/backup.sh --check
```

El remoto cifrado se arma con variables de entorno dentro de los scripts: **no** se toca `~/.config/rclone/rclone.conf`, que usan Carlos y Armando.

### 13.2 Base aparte para probar restauraciones (una sola vez, con sudo)

```bash
sudo mysql -e "CREATE DATABASE IF NOT EXISTS nexcore_restore CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; GRANT ALL PRIVILEGES ON nexcore_restore.* TO 'nexcore'@'localhost'; FLUSH PRIVILEGES;"
```

### 13.3 Restaurar

```bash
bash ~/apps/nexcore/deploy/restore.sh --list                      # copias locales y en Drive
bash ~/apps/nexcore/deploy/restore.sh                             # la más reciente, en nexcore_restore, con verificación
bash ~/apps/nexcore/deploy/restore.sh --from-drive diarias/nexcore_db_FECHA.sql.gz
```

Por defecto **nunca** toca producción: restaura en `nexcore_restore` y compara tablas, migraciones y conteos. Haz una prueba así cada mes.

Para recuperar producción de verdad (con la API detenida):

```bash
pm2 stop nexcore-api
bash ~/apps/nexcore/deploy/restore.sh ~/respaldos/nexcore/diarias/nexcore_db_FECHA.sql.gz --into-production
bash ~/apps/nexcore/deploy/restore.sh --docs ~/respaldos/nexcore/diarias/nexcore_docs_FECHA.tar.gz ~/data/nexcore-restaurado
# revisa los documentos, cámbialos por los de STORAGE_DIR y luego:
pm2 start nexcore-api
```

`--into-production` pide escribir el nombre de la base y saca antes una copia de lo que hay.

## 14. Actualizar

```bash
cd ~/apps/nexcore
bash deploy/backup.sh                 # respaldo antes de cualquier cambio
git pull --ff-only
npm ci --omit=dev
npm run db:migrate
pm2 reload nexcore-api --update-env
curl http://127.0.0.1:8082/api/v1/health/ready   # 200 = base y migraciones al día; 503 = falta migrar
```

**Registros** (Fase 30): en producción cada línea es JSON (`time`, `level`, `msg`, `requestId`…), sin contraseñas, tokens ni cookies. Ejemplos:

```bash
pm2 logs nexcore-api --lines 100 --nostream
pm2 logs nexcore-api --lines 2000 --nostream | grep '"level":"error"'
pm2 logs nexcore-api --lines 5000 --nostream | grep 'ID-QUE-REPORTA-EL-USUARIO'
```

Cuando alguien reporta «Ocurrió un error inesperado», la respuesta trae `requestId`: búscalo así en los registros. Al arrancar, NexCore avisa si falta `TRUST_PROXY=1` o hay migraciones pendientes, y no arranca si la carpeta de documentos (`STORAGE_DIR`) no se puede escribir. PM2 envía SIGTERM al recargar: las peticiones en curso terminan antes de cerrar.

Las pantallas se actualizan solas en Netlify al subir cambios al repositorio del frontend.

**Volver atrás** si algo sale mal: `git log --oneline -5`, `git checkout <commit anterior>`, `npm ci --omit=dev`, `pm2 reload nexcore-api`. Si la actualización traía migraciones, restaura también la base del respaldo que hiciste antes (paso 13).

## Cuidados para no afectar a Carlos ni a Armando

- No entres ni cambies nada en `~/apps/carlos` ni en `~/apps/armando`.
- No uses los puertos 8080 ni 8081.
- Nunca `pm2 restart all`, `pm2 delete all` ni `sudo systemctl restart mysql`: usa siempre `nexcore-api`.
- Siempre `sudo nginx -t` antes de `sudo systemctl reload nginx`.

## Revisión final

- [ ] `https://nexcore-api.nexoondev.io/api/v1/health` responde con candado.
- [ ] `https://nexcore.nexoondev.io` abre, se inicia sesión y **al recargar la página la sesión sigue**.
- [ ] Recargar en una pantalla interna (por ejemplo `/clients`) no da 404.
- [ ] Subir un documento de prueba funciona y aparece en `~/data/nexcore/storage`.
- [ ] `pm2 ls` muestra `nexcore-api` en línea y `pm2 save` está hecho.
- [ ] El `.env` ya no tiene `ADMIN_PASSWORD` y tiene permisos 600.
- [ ] Hay respaldos en `~/respaldos/nexcore`, el cron está programado y no existe `~/.my.cnf`.
- [ ] Los secretos (`JWT_SECRET`, `LICENSE_*`, clave de MySQL) están en tu gestor de contraseñas.
