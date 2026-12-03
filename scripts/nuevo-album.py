#!/usr/bin/env python3
"""Prepara un álbum: escribe la semilla SQL, las portadas y los scripts de subida y comprobación.

No sube nada ni toca la base de datos. Ver GUIA-subidas.md.
"""

import argparse
import json
import re
import shlex
import subprocess
import sys
import uuid
from datetime import date
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
WIDTHS = (300, 600, 800)


def fail(message):
    sys.exit(f"Error: {message}")


def probe(path):
    output = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
         "stream=sample_rate,channels,bits_per_raw_sample:format=duration:format_tags", "-of", "json", str(path)],
        check=True, capture_output=True, text=True).stdout
    data = json.loads(output)
    stream = data["streams"][0]
    tags = {key.lower(): value for key, value in data["format"].get("tags", {}).items()}
    return {
        "path": path,
        "tags": tags,
        "size": path.stat().st_size,
        "duration": round(float(data["format"]["duration"]) * 1000),
        "rate": int(stream["sample_rate"]),
        "depth": int(stream["bits_per_raw_sample"]) if stream.get("bits_per_raw_sample") else None,
        "channels": int(stream["channels"]),
    }


def number(value, default):
    match = re.match(r"\s*(\d+)", value or "")
    return int(match.group(1)) if match else default


def sql(text):
    return "'" + text.replace("'", "''") + "'"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("carpeta", type=Path, help="carpeta con los .flac del álbum")
    parser.add_argument("--portada", type=Path, required=True, help="imagen cuadrada de 800 px o más")
    parser.add_argument("--fecha", required=True, help="fecha de salida, AAAA-MM-DD")
    parser.add_argument("--artista", help="por defecto, la etiqueta del primer archivo")
    parser.add_argument("--titulo", help="por defecto, la etiqueta ALBUM del primer archivo")
    parser.add_argument("--por-nombre", action="store_true",
                        help="numera según el orden de los archivos (disco 1), sin usar las etiquetas")
    parser.add_argument("--precio-album", type=int, default=2490, help="céntimos de PEN")
    parser.add_argument("--precio-pista", type=int, default=340, help="céntimos de PEN")
    parser.add_argument("--semillas", type=Path, default=REPO.parent / "vibra-db" / "seeds")
    parser.add_argument("--salida", type=Path, default=REPO / ".uploads")
    args = parser.parse_args()

    try:
        date.fromisoformat(args.fecha)
    except ValueError:
        fail("--fecha debe ser AAAA-MM-DD")

    files = sorted(args.carpeta.glob("*.flac"))
    if not files:
        fail(f"no hay archivos .flac en {args.carpeta}")
    tracks = [probe(path.resolve()) for path in files]

    first = tracks[0]["tags"]
    artist = args.artista or first.get("album_artist") or first.get("album artist") or first.get("artist")
    title = args.titulo or first.get("album")
    if not artist or not title:
        fail("faltan etiquetas: usa --artista y --titulo")

    for index, track in enumerate(tracks, 1):
        tags = track["tags"]
        track["title"] = tags.get("title") or track["path"].stem
        track["disc"] = 1 if args.por_nombre else number(tags.get("disc"), 1)
        track["number"] = index if args.por_nombre else number(tags.get("track"), index)
        track["code"] = str(uuid.uuid4())
        track["key"] = str(uuid.uuid4())
    tracks.sort(key=lambda t: (t["disc"], t["number"]))
    if len({(t["disc"], t["number"]) for t in tracks}) != len(tracks):
        fail("hay números de disco y pista repetidos: usa --por-nombre")

    size = subprocess.run(["magick", "identify", "-format", "%w %h", f"{args.portada}[0]"],
                          check=True, capture_output=True, text=True).stdout.split()
    width, height = int(size[0]), int(size[1])
    if width != height or width < max(WIDTHS):
        fail(f"la portada mide {width}x{height}; debe ser cuadrada y de {max(WIDTHS)} px o más (no se amplía)")

    slug = re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")
    if not slug:
        fail("el título no sirve para el identificador: usa --titulo")
    if not args.semillas.is_dir():
        fail(f"no existe la carpeta de semillas {args.semillas}")
    if list(args.semillas.glob(f"*_{slug}.sql")):
        fail(f"ya hay una semilla para {slug}; sus claves no se deben regenerar")
    numbers = [number(p.name, 0) for p in args.semillas.glob("*.sql")]
    seed = args.semillas / f"{max(numbers, default=0) + 1:04d}_{slug}.sql"
    out = args.salida / slug
    out.mkdir(parents=True, exist_ok=True)

    album_code, cover_key, artist_code = (str(uuid.uuid4()) for _ in range(3))

    for w in WIDTHS:
        subprocess.run(["magick", f"{args.portada}[0]", "-resize", f"{w}x{w}", str(out / f"{w}.jpg")], check=True)

    track_rows = ",\n".join(
        f"    ('{t['code']}'::uuid, {t['disc']}, {t['number']}, {sql(t['title'])}, {t['duration']})" for t in tracks)
    file_rows = ",\n".join(
        f"    ('{t['code']}'::uuid, '{t['key']}'::uuid, {t['size']}::bigint, {t['duration']}, "
        f"{t['rate']}, {t['depth'] if t['depth'] else 'NULL::integer'}, {t['channels']})" for t in tracks)
    header = "\n".join(f"--   tracks/{t['key']}.flac  ({t['title']})".replace("\r", " ") for t in tracks)

    seed.write_text(f"""-- Datos de demostración: {artist}, "{title}".
-- Generado por vibra-cdn-worker/scripts/nuevo-album.py. No es una migración: se ejecuta una vez.
-- Los códigos, "FileKey" y "CoverKey" son fijos para que los archivos de R2 sigan coincidiendo
-- (decisión 018). No los cambies.
--
-- Objetos en "vibra-music":
{header}
-- Portadas (en "vibra-images"): covers/{cover_key}/{{width}}.jpg

BEGIN;

INSERT INTO catalog."Artist" ("ArtistCode", "Name")
SELECT '{artist_code}', {sql(artist)}
WHERE NOT EXISTS (SELECT 1 FROM catalog."Artist" WHERE "Name" = {sql(artist)});

INSERT INTO catalog."Album"
    ("AlbumCode", "ArtistId", "Title", "ReleaseDate", "CoverKey", "PriceCents", "Currency", "StoreProductId")
SELECT '{album_code}', "ArtistId", {sql(title)}, DATE '{args.fecha}',
       '{cover_key}', {args.precio_album}, 'PEN', 'vibra.album.{slug}'
FROM catalog."Artist"
WHERE "Name" = {sql(artist)};

INSERT INTO catalog."Track"
    ("TrackCode", "AlbumId", "Title", "DiscNumber", "TrackNumber", "DurationMs",
     "Status", "PriceCents", "Currency", "StoreProductId")
SELECT t.code, a."AlbumId", t.title, t.disc, t.number, t.duration_ms,
       'Ready', {args.precio_pista}, 'PEN',
       'vibra.track.{slug}.' || t.disc || '_' || lpad(t.number::text, 2, '0')
FROM (VALUES
{track_rows}
) AS t(code, disc, number, title, duration_ms)
CROSS JOIN catalog."Album" a
WHERE a."AlbumCode" = '{album_code}';

INSERT INTO catalog."TrackArtist" ("TrackId", "ArtistId", "Position")
SELECT t."TrackId", a."ArtistId", 1
FROM catalog."Track" t
JOIN catalog."Album" a ON a."AlbumId" = t."AlbumId"
WHERE a."AlbumCode" = '{album_code}';

INSERT INTO streaming."AudioFile"
    ("TrackId", "Kind", "FileKey", "SizeBytes", "DurationMs", "SampleRateHz", "BitDepth", "Channels")
SELECT t."TrackId", 'Full', f.file_key, f.size_bytes, f.duration_ms, f.rate, f.depth, f.channels
FROM (VALUES
{file_rows}
) AS f(track_code, file_key, size_bytes, duration_ms, rate, depth, channels)
JOIN catalog."Track" t ON t."TrackCode" = f.track_code;

COMMIT;
""", encoding="utf-8")

    def put(target, source, mime):
        return (f"pnpm exec wrangler r2 object put {target} --file {shlex.quote(str(source))} "
                f"--content-type {mime} --remote")

    upload = ["#!/usr/bin/env bash", "set -euo pipefail", f"cd {shlex.quote(str(REPO))}"]
    upload += [put(f"vibra-music/tracks/{t['key']}.flac", t["path"], "audio/flac") for t in tracks]
    upload += [put(f"vibra-images/covers/{cover_key}/{w}.jpg", (out / f"{w}.jpg").resolve(), "image/jpeg")
               for w in WIDTHS]
    upload.append('echo "Subida completa"')
    (out / "subir.sh").write_text("\n".join(upload) + "\n", encoding="utf-8")

    expected = "\n".join(f"{t['code']} {t['size']}" for t in tracks)
    (out / "comprobar.sh").write_text(f"""#!/usr/bin/env bash
# Requiere la API en marcha y TOKEN exportado. No muestra las URL firmadas.
set -uo pipefail
: "${{TOKEN:?exporta TOKEN primero}}"
API="${{API:-http://localhost:5080}}"
bad=0
while read -r code size; do
  url=$(curl -s "$API/v1/tracks/$code/stream" -H "Authorization: Bearer $TOKEN" | jq -r '.url // empty')
  got=""
  [ -n "$url" ] && got=$(curl -sI "$url" | tr -d '\\r' | awk 'tolower($1)=="content-length:"{{print $2}}')
  if [ "$got" = "$size" ]; then echo "OK   $code"; else echo "BAD  $code esperado $size, recibido ${{got:-nada}}"; bad=1; fi
done <<'EOF'
{expected}
EOF
exit $bad
""", encoding="utf-8")

    print(f"{artist} - {title} ({args.fecha})")
    for t in tracks:
        print(f"  {t['disc']}.{t['number']:02d}  {t['title']}  [{t['rate']} Hz, {t['depth']} bit]")
    print(f"\nSemilla: {seed}\nSubida:  bash {out / 'subir.sh'}\nPrueba:  bash {out / 'comprobar.sh'}")


if __name__ == "__main__":
    main()
