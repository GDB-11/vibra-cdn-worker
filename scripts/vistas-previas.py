#!/usr/bin/env python3
"""Genera las vistas previas de 30 s de las pistas que aún no tienen una.

Lee la base local, descarga de R2 las pistas completas, recorta cada una con FFmpeg y escribe la
semilla SQL y el script de subida. No sube nada ni modifica la base de datos. Ver GUIA-subidas.md.
"""

import argparse
import json
import shlex
import subprocess
import sys
import uuid
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
LENGTH = 30.0
START = 30.0
FADE_IN = 0.5
FADE_OUT = 1.5

PENDING = """
SELECT t."TrackCode", f."FileKey", f."SizeBytes", f."DurationMs", t."Title"
FROM streaming."AudioFile" f
JOIN catalog."Track" t ON t."TrackId" = f."TrackId"
WHERE f."Kind" = 'Full'
  AND NOT EXISTS (SELECT 1 FROM streaming."AudioFile" p
                  WHERE p."TrackId" = f."TrackId" AND p."Kind" = 'Preview')
ORDER BY t."AlbumId", t."DiscNumber", t."TrackNumber"
"""


def fail(message):
    sys.exit(f"Error: {message}")


def run(command, **options):
    try:
        return subprocess.run(command, check=True, **options)
    except FileNotFoundError:
        fail(f"no se encontró {command[0]}")
    except subprocess.CalledProcessError as error:
        detail = (error.stderr or "").strip()
        fail(f"falló {command[0]} (código {error.returncode}){': ' + detail if detail else ''}")


def pending_tracks(args):
    output = run(["podman", "exec", args.contenedor, "psql", "-U", args.usuario, "-d", args.base,
                  "-v", "ON_ERROR_STOP=1", "-At", "-F", "\t", "-c", PENDING],
                 capture_output=True, text=True).stdout
    tracks = []
    for line in output.splitlines():
        code, key, size, duration, title = line.split("\t", 4)
        tracks.append({"code": code, "full_key": key, "full_size": int(size),
                       "full_duration": int(duration), "title": title})
    return tracks


def download(track, folder):
    target = folder / f"{track['full_key']}.flac"
    # Una descarga completa de una ejecución anterior se aprovecha.
    if not target.is_file() or target.stat().st_size != track["full_size"]:
        run(["pnpm", "exec", "wrangler", "r2", "object", "get",
             f"vibra-music/tracks/{track['full_key']}.flac", "--file", str(target), "--remote"], cwd=REPO)
    if not target.is_file() or target.stat().st_size != track["full_size"]:
        fail(f"{track['title']}: el archivo descargado no mide {track['full_size']} bytes, como dice la base")
    return target


def cut(source, target, full_duration):
    seconds = full_duration / 1000
    start = START if seconds >= START + LENGTH else 0.0
    length = min(LENGTH, seconds)
    fades = f"afade=t=in:d={FADE_IN},afade=t=out:st={max(length - FADE_OUT, 0):.3f}:d={FADE_OUT}"
    run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-ss", str(start), "-i", str(source), "-t", f"{length:.3f}",
         "-map", "0:a:0", "-map_metadata", "-1", "-af", fades, "-c:a", "aac", "-b:a", "128k",
         "-ar", "44100", "-ac", "2", "-movflags", "+faststart", str(target)])


def probe(path):
    output = run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
                  "stream=sample_rate,channels:format=duration", "-of", "json", str(path)],
                 capture_output=True, text=True).stdout
    data = json.loads(output)
    stream = data["streams"][0]
    return {"size": path.stat().st_size, "duration": round(float(data["format"]["duration"]) * 1000),
            "rate": int(stream["sample_rate"]), "channels": int(stream["channels"])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--contenedor", default="vibra-postgres-1")
    parser.add_argument("--usuario", default="vibra")
    parser.add_argument("--base", default="VibraDB")
    parser.add_argument("--semillas", type=Path, default=REPO.parent / "vibra-db" / "seeds")
    parser.add_argument("--salida", type=Path, default=REPO / ".uploads" / "previews")
    args = parser.parse_args()

    if not args.semillas.is_dir():
        fail(f"no existe la carpeta de semillas {args.semillas}")

    tracks = pending_tracks(args)
    if not tracks:
        print("Todas las pistas con audio completo ya tienen vista previa.")
        return

    # Una semilla ya escrita pero sin cargar tiene las claves buenas: no se generan otras.
    for existing in sorted(args.semillas.glob("*_previews*.sql")):
        text = existing.read_text(encoding="utf-8")
        if any(track["code"] in text for track in tracks):
            fail(f"{existing.name} ya tiene vistas previas de estas pistas: cárgala en la base en vez de regenerar")

    out = args.salida.resolve()
    out.mkdir(parents=True, exist_ok=True)

    for track in tracks:
        print(f"  {track['title']}")
        track["key"] = str(uuid.uuid4())
        track["file"] = out / f"{track['key']}.m4a"
        cut(download(track, out), track["file"], track["full_duration"])
        track.update(probe(track["file"]))

    numbers = [int(p.name.split("_")[0]) for p in args.semillas.glob("*.sql") if p.name.split("_")[0].isdigit()]
    next_number = max(numbers, default=0) + 1
    seed = args.semillas / f"{next_number:04d}_previews.sql"

    header = "\n".join(f"--   previews/{t['key']}.m4a  ({t['title']})".replace("\r", " ") for t in tracks)
    rows = ",\n".join(
        f"    ('{t['code']}'::uuid, '{t['key']}'::uuid, {t['size']}::bigint, {t['duration']}, "
        f"{t['rate']}, {t['channels']})" for t in tracks)

    seed.write_text(f"""-- Vistas previas de 30 s (AAC) de las pistas de demostración.
-- Generado por vibra-cdn-worker/scripts/vistas-previas.py. No es una migración: se ejecuta una vez,
-- después de las semillas de los álbumes. Las "FileKey" son fijas para que los archivos de R2
-- sigan coincidiendo (decisión 018). No las cambies.
--
-- Objetos en "vibra-music":
{header}

BEGIN;

INSERT INTO streaming."AudioFile"
    ("TrackId", "Kind", "FileKey", "SizeBytes", "DurationMs", "SampleRateHz", "BitDepth", "Channels")
SELECT t."TrackId", 'Preview', f.file_key, f.size_bytes, f.duration_ms, f.rate, NULL, f.channels
FROM (VALUES
{rows}
) AS f(track_code, file_key, size_bytes, duration_ms, rate, channels)
JOIN catalog."Track" t ON t."TrackCode" = f.track_code;

COMMIT;
""", encoding="utf-8")

    upload = ["#!/usr/bin/env bash", "set -euo pipefail", f"cd {shlex.quote(str(REPO))}"]
    upload += [f"pnpm exec wrangler r2 object put vibra-music/previews/{t['key']}.m4a "
               f"--file {shlex.quote(str(t['file']))} --content-type audio/mp4 --remote" for t in tracks]
    upload.append('echo "Subida completa"')
    (out / "subir.sh").write_text("\n".join(upload) + "\n", encoding="utf-8")

    print(f"\n{len(tracks)} vistas previas\nSemilla: {seed}\nSubida:  bash {out / 'subir.sh'}")


if __name__ == "__main__":
    main()
