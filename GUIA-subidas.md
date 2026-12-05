# Guía: subir un álbum y probarlo en run.cloud

Ejecuta todo en tu propia terminal. No pegues en chats ni en registros las claves, los tokens ni las URL firmadas.

Requisitos: `wrangler login` hecho, `ffprobe`, `magick`, `jq`, Podman, .NET SDK 11 y `runcloud`.

## 1. Antes de subir

- [ ] Tienes derecho a servir el audio (decisión 004: CD propio). Si el origen es otro, actualiza la decisión.
- [ ] Una carpeta con los `.flac` del álbum.
- [ ] Una portada cuadrada de **800 px o más**. La API espera 300, 600 y 800 en todos los álbumes y una portada nunca se amplía.
- [ ] La fecha de salida (`AAAA-MM-DD`).

## 2. Generar

```bash
cd ~/repos/vibra-cdn-worker
python3 scripts/nuevo-album.py "/ruta/al/album" --portada "/ruta/portada.jpg" --fecha AAAA-MM-DD
```

Crea:

| Archivo | Qué es |
|---|---|
| `vibra-db/seeds/NNNN_<album>.sql` | Filas de la base, con UUID nuevos |
| `.uploads/<album>/subir.sh` | Una orden de subida por archivo, con su clave fija |
| `.uploads/<album>/comprobar.sh` | Compara el tamaño de cada pista servida |
| `.uploads/<album>/{300,600,800}.jpg` | Portadas |

**Revisa la lista de pistas que imprime.** Si las etiquetas numeran por caras o discos de forma rara (pasa en *Is This It*), borra la semilla generada y repite con `--por-nombre`. Otras opciones: `--artista`, `--titulo`, `--precio-album`, `--precio-pista` (céntimos de PEN). El artista se reconoce por el nombre exacto.

No vuelvas a generar un álbum ya subido: cambiarían las claves.

## 3. Subir a R2

```bash
bash .uploads/<album>/subir.sh      # debe terminar en "Subida completa"
```

Si se corta, ejecútalo otra vez: usa las mismas claves.

## 4. Levantar la base y la API

```bash
cd ~/repos/vibra-db/compose && podman compose --env-file .env up -d
cd ~/repos/vibra-backend && dotnet run --project src/Vibra.Api     # dejar en marcha
```

## 5. Cargar la semilla (una sola vez)

En otra terminal:

```bash
cd ~/repos/vibra-db
podman exec -i vibra-postgres-1 psql -U vibra -d VibraDB -v ON_ERROR_STOP=1 < seeds/NNNN_<album>.sql
```

Con una base nueva, ejecuta todas las semillas en orden. Las claves y la configuración de la API (`Streaming:*`, `Images:BaseUrl`) no cambian al añadir álbumes.

## 6. Generar las vistas previas

Con la base en marcha y las semillas de los álbumes cargadas:

```bash
cd ~/repos/vibra-cdn-worker
python3 scripts/vistas-previas.py      # descarga las pistas sin vista previa y recorta 30 s
bash .uploads/previews/subir.sh        # debe terminar en "Subida completa"
cd ~/repos/vibra-db
podman exec -i vibra-postgres-1 psql -U vibra -d VibraDB -v ON_ERROR_STOP=1 < seeds/NNNN_previews.sql
```

El script imprime el nombre de la semilla. Cada vista previa va del segundo 30 al 60 (desde el principio si la pista dura menos de un minuto), con una clave nueva. No sube nada ni modifica la base. Si la semilla ya está escrita pero sin cargar, no la regenera.

## 7. Comprobar las pistas

La cuenta necesita derecho sobre las pistas: sin suscripción ni compra, la API responde 403 con la vista previa y `comprobar.sh` marca `BAD`. Mientras no exista el registro de transacciones (VIBR2-1111), da el derecho con SQL, cambiando el correo:

```bash
podman exec -i vibra-postgres-1 psql -U vibra -d VibraDB -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO billing."Subscription"
    ("UserId", "PlanId", "Status", "CurrentPeriodStart", "CurrentPeriodEnd", "CancelAtPeriodEnd")
SELECT u."UserId", p."PlanId", 'Active', now(), now() + interval '30 days', false
FROM identity."User" u, billing."Plan" p
WHERE u."Email" = 'tu-correo@example.com' AND p."Interval" = 'Monthly';
SQL
```

```bash
export API=http://localhost:5080
read -rp "Correo: " EMAIL; read -rsp "Contraseña: " PASS; echo
export TOKEN=$(jq -n --arg e "$EMAIL" --arg p "$PASS" '{email:$e,password:$p}' \
  | curl -s $API/v1/auth/login -H 'Content-Type: application/json' -d @- | jq -r .accessToken)
unset PASS
echo ${#TOKEN}      # cientos de caracteres. Si no, revisa los datos o regístrate en /v1/auth/register

bash ~/repos/vibra-cdn-worker/.uploads/<album>/comprobar.sh     # todo OK
```

El token dura 15 minutos.

| Resultado | Causa probable |
|---|---|
| `BAD` con otro tamaño | Archivo equivocado en esa clave: repite el paso 3 |
| `BAD ... recibido nada` en todas | Token vencido, API caída o semilla sin cargar |
| 403 con una URL recién emitida | La clave de la API y la del Worker no coinciden |
| 404 en `previewUrl` | El Worker sin desplegar o la vista previa sin subir |

## 8. Escucharlo en run.cloud

Usa el reproductor desechable **R2Playback** (`~/repos/throwaway-projects/ios-throwaway`), ya compilado. El simulador cuesta unos USD 0.02 por minuto; revisa el saldo con `runcloud credits`.

```bash
# Arrancar (se cierra solo tras 10 min sin uso, o a los 30)
export SIM=$(runcloud mobile launch --build xcb_2495a52016544334aedcf9ced9d952db \
  --idempotency-key "r2playback-$(date +%s)" \
  --inactivity-timeout 10m --hard-timeout 30m --json | jq -r .sessionId)

# Abrir el visor (usa Chrome, no Brave)
xdg-open "$(runcloud ios get $SIM --json | jq -r '.url // .session.url')"

# Mandar una URL firmada al portapapeles del simulador sin mostrarla.
# TRACK es un código de pista: están en .uploads/<album>/comprobar.sh
TRACK=<código>
runcloud ios set-clipboard $SIM "$(curl -s $API/v1/tracks/$TRACK/stream \
  -H "Authorization: Bearer $TOKEN" | jq -r .url)" >/dev/null && echo enviada
```

En el simulador: abre **R2Playback**, pega en el campo de la URL y toca **Cargar**.

- [ ] Estado "Reproduciendo" y la posición avanza.
- [ ] Salta al **90 %** y vuelve al **10 %**: se reanuda.
- [ ] Se oye (si no, anótalo: el medidor solo demuestra que se decodifica).

```bash
# Apagar siempre al terminar
runcloud ios delete $SIM
runcloud ios list          # no debe quedar ninguna sesión
```

Si el build ya no está disponible, compílalo de nuevo y usa el identificador `xcb_...` que devuelva:

```bash
cd ~/repos/throwaway-projects/ios-throwaway
runcloud xcode build . --project R2Playback.xcodeproj --scheme R2Playback \
  --sdk iphonesimulator --configuration Debug --until installable
```

R2Playback prueba el Worker y la API con `AVPlayer`, pero **no** la app Vibra (botón "Audio (DEBUG)", segundo plano).

## 9. Cerrar

```bash
cd ~/repos/vibra-db/compose && podman compose --env-file .env down     # conserva los datos
```

Versiona las semillas nuevas en `vibra-db`. `.uploads/` no se versiona.
