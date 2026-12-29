const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/db');
const inFacilityTransferController = require('../src/controllers/inFacilityTransferController');

function makeRes() {
  const out = { statusCode: 200, body: null };
  return {
    out,
    status(c) {
      out.statusCode = c;
      return this;
    },
    json(b) {
      out.body = b;
      return this;
    }
  };
}

describe('Inter Facility Transfer SHC/AAM exclusion', () => {
  it('getFacilities excludes SHC/AAM facility types (377) and SHC/AAM prefixes', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rows: [] };
    };

    try {
      const res = makeRes();
      await inFacilityTransferController.getFacilities({ params: { facilityId: '23278' } }, res);

      assert.equal(res.out.statusCode, 200);
      assert.equal(calls.length, 1);
      const { sql, binds } = calls[0];
      assert.equal(binds.facilityId, '23278');
      assert.match(sql, /NVL\(mf\.FacilityTypeID,\s*0\)\s*<>\s*377/i);
      assert.match(sql, /NOT IN\s*\('SHC',\s*'AAM'\)/i);
      assert.match(sql, /UPPER\(TRIM\(mf\.FacilityName\)\)\s+NOT LIKE\s+'SHC %'/i);
      assert.match(sql, /UPPER\(TRIM\(mf\.FacilityName\)\)\s+NOT LIKE\s+'SHC,%'/i);
      assert.match(sql, /UPPER\(TRIM\(mf\.FacilityName\)\)\s+NOT LIKE\s+'AAM %'/i);
      assert.match(sql, /UPPER\(TRIM\(mf\.FacilityName\)\)\s+NOT LIKE\s+'AAM,%'/i);
    } finally {
      db.execute = origExecute;
    }
  });

  it('getInFacilityTransferList excludes issues where ToFacility is SHC/AAM', async () => {
    const calls = [];
    const origExecute = db.execute;
    db.execute = async (sql, binds) => {
      calls.push({ sql, binds });
      return { rows: [] };
    };

    try {
      const res = makeRes();
      await inFacilityTransferController.getInFacilityTransferList(
        {
          query: { facilityId: '23278', accYearId: '548', status: 'AI' },
          originalUrl: '/api/in-facility-transfer/list'
        },
        res
      );

      assert.equal(res.out.statusCode, 200);
      assert.equal(calls.length, 1);
      const { sql } = calls[0];
      assert.match(sql, /LEFT JOIN masFacilityTypes bt\s+ON bt\.FacilityTypeID = b\.FacilityTypeID/i);
      assert.match(sql, /NVL\(b\.FacilityTypeID,\s*0\)\s*<>\s*377/i);
      assert.match(sql, /NOT IN\s*\('SHC',\s*'AAM'\)/i);
      assert.match(sql, /UPPER\(TRIM\(b\.FacilityName\)\)\s+NOT LIKE\s+'SHC %'/i);
      assert.match(sql, /UPPER\(TRIM\(b\.FacilityName\)\)\s+NOT LIKE\s+'SHC,%'/i);
      assert.match(sql, /UPPER\(TRIM\(b\.FacilityName\)\)\s+NOT LIKE\s+'AAM %'/i);
      assert.match(sql, /UPPER\(TRIM\(b\.FacilityName\)\)\s+NOT LIKE\s+'AAM,%'/i);
    } finally {
      db.execute = origExecute;
    }
  });
});
