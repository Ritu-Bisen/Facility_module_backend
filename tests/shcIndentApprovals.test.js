const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const db = require('../src/config/db');
const shcIndentApprovalsRouter = require('../src/routes/shcIndentApprovals');

// Extract the route handler directly without triggering JWT auth
function getRouteHandler() {
  const layer = shcIndentApprovalsRouter.stack.find(
    (l) => l.route && l.route.path === '/' && l.route.methods.get
  );
  assert.ok(layer, 'GET / route should exist on shcIndentApprovals router');
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('SHC Indent Approvals Route (mirrors SHCIndentApprovals.aspx.cs PopulateSO)', () => {
  it('filters by f.PHC_ID using authenticated facilityId and status P (Incomplete)', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return {
        rows: [
          {
            NOCID: 7001,
            NOCNUMBER: '23501/NC00001/26-27',
            NOCDATE: '10-05-2026',
            STATUS: 'Incomplete',
            RAW_STATUS: 'P',
            ACCYEAR: '2026-2027',
            FACILITYID: 23501,
            FACILITYNAME: 'SHC, Sample Village',
            DISTRICTNAME: 'RAJNANDGAON',
            PAPPROVEDSTATUS: 'Pending',
            ISPFACAPPROVAL: 'N',
          },
        ],
      };
    };

    try {
      const handler = getRouteHandler();
      let statusCode = 200;
      let payload = null;
      const req = {
        user: { facilityId: 23278 },
        query: { facilityId: '23278', accYrSetId: '547', status: 'P' },
      };
      const res = {
        status(code) {
          statusCode = code;
          return this;
        },
        json(body) {
          payload = body;
          return this;
        },
      };

      await handler(req, res);

      assert.equal(statusCode, 200);
      assert.equal(payload.success, true);
      assert.equal(payload.count, 1);
      assert.equal(payload.data[0].SLNO, 1);
      assert.equal(payload.data[0].STATUS, 'Incomplete');

      assert.equal(calls.length, 1);
      assert.match(calls[0].sql, /f\.PHC_ID\s*=\s*:facilityId/i);
      assert.match(calls[0].sql, /NVL\(a\.ISPFACAPPROVAL,\s*'N'\)\s+IN\s+\('N',\s*'Y'\)/i);
      assert.match(calls[0].sql, /AND\s+a\.STATUS\s+LIKE\s+:status/i);
      assert.match(calls[0].sql, /ORDER\s+BY\s+a\.NOCDATE/i);
      assert.equal(calls[0].binds.facilityId, 23278);
      assert.equal(calls[0].binds.accYrSetId, 547);
      assert.equal(calls[0].binds.status, 'P');
    } finally {
      db.execute = origExecute;
    }
  });

  it('omits status filter when status is All', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rows: [] };
    };

    try {
      const handler = getRouteHandler();
      let payload = null;
      const req = {
        user: { facilityId: 23278 },
        query: { accYrSetId: '547', status: 'All' },
      };
      const res = {
        status() { return this; },
        json(body) { payload = body; return this; },
      };

      await handler(req, res);
      assert.equal(payload.success, true);
      assert.equal(calls.length, 1);
      assert.doesNotMatch(calls[0].sql, /AND\s+a\.STATUS\s+LIKE/i);
      assert.equal(calls[0].binds.status, undefined);
    } finally {
      db.execute = origExecute;
    }
  });
});
