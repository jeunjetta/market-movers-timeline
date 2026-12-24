import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCSV } from '../server/sheet-csv.js';

describe('parseCSV helper', () => {
  it('parses simple CSV with headers', () => {
    const csv = 'id,name,value\n1,Alice,100\n2,Bob,200';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], { id: '1', name: 'Alice', value: '100' });
    assert.deepEqual(rows[1], { id: '2', name: 'Bob', value: '200' });
  });

  it('handles quoted fields with commas', () => {
    const csv = 'id,description\n1,"Hello, World"\n2,"A ""quoted"" value"';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.description, 'Hello, World');
    assert.equal(rows[1]!.description, 'A "quoted" value');
  });

  it('handles empty lines', () => {
    const csv = 'id,name\n1,Alice\n\n2,Bob\n';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
  });

  it('handles Windows line endings', () => {
    const csv = 'id,name\r\n1,Alice\r\n2,Bob';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
  });

  it('handles trailing commas', () => {
    const csv = 'id,name,extra\n1,Alice,';
    const rows = parseCSV(csv);
    assert.deepEqual(rows[0], { id: '1', name: 'Alice', extra: '' });
  });

  it('handles quoted multi-line cells', () => {
    const csv = 'id,description\n1,"Line one\nLine two\nLine three"\n2,"Simple"';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.description, 'Line one\nLine two\nLine three');
    assert.equal(rows[1]!.description, 'Simple');
  });

  it('handles quoted multi-line cells with carriage returns', () => {
    const csv = 'id,text\r\n1,"Multi\r\nline"\r\n2,"Single"';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.text, 'Multi\r\nline');
    assert.equal(rows[1]!.text, 'Single');
  });

  it('handles quoted multi-line cells with escaped quotes', () => {
    const csv = 'id,note\n1,"He said ""Hello\nWorld"""\n2,"Done"';
    const rows = parseCSV(csv);
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.note, 'He said "Hello\nWorld"');
    assert.equal(rows[1]!.note, 'Done');
  });

  it('returns no rows for blank input', () => {
    assert.deepEqual(parseCSV('   '), []);
  });
});
