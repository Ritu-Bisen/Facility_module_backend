const assert = require('assert');
const test = require('node:test');

const db = require('../src/config/db');
const wardIssueModel = require('../src/models/wardIssueModel');

test('wardIssueModel.getPrintDetails', async (t) => {
  await t.test('fetches header, items, and batches in 3 queries without N+1 loop and maps batches per item', async (st) => {
    const executedSql = [];
    st.mock.method(db, 'execute', async (sql) => {
      executedSql.push(sql);
      if (sql.includes('From tbFacilityIssues') || sql.includes('from tbFacilityIssues')) {
        return {
          rows: [[
            101,
            '01129/NO/00793/26-27',
            '2026-11-04',
            '2026-11-04',
            'opd pharmacy',
            'Remarks',
            'C',
            'OPD PHARMACY',
            'W01',
            'DH Gariyaband',
            'Gariyaband',
            'Chhattisgarh'
          ]]
        };
      }
      if (sql.includes('From tbFacilityIssueItems')) {
        return {
          rows: [
            [1001, 501, 'D100', 'Cefixime Tablet IP 200', '200mg', 'Tab', 50, 50, 200],
            [1002, 502, 'D452', 'Ranitidine HCL Tablet IP', '150mg', 'Tab', 30, 30, 100],
            [1003, 503, 'D101', 'Suspension', '50mg/5ml', 'Bottle', 10, 10, 40]
          ]
        };
      }
      if (sql.includes('FROM tbfacilityoutwards')) {
        return {
          rows: [
            [1001, 'B001', '2026-01-01', '2028-01-01', 30, 'R1'],
            [1001, 'B002', '2026-02-01', '2028-02-01', 20, 'R2'],
            [1002, 'B003', '2026-03-01', '2028-03-01', 30, 'R3']
          ]
        };
      }
      throw new Error('Unexpected SQL: ' + sql);
    });

    const result = await wardIssueModel.getPrintDetails(101, 23421);

    assert.strictEqual(executedSql.length, 3, 'Should execute exactly 3 queries regardless of item count');
    assert.strictEqual(result.header.IssueNo, '01129/NO/00793/26-27');
    assert.strictEqual(result.header.WardName, 'OPD PHARMACY');
    assert.strictEqual(result.items.length, 3);
    assert.strictEqual(result.items[0].batches.length, 2);
    assert.strictEqual(result.items[0].batches[0].BatchNo, 'B001');
    assert.strictEqual(result.items[0].batches[1].BatchNo, 'B002');
    assert.strictEqual(result.items[1].batches.length, 1);
    assert.strictEqual(result.items[1].batches[0].BatchNo, 'B003');
    assert.strictEqual(result.items[2].batches.length, 0);
  });

  await t.test('returns null when header is not found for facility', async (st) => {
    st.mock.method(db, 'execute', async () => ({ rows: [] }));
    const result = await wardIssueModel.getPrintDetails(999, 23421);
    assert.strictEqual(result, null);
  });
});

test('wardIssueModel.getIncompleteIssue', async (t) => {
  await t.test('filters incomplete ward issues strictly to the current financial year', async (st) => {
    let capturedSql = '';
    let capturedBinds = null;
    st.mock.method(db, 'execute', async (sql, binds) => {
      capturedSql = sql;
      capturedBinds = binds;
      return { rows: [] };
    });

    const result = await wardIssueModel.getIncompleteIssue(23456);
    assert.strictEqual(result, null);
    assert.deepStrictEqual(capturedBinds, { facilityId: 23456 });
    assert.match(capturedSql, /INNER JOIN masAccYearSettings m1/i);
    assert.match(capturedSql, /TRUNC\(t\.IssueDate\) BETWEEN TRUNC\(m1\.StartDate\) AND TRUNC\(m1\.EndDate\)/i);
    assert.match(capturedSql, /TRUNC\(SYSDATE\) BETWEEN TRUNC\(m1\.StartDate\) AND TRUNC\(m1\.EndDate\)/i);
  });
});
