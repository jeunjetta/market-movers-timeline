/**
 * Shared CSV helpers for the v3 sheet loader and reset script.
 * The v2 importer that used to own these helpers is gone (#123).
 */

/** Thrown for a bad sheet id, a failed tab fetch, or a missing import input. */
export class SheetInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SheetInputError';
  }
}

export function parseCSV(csv: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  if (!csv.trim()) return rows;

  const logicalRows = splitCSVIntoLogicalRows(csv);
  if (logicalRows.length === 0) return rows;

  const headers = parseCSVLine(logicalRows[0]!);

  for (let i = 1; i < logicalRows.length; i++) {
    const logicalRow = logicalRows[i]!;
    if (logicalRow.trim() === '') continue;
    const values = parseCSVLine(logicalRow);
    const row: Record<string, unknown> = {};
    for (let j = 0; j < headers.length; j++) {
      row[headers[j]!] = values[j] ?? '';
    }
    rows.push(row);
  }
  return rows;
}

function splitCSVIntoLogicalRows(csv: string): string[] {
  const rows: string[] = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < csv.length) {
    const char = csv[i]!;

    if (inQuotes) {
      if (char === '"') {
        if (i + 1 < csv.length && csv[i + 1] === '"') {
          current += '""';
          i += 2;
        } else {
          current += char;
          inQuotes = false;
          i++;
        }
      } else {
        current += char;
        i++;
      }
    } else {
      if (char === '"') {
        current += char;
        inQuotes = true;
        i++;
      } else if (char === '\r' && i + 1 < csv.length && csv[i + 1] === '\n') {
        rows.push(current);
        current = '';
        i += 2;
      } else if (char === '\n') {
        rows.push(current);
        current = '';
        i++;
      } else {
        current += char;
        i++;
      }
    }
  }

  if (current.length > 0) {
    rows.push(current);
  }

  return rows;
}

function parseCSVLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  let i = 0;

  while (i < line.length) {
    const char = line[i]!;
    if (inQuotes) {
      if (char === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        current += char;
        i++;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
        i++;
      } else if (char === ',') {
        result.push(current.trim());
        current = '';
        i++;
      } else {
        current += char;
        i++;
      }
    }
  }
  result.push(current.trim());
  return result;
}
