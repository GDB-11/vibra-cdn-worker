import { coverKey, serveCover } from "./covers";
import { parseRange } from "./range";
import { verify } from "./signature";

export interface Env {
  MUSIC: R2Bucket;
  IMAGES: R2Bucket;
  SIGNING_KEY: string;
}

// Pistas completas y vistas previas de 30 s, siempre con un UUID como nombre. `uploads/` no se sirve.
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const AUDIO_PATHS = [
  { pattern: new RegExp(`^/tracks/${UUID}\\.flac$`), contentType: "audio/flac" },
  { pattern: new RegExp(`^/previews/${UUID}\\.m4a$`), contentType: "audio/mp4" },
];

const forbidden = () => new Response("Forbidden", { status: 403, headers: { "Cache-Control": "no-store" } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    const url = new URL(request.url);

    // Las portadas son públicas: no pasan por la verificación de firma ni tocan el bucket de audio.
    const cover = coverKey(url.pathname);
    if (cover !== null) return serveCover(request, env.IMAGES, cover);

    const audio = AUDIO_PATHS.find(({ pattern }) => pattern.test(url.pathname));
    if (audio === undefined) return new Response("Not Found", { status: 404 });

    // Primero la firma: sin una válida no se toca R2. Nunca se registra la URL ni la firma.
    const path = url.pathname.slice(1);
    const verdict = await verify(
      env.SIGNING_KEY,
      path,
      url.searchParams.get("exp"),
      url.searchParams.get("sig"),
      Math.floor(Date.now() / 1000),
    );
    // Misma respuesta para firma incorrecta y expirada: no se revela cuál falló.
    if (verdict !== "valid") return forbidden();

    const head = await env.MUSIC.head(path);
    if (head === null) return new Response("Not Found", { status: 404 });

    const range = parseRange(request.headers.get("Range"), head.size);
    const headers = new Headers({
      "Content-Type": audio.contentType,
      "Accept-Ranges": "bytes",
      // La URL es un secreto temporal: nada la guarda en cachés compartidas.
      "Cache-Control": "private, no-store",
      ETag: head.httpEtag,
    });

    if (range.kind === "unsatisfiable") {
      headers.set("Content-Range", `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }

    const partial = range.kind === "partial";
    const length = partial ? range.length : head.size;
    headers.set("Content-Length", String(length));

    if (partial) headers.set("Content-Range", `bytes ${range.offset}-${range.offset + length - 1}/${head.size}`);

    if (request.method === "HEAD") return new Response(null, { status: partial ? 206 : 200, headers });

    const object = await env.MUSIC.get(path, partial ? { range: { offset: range.offset, length } } : undefined);
    if (object === null) return new Response("Not Found", { status: 404 });

    return new Response((object as R2ObjectBody).body, { status: partial ? 206 : 200, headers });
  },
} satisfies ExportedHandler<Env>;
