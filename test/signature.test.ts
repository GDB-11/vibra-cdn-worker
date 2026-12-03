import { describe, expect, it } from "vitest";
import { sign, verify } from "../src/signature";

// Vector compartido con vibra-backend (HmacStreamUrlSigner). Si cambia el formato en uno, cambia en el otro.
const KEY = "clave-de-streaming-solo-para-pruebas-0123456789";
const PATH = "tracks/f0000000-0000-4000-8000-000000000001.flac";
const EXP = 1893456000;
const SIG = "F_4wuak-m2IfDH8d5dfY2X83lNqoZewUlL5P-KW_BXw";
const BEFORE = EXP - 60;

describe("signature", () => {
  it("produces the vector shared with the backend", async () => {
    expect(await sign(KEY, PATH, EXP)).toBe(SIG);
  });

  it("accepts a valid, unexpired signature", async () => {
    expect(await verify(KEY, PATH, String(EXP), SIG, BEFORE)).toBe("valid");
  });

  it("reports an authentic but expired signature", async () => {
    expect(await verify(KEY, PATH, String(EXP), SIG, EXP)).toBe("expired");
  });

  it.each([
    ["another path", "tracks/f0000000-0000-4000-8000-000000000002.flac", String(EXP), SIG],
    ["extended expiry", PATH, String(EXP + 1), SIG],
    ["tampered signature", PATH, String(EXP), SIG.slice(0, -1) + "A"],
    ["missing signature", PATH, String(EXP), null],
    ["missing expiry", PATH, null, SIG],
    ["non numeric expiry", PATH, "abc", SIG],
    ["signature with padding or symbols", PATH, String(EXP), SIG + "=="],
    ["empty signature", PATH, String(EXP), ""],
  ])("rejects %s", async (_name, path, exp, sig) => {
    expect(await verify(KEY, path, exp, sig, BEFORE)).toBe("invalid");
  });

  it("rejects a signature made with another key", async () => {
    expect(await verify("otra-clave-distinta-0123456789abcdefgh", PATH, String(EXP), SIG, BEFORE)).toBe("invalid");
  });
});
