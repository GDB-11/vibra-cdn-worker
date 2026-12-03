import { describe, expect, it } from "vitest";
import { coverKey } from "../src/covers";
import worker, { type Env } from "../src/index";

const COVER_KEY = "c0000000-0000-4000-8000-000000000001";
const KEY = `covers/${COVER_KEY}/600.jpg`;
const BYTES = Uint8Array.from({ length: 300 }, (_, index) => index % 256);

// Dos buckets simulados: cada prueba comprueba cuál se leyó.
function fakeEnv() {
  const reads = { music: 0, images: 0 };
  const images = {
    async head(key: string) {
      reads.images++;
      return key === KEY ? { size: BYTES.length, httpEtag: '"img"' } : null;
    },
    async get(key: string) {
      reads.images++;
      return key === KEY ? { size: BYTES.length, httpEtag: '"img"', body: new Blob([BYTES]).stream() } : null;
    },
  };
  const music = {
    async head() {
      reads.music++;
      return null;
    },
    async get() {
      reads.music++;
      return null;
    },
  };

  return {
    env: { MUSIC: music as unknown as R2Bucket, IMAGES: images as unknown as R2Bucket, SIGNING_KEY: "x" } satisfies Env,
    reads,
  };
}

const call = (path: string, method = "GET") => new Request(`https://cdn.example.test${path}`, { method });

describe("coverKey", () => {
  it.each([
    [`/covers/${COVER_KEY}/300.jpg`, `covers/${COVER_KEY}/300.jpg`],
    [`/covers/${COVER_KEY}/1200.jpg`, `covers/${COVER_KEY}/1200.jpg`],
    [`/covers/${COVER_KEY}/0.jpg`, null],
    [`/covers/${COVER_KEY}/12345.jpg`, null],
    [`/covers/${COVER_KEY}/abc.jpg`, null],
    [`/covers/${COVER_KEY}/600.png`, null],
    ["/covers/no-es-uuid/600.jpg", null],
    [`/covers/${COVER_KEY}/../600.jpg`, null],
    [`/covers/${COVER_KEY}/600.jpg/extra`, null],
    [`/tracks/${COVER_KEY}.flac`, null],
  ])("%s", (path, expected) => {
    expect(coverKey(path)).toBe(expected);
  });
});

describe("covers", () => {
  it("serves a cover without a signature and caches it as immutable", async () => {
    const { env, reads } = fakeEnv();
    const response = await worker.fetch(call(`/covers/${COVER_KEY}/600.jpg`), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/jpeg");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(response.headers.get("Content-Length")).toBe("300");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BYTES);
    expect(reads.music).toBe(0);
  });

  it("answers HEAD without a body", async () => {
    const { env } = fakeEnv();
    const response = await worker.fetch(call(`/covers/${COVER_KEY}/600.jpg`, "HEAD"), env);

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe("300");
    expect(await response.text()).toBe("");
  });

  it("answers 404 for a cover that does not exist", async () => {
    const { env } = fakeEnv();
    const response = await worker.fetch(call(`/covers/${COVER_KEY}/800.jpg`), env);

    expect(response.status).toBe(404);
  });

  it("answers 404 and reads nothing for a malformed cover path", async () => {
    const { env, reads } = fakeEnv();
    const response = await worker.fetch(call(`/covers/${COVER_KEY}/abc.jpg`), env);

    expect(response.status).toBe(404);
    expect(reads).toEqual({ music: 0, images: 0 });
  });

  it("does not let a signed-audio path read the images bucket", async () => {
    const { env, reads } = fakeEnv();
    const response = await worker.fetch(call(`/tracks/${COVER_KEY}.flac`), env);

    expect(response.status).toBe(403);
    expect(reads).toEqual({ music: 0, images: 0 });
  });

  it("rejects writes", async () => {
    const { env } = fakeEnv();
    const response = await worker.fetch(call(`/covers/${COVER_KEY}/600.jpg`, "PUT"), env);

    expect(response.status).toBe(405);
  });
});
