const assert = require('assert');
const test = require('node:test');

const db = require('../src/config/db');
const wardIssueBacklogModel = require('../src/models/wardIssueBacklogModel');

test('wardIssueBacklogModel matches Ward Issue stock and enforces expired-only batch allocation', async (t) => {
  await t.test('getItems queries only items that have available expired batches (rb.ExpDate < SYSDATE)', async (st) => {
    let capturedSql = '';
    st.mock.method(db, 'execute', async (sql) => {
      capturedSql = sql;
      return {
        rows: [
          {
            ITEMID: 501,
            ITEMCODE: 'D100',
            ITEMNAME: 'Cefixime Tablet IP 200',
            STRENGTH1: '200mg',
            DISPLAYNAME: 'D100-Cefixime Tablet IP 200-200mg',
          },
        ],
      };
    });

    const items = await wardIssueBacklogModel.getItems(23421);
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].itemid, 501);
    assert.match(capturedSql, /rb\.ExpDate\s*>=\s*TO_DATE\('01-04-2026',\s*'DD-MM-YYYY'\)\s+AND\s+rb\.ExpDate\s*<\s*SYSDATE/i);
    assert.doesNotMatch(capturedSql, /rb\.expdate\s*>=\s*SYSDATE/i);
  });

  await t.test('getFacilityStock computes total available expired batch quantity from 01-04-2026 to SYSDATE', async (st) => {
    let capturedSql = '';
    st.mock.method(db, 'execute', async (sql) => {
      capturedSql = sql;
      return {
        rows: [
          [13, 'KT0368', '2024-07-01', '2026-06-30', 20, 0, 20, 9003, null],
        ],
      };
    });

    const stock = await wardIssueBacklogModel.getFacilityStock(23421, 501);
    assert.strictEqual(stock, 20);
    assert.match(capturedSql, /rb\.ExpDate\s*>=\s*TO_DATE\('01-04-2026',\s*'DD-MM-YYYY'\)\s+AND\s+rb\.ExpDate\s*<\s*SYSDATE/i);
    assert.doesNotMatch(capturedSql, /rb\.ExpDate\s*>=\s*SYSDATE/i);
  });

  await t.test('updateFacilityAllotQtyOP allocates from expired batches (01-04-2026 to SYSDATE) only', async (st) => {
    const queries = [];
    st.mock.method(db, 'execute', async (sql) => {
      queries.push(sql);
      if (sql.includes('FROM tbFacilityReceiptBatches')) {
        return {
          rows: [
            [11, 'B-EXP-1', '2025-01-01', '2026-05-01', 50, 0, 50, 9001, null],
            [12, 'B-EXP-2', '2025-02-01', '2026-06-01', 40, 0, 40, 9002, null],
          ],
        };
      }
      return { rows: [] };
    });

    await wardIssueBacklogModel.updateFacilityAllotQtyOP(23421, 501, 60, 777);

    assert.strictEqual(queries.length, 4); // delete + select batches + 2 inserts
    assert.match(queries[1], /rb\.ExpDate\s*>=\s*TO_DATE\('01-04-2026',\s*'DD-MM-YYYY'\)\s+AND\s+rb\.ExpDate\s*<\s*SYSDATE/i);
    assert.doesNotMatch(queries[1], /rb\.ExpDate\s*>=\s*SysDate/i);
    assert.match(queries[2], /INSERT INTO tbFacilityOutwards/i);
    assert.match(queries[3], /INSERT INTO tbFacilityOutwards/i);
  });

  await t.test('saveIssueItem blocks saving when item has no expired batches', async (st) => {
    const wardIssueBacklogController = require('../src/controllers/wardIssueBacklogController');
    let addCalled = false;
    st.mock.method(wardIssueBacklogModel, 'checkDuplicateItem', async () => false);
    st.mock.method(wardIssueBacklogModel, 'getHeaderInfo', async () => ({ ISSUEDATE: '2026-12-20' }));
    st.mock.method(wardIssueBacklogModel, 'getMultiple', async () => 1);
    st.mock.method(wardIssueBacklogModel, 'getExpiredBatchStock', async () => 0);
    st.mock.method(wardIssueBacklogModel, 'addIssueItem', async () => {
      addCalled = true;
      return 123;
    });

    const req = {
      params: { id: '55' },
      user: { facilityId: 23421 },
      body: { itemId: 501, curStock: 100, allotted: 10, issueQty: 10, issueItemId: 0 },
    };
    let statusCode = 200;
    let body = null;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; return this; },
    };

    await wardIssueBacklogController.saveIssueItem(req, res);

    assert.strictEqual(statusCode, 400);
    assert.match(body.error, /No expired batch available/i);
    assert.strictEqual(addCalled, false);
  });

  await t.test('generateIssueNo uses /NO/ prefix and sequence matching Ward Issue', async (st) => {
    let capturedPattern = '';
    st.mock.method(db, 'execute', async (sql, binds) => {
      if (sql.includes('masFacilities')) return { rows: [['01109']] };
      if (sql.includes('masAccYearSettings')) return { rows: [['26-27']] };
      if (sql.includes('FROM tbFacilityIssues')) {
        capturedPattern = binds.issueNoPattern;
        return { rows: [['00003']] };
      }
      throw new Error('Unexpected SQL: ' + sql);
    });

    const issueNo = await wardIssueBacklogModel.generateIssueNo(23421);
    assert.strictEqual(capturedPattern, '01109/NO/%/26-27');
    assert.strictEqual(issueNo, '01109/NO/00003/26-27');
  });

  await t.test('createHeaderInfo ensures BACKLOG column and inserts IssueType BL with BACKLOG = Y', async (st) => {
    const sqls = [];
    st.mock.method(db, 'execute', async (sql) => {
      sqls.push(sql);
      if (sql.includes('user_tab_columns')) {
        return { rows: [[0]] };
      }
      if (sql.includes('ALTER TABLE')) {
        return { rows: [] };
      }
      return { outBinds: { issueId: [888] } };
    });

    const issueId = await wardIssueBacklogModel.createHeaderInfo({
      facilityId: 23421,
      wardId: 10,
      issueNo: '01109/NO/00001/26-27',
      issueDate: '2026-12-28',
      requestDate: '2026-12-28',
      requestBy: 'OPD',
    });

    assert.strictEqual(issueId, 888);
    assert.match(sqls[0], /user_tab_columns/i);
    assert.match(sqls[1], /ALTER TABLE tbFacilityIssues ADD \(BACKLOG VARCHAR2\(1\)\)/i);
    assert.match(sqls[2], /INSERT INTO tbFacilityIssues.*BACKLOG/i);
    assert.match(sqls[2], /'BL',\s*'IR',\s*'Y'/);
  });

  await t.test('regular wardIssueModel createHeaderInfo does not set BACKLOG = Y', async (st) => {
    const wardIssueModel = require('../src/models/wardIssueModel');
    let capturedSql = '';
    st.mock.method(db, 'execute', async (sql) => {
      capturedSql = sql;
      return { outBinds: { issueId: [999] } };
    });

    const issueId = await wardIssueModel.createHeaderInfo({
      facilityId: 23421,
      wardId: 10,
      issueNo: '01109/NO/00002/26-27',
      issueDate: '2026-12-28',
      requestDate: '2026-12-28',
      requestBy: 'OPD',
    });

    assert.strictEqual(issueId, 999);
    assert.doesNotMatch(capturedSql, /\bBACKLOG\b/i);
  });

  await t.test('getWardIssueBacklogsList and getIncompleteIssue filter strictly by IssueType BL', async (st) => {
    const sqls = [];
    st.mock.method(db, 'execute', async (sql) => {
      sqls.push(sql);
      return { rows: [] };
    });

    await wardIssueBacklogModel.getWardIssueBacklogsList(23421, 'IR', 1, null);
    await wardIssueBacklogModel.getIncompleteIssue(23421);

    assert.match(sqls[0], /a\.IssueType\s*=\s*'BL'/i);
    assert.match(sqls[1], /t\.IssueType\s*=\s*'BL'/i);
    assert.match(sqls[1], /NVL\(t\.Status,\s*'IN'\)\s*IN\s*\('IN',\s*'IR'\)/i);
  });

  await t.test('getPrintDetails scopes by IssueType BL and loads in 3 queries', async (st) => {
    const executedSql = [];
    st.mock.method(db, 'execute', async (sql) => {
      executedSql.push(sql);
      if (sql.includes('FROM tbFacilityIssues')) {
        return {
          rows: [[
            202,
            '01109/BL/00001/26-27',
            '2026-12-28',
            '2026-12-28',
            'OPD',
            'Backlog',
            'C',
            'OPD PHARMACY',
            'W01',
            'DH Gariyaband',
            'Gariyaband',
            'Chhattisgarh',
          ]],
        };
      }
      if (sql.includes('FROM tbFacilityIssueItems')) {
        return {
          rows: [[2001, 501, 'D100', 'Cefixime Tablet IP 200', '200mg', 'Tab', 25, 25, 50]],
        };
      }
      if (sql.includes('FROM tbfacilityoutwards')) {
        return {
          rows: [[2001, 'B-EXP-1', '2024-01-01', '2025-01-01', 25, 'R1']],
        };
      }
      throw new Error('Unexpected SQL: ' + sql);
    });

    const result = await wardIssueBacklogModel.getPrintDetails(202, 23421);
    assert.strictEqual(executedSql.length, 3);
    assert.match(executedSql[0], /a\.IssueType\s*=\s*'BL'/i);
    assert.strictEqual(result.header.IssueNo, '01109/BL/00001/26-27');
    assert.strictEqual(result.items.length, 1);
    assert.strictEqual(result.items[0].batches.length, 1);
  });

  await t.test('getItems filters by TRUNC(rb.ExpDate) > :issueDate AND < TRUNC(SYSDATE) when issueDate is provided', async (st) => {
    let capturedSql = '';
    let capturedBinds = null;
    st.mock.method(db, 'execute', async (sql, binds) => {
      capturedSql = sql;
      capturedBinds = binds;
      return { rows: [{ ITEMID: 502, ITEMCODE: 'D200', ITEMNAME: 'Backlog Item', STRENGTH1: '10mg', DISPLAYNAME: 'D200-Backlog Item-10mg' }] };
    });

    const items = await wardIssueBacklogModel.getItems(23421, '2026-12-20');
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].itemid, 502);
    assert.strictEqual(capturedBinds.issueDate, '2026-12-20');
    assert.match(capturedSql, /TRUNC\(rb\.ExpDate\)\s*>\s*TO_DATE\(:issueDate,\s*'YYYY-MM-DD'\)\s+AND\s+TRUNC\(rb\.ExpDate\)\s*<\s*TRUNC\(SYSDATE\)/i);
  });

  await t.test('getFacilityStock and updateFacilityAllotQtyOP forward issueDate for expiry filtering', async (st) => {
    const calls = [];
    st.mock.method(db, 'execute', async (sql, binds) => {
      calls.push({ sql, binds });
      if (sql.includes('FROM tbFacilityReceiptBatches')) {
        return { rows: [[15, 'B-DATE', '2025-01-01', '2026-12-25', 30, 0, 30, 9010, null]] };
      }
      return { rows: [] };
    });

    const stock = await wardIssueBacklogModel.getFacilityStock(23421, 501, '28-12-2026');
    assert.strictEqual(stock, 30);
    assert.strictEqual(calls[0].binds.issueDate, '2026-12-28');
    assert.match(calls[0].sql, /TRUNC\(rb\.ExpDate\)\s*>\s*TO_DATE\(:issueDate,\s*'YYYY-MM-DD'\)\s+AND\s+TRUNC\(rb\.ExpDate\)\s*<\s*TRUNC\(SYSDATE\)/i);

    await wardIssueBacklogModel.updateFacilityAllotQtyOP(23421, 501, 20, 778, '2026-12-20');
    assert.strictEqual(calls[2].binds.issueDate, '2026-12-20');
  });

  await t.test('controller getItems passes issueDate query param to model', async (st) => {
    const wardIssueBacklogController = require('../src/controllers/wardIssueBacklogController');
    let passedArgs = null;
    st.mock.method(wardIssueBacklogModel, 'getItems', async (facilityId, issueDate) => {
      passedArgs = { facilityId, issueDate };
      return [];
    });

    let body = null;
    await wardIssueBacklogController.getItems(
      { query: { facilityId: '23421', issueDate: '2026-12-20' } },
      { status() { return this; }, json(p) { body = p; return this; } }
    );
    assert.deepStrictEqual(passedArgs, { facilityId: '23421', issueDate: '2026-12-20' });
    assert.deepStrictEqual(body, []);
  });

  await t.test('backend app mounts /api/ward-issue-backlog route', () => {
    const app = require('../src/app');
    const mounted = app._router.stack.some(
      (layer) => layer.regexp && layer.regexp.toString().includes('ward-issue-backlog')
    );
    assert.strictEqual(mounted, true);
  });
});
