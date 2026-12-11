export interface ParsedPurchaseCsvRow {
  rowNumber: number;
  name: string;
  quantity: number;
  unitCost: number;
  salePrice?: number;
}

export interface PurchaseCsvParseResult {
  rows: ParsedPurchaseCsvRow[];
  errors: string[];
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function detectDelimiter(headerLine: string): string {
  const semicolons = (headerLine.match(/;/g) || []).length;
  const commas = (headerLine.match(/,/g) || []).length;
  return semicolons > commas ? ';' : ',';
}

function parseLocaleNumber(raw: string): number {
  const clean = raw.replace(/\s+/g, '').replace(/^S\/\.?/i, '');
  // Si tiene coma decimal sin punto (ej. "12,50"), convertir coma a punto
  if (clean.includes(',') && !clean.includes('.')) {
    return Number(clean.replace(',', '.'));
  }
  return Number(clean.replace(/,/g, ''));
}

/**
 * Parsea un CSV de compra ignorando la primera fila (cabecera).
 * Exige mínimo 3 columnas: nombre, unidades, costo (4ta columna opcional: precio_venta).
 */
export function parsePurchaseCsv(content: string): PurchaseCsvParseResult {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n').filter((l) => l.trim().length > 0);

  if (rawLines.length < 2) {
    return {
      rows: [],
      errors: ['El archivo CSV debe tener una fila de cabecera y al menos una fila de producto.'],
    };
  }

  const delimiter = detectDelimiter(rawLines[0]);
  const headerCols = splitCsvLine(rawLines[0], delimiter);
  if (headerCols.length < 3) {
    return {
      rows: [],
      errors: ['El CSV debe contener mínimo 3 columnas: nombre, unidades, costo.'],
    };
  }

  const rows: ParsedPurchaseCsvRow[] = [];
  const errors: string[] = [];

  // Siempre ignorar la primera fila (índice 0)
  for (let idx = 1; idx < rawLines.length; idx++) {
    const lineNum = idx + 1;
    const cols = splitCsvLine(rawLines[idx], delimiter);
    if (cols.length < 3) {
      errors.push(`Fila ${lineNum}: se requieren mínimo 3 columnas (nombre, unidades, costo).`);
      continue;
    }

    const name = cols[0].trim();
    const quantity = parseLocaleNumber(cols[1]);
    const unitCost = parseLocaleNumber(cols[2]);
    const salePriceRaw = cols[3]?.trim();
    const salePrice = salePriceRaw ? parseLocaleNumber(salePriceRaw) : undefined;

    if (!name) {
      errors.push(`Fila ${lineNum}: el nombre del producto está vacío.`);
      continue;
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      errors.push(`Fila ${lineNum} ("${name}"): unidades inválidas ("${cols[1]}"). Debe ser mayor a 0.`);
      continue;
    }
    if (!Number.isFinite(unitCost) || unitCost < 0) {
      errors.push(`Fila ${lineNum} ("${name}"): costo inválido ("${cols[2]}"). Debe ser >= 0.`);
      continue;
    }
    if (salePrice !== undefined && (!Number.isFinite(salePrice) || salePrice < 0)) {
      errors.push(`Fila ${lineNum} ("${name}"): precio de venta opcional inválido ("${cols[3]}").`);
      continue;
    }

    rows.push({
      rowNumber: lineNum,
      name,
      quantity,
      unitCost,
      salePrice,
    });
  }

  return { rows, errors };
}

export function normalizeCompareText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}
