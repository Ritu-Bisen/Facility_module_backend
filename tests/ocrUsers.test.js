const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const db = require('../src/config/db');
const ocrModel = require('../src/models/ocrModel');
const ocrController = require('../src/controllers/ocrController');

describe('OCR Users API (/api/ocr/users)', () => {
  it('fetches ISOCR = Y OR ISOCRDEV = Y when no filter query params are passed', async (t) => {
    let capturedSql = '';
    let capturedBinds = null;
    t.mock.method(db, 'execute', async (sql, binds) => {
      capturedSql = sql;
      capturedBinds = binds;
      return { rows: [{ USERID: 1, ISOCR: 'Y', ISOCRDEV: null }] };
    });

    const rows = await ocrModel.getOcrUsers();
    assert.equal(rows.length, 1);
    assert.match(capturedSql, /WHERE 1=1 AND \(ISOCR = 'Y' OR ISOCRDEV = 'Y'\)/);
    assert.deepEqual(capturedBinds, {});
  });

  it('filters strictly by ISOCR when ?isocr=Y is passed', async (t) => {
    let capturedSql = '';
    let capturedBinds = null;
    t.mock.method(db, 'execute', async (sql, binds) => {
      capturedSql = sql;
      capturedBinds = binds;
      return { rows: [{ USERID: 2, ISOCR: 'Y', ISOCRDEV: 'N' }] };
    });

    let payload = null;
    await ocrController.getOcrUsers(
      { query: { isocr: 'y' } },
      { status() { return this; }, json(body) { payload = body; return this; } },
      (err) => { throw err; }
    );

    assert.equal(payload.success, true);
    assert.equal(payload.count, 1);
    assert.match(capturedSql, /WHERE 1=1 AND ISOCR = :isocr\b/);
    assert.doesNotMatch(capturedSql, /ISOCRDEV =/);
    assert.deepEqual(capturedBinds, { isocr: 'Y' });
  });

  it('filters by ISOCR IS NULL AND ISOCRDEV = :isocrdev when ?isocrdev=Y is passed', async (t) => {
    let capturedSql = '';
    let capturedBinds = null;
    t.mock.method(db, 'execute', async (sql, binds) => {
      capturedSql = sql;
      capturedBinds = binds;
      return { rows: [{ USERID: 3, ISOCR: null, ISOCRDEV: 'Y' }] };
    });

    let payload = null;
    await ocrController.getOcrUsers(
      { query: { isocrdev: 'Y' } },
      { status() { return this; }, json(body) { payload = body; return this; } },
      (err) => { throw err; }
    );

    assert.equal(payload.success, true);
    assert.equal(payload.count, 1);
    assert.match(capturedSql, /WHERE 1=1 AND ISOCR IS NULL AND ISOCRDEV = :isocrdev\b/);
    assert.doesNotMatch(capturedSql, /\bISOCR =/);
    assert.deepEqual(capturedBinds, { isocrdev: 'Y' });
  });

  it('dedicated getOcrOnlyUsers endpoint queries ISOCR = Y only', async (t) => {
    let capturedSql = '';
    t.mock.method(db, 'execute', async (sql) => {
      capturedSql = sql;
      return { rows: [{ USERID: 10, ISOCR: 'Y', ISOCRDEV: null }] };
    });

    let payload = null;
    await ocrController.getOcrOnlyUsers(
      { query: {} },
      { status() { return this; }, json(body) { payload = body; return this; } },
      (err) => { throw err; }
    );

    assert.equal(payload.success, true);
    assert.equal(payload.count, 1);
    assert.match(capturedSql, /WHERE 1=1 AND ISOCR = 'Y'\b/);
    assert.doesNotMatch(capturedSql, /ISOCRDEV = 'Y'/);
  });

  it('dedicated getOcrDevUsers endpoint queries ISOCR IS NULL AND ISOCRDEV = Y only', async (t) => {
    let capturedSql = '';
    t.mock.method(db, 'execute', async (sql) => {
      capturedSql = sql;
      return { rows: [{ USERID: 11, ISOCR: null, ISOCRDEV: 'Y' }] };
    });

    let payload = null;
    await ocrController.getOcrDevUsers(
      { query: {} },
      { status() { return this; }, json(body) { payload = body; return this; } },
      (err) => { throw err; }
    );

    assert.equal(payload.success, true);
    assert.equal(payload.count, 1);
    assert.match(capturedSql, /WHERE 1=1 AND ISOCR IS NULL AND ISOCRDEV = 'Y'\b/);
  });

  it('mounts /api/ocr/users/isocr and /api/ocr/users/isocrdev routes', () => {
    const ocrRoutes = require('../src/routes/ocrRoutes');
    const paths = ocrRoutes.stack.filter((l) => l.route).map((l) => l.route.path);
    assert.ok(paths.includes('/users'));
    assert.ok(paths.includes('/users/isocr'));
    assert.ok(paths.includes('/users/isocrdev'));
  });
});
