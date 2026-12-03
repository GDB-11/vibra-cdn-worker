// Portadas: covers/{CoverKey}/{width}.jpg en vibra-images. Son públicas y no llevan firma.

const COVER_PATH = /^\/(covers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[1-9]\d{1,3}\.jpg)$/;

/** Devuelve la clave del objeto si la ruta es la de una portada, o null. */
export function coverKey(pathname: string): string | null {
  return COVER_PATH.exec(pathname)?.[1] ?? null;
}

export async function serveCover(request: Request, bucket: R2Bucket, key: string): Promise<Response> {
  const headers = new Headers({
    "Content-Type": "image/jpeg",
    // Cada archivo tiene un UUID nuevo y nunca se sobrescribe: el contenido de una URL no cambia.
    "Cache-Control": "public, max-age=31536000, immutable",
  });

  if (request.method === "HEAD") {
    const head = await bucket.head(key);
    if (head === null) return new Response(null, { status: 404 });

    headers.set("Content-Length", String(head.size));
    headers.set("ETag", head.httpEtag);
    return new Response(null, { status: 200, headers });
  }

  const object = await bucket.get(key);
  if (object === null) return new Response("Not Found", { status: 404 });

  headers.set("Content-Length", String(object.size));
  headers.set("ETag", object.httpEtag);
  return new Response(object.body, { status: 200, headers });
}
