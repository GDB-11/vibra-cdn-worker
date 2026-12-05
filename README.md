# vibra-cdn-worker

Worker de Cloudflare que entrega el audio y las portadas de Vibra desde dos buckets de R2. Para el audio, valida las URL firmadas que emite la API (`GET /v1/tracks/{id}/stream`) y lee solo los bytes pedidos; se probó en el spike VIBR2-1043 (decisión 003). Las portadas son públicas.

```
app ──▶ API ──▶ URL firmada ──▶ app ──GET {worker}/tracks/{FileKey}.flac?exp&sig──▶ Worker ──▶ R2 (vibra-music, privado)
```

## Buckets

| Enlace | Bucket | Acceso | Ruta |
|---|---|---|---|
| `MUSIC` | `vibra-music` | Privado. Solo con URL firmada | `/tracks/{FileKey}.flac`, `/previews/{FileKey}.m4a` |
| `IMAGES` | `vibra-images` | Público, sin firma | `/covers/{CoverKey}/{width}.jpg` |

Ninguno de los dos buckets tiene acceso público directo: el Worker es la única entrada. Cada ruta lee solo su bucket. `uploads/` de `vibra-music` no se sirve.

## Contrato con la API

`{CdnBaseUrl}/{ruta}?exp={segundos Unix}&sig={firma}`, donde `ruta` es `tracks/{FileKey}.flac` (`audio/flac`) o `previews/{FileKey}.m4a` (`audio/mp4`) y `sig` es base64url sin relleno de `HMAC-SHA256(SIGNING_KEY, "{ruta}\n{exp}")`. La firma de una vista previa no sirve para la pista completa. La API lo firma en `HmacStreamUrlSigner` (`vibra-backend`). `test/signature.test.ts` fija un vector compartido: si el formato cambia en un lado, cambia en el otro.

| Caso | Respuesta |
|---|---|
| Firma válida | 200 con el archivo, o 206 con `Range` |
| Sin firma, alterada, para otro archivo, `exp` ampliado o expirada | 403 (la misma para todas; no se revela cuál falló). No se lee R2 |
| Rango fuera del archivo | 416 con `Content-Range: bytes */{tamaño}` |
| `HEAD` | Cabeceras sin cuerpo |
| Objeto inexistente con firma válida, o ruta que no es `/tracks/{uuid}.flac` ni `/previews/{uuid}.m4a` | 404 |
| Otro método | 405 |

La URL es un secreto temporal: el Worker no la registra y responde `Cache-Control: private, no-store`.

### Portadas

`GET` o `HEAD` de `/covers/{CoverKey}/{width}.jpg` (UUID y ancho de 2 a 4 cifras): 200 con `image/jpeg`, 404 si no existe o la ruta no encaja, 405 con otro método. Responde `Cache-Control: public, max-age=31536000, immutable`, porque cada archivo lleva un UUID nuevo y nunca se sobrescribe. La API construye estas URL con `Images:BaseUrl`, que debe ser la URL de este Worker (la misma que `Streaming:CdnBaseUrl`).

**Limitaciones conocidas:** sin caché en el borde (Workers Caching rompió los rangos en el spike), así que cada GET válido hace dos lecturas de R2 (`head` y `get`). Las portadas tampoco usan caché en el borde: solo la del cliente. Las condiciones de uso de Cloudflare para audio en el plan gratuito siguen sin verificar. `workers.dev` sirve para la demo; producción debería usar un dominio propio.

## Desarrollo

```bash
pnpm install
pnpm test           # unitarias y del Worker con un R2 simulado
pnpm typecheck
cp .dev.vars.example .dev.vars   # misma clave que Streaming:SigningKey de la API
pnpm dev            # wrangler dev, con R2 local simulado
```

pnpm ejecuta los scripts de instalación de `esbuild` y `workerd` solo porque están permitidos en `pnpm-workspace.yaml` (`allowBuilds`); `wrangler dev` necesita `workerd`. Si añades otra dependencia con scripts, apruébala con `pnpm approve-builds`.

## Despliegue

```bash
pnpm exec wrangler login
pnpm exec wrangler secret put SIGNING_KEY   # el mismo valor que Streaming:SigningKey; nunca se versiona
pnpm run deploy                       # imprime la URL *.workers.dev
```

Esa URL es el valor de `Streaming:CdnBaseUrl` en la API. Si cambias la clave en un lado, cámbiala en el otro.
