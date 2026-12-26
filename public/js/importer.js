import { normalizeSymbol, estimateDeliveryFees } from './calc.js';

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

  if (typeof val === 'number' && val > 20000 && val < 80000) {
    const utcDays = Math.floor(val - 25569);
    const date = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(date.getTime())) {
      return date.toISOString().slice(0, 10);
    }
  }

  const str = String(val).trim();
  const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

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
 * Parse Order Execution Time (e.g. "2026-11-03T10:51:09") into an ISO timestamp string.
 * @param {unknown} val
 * @returns {string|null}
 */
function parseExecutionTime(val) {
  if (val == null || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString();
  }
  const str = String(val).trim();
  if (!str) return null;
  // Zerodha timestamps are IST (e.g. 2026-11-03T10:51:09)
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(str)) {
    return `${str}+05:30`;
  }
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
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

    if (!colMap.has('symbol')) continue;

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
 * Parse a 2D array of rows from a Zerodha Tradebook file.
 * Rejects Holdings files and excludes any symbol with open/unmatched quantities (BUY != SELL).
 * @param {Array<Array<unknown>>} rows
 * @param {Object} [options]
 * @param {Set<string>} [options.existingTradeIds]
 */
export function parseZerodhaRows(rows, options = {}) {
  const detected = detectZerodhaHeader(rows);
  if (!detected) {
    throw new Error(
      'Could not detect Zerodha Tradebook headers. Ensure the file contains Symbol, Trade Date, Trade Type, Quantity, Price, and Trade ID.'
    );
  }

  if (detected.type === 'HOLDINGS') {
    throw new Error(
      'Only Zerodha Tradebook files can be uploaded here. Zerodha Holdings files are not supported — add open positions manually in Portfolio View.'
    );
  }

  const { headerIndex, colMap } = detected;
  const existingIds = options.existingTradeIds || new Set();
  const seenInFile = new Set();

  const rawRecords = [];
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

    const symbol = normalizeSymbol(getCell(row, 'symbol'));
    if (!symbol) {
      skippedCount++;
      continue;
    }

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
    const executedAt = parseExecutionTime(getCell(row, 'order execution time'));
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
      if (seenInFile.has(tradeId)) {
        duplicateCount++;
        continue;
      }
      if (existingIds.has(tradeId)) {
        duplicateCount++;
      }
      seenInFile.add(tradeId);
    }

    rawRecords.push({
      trade_id: tradeId,
      symbol,
      exchange,
      trade_type: rawType,
      quantity,
      price,
      fees: estimateDeliveryFees({ tradeType: rawType, exchange, quantity, price }),
      trade_date: tradeDate,
      executed_at: executedAt,
      source: 'ZERODHA_TRADEBOOK',
      notes: 'Imported from Zerodha Tradebook',
    });
  }

  // Group by symbol and keep ONLY closed trades (totalBuyQty === totalSellQty)
  const bySymbol = new Map();
  for (const rec of rawRecords) {
    if (!bySymbol.has(rec.symbol)) {
      bySymbol.set(rec.symbol, { buyQty: 0, sellQty: 0, rows: [] });
    }
    const bucket = bySymbol.get(rec.symbol);
    if (rec.trade_type === 'BUY') bucket.buyQty += rec.quantity;
    else bucket.sellQty += rec.quantity;
    bucket.rows.push(rec);
  }

  const records = [];
  const closedSymbols = [];
  const openSymbolsSkipped = [];
  let openSkippedRows = 0;

  for (const [symbol, bucket] of bySymbol.entries()) {
    const isClosed =
      bucket.buyQty > 1e-9 &&
      bucket.sellQty > 1e-9 &&
      Math.abs(bucket.buyQty - bucket.sellQty) <= 1e-6;

    if (isClosed) {
      closedSymbols.push(symbol);
      records.push(...bucket.rows);
    } else {
      openSymbolsSkipped.push(symbol);
      openSkippedRows += bucket.rows.length;
    }
  }

  return {
    fileType: 'TRADEBOOK',
    records,
    closedSymbols,
    openSymbolsSkipped,
    openSkippedRows,
    skippedCount,
    duplicateCount,
    errors,
  };
}

/**
 * Parse a browser File (.xlsx or .csv) using global SheetJS (window.XLSX).
 * @param {File} file
 * @param {Object} [options]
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
