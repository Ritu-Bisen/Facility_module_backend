const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/config/db');
const mariadb = require('../src/config/mariadb');
const shcInterFacilityModel = require('../src/models/shcInterFacilityModel');

describe('SHC Inter-Facility MariaDB Sync & MISSUEID/IssuedDate', () => {
  let origDbGetConn;
  let origMariaIsConfigured;
  let origMariaGetConn;

  beforeEach(() => {
    origDbGetConn = db.getConnection;
    origMariaIsConfigured = mariadb.isConfigured;
    origMariaGetConn = mariadb.getConnection;
  });

  afterEach(() => {
    db.getConnection = origDbGetConn;
    mariadb.isConfigured = origMariaIsConfigured;
    mariadb.getConnection = origMariaGetConn;
  });

  it('saveIssueHeader inserts into MariaDB tbfacilityissues and updates Oracle MISSUEID', async () => {
    const oracleCalls = [];
    const mariaCalls = [];
    let oracleCommitted = false;
    let mariaCommitted = false;

    db.getConnection = async () => ({
      async execute(sql, binds) {
        oracleCalls.push({ sql, binds });
        if (sql.includes('RETURNING IssueID INTO :newId')) {
          return { outBinds: { newId: [2411999] } };
        }
        if (sql.includes('FROM tbFacilityIssues i')) {
          return {
            rows: [
              {
                ISSUEID: 2411999,
                FACILITYID: 23278,
                ISSUENO: '03071/TR/00069/26-27',
                ISSUEDATE: '2026-12-29',
                TOFACILITYID: 26655,
                WREQUESTBY: 'CHO',
                ISSUETYPE: 'SP',
                ISSUEEDL: '1',
                FACINDENTID: 9329,
                MISSUEID: null,
                STATUS: 'IN',
                MTRANSFERID: 2931
              }
            ]
          };
        }
        return { rowsAffected: 1 };
      },
      async commit() { oracleCommitted = true; },
      async rollback() {},
      async close() {}
    });

    mariadb.isConfigured = () => true;
    mariadb.getConnection = async () => ({
      async beginTransaction() {},
      async query(sql, params) {
        mariaCalls.push({ sql, params });
        if (sql.includes('SELECT ISSUEID FROM tbfacilityissues WHERE OISSUEID')) {
          return [[]];
        }
        if (sql.includes('INSERT INTO tbfacilityissues')) {
          return [{ insertId: 6399 }];
        }
        return [{}];
      },
      async commit() { mariaCommitted = true; },
      async rollback() {},
      release() {}
    });

    const savedId = await shcInterFacilityModel.saveIssueHeader({
      issueId: 0,
      facilityId: 23278,
      issueNo: '03071/TR/00069/26-27',
      issueDate: '2026-12-29',
      toFacilityId: 26655,
      requestBy: 'CHO',
      facIndentId: 9329
    });

    assert.equal(savedId, 2411999);
    assert.equal(oracleCommitted, true);
    assert.equal(mariaCommitted, true);

    const mariaIns = mariaCalls.find((c) => c.sql.includes('INSERT INTO tbfacilityissues'));
    assert.ok(mariaIns);
    assert.deepEqual(mariaIns.params, [
      23278,
      '03071/TR/00069/26-27',
      '2026-12-29',
      'SP',
      'CHO',
      26655,
      '1',
      2931,
      2411999
    ]);

    const oracleMissueUpdate = oracleCalls.find((c) => c.sql.includes('SET MISSUEID = :mIssueId'));
    assert.ok(oracleMissueUpdate);
    assert.equal(oracleMissueUpdate.binds.mIssueId, 6399);
    assert.equal(oracleMissueUpdate.binds.issueId, 2411999);
  });

  it('completeIssue backfills missing MariaDB rows, sets Status=C + IssuedDate, and updates MISSUEID/MISSUEITEMID', async () => {
    const oracleCalls = [];
    const mariaCalls = [];
    let oracleCommitted = false;
    let mariaCommitted = false;

    db.getConnection = async () => ({
      async execute(sql, binds) {
        oracleCalls.push({ sql, binds });
        if (sql.includes('SELECT a.IssueItemID, a.IssueQty FROM tbFacilityIssueItems')) {
          return { rows: [[13543128, 100]] };
        }
        if (sql.includes('HAVING (NVL(a.IssueQty, 0) = 0')) {
          return { rows: [] };
        }
        if (sql.includes('HAVING TRUNC(i1.IssueDate) < TRUNC(MAX(r1.FacReceiptDate))')) {
          return { rows: [] };
        }
        if (sql.includes('FROM tbFacilityIssues i')) {
          return {
            rows: [
              {
                ISSUEID: 2411755,
                FACILITYID: 23278,
                ISSUENO: '03071/TR/00068/26-27',
                ISSUEDATE: '2026-12-28',
                TOFACILITYID: 26655,
                WREQUESTBY: 'CHO',
                ISSUETYPE: 'SP',
                ISSUEEDL: '1',
                FACINDENTID: 9329,
                MISSUEID: null,
                STATUS: 'C',
                MTRANSFERID: 2931
              }
            ]
          };
        }
        if (sql.includes('SELECT IssueItemID FROM tbFacilityIssueItems WHERE IssueID = :issueId')) {
          return { rows: [{ ISSUEITEMID: 13543128 }] };
        }
        if (sql.includes('SELECT IssueItemID, IssueID, ItemID, CurrentStock, Allotted, IssueQty, MISSUEITEMID')) {
          return {
            rows: [
              {
                ISSUEITEMID: 13543128,
                ISSUEID: 2411755,
                ITEMID: 9996,
                CURRENTSTOCK: 164400,
                ALLOTTED: 100,
                ISSUEQTY: 100,
                MISSUEITEMID: null
              }
            ]
          };
        }
        if (sql.includes('FROM tbFacilityOutwards o')) {
          return {
            rows: [
              {
                ITEMID: 9996,
                FACRECEIPTITEMID: 4136910,
                ISSUEQTY: 100,
                ISSUED: 1,
                STATUS: 'C',
                INWNO: 5876973,
                WHINWNO: 419028,
                BATCHNO: 'PCT1422',
                MFGDATE: '2026-04-01',
                EXPDATE: '2028-03-31',
                QASTATUS: 1,
                WHISSUEBLOCK: null,
                PONOID: 63117
              }
            ]
          };
        }
        return { rowsAffected: 1 };
      },
      async commit() { oracleCommitted = true; },
      async rollback() {},
      async close() {}
    });

    mariadb.isConfigured = () => true;
    mariadb.getConnection = async () => ({
      async beginTransaction() {},
      async query(sql, params) {
        mariaCalls.push({ sql, params });
        if (sql.includes('SELECT ISSUEID FROM tbfacilityissues WHERE OISSUEID')) return [[]];
        if (sql.includes('INSERT INTO tbfacilityissues')) return [{ insertId: 6380 }];
        if (sql.includes('SELECT ISSUEITEMID FROM tbfacilityissueitems WHERE OISSUEITEMID')) return [[]];
        if (sql.includes('INSERT INTO tbfacilityissueitems')) return [{ insertId: 85700 }];
        return [{}];
      },
      async commit() { mariaCommitted = true; },
      async rollback() {},
      release() {}
    });

    const ok = await shcInterFacilityModel.completeIssue(2411755);
    assert.equal(ok, true);
    assert.equal(oracleCommitted, true);
    assert.equal(mariaCommitted, true);

    assert.ok(oracleCalls.some((c) => /ALTER SESSION DISABLE PARALLEL DML/i.test(c.sql)));
    assert.ok(oracleCalls.some((c) => c.sql.includes("IssuedDate = SYSDATE")));
    assert.ok(oracleCalls.some((c) => c.sql.includes('SET MISSUEID = :mIssueId') && c.binds.mIssueId === 6380));
    assert.ok(oracleCalls.some((c) => c.sql.includes('SET MISSUEITEMID = :mIssueItemId') && c.binds.mIssueItemId === 85700));
    assert.ok(mariaCalls.some((c) => c.sql.includes('INSERT INTO tbfacilityoutwards') && c.params.includes('PCT1422')));
    assert.ok(mariaCalls.some((c) => c.sql.includes("UPDATE tbfacilityissues SET STATUS = 'C', ISSUEDDATE = CURDATE() WHERE ISSUEID = ?") && c.params[0] === 6380));
    assert.ok(mariaCalls.some((c) => c.sql.includes("UPDATE masfactransfers SET STATUS = 'C' WHERE INDENTID = ?") && c.params[0] === 2931));
  });

  it('completeIssue rolls back Oracle if MariaDB sync fails', async () => {
    let oracleCommitted = false;
    let oracleRolledBack = false;
    let mariaRolledBack = false;

    db.getConnection = async () => ({
      async execute(sql) {
        if (sql.includes('SELECT a.IssueItemID, a.IssueQty FROM tbFacilityIssueItems')) return { rows: [[1, 10]] };
        if (sql.includes('HAVING (NVL(a.IssueQty, 0) = 0')) return { rows: [] };
        if (sql.includes('HAVING TRUNC(i1.IssueDate) < TRUNC(MAX(r1.FacReceiptDate))')) return { rows: [] };
        if (sql.includes('FROM tbFacilityIssues i')) {
          return {
            rows: [
              {
                ISSUEID: 2411755,
                FACILITYID: 23278,
                ISSUENO: '03071/TR/00068/26-27',
                ISSUEDATE: '2026-12-28',
                TOFACILITYID: 26655,
                WREQUESTBY: 'CHO',
                ISSUETYPE: 'SP',
                ISSUEEDL: '1',
                FACINDENTID: 9329,
                MISSUEID: null,
                STATUS: 'C',
                MTRANSFERID: 2931
              }
            ]
          };
        }
        return { rows: [] };
      },
      async commit() { oracleCommitted = true; },
      async rollback() { oracleRolledBack = true; },
      async close() {}
    });

    mariadb.isConfigured = () => true;
    mariadb.getConnection = async () => ({
      async beginTransaction() {},
      async query() { throw new Error('MariaDB down'); },
      async commit() {},
      async rollback() { mariaRolledBack = true; },
      release() {}
    });

    await assert.rejects(() => shcInterFacilityModel.completeIssue(2411755), /MariaDB down/);
    assert.equal(oracleCommitted, false);
    assert.equal(oracleRolledBack, true);
    assert.equal(mariaRolledBack, true);
  });
});
