const facilityModel = require('../models/facilityModel');
const logger = require('../utils/logger');

async function getItems(req, res) {
  try {
    const { facilityId } = req.params;
    const { inStockOnly } = req.query;
    if (!facilityId) {
      return res.status(400).json({ error: "facilityId is required" });
    }
    const items = await facilityModel.getItems(facilityId, inStockOnly === 'true' || inStockOnly === true);
    res.json(items);
  } catch (error) {
    logger.error('Error in getItems controller: ' + error.message);
    res.status(500).json({ error: error.message });
  }
}

async function getDistrictId(req, res) {
  try {
    const facilityId = req.params.facilityId || req.query.facilityId || req.user?.facilityId;
    if (!facilityId) {
      return res.status(400).json({ success: false, error: "facilityId is required" });
    }
    const db = require('../config/db');
    const oracledb = require('oracledb');
    let districtId = null;
    let warehouseId = null;

    try {
      const result = await db.execute(
        `SELECT fac.DISTRICTID,
                COALESCE(
                  (SELECT mfw.WAREHOUSEID FROM MASFACILITYWH mfw WHERE mfw.FACILITYID = fac.FACILITYID AND ROWNUM = 1),
                  d.WAREHOUSEID
                ) AS WAREHOUSEID
         FROM MASFACILITIES fac
         LEFT JOIN MASDISTRICTS d ON d.DISTRICTID = fac.DISTRICTID
         WHERE fac.FACILITYID = :facilityId`,
        { facilityId: Number(facilityId) },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const row = result.rows && result.rows[0] ? result.rows[0] : null;
      districtId = row ? (row.DISTRICTID ?? row.districtid ?? null) : null;
      warehouseId = row ? (row.WAREHOUSEID ?? row.warehouseid ?? null) : null;
    } catch (innerErr) {
      const fallbackResult = await db.execute(
        'SELECT DISTRICTID FROM MASFACILITIES WHERE FACILITYID = :facilityId',
        { facilityId: Number(facilityId) },
        { outFormat: oracledb.OUT_FORMAT_OBJECT }
      );
      const row = fallbackResult.rows && fallbackResult.rows[0] ? fallbackResult.rows[0] : null;
      districtId = row ? (row.DISTRICTID ?? row.districtid ?? null) : null;
    }

    res.json({
      success: true,
      districtId: districtId !== null && districtId !== undefined ? Number(districtId) : null,
      warehouseId: warehouseId !== null && warehouseId !== undefined ? Number(warehouseId) : null
    });
  } catch (error) {
    logger.error('Error in getDistrictId controller: ' + error.message);
    res.status(500).json({ success: false, error: error.message });
  }
}

module.exports = {
  getItems,
  getDistrictId
};
