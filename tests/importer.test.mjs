import test from 'node:test';
import assert from 'node:assert/strict';
import { parseZerodhaRows } from '../public/js/importer.js';

test('Parses Zerodha Tradebook, keeps only closed symbols (BUY = SELL), and skips open/unmatched', () => {
  const metadataRows = Array.from({ length: 14 }, (_, i) => [
    i === 2 ? 'Client ID: BH8777' : `Metadata row ${i + 1}`,
  ]);

  const headerRow = [
    'Symbol',
    'ISIN',
    'Trade Date',
    'Exchange',
    'Segment',
    'Series',
    'Trade Type',
    'Auction',
    'Quantity',
    'Price',
    'Trade ID',
    'Order ID',
    'Order Execution Time',
  ];

  const dataRows = [
    // ASKAUTOLTD: 10 + 10 bought, 20 sold -> CLOSED (should import)
    ['ASKAUTOLTD', 'INE491J01022', '2026-11-17', 'NSE', 'EQ', 'EQ', 'buy', 'false', 10, 643.35, 'T1', 'O1', '2026-11-17T10:23:46'],
    ['ASKAUTOLTD', 'INE491J01022', '2026-11-19', 'BSE', 'EQ', 'B', 'buy', 'false', 10, 644.25, 'T2', 'O2', '2026-11-19T11:36:02'],
    ['ASKAUTOLTD', 'INE491J01022', '2026-12-21', 'NSE', 'EQ', 'EQ', 'sell', 'false', 20, 584.45, 'T3', 'O3', '2026-12-21T10:44:47'],
    // Duplicate trade_id in same file (should be deduplicated)
    ['ASKAUTOLTD', 'INE491J01022', '2026-12-21', 'NSE', 'EQ', 'EQ', 'sell', 'false', 20, 584.45, 'T3', 'O3', '2026-12-21T10:44:47'],
    // CMPDI: only bought -> OPEN (should be skipped)
    ['CMPDI', 'INE05HV01027', '2026-12-15', 'NSE', 'EQ', 'EQ', 'buy', 'false', 50, 205.74, 'T4', 'O4', '2026-12-15T10:09:24'],
    // BELRISE: only sold -> UNMATCHED (should be skipped)
    ['BELRISE', 'INE894V01022', '2026-11-06', 'BSE', 'EQ', 'A', 'sell', 'false', 79, 212.55, 'T5', 'O5', '2026-11-06T10:52:51'],
  ];

  const result = parseZerodhaRows([...metadataRows, headerRow, ...dataRows], {
    existingTradeIds: new Set(['T2']),
  });

  assert.equal(result.fileType, 'TRADEBOOK');
  assert.deepEqual(result.closedSymbols, ['ASKAUTOLTD']);
  assert.deepEqual(result.openSymbolsSkipped, ['CMPDI', 'BELRISE']);
  assert.equal(result.openSkippedRows, 2);
  assert.equal(result.records.length, 3);
  assert.equal(result.duplicateCount, 2); // T3 duplicate in file + T2 existing in DB
  assert.equal(result.records[0].executed_at, '2026-11-17T10:23:46+05:30');
});

test('Rejects Zerodha Holdings file with clear Tradebook-only error', () => {
  const metadataRows = Array.from({ length: 10 }, (_, i) => [`Header ${i}`]);
  const headerRow = ['Symbol', 'ISIN', 'Quantity Available', 'Average Price'];
  const dataRows = [['INFY', 'INE009A01021', 15, 1450.25]];

  assert.throws(
    () => parseZerodhaRows([...metadataRows, headerRow, ...dataRows]),
    /Only Zerodha Tradebook files can be uploaded/
  );
});
