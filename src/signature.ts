// Formato firmado por la API (Vibra.Modules.Streaming, HmacStreamUrlSigner):
//   sig = base64url sin relleno de HMAC-SHA256(clave, "{ruta}\n{exp}")
// donde {ruta} es la ruta sin la barra inicial, p. ej. "tracks/{FileKey}.flac".

const encoder = new TextEncoder();

export type Verdict = "valid" | "invalid" | "expired";

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;

  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);

  try {
    return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

async function importKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}

/** Calcula la firma. La usan las pruebas; el Worker solo verifica. */
export async function sign(secret: string, path: string, exp: number): Promise<string> {
  const key = await importKey(secret);
  const hash = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${path}\n${exp}`)));

  return btoa(String.fromCharCode(...hash)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Comprueba la firma y la expiración. La firma se verifica primero y con una comparación de
 * tiempo constante (crypto.subtle.verify); una URL alterada nunca llega a mirar la expiración.
 */
export async function verify(
  secret: string,
  path: string,
  expParam: string | null,
  sigParam: string | null,
  nowSeconds: number,
): Promise<Verdict> {
  if (expParam === null || sigParam === null || !/^\d{1,12}$/.test(expParam)) return "invalid";

  const signature = fromBase64Url(sigParam);
  if (signature === null) return "invalid";

  const exp = Number(expParam);
  const key = await importKey(secret);
  const authentic = await crypto.subtle.verify("HMAC", key, signature, encoder.encode(`${path}\n${exp}`));

  if (!authentic) return "invalid";

  return exp > nowSeconds ? "valid" : "expired";
}
