import { parseEmergencyEventLine } from '@vitalflow/shared';

/** Línea no vacía de la fuente, con su número original (1-based, contando líneas vacías). */
export interface SourceLine {
  readonly lineNumber: number;
  readonly line: string;
}

/** Evidencia verificable del orden aplicado en el procesamiento histórico (Q15). */
export interface ChronologicalOrderEvidence {
  readonly mode: 'CHRONOLOGICAL';
  /** Números de línea en el orden en que se procesaron. */
  readonly processingOrder: readonly number[];
  /** Líneas procesadas en una posición distinta a la de recepción (ascendente). */
  readonly movedLines: readonly number[];
  /** Líneas sin `fecha_hora` válida: se procesan al final, en orden original, y se rechazan. */
  readonly unkeyedLines: readonly number[];
}

export interface ChronologicalPlan {
  readonly ordered: readonly SourceLine[];
  readonly evidence: ChronologicalOrderEvidence;
}

/**
 * Planifica el orden cronológico de un archivo finito (procesamiento histórico, Q15).
 *
 * - Clave: `fecha_hora`; desempate estable por posición original. No se usa el tipo de evento
 *   para desempatar: con horas iguales prevalece el orden de recepción.
 * - Una repetición de `event_id` se ancla a la hora de su **primera aparición**, de modo que se
 *   procesa después de ella y la semántica de duplicados y conflictos no cambia: la primera
 *   aparición en el archivo sigue siendo la que prevalece.
 * - Las líneas estructuralmente inválidas no tienen clave confiable; van al final en su orden
 *   original y el motor las rechaza igual que en la ingestión secuencial.
 *
 * Solo ordena: la validación y la aplicación siguen a cargo del motor existente.
 */
export function planChronologicalOrder(lines: readonly SourceLine[]): ChronologicalPlan {
  const anchorByEventId = new Map<string, string>();
  const keyed: { entry: SourceLine; key: string }[] = [];
  const unkeyed: SourceLine[] = [];

  for (const entry of lines) {
    const parsed = parseEmergencyEventLine(entry.line);
    if (!parsed.ok) {
      unkeyed.push(entry);
      continue;
    }
    const { event_id: eventId, fecha_hora: fechaHora } = parsed.value;
    const key = anchorByEventId.get(eventId) ?? fechaHora;
    anchorByEventId.set(eventId, key);
    keyed.push({ entry, key });
  }

  // `fecha_hora` validada (YYYY-MM-DDTHH:mm) ordena lexicográficamente igual que cronológicamente.
  keyed.sort((a, b) =>
    a.key === b.key ? a.entry.lineNumber - b.entry.lineNumber : a.key < b.key ? -1 : 1,
  );
  const ordered = [...keyed.map(({ entry }) => entry), ...unkeyed];
  const movedLines = ordered
    .filter((entry, index) => lines[index]?.lineNumber !== entry.lineNumber)
    .map(({ lineNumber }) => lineNumber)
    .sort((a, b) => a - b);

  return {
    ordered,
    evidence: {
      mode: 'CHRONOLOGICAL',
      processingOrder: ordered.map(({ lineNumber }) => lineNumber),
      movedLines,
      unkeyedLines: unkeyed.map(({ lineNumber }) => lineNumber),
    },
  };
}
