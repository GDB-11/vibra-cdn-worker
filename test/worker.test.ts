import { describe, expect, it } from "vitest";
import worker, { type Env } from "../src/index";
import { sign } from "../src/signature";

const KEY = "clave-de-streaming-solo-para-pruebas-0123456789";
const FILE_KEY = "f0000000-0000-4000-8000-000000000001";
const PATH = `tracks/${FILE_KEY}.flac`;
const PREVIEW_PATH = `previews/${FILE_KEY}.m4a`;
const STORED = [PATH, PREVIEW_PATH];
const BYTES = Uint8Array.from({ length: 1000 }, (_, index) => index % 256);

// R2 simulado: cuenta las lecturas para comprobar que una firma mala nunca llega al bucket.
function fakeBucket() {
  const calls = { head: 0, get: 0 };
  const bucket = {
    async head(key: string) {
      calls.head++;
      return STORED.includes(key) ? { size: BYTES.length, httpEtag: '"abc"' } : null;
    },
    async get(key: string, options?: { range?: { offset: number; length: number } }) {
      calls.get++;
      if (!STORED.includes(key)) return null;

      const { offset, length } = options?.range ?? { offset: 0, length: BYTES.length };
      return { body: new Blob([BYTES.slice(offset, offset + length)]).stream() };
    },
  };

  // El bucket de portadas no debe tocarse desde las rutas de audio.
  const images = {
    async head() {
      calls.head++;
      return null;
    },
    async get() {
      calls.get++;
      return null;
    },
  };

  return {
    env: { MUSIC: bucket as unknown as R2Bucket, IMAGES: images as unknown as R2Bucket, SIGNING_KEY: KEY } satisfies Env,
    calls,
  };
}

async function signedUrl(path = PATH, exp = Math.floor(Date.now() / 1000) + 600): Promise<string> {
  return `https://cdn.example.test/${path}?exp=${exp}&sig=${await sign(KEY, path, exp)}`;
}

const get = (url: string, headers: Record<string, string> = {}, method = "GET") =>
  new Request(url, { method, headers });

describe("worker", () => {
  it("serves the whole file with a valid signature", async () => {
    const { env } = fakeBucket();
    const response = await worker.fetch(get(await signedUrl()), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("audio/flac");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
  });

  it("serves a byte range as 206", async () => {
    const { env } = fakeBucket();
    const response = await worker.fetch(get(await signedUrl(), { Range: "bytes=100-199" }), env);

    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 100-199/1000");
    expect(response.headers.get("Content-Length")).toBe("100");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES.slice(100, 200));
  });

  it("answers 416 for a range outside the file", async () => {
    const { env } = fakeBucket();
    const response = await worker.fetch(get(await signedUrl(), { Range: "bytes=5000-6000" }), env);

    expect(response.status).toBe(416);
    expect(response.headers.get("Content-Range")).toBe("bytes */1000");
  });

  it("serves a preview as AAC, whole or by range", async () => {
    const { env } = fakeBucket();
    const whole = await worker.fetch(get(await signedUrl(PREVIEW_PATH)), env);
    const part = await worker.fetch(get(await signedUrl(PREVIEW_PATH), { Range: "bytes=0-99" }), env);

    expect(whole.status).toBe(200);
    expect(whole.headers.get("Content-Type")).toBe("audio/mp4");
    expect(whole.headers.get("Cache-Control")).toBe("private, no-store");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(BYTES);
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Type")).toBe("audio/mp4");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(BYTES.slice(0, 100));
  });

  // Una vista previa es de acceso libre para quien no tiene derecho: su firma no debe abrir la pista.
  it.each([
    [PREVIEW_PATH, PATH],
    [PATH, PREVIEW_PATH],
  ])("rejects a signature for %s used on %s", async (signed, requested) => {
    const { env, calls } = fakeBucket();
    const url = (await signedUrl(signed)).replace(signed, requested);
    const response = await worker.fetch(get(url), env);

    expect(response.status).toBe(403);
    expect(calls).toEqual({ head: 0, get: 0 });
  });

  it("answers 403 for an unsigned preview", async () => {
    const { env, calls } = fakeBucket();
    const response = await worker.fetch(get(`https://cdn.example.test/${PREVIEW_PATH}`), env);

    expect(response.status).toBe(403);
    expect(calls).toEqual({ head: 0, get: 0 });
  });

  it("answers HEAD without a body and without reading the object", async () => {
    const { env, calls } = fakeBucket();
    const response = await worker.fetch(get(await signedUrl(), {}, "HEAD"), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe("1000");
    expect(await response.text()).toBe("");
    expect(calls.get).toBe(0);
  });

  it.each([
    ["unsigned", async () => `https://cdn.example.test/${PATH}`],
    ["tampered", async () => (await signedUrl()).replace(/sig=./, "sig=A")],
    ["expired", async () => signedUrl(PATH, Math.floor(Date.now() / 1000) - 1)],
    [
      "extended expiry",
      async () => (await signedUrl()).replace(/exp=\d+/, `exp=${Math.floor(Date.now() / 1000) + 99999}`),
    ],
    [
      "signed for another track",
      async () => {
        const other = "tracks/f0000000-0000-4000-8000-000000000002.flac";
        const exp = Math.floor(Date.now() / 1000) + 600;
        return `https://cdn.example.test/${PATH}?exp=${exp}&sig=${await sign(KEY, other, exp)}`;
      },
    ],
  ])("answers 403 and never reads R2 when the URL is %s", async (_name, build) => {
    const { env, calls } = fakeBucket();
    const response = await worker.fetch(get(await build()), env);

    expect(response.status).toBe(403);
    expect(calls).toEqual({ head: 0, get: 0 });
  });

  it.each([
    "tracks/f0000000-0000-4000-8000-0000000000ff.flac",
    "previews/f0000000-0000-4000-8000-0000000000ff.m4a",
  ])("answers 404 for a signed URL whose object does not exist: %s", async (path) => {
    const { env } = fakeBucket();
    const response = await worker.fetch(get(await signedUrl(path)), env);

    expect(response.status).toBe(404);
  });

  it.each([
    "/",
    "/tracks/no-es-uuid.flac",
    `/previews/${FILE_KEY}.flac`,
    `/tracks/${FILE_KEY}.m4a`,
    `/uploads/${FILE_KEY}.flac`,
    `/tracks/${FILE_KEY}.flac/extra`,
  ])(
    "answers 404 for the path %s",
    async (path) => {
      const { env, calls } = fakeBucket();
      const response = await worker.fetch(get(`https://cdn.example.test${path}`), env);

      expect(response.status).toBe(404);
      expect(calls).toEqual({ head: 0, get: 0 });
    },
  );

  it("rejects methods other than GET and HEAD", async () => {
    const { env } = fakeBucket();
    const response = await worker.fetch(get(await signedUrl(), {}, "POST"), env);

    expect(response.status).toBe(405);
  });
});
