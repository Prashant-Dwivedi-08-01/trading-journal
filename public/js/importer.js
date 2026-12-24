import { normalizeSymbol } from './calc.js';

/**
 * Normalize a header cell for matching.
 * @param {unknown} val
 * @returns {string}
 */
function normHeader(val) {
  return String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Format a date value (Date, Excel serial number, or string) into YYYY-MM-DD.
 * @param {unknown} val
 * @returns {string|null}
 */
export function parseDateToISO(val) {
  if (val == null || val === '') return null;

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Excel serial date number
  if (typeof val === 'number' && val > 20000 && val < 80000) {
    const utcDays = Math.floor(val - 25569);
    const date = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(date.getTime())) {
      return date.toISOString().slice(0, 10);
    }
  }

  const str = String(val).trim();
  // Already YYYY-MM-DD (or YYYY-MM-DDTHH:mm:ss)
  const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // DD-MM-YYYY or DD/MM/YYYY (common in Indian exports)
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return null;
}

/**
 * Parse a numeric cell safely (strips commas/currency symbols).
 * @param {unknown} val
 * @returns {number}
 */
function parseNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  if (val == null || val === '') return NaN;
  const cleaned = String(val).replace(/[₹,\s]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

/**
 * Detect Zerodha file type and header row index from a 2D sheet array.
 * @param {Array<Array<unknown>>} rows
 * @returns {{ type: 'TRADEBOOK'|'HOLDINGS', headerIndex: number, colMap: Map<string, number> } | null}
 */
export function detectZerodhaHeader(rows) {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!Array.isArray(row) || row.length < 3) continue;

    const colMap = new Map();
    row.forEach((cell, idx) => {
      const h = normHeader(cell);
      if (h && !colMap.has(h)) colMap.set(h, idx);
    });

    const hasSymbol = colMap.has('symbol');
    if (!hasSymbol) continue;

    const hasTradeDate = colMap.has('trade date');
    const hasTradeTypeOrExec =
      colMap.has('trade type') || colMap.has('order execution time');

    if (hasTradeDate && hasTradeTypeOrExec) {
      return { type: 'TRADEBOOK', headerIndex: i, colMap };
    }

    const hasQtyAvailable = colMap.has('quantity available') || colMap.has('qty.');
    const hasAvgPrice = colMap.has('average price');

    if (hasQtyAvailable && hasAvgPrice) {
      return { type: 'HOLDINGS', headerIndex: i, colMap };
    }
  }

  return null;
}

/**
 * Parse a 2D array of rows from a Zerodha Tradebook or Holdings file.
 * @param {Array<Array<unknown>>} rows
 * @param {Object} [options]
 * @param {string} [options.baselineDate] - YYYY-MM-DD for holdings baseline import
 * @param {Set<string>} [options.existingTradeIds] - Existing trade_ids in DB for duplicate estimation
 * @returns {{
 *   fileType: 'TRADEBOOK'|'HOLDINGS',
 *   records: Array<Object>,
 *   skippedCount: number,
 *   duplicateCount: number,
 *   errors: Array<string>
 * }}
 */
export function parseZerodhaRows(rows, options = {}) {
  const detected = detectZerodhaHeader(rows);
  if (!detected) {
    throw new Error(
      'Could not detect Zerodha Tradebook or Holdings headers. Ensure the file contains Symbol, Trade Date / Trade Type (Tradebook) or Quantity Available / Average Price (Holdings).'
    );
  }

  const { type, headerIndex, colMap } = detected;
  const existingIds = options.existingTradeIds || new Set();
  const seenInFile = new Set();
  const todayISO = options.baselineDate || new Date().toISOString().slice(0, 10);

  const records = [];
  const errors = [];
  let skippedCount = 0;
  let duplicateCount = 0;

  const getCell = (row, ...names) => {
    for (const name of names) {
      const idx = colMap.get(name);
      if (idx !== undefined) return row[idx];
    }
    return undefined;
  };

  for (let r = headerIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || row.every((c) => c === '' || c == null)) continue;

    const rawSymbol = getCell(row, 'symbol');
    const symbol = normalizeSymbol(rawSymbol);
    if (!symbol) {
      skippedCount++;
      continue;
    }

    if (type === 'TRADEBOOK') {
      const rawExchange = String(getCell(row, 'exchange') || 'NSE')
        .trim()
        .toUpperCase();
      const exchange = rawExchange === 'BSE' ? 'BSE' : 'NSE';

      const rawType = String(getCell(row, 'trade type') || '')
        .trim()
        .toUpperCase();
      if (rawType !== 'BUY' && rawType !== 'SELL') {
        skippedCount++;
        errors.push(`Row ${r + 1}: Invalid trade type "${rawType}"`);
        continue;
      }

      const quantity = parseNumber(getCell(row, 'quantity'));
      const price = parseNumber(getCell(row, 'price'));
      const tradeDate = parseDateToISO(getCell(row, 'trade date'));
      const rawTradeId = getCell(row, 'trade id');
      const tradeId =
        rawTradeId != null && String(rawTradeId).trim() !== ''
          ? String(rawTradeId).trim()
          : null;

      if (!(quantity > 0) || !(price >= 0) || !tradeDate) {
        skippedCount++;
        errors.push(`Row ${r + 1}: Invalid quantity, price, or trade date for ${symbol}`);
        continue;
      }

      if (tradeId) {
        if (seenInFile.has(tradeId) || existingIds.has(tradeId)) {
          duplicateCount++;
          if (seenInFile.has(tradeId)) {
            // Skip duplicate within the same file
            continue;
          }
        }
        seenInFile.add(tradeId);
      }

      records.push({
        trade_id: tradeId,
        symbol,
        exchange,
        trade_type: rawType,
        quantity,
        price,
        fees: 0,
        trade_date: tradeDate,
        source: 'ZERODHA_TRADEBOOK',
        notes: 'Imported from Zerodha Tradebook',
      });
    } else if (type === 'HOLDINGS') {
      const qtyAvail = parseNumber(getCell(row, 'quantity available', 'qty.')) || 0;
      const qtyDiscrepant = parseNumber(getCell(row, 'quantity discrepant')) || 0;
      const qtyPledged = parseNumber(getCell(row, 'quantity pledged')) || 0;
      const quantity = qtyAvail + qtyDiscrepant + qtyPledged;

      const price = parseNumber(getCell(row, 'average price'));
      if (!(quantity > 0) || !(price >= 0)) {
        skippedCount++;
        continue;
      }

      const rawExchange = String(getCell(row, 'exchange') || 'NSE')
        .trim()
        .toUpperCase();
      const exchange = rawExchange === 'BSE' ? 'BSE' : 'NSE';
      const tradeId = `HOLDING_BASELINE_${symbol}`;

      if (seenInFile.has(tradeId) || existingIds.has(tradeId)) {
        duplicateCount++;
        if (seenInFile.has(tradeId)) continue;
      }
      seenInFile.add(tradeId);

      records.push({
        trade_id: tradeId,
        symbol,
        exchange,
        trade_type: 'BUY',
        quantity,
        price,
        fees: 0,
        trade_date: todayISO,
        source: 'ZERODHA_HOLDINGS',
        notes: 'Imported from Zerodha Holdings baseline',
      });
    }
  }

  return {
    fileType: type,
    records,
    skippedCount,
    duplicateCount,
    errors,
  };
}

/**
 * Parse a browser File (.xlsx or .csv) using global SheetJS (window.XLSX).
 * @param {File} file
 * @param {Object} [options]
 * @returns {Promise<ReturnType<typeof parseZerodhaRows>>}
 */
export async function parseZerodhaFile(file, options = {}) {
  const XLSX = globalThis.XLSX;
  if (!XLSX) {
    throw new Error('SheetJS (XLSX) library is not loaded.');
  }
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('The uploaded file has no worksheets.');
  }
  const sheet = workbook.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  return parseZerodhaRows(rows, options);
}
