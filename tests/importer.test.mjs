import test from 'node:test';
import assert from 'node:assert/strict';
import { parseZerodhaRows } from '../public/js/importer.js';

test('Parses Zerodha Tradebook with 14 leading metadata rows and deduplicates trade_id', () => {
  const metadataRows = Array.from({ length: 14 }, (_, i) => [
    i === 2 ? 'Client ID: AB1234' : `Metadata row ${i + 1}`,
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
    ['RELIANCE-EQ', 'INE002A01018', '2025-03-01', 'NSE', 'EQ', 'EQ', 'buy', 'false', 10, 2500.5, 'T1001', 'O1', '10:15:00'],
    // Duplicate trade_id in same file
    ['RELIANCE-EQ', 'INE002A01018', '2025-03-01', 'NSE', 'EQ', 'EQ', 'buy', 'false', 10, 2500.5, 'T1001', 'O1', '10:15:00'],
    // Existing trade_id in DB
    ['TCS', 'INE467B01029', '02-03-2025', 'NSE', 'EQ', 'EQ', 'sell', 'false', 5, 3900, 'T1002', 'O2', '11:20:00'],
    // Invalid row (missing symbol)
    ['', '', '2025-03-03', 'NSE', 'EQ', 'EQ', 'buy', 'false', 1, 100, 'T1003', 'O3', '12:00:00'],
  ];

  const result = parseZerodhaRows([...metadataRows, headerRow, ...dataRows], {
    existingTradeIds: new Set(['T1002']),
  });

  assert.equal(result.fileType, 'TRADEBOOK');
  assert.equal(result.records.length, 2);
  assert.equal(result.duplicateCount, 2);
  assert.equal(result.skippedCount, 1);

  assert.equal(result.records[0].symbol, 'RELIANCE');
  assert.equal(result.records[0].trade_type, 'BUY');
  assert.equal(result.records[0].trade_date, '2025-03-01');
  assert.equal(result.records[0].trade_id, 'T1001');
  assert.equal(result.records[0].source, 'ZERODHA_TRADEBOOK');

  assert.equal(result.records[1].symbol, 'TCS');
  assert.equal(result.records[1].trade_type, 'SELL');
  assert.equal(result.records[1].trade_date, '2025-03-02');
});

test('Parses Zerodha Holdings with metadata rows and sums Available + Discrepant + Pledged', () => {
  const metadataRows = Array.from({ length: 12 }, (_, i) => [`Header ${i}`]);
  const headerRow = [
    'Symbol',
    'ISIN',
    'Sector',
    'Quantity Available',
    'Quantity Discrepant',
    'Quantity Pledged',
    'Average Price',
    'Previous Closing Price',
  ];
  const dataRows = [
    ['INFY', 'INE009A01021', 'IT', 15, 2, 3, 1450.25, 1500],
    ['HDFCBANK', 'INE040A01034', 'Banking', 0, 0, 0, 1600, 1620],
  ];

  const result = parseZerodhaRows([...metadataRows, headerRow, ...dataRows], {
    baselineDate: '2025-03-10',
  });

  assert.equal(result.fileType, 'HOLDINGS');
  assert.equal(result.records.length, 1);
  assert.equal(result.skippedCount, 1);
  assert.equal(result.records[0].symbol, 'INFY');
  assert.equal(result.records[0].quantity, 20);
  assert.equal(result.records[0].price, 1450.25);
  assert.equal(result.records[0].trade_date, '2025-03-10');
  assert.equal(result.records[0].trade_id, 'HOLDING_BASELINE_INFY');
  assert.equal(result.records[0].source, 'ZERODHA_HOLDINGS');
});
