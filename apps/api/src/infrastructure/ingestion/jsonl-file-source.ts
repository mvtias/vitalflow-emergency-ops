import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

/**
 * Fuente de líneas JSONL desde un archivo, leída en streaming (sin cargar el archivo completo).
 * La ruta la entrega el llamador (configuración o argumento); no hay rutas fijas en el código.
 */
export function readJsonlLines(filePath: string): AsyncIterable<string> {
  return createInterface({
    input: createReadStream(filePath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
}
