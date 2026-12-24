const express = require("express");
const router = express.Router();
const oracledb = require("oracledb");
const db = require("../config/db");
const { authenticate } = require('../middleware/authMiddleware');

/**
 * Mirrors PopulateSO() from SHCIndentApprovals.aspx.cs:
 * Lists AAM/SHC indents for child facilities under the logged-in PHC/CHC (f.PHC_ID = :facilityId).
 */
router.get("/", authenticate, async (req, res) => {
  try {
    const { facilityId, accYrSetId, status } = req.query;
    const effectiveFacilityId = Number(req.user?.facilityId || facilityId);

    if (!Number.isFinite(effectiveFacilityId)) {
      return res.status(400).json({ success: false, message: "facilityId is required" });
    }
    if (!accYrSetId || !Number.isFinite(Number(accYrSetId))) {
      return res.status(400).json({ success: false, message: "accYrSetId is required" });
    }

    let query = `
      SELECT
        DISTINCT  a.NOCSTATUS,
          a.DISPATCHNO,
          TO_CHAR(a.DISPATCHDATE, 'DD-MM-YYYY') AS DISPATCHDATE,
          a.NOCID,
          a.NOCNUMBER,
          TO_CHAR(a.NOCDATE, 'DD-MM-YYYY') AS NOCDATE,
          CASE a.STATUS
            WHEN 'A' THEN 'Approved'
            WHEN 'P' THEN 'Incomplete'
            WHEN 'S' THEN 'Sent for Approval'
            WHEN 'C' THEN 'Approved'
            WHEN 'D' THEN 'Deleted'
          END AS STATUS,
          a.STATUS AS RAW_STATUS,
          ay.ACCYEAR,
          a.FACILITYID,
          f.FACILITYNAME,
          d.DISTRICTNAME,
          CASE
            WHEN NVL(a.ISPFACAPPROVAL, 'NA') = 'Y' THEN 'Approved'
            WHEN NVL(a.ISPFACAPPROVAL, 'NA') = 'N' THEN 'Pending'
          END AS PAPPROVEDSTATUS,
          NVL(a.ISPFACAPPROVAL, 'NA') AS ISPFACAPPROVAL
      FROM MASCGMSCNOC a
      INNER JOIN MASCGMSCNOCITEMS i
    ON i.NOCID = a.NOCID
      INNER JOIN MASACCYEARSETTINGS ay
          ON ay.ACCYRSETID = a.ACCYRSETID
      INNER JOIN MASFACILITIES f
          ON f.FACILITYID = a.FACILITYID
      INNER JOIN MASDISTRICTS d
          ON d.DISTRICTID = f.DISTRICTID
      WHERE 1 = 1
        AND NVL(a.ISPFACAPPROVAL, 'N') IN ('N', 'Y')
        AND a.ACCYRSETID = :accYrSetId
        AND f.PHC_ID = :facilityId
    `;

    const binds = {
      facilityId: effectiveFacilityId,
      accYrSetId: Number(accYrSetId),
    };

    // Mirrors ddlStatus filter (All | P=Incomplete | C=Completed)
    if (status && status !== "All") {
      query += ` AND a.STATUS LIKE :status`;
      binds.status = String(status).trim();
    }

 ;

    const result = await db.execute(
      query,
      binds,
      {
        outFormat: oracledb.OUT_FORMAT_OBJECT,
      }
    );

    const rows = (result.rows || []).map((row, idx) => ({
      SLNO: idx + 1,
      ...row,
    }));

    return res.status(200).json({
      success: true,
      count: rows.length,
      data: rows,
    });

  } catch (error) {
    console.error(error);

    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

module.exports = router;
