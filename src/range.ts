// Solo un rango de bytes, que es lo que pide AVPlayer. RFC 9110, sección 14.

export type RangeResult =
  | { kind: "full" } // sin Range, o con uno que se ignora (sintaxis no válida o varios rangos)
  | { kind: "partial"; offset: number; length: number }
  | { kind: "unsatisfiable" };

export function parseRange(header: string | null, size: number): RangeResult {
  if (header === null) return { kind: "full" };

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (match === null) return { kind: "full" };

  const [, startText, endText] = match;
  if (startText === "" && endText === "") return { kind: "full" };

  // "bytes=-N": los últimos N bytes.
  if (startText === "") {
    const suffix = Number(endText);
    if (suffix === 0 || size === 0) return { kind: "unsatisfiable" };

    const length = Math.min(suffix, size);
    return { kind: "partial", offset: size - length, length };
  }

  const start = Number(startText);
  if (start >= size) return { kind: "unsatisfiable" };

  // Un final mayor que el archivo se recorta; uno menor que el inicio no es válido y se ignora.
  const end = endText === "" ? size - 1 : Math.min(Number(endText), size - 1);
  if (endText !== "" && Number(endText) < start) return { kind: "full" };

  return { kind: "partial", offset: start, length: end - start + 1 };
}
