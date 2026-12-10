const db = require('../config/db');
const oracledb = require('oracledb');

// Fetch financial years for CMHO Status Report (accyrsetid > 534)
async function getCmhoFinYears() {
  try {
    const query = `
      SELECT accyrsetid, accyear,
             CASE WHEN sysdate BETWEEN startdate AND enddate THEN 'Y' ELSE 'N' END AS is_current
      FROM masaccyearsettings 
      WHERE accyrsetid > 534 
      ORDER BY accyrsetid DESC
    `;
    const result = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (result.rows || []).map(r => ({
      accYrSetId: r.ACCYRSETID || r.accyrsetid,
      accYear: r.ACCYEAR || r.accYear,
      isCurrent: (r.IS_CURRENT || r.is_current) === 'Y'
    }));
  } catch (error) {
    console.error('Error fetching CMHO Fin Years:', error);
    throw error;
  }
}

// Get district ID of facility
async function getFacilityDistrictId(facilityId) {
  try {
    const facId = Number(facilityId) || 0;
    const query = `SELECT NVL(districtid, 0) AS districtid FROM masfacilities WHERE facilityid = :facId`;
    const result = await db.execute(query, { facId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if (result.rows && result.rows.length > 0) {
      return Number(result.rows[0].DISTRICTID || result.rows[0].districtid || 0);
    }
    return 0;
  } catch (error) {
    console.error('Error fetching district id for facility:', error);
    throw error;
  }
}

// Populate Annual Indent Upload & Forward Status of District Health Facilities for CMHO
async function getCmhoIndentStatusReport(districtId, finYearId) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 0;

    const query = `
      SELECT 0 AS SlNo, 
             fm.facilityid, 
             fm.facilityname,
             CASE 
               WHEN ai.status = 'C' THEN 'Annual Indent Uploaded and Forwarded'   
               WHEN ai.status = 'I' THEN 'Annual Indent Uploaded but not Forwarded' 
               ELSE 'Indent Not Forwarded' 
             END AS status
      FROM masfacilities fm 
      LEFT OUTER JOIN (
        SELECT facilityid, status 
        FROM masanualindent 
        WHERE isreagent IS NULL 
          AND accyrsetid = :fyId
      ) ai ON ai.facilityid = fm.facilityid 
      INNER JOIN masfacilitytypes ft ON ft.facilitytypeid = fm.facilitytypeid 
      WHERE fm.districtid = :distId 
        AND fm.isactive = 1 
        AND ft.facilitytypeid IN (369, 352, 353, 356, 358, 365, 381, 372, 379, 385) 
        AND fm.facilityname NOT LIKE '%DHS CM%' 
      ORDER BY ft.orderdp, fm.facilityname
    `;

    const result = await db.execute(query, { distId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (result.rows || []).map((r, idx) => ({
      slNo: idx + 1,
      facilityId: r.FACILITYID || r.facilityid,
      facilityName: r.FACILITYNAME || r.facilityname,
      status: r.STATUS || r.status || 'Indent Not Forwarded'
    }));
  } catch (error) {
    console.error('Error fetching CMHO Indent Status Report:', error);
    throw error;
  }
}

// Fetch BMO Approved Annual Indent Status for CMHO
async function getBmoApprovedStatus(districtId, usrFacilityId, finYearId) {
  try {
    const distId = Number(districtId) || 0;
    const facId = Number(usrFacilityId) || 0;
    const fyId = Number(finYearId) || 548;

    const query = `
      SELECT 0 AS SlNo, 
             mf.facilityid, 
             mf.facilityname,
             CASE WHEN a.chcapprove = 'C' THEN 'BMO Approved' ELSE 'BMO Not Approved' END AS status
      FROM masAnualindent a 
      LEFT OUTER JOIN masfacilities mf ON mf.facilityid = a.facilityid  
      WHERE mf.districtid = :distId 
        AND mf.facilityid NOT IN (:facId) 
        AND a.accyrsetid = :fyId 
        AND a.isreagent IS NULL 
        AND mf.facilitytypeid IN (358)
      ORDER BY mf.facilityname
    `;

    const result = await db.execute(query, { distId, facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (result.rows || []).map((r, idx) => ({
      slNo: idx + 1,
      facilityId: r.FACILITYID || r.facilityid,
      facilityName: r.FACILITYNAME || r.facilityname,
      status: r.STATUS || r.status || 'BMO Not Approved'
    }));
  } catch (error) {
    console.error('Error fetching BMO Approved Status Report:', error);
    throw error;
  }
}

// Fetch facilities list for Approved Indent Report
async function getReportFacilities(usrFacilityId, isCmho, districtId, isSelfOnly = false) {
  try {
    const facId = Number(usrFacilityId) || 0;
    let query;
    let params;
    if (isSelfOnly) {
      query = `
        SELECT facilityid, facilityname 
        FROM masfacilities 
        WHERE facilityid = :facId 
          AND isactive = 1
        ORDER BY facilityname
      `;
      params = { facId };
    } else if (isCmho && districtId) {
      query = `
        SELECT facilityid, facilityname 
        FROM masfacilities 
        WHERE districtid = :districtId 
          AND isactive = 1
        ORDER BY facilityname
      `;
      params = { districtId: Number(districtId) };
    } else {
      query = `
        SELECT facilityid, facilityname 
        FROM masfacilities 
        WHERE (facilityid = :facId OR chcfacilityid = :facId)
          AND isactive = 1
        ORDER BY facilityname
      `;
      params = { facId };
    }
    const result = await db.execute(query, params, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (result.rows || []).map(r => ({
      facilityId: r.FACILITYID || r.facilityid,
      facilityName: r.FACILITYNAME || r.facilityname
    }));
  } catch (error) {
    console.error('Error fetching report facilities:', error);
    return [];
  }
}

// Approved Indent Report (FacilityAnnualIndentApprovalStatus.aspx)
async function getApprovedIndentReport(facilityId, finYearId) {
  try {
    const facId = Number(facilityId) || 0;
    const fyId = Number(finYearId) || 548;

    const query = `
      SELECT 
        0 AS SlNo,
        c.categoryname,
        fm.facilityid,
        a.itemcode,
        m.itemname,
        m.strength1,
        g.groupname,
        (CASE WHEN m.isedl2021 = 'Y' THEN 'EDL' ELSE 'Non EDL' END) AS edl,
        fm.facilityname,
        NVL(iss.IssuedQTYNos, 0) AS issuedfromwh,
        NVL(a.actualconsumption, NVL(a.consumption, 0)) AS actualconsumption,
        NVL(a.projectedconsumption, 0) AS projectedconsumption,
        NVL(a.consumption, 0) AS consumption,
        NVL(a.currentstock, 0) AS currentstock,
        NVL(a.facilityindentqty, 0) AS facilityindentqty,
        CASE WHEN ai.chcapprove = 'C' THEN NVL(a.bmoapprovedqty, 0) ELSE 0 END AS bmoapprovedqty,
        CASE WHEN ai.cmhoapprove = 'C' THEN a.cmhoapprovedqty else 0 END AS cmhoapproveqty,
        CASE WHEN ai.dhsapprove = 'C' THEN a.dhsapprovedqty else 0 END AS dhsapproveqty1,
        ROUND(NVL(a.cmhodistqty, 0), 0) AS dhsapproveqty
      FROM masfacilities fm
      INNER JOIN masanualindent ai ON ai.facilityid = fm.facilityid
      INNER JOIN anualindent a ON a.indentid = ai.indentid
      INNER JOIN masfacilitytypes ft ON ft.facilitytypeid = fm.facilitytypeid
      INNER JOIN masitems m ON m.itemid = a.itemid
      LEFT OUTER JOIN masitemgroups g ON m.groupid = g.groupid
      INNER JOIN masitemcategories c ON c.categoryid = m.categoryid
      LEFT OUTER JOIN (
        SELECT tbi.itemid, SUM((tbo.issueqty + NVL(tbo.reconcile_qty, 0)) * NVL(m.unitcount, 1)) AS IssuedQTYNos
        FROM tbindents tb
        INNER JOIN tbindentitems tbi ON tbi.indentid = tb.indentid
        INNER JOIN masitems m ON m.itemid = tbi.itemid
        INNER JOIN tboutwards tbo ON tbo.indentitemid = tbi.indentitemid
        INNER JOIN masaccyearsettings ay ON tb.INDENTDATE BETWEEN ay.startdate AND ay.enddate
        WHERE tb.issuetype = 'NO' AND tb.status = 'C' AND tb.facilityid = :facId
        GROUP BY tbi.itemid
      ) iss ON iss.itemid = a.itemid
      WHERE a.accyrsetid = :fyId
        AND a.facilityid = :facId
      ORDER BY 
        DECODE(m.isedl2021, 'Y', 1, 2),
        DECODE(c.categoryname, 'DRUGS', 1, 'CONSUMABLE AND SURGICAL', 2, 'SURGICALS AND SUTURES', 3, 4),
        g.groupname,
        m.itemname
    `;

    const result = await db.execute(query, { facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (result.rows || []).map((r, idx) => ({
      slNo: idx + 1,
      categoryName: r.CATEGORYNAME || r.categoryname || '',
      edl: r.EDL || r.edl || 'Non EDL',
      itemCode: r.ITEMCODE || r.itemcode || '',
      itemName: r.ITEMNAME || r.itemname || '',
      strength1: r.STRENGTH1 || r.strength1 || '',
      groupName: r.GROUPNAME || r.groupname || '',
      facilityName: r.FACILITYNAME || r.facilityname || '',
      issuedFromWh: Number(r.ISSUEDFROMWH || r.issuedfromwh || 0),
      actualConsumption: Number(r.ACTUALCONSUMPTION || r.actualconsumption || 0),
      projectedConsumption: Number(r.PROJECTEDCONSUMPTION || r.projectedconsumption || 0),
      consumption: Number(r.CONSUMPTION || r.consumption || 0),
      currentStock: Number(r.CURRENTSTOCK || r.currentstock || 0),
      facilityIndentQty: Number(r.FACILITYINDENTQTY || r.facilityindentqty || 0),
      bmoApprovedQty: Number(r.BMOAPPROVEDQTY || r.bmoapprovedqty || 0),
      cmhoApprovedQty: Number(r.CMHOAPPROVEQTY || r.cmhoapproveqty || 0),
      dhsApprovedQty: Number(r.DHSAPPROVEQTY || r.dhsapproveqty || 0)
    }));
  } catch (error) {
    console.error('Error fetching Approved Indent Report:', error);
    throw error;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CMHO Approval Functions (CMHOApprovalMain.aspx & CMHOApproval.aspx)
// ─────────────────────────────────────────────────────────────────────────────

// Resolve a facility ID to its district's CMHO facility ID (facilitytypeid = 353)
async function resolveCmhoFacilityId(usrFacilityId) {
  let facId = Number(usrFacilityId) || 0;
  if (facId <= 0) return facId;

  try {
    const checkSql = `
      SELECT mf.facilityid, mf.facilityname, mf.districtid, mf.facilitytypeid, ft.facilitytypecode
      FROM masfacilities mf
      LEFT JOIN masfacilitytypes ft ON ft.facilitytypeid = mf.facilitytypeid
      WHERE mf.facilityid = :facId
    `;
    const chkRes = await db.execute(checkSql, { facId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if (chkRes.rows && chkRes.rows.length > 0) {
      const facRow = chkRes.rows[0];
      const facName = String(facRow.FACILITYNAME || facRow.facilityname || '').toUpperCase();
      const facType = String(facRow.FACILITYTYPECODE || facRow.facilitytypecode || '').toUpperCase();
      const facTypeId = Number(facRow.FACILITYTYPEID || facRow.facilitytypeid || 0);
      const isCmho = facTypeId === 353 || facType === 'CMHO' || facName.includes('CMHO');
      const distId = Number(facRow.DISTRICTID || facRow.districtid || 0);
      if (!isCmho && distId > 0) {
        const findCmhoSql = `
          SELECT mf.facilityid
          FROM masfacilities mf
          LEFT JOIN masfacilitytypes ft ON ft.facilitytypeid = mf.facilitytypeid
          WHERE mf.districtid = :distId
            AND (mf.facilitytypeid = 353 OR ft.facilitytypecode = 'CMHO' OR UPPER(mf.facilityname) LIKE '%CMHO%')
            AND ROWNUM = 1
        `;
        const cmhoRes = await db.execute(findCmhoSql, { distId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
        if (cmhoRes.rows && cmhoRes.rows.length > 0) {
          facId = Number(cmhoRes.rows[0].FACILITYID || cmhoRes.rows[0].facilityid || facId);
        }
      }
    }
  } catch (chkErr) {
    console.warn('Could not resolve district CMHO facility:', chkErr);
  }
  return facId;
}

// 1. Get Indent Overview list for CMHOApprovalMain.aspx
async function getCmhoApprovalOverview(usrFacilityId, finYearId) {
  try {
    const facId = await resolveCmhoFacilityId(usrFacilityId);
    const fyId = Number(finYearId) || 547;

    const query = `
      SELECT a.indentid AS "nocId",
             a.indentno AS "nocNumber",
             a.CMHODispatchNo AS "dispatchNo",
             TO_CHAR(a.CMHODispatchDate, 'dd-mm-yyyy') AS "dispatchDate",
             TO_CHAR(a.indentdate, 'dd-mm-yyyy') AS "nocDate",
             CASE a.CMHOApprove 
               WHEN 'I' THEN 'Incomplete' 
               WHEN 'S' THEN 'Sent for Approval' 
               WHEN 'C' THEN 'Completed' 
               WHEN 'D' THEN 'Deleted' 
               ELSE 'Incomplete'
             END AS "status",
             a.CMHOApprove AS "cmhoApprove",
             c.AccYear AS "accYear",
             a.facilityID AS "facilityId",
             a.accyrsetid AS "accYrSetId"
      FROM masAnualIndent a
      INNER JOIN masaccyearsettings c ON a.accyrsetid = c.accyrsetid
      WHERE a.accyrsetid = :fyId 
        AND a.facilityID = :facId
      ORDER BY a.indentdate DESC
    `;

    const result = await db.execute(query, { fyId, facId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (result.rows || []).map((r, idx) => ({
      slNo: idx + 1,
      nocId: r.nocId || r.NOCID,
      nocNumber: r.nocNumber || r.NOCNUMBER || '-',
      dispatchNo: r.dispatchNo || r.DISPATCHNO || '-',
      dispatchDate: r.dispatchDate || r.DISPATCHDATE || '-',
      nocDate: r.nocDate || r.NOCDATE || '-',
      status: r.status || r.STATUS || 'Incomplete',
      cmhoApprove: r.cmhoApprove || r.CMHOAPPROVE || null,
      accYear: r.accYear || r.ACCYEAR,
      facilityId: r.facilityId || r.FACILITYID,
      accYrSetId: r.accYrSetId || r.ACCYRSETID
    }));
  } catch (error) {
    console.error('Error in getCmhoApprovalOverview:', error);
    throw error;
  }
}

// 2. Get Drugs list for CMHO Approval (BindItems)
async function getCmhoDrugs(districtId, finYearId) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;

    const query = `
      SELECT m.itemid AS "itemId",
             m.itemcode AS "itemCode",
             m.itemname AS "itemName",
             m.strength1 AS "strength",
             NVL(MAX(mt.categoryname), '') AS "categoryName",
             NVL(MAX(NULLIF(a.rate, 0)), NVL(MAX(vr.singlerate), 0)) AS "rate",
             (m.itemcode || '-' || m.itemname) AS "displayName"
      FROM anualindent a
      INNER JOIN masitems m ON m.itemid = a.itemid
      LEFT OUTER JOIN masitemcategories mt ON mt.categoryid = m.categoryid
      LEFT OUTER JOIN v_itemrate vr ON vr.itemid = m.itemid
      WHERE a.accyrsetid = :fyId 
        AND a.facilityid IN (
          SELECT fm.facilityid 
          FROM masfacilities fm
          LEFT OUTER JOIN (
            SELECT facilityid, status 
            FROM masanualindent 
            WHERE accyrsetid = :fyId
          ) ai ON ai.facilityid = fm.facilityid
          INNER JOIN masfacilitytypes ft ON ft.facilitytypeid = fm.facilitytypeid
          WHERE fm.districtid = :distId 
            AND fm.isactive = 1
            AND ft.facilitytypeid IN (369, 352, 353, 354, 356, 357, 358, 365, 381)
        )
      GROUP BY m.itemid, m.itemcode, m.itemname, m.strength1
      ORDER BY (m.itemcode || '-' || m.itemname)
    `;

    const result = await db.execute(query, { fyId, distId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (result.rows || []).map(r => ({
      itemId: r.itemId || r.ITEMID,
      itemCode: r.itemCode || r.ITEMCODE,
      itemName: r.itemName || r.ITEMNAME,
      strength: r.strength || r.STRENGTH || '',
      categoryName: r.categoryName || r.CATEGORYNAME || '',
      rate: Number(r.rate ?? r.RATE ?? 0),
      displayName: r.displayName || r.DISPLAYNAME
    }));
  } catch (error) {
    console.error('Error fetching CMHO drugs:', error);
    throw error;
  }
}

// 3. Get category aggregate data for a selected drug in CMHO Approval (PopulateData)
async function getCmhoItemApprovalData(districtId, finYearId, itemId, usrFacilityId) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;
    const itmId = Number(itemId) || 0;
    const facId = await resolveCmhoFacilityId(usrFacilityId);

    const query = `
      SELECT 1 AS SlNo,
             MAX(NVL(rate, 0)) AS "rate",
             ROUND(NVL(SUM(cmhoapprovedqty), 0), 0) AS "cmhoApprovedQty",
             ROUND(NVL(SUM(BMOapr), 0), 0) AS "bmoApr",
             ROUND(NVL(SUM(BMOCunsomeQty), 0), 0) AS "bmoConsumeQty",
             ROUND(NVL(SUM(BMOCURRENTSTOCK), 0), 0) AS "bmoCurrentStock",
             ROUND(NVL(SUM(DHSapr), 0), 0) AS "dhsApr",
             ROUND(NVL(SUM(DHSCunsomeQty), 0), 0) AS "dhsConsumeQty",
             ROUND(NVL(SUM(DHSCURRENTSTOCK), 0), 0) AS "dhsCurrentStock",
             ROUND(NVL(SUM(CMHOapr), 0), 0) AS "cmhoApr",
             ROUND(NVL(SUM(CMHOCunsomeQty), 0), 0) AS "cmhoConsumeQty",
             ROUND(NVL(SUM(CMHOCURRENTSTOCK), 0), 0) AS "cmhoCurrentStock",
             ROUND(NVL(SUM(CHapr), 0), 0) AS "chApr",
             ROUND(NVL(SUM(CHCunsomeQty), 0), 0) AS "chConsumeQty",
             ROUND(NVL(SUM(CHCURRENTSTOCK), 0), 0) AS "chCurrentStock",
             ROUND(NVL(SUM(UPHCapr), 0), 0) AS "uphcApr",
             ROUND(NVL(SUM(UPHCCunsomeQty), 0), 0) AS "uphcConsumeQty",
             ROUND(NVL(SUM(UPHCCURRENTSTOCK), 0), 0) AS "uphcCurrentStock",
             ROUND(NVL(SUM(UHWCapr), 0), 0) AS "uhwcApr",
             ROUND(NVL(SUM(UHWCCunsomeQty), 0), 0) AS "uhwcConsumeQty",
             ROUND(NVL(SUM(UHWCCURRENTSTOCK), 0), 0) AS "uhwcCurrentStock"
      FROM (
        SELECT MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               NVL(SUM(a.BMOApprovedQty),0) BMOapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) BMOCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masAnualindent ai ON ai.indentid=a.indentid 
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid 
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid 
        WHERE ai.chcapprove='C' AND mf.districtid = :distId AND a.itemid = :itmId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (356,358)
        
        UNION ALL
        
        SELECT MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) DHSapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) DHSCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid 
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid 
        WHERE a.status='C' AND mf.districtid = :distId AND a.itemid = :itmId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (352)
        
        UNION ALL
        
        SELECT MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) CMHOapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) CMHOCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid 
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid 
        WHERE a.status='C' AND mf.districtid = :distId AND a.itemid = :itmId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (353)
        
        UNION ALL
        
        SELECT MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) CHapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) CHCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid 
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid 
        WHERE a.status='C' AND mf.districtid = :distId AND a.itemid = :itmId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (365)
        
        UNION ALL
        
        SELECT MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) UPHCapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) UPHCCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid 
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid 
        WHERE a.status='C' AND mf.districtid = :distId AND a.itemid = :itmId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (369)
        
        UNION ALL
        
        SELECT MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) UHWCapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) UHWCCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid 
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid 
        WHERE a.status='C' AND mf.districtid = :distId AND a.itemid = :itmId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (381)
      )
    `;

    const result = await db.execute(query, { distId, itmId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    const row = result.rows && result.rows.length > 0 ? result.rows[0] : {};

    // Get remarks (matches GetCMHORemarks: nvl(remarks, '-') when row exists, '' when no row)
    let remarks = '';
    const remQuery = `SELECT NVL(remarks, '-') AS remarks FROM annualindentremark WHERE accyrsetid = :fyId AND itemid = :itmId AND facilityid = :facId`;
    const remRes = await db.execute(remQuery, { fyId, itmId, facId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }).catch(() => ({ rows: [] }));
    if (remRes.rows && remRes.rows.length > 0) {
      remarks = remRes.rows[0].REMARKS || remRes.rows[0].remarks || '-';
    }

    // Get individual facilities list for this drug
    const facQuery = `
      SELECT a.anualindentid AS "anualIndentId",
             a.facilityid AS "facilityId",
             mf.facilityname AS "facilityName",
             mf.facilitytypeid AS "facilityTypeId",
             NVL(a.facilityindentqty, 0) AS "facilityIndentQty",
             NVL(a.bmoapprovedqty, 0) AS "bmoApprovedQty",
             NVL(a.cmhoapprovedqty, 0) AS "cmhoApprovedQty",
             NVL(a.projectedconsumption, 0) AS "consumption",
             NVL(a.currentstock, 0) AS "currentStock"
      FROM anualindent a
      INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid
      WHERE a.accyrsetid = :fyId 
        AND a.itemid = :itmId 
        AND mf.districtid = :distId
      ORDER BY mf.facilityname
    `;
    const facRes = await db.execute(facQuery, { fyId, itmId, distId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }).catch(() => ({ rows: [] }));
    const itemRes = await db.execute(
      `SELECT m.itemcode AS "itemCode", m.itemname AS "itemName", m.strength1 AS "strength",
              NVL(mt.categoryname, '') AS "categoryName",
              NVL(vr.singlerate, 0) AS "rate"
       FROM masitems m
       LEFT OUTER JOIN masitemcategories mt ON mt.categoryid = m.categoryid
       LEFT OUTER JOIN v_itemrate vr ON vr.itemid = m.itemid
       WHERE m.itemid = :itmId`,
      { itmId },
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    ).catch(() => ({ rows: [] }));
    const itemMetaRow = itemRes.rows?.[0] || {};
    const resolvedRate = Number(row.rate || row.RATE || 0) > 0
      ? Number(row.rate || row.RATE || 0)
      : Number(itemMetaRow.rate || itemMetaRow.RATE || 0);

    return {
      itemMeta: {
        itemCode: itemMetaRow.itemCode || itemMetaRow.ITEMCODE || '',
        itemName: itemMetaRow.itemName || itemMetaRow.ITEMNAME || '',
        strength: itemMetaRow.strength || itemMetaRow.STRENGTH || '',
        categoryName: itemMetaRow.categoryName || itemMetaRow.CATEGORYNAME || '',
        rate: resolvedRate
      },
      categoryData: {
        rate: resolvedRate,
        bmoApr: Number(row.bmoApr || 0),
        bmoConsumeQty: Number(row.bmoConsumeQty || 0),
        bmoCurrentStock: Number(row.bmoCurrentStock || 0),
        uphcApr: Number(row.uphcApr || 0),
        uphcConsumeQty: Number(row.uphcConsumeQty || 0),
        uphcCurrentStock: Number(row.uphcCurrentStock || 0),
        dhsApr: Number(row.dhsApr || 0),
        dhsConsumeQty: Number(row.dhsConsumeQty || 0),
        dhsCurrentStock: Number(row.dhsCurrentStock || 0),
        cmhoApr: Number(row.cmhoApr || 0),
        cmhoConsumeQty: Number(row.cmhoConsumeQty || 0),
        cmhoCurrentStock: Number(row.cmhoCurrentStock || 0),
        chApr: Number(row.chApr || 0),
        chConsumeQty: Number(row.chConsumeQty || 0),
        chCurrentStock: Number(row.chCurrentStock || 0),
        uhwcApr: Number(row.uhwcApr || 0),
        uhwcConsumeQty: Number(row.uhwcConsumeQty || 0),
        uhwcCurrentStock: Number(row.uhwcCurrentStock || 0),
        cmhoApprovedQty: Number(row.cmhoApprovedQty || 0),
        remarks
      },
      facilityList: (facRes.rows || []).map(f => ({
        anualIndentId: f.anualIndentId,
        facilityId: f.facilityId,
        facilityName: f.facilityName,
        facilityTypeId: f.facilityTypeId,
        facilityIndentQty: f.facilityIndentQty,
        bmoApprovedQty: f.bmoApprovedQty,
        cmhoApprovedQty: f.cmhoApprovedQty,
        consumption: f.consumption,
        currentStock: f.currentStock
      }))
    };
  } catch (error) {
    console.error('Error in getCmhoItemApprovalData:', error);
    throw error;
  }
}

// 3b. Get category aggregate data for ALL drugs in CMHO Approval
async function getCmhoAllItemsApprovalData(districtId, finYearId, usrFacilityId) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;
    const facId = await resolveCmhoFacilityId(usrFacilityId);

    const query = `
      SELECT m.itemid AS "itemId",
             m.itemcode AS "itemCode",
             m.itemname AS "itemName",
             m.strength1 AS "strength",
             NVL(MAX(mt.categoryname), '') AS "categoryName",
             CASE
               WHEN MAX(NVL(x.rate, 0)) > 0 THEN MAX(NVL(x.rate, 0))
               ELSE NVL(MAX(vr.singlerate), 0)
             END AS "rate",
             ROUND(NVL(SUM(cmhoapprovedqty), 0), 0) AS "cmhoApprovedQty",
             ROUND(NVL(SUM(BMOapr), 0), 0) AS "bmoApr",
             ROUND(NVL(SUM(BMOCunsomeQty), 0), 0) AS "bmoConsumeQty",
             ROUND(NVL(SUM(BMOCURRENTSTOCK), 0), 0) AS "bmoCurrentStock",
             ROUND(NVL(SUM(DHSapr), 0), 0) AS "dhsApr",
             ROUND(NVL(SUM(DHSCunsomeQty), 0), 0) AS "dhsConsumeQty",
             ROUND(NVL(SUM(DHSCURRENTSTOCK), 0), 0) AS "dhsCurrentStock",
             ROUND(NVL(SUM(CMHOapr), 0), 0) AS "cmhoApr",
             ROUND(NVL(SUM(CMHOCunsomeQty), 0), 0) AS "cmhoConsumeQty",
             ROUND(NVL(SUM(CMHOCURRENTSTOCK), 0), 0) AS "cmhoCurrentStock",
             ROUND(NVL(SUM(CHapr), 0), 0) AS "chApr",
             ROUND(NVL(SUM(CHCunsomeQty), 0), 0) AS "chConsumeQty",
             ROUND(NVL(SUM(CHCURRENTSTOCK), 0), 0) AS "chCurrentStock",
             ROUND(NVL(SUM(UPHCapr), 0), 0) AS "uphcApr",
             ROUND(NVL(SUM(UPHCCunsomeQty), 0), 0) AS "uphcConsumeQty",
             ROUND(NVL(SUM(UPHCCURRENTSTOCK), 0), 0) AS "uphcCurrentStock",
             ROUND(NVL(SUM(UHWCapr), 0), 0) AS "uhwcApr",
             ROUND(NVL(SUM(UHWCCunsomeQty), 0), 0) AS "uhwcConsumeQty",
             ROUND(NVL(SUM(UHWCCURRENTSTOCK), 0), 0) AS "uhwcCurrentStock",
             MAX(NVL(rem.remarks, '')) AS "remarks"
      FROM (
        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               NVL(SUM(a.BMOApprovedQty),0) BMOapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) BMOCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a
        INNER JOIN masAnualindent ai ON ai.indentid=a.indentid
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid
        WHERE ai.chcapprove='C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (356,358)
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) DHSapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) DHSCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid
        WHERE a.status='C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (352)
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) CMHOapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) CMHOCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid
        WHERE a.status='C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (353)
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) CHapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) CHCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid
        WHERE a.status='C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (365)
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) UPHCapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) UPHCCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) UPHCCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid
        WHERE a.status='C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (369)
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty,
               0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY),0) UHWCapr,
               NVL(SUM(a.PROJECTEDCONSUMPTION),0) UHWCCunsomeQty,
               NVL(SUM(a.CURRENTSTOCK),0) UHWCCURRENTSTOCK
        FROM Anualindent a
        INNER JOIN masfacilities mf ON mf.facilityid=a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid=mf.facilitytypeid
        WHERE a.status='C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (381)
        GROUP BY a.itemid
      ) x
      INNER JOIN masitems m ON m.itemid = x.itemid
      LEFT OUTER JOIN masitemcategories mt ON mt.categoryid = m.categoryid
      LEFT OUTER JOIN v_itemrate vr ON vr.itemid = m.itemid
      LEFT OUTER JOIN (
        SELECT itemid, MAX(NVL(remarks, '')) AS remarks
        FROM annualindentremark
        WHERE accyrsetid = :fyId AND facilityid = :facId
        GROUP BY itemid
      ) rem ON rem.itemid = m.itemid
      GROUP BY m.itemid, m.itemcode, m.itemname, m.strength1
      ORDER BY
        CASE
          WHEN MAX(mt.mcid) = 1 OR MAX(m.categoryid) = 52 THEN 1
          WHEN MAX(mt.mcid) = 2 OR MAX(m.categoryid) IN (53, 54, 55, 56, 63, 65, 66) THEN 2
          ELSE 3
        END,
        NVL(MAX(mt.categoryname), ''),
        (m.itemcode || '-' || m.itemname)
    `;

    const result = await db.execute(query, { distId, fyId, facId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (result.rows || []).map((row) => ({
      itemId: row.itemId || row.ITEMID,
      itemCode: row.itemCode || row.ITEMCODE || '',
      itemName: row.itemName || row.ITEMNAME || '',
      strength: row.strength || row.STRENGTH || '',
      categoryName: row.categoryName || row.CATEGORYNAME || '',
      rate: Number(row.rate ?? row.RATE ?? 0),
      categoryData: {
        rate: Number(row.rate ?? row.RATE ?? 0),
        bmoApr: Number(row.bmoApr || 0),
        bmoConsumeQty: Number(row.bmoConsumeQty || 0),
        bmoCurrentStock: Number(row.bmoCurrentStock || 0),
        uphcApr: Number(row.uphcApr || 0),
        uphcConsumeQty: Number(row.uphcConsumeQty || 0),
        uphcCurrentStock: Number(row.uphcCurrentStock || 0),
        dhsApr: Number(row.dhsApr || 0),
        dhsConsumeQty: Number(row.dhsConsumeQty || 0),
        dhsCurrentStock: Number(row.dhsCurrentStock || 0),
        cmhoApr: Number(row.cmhoApr || 0),
        cmhoConsumeQty: Number(row.cmhoConsumeQty || 0),
        cmhoCurrentStock: Number(row.cmhoCurrentStock || 0),
        chApr: Number(row.chApr || 0),
        chConsumeQty: Number(row.chConsumeQty || 0),
        chCurrentStock: Number(row.chCurrentStock || 0),
        uhwcApr: Number(row.uhwcApr || 0),
        uhwcConsumeQty: Number(row.uhwcConsumeQty || 0),
        uhwcCurrentStock: Number(row.uhwcCurrentStock || 0),
        cmhoApprovedQty: Number(row.cmhoApprovedQty || 0),
        remarks: row.remarks || ''
      }
    }));
  } catch (error) {
    console.error('Error in getCmhoAllItemsApprovalData:', error);
    throw error;
  }
}

// 4. Core helper to save CMHO Approved Quantity for an Item
async function approveCmhoItemCore(distId, fyId, itmId, facId, approveQty, remarks) {
  const mApproveQty = Number(approveQty) || 0;

  // Fetch only forwarded/approved rows matching PopulateData eligibility
  const strQuery1 = `
    SELECT a.anualindentid, a.facilityid, 
           NVL(a.facilityindentqty,0) AS facilityindentqty, 
           NVL(a.bmoapprovedqty,0) AS bmoapprovedqty, 
           mf.facilitytypeid 
    FROM anualindent a 
    INNER JOIN masAnualindent ai ON ai.indentid = a.indentid
    INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid   
    WHERE a.accyrsetid = :fyId 
      AND a.itemid = :itmId 
      AND mf.districtid = :distId
      AND (
        (mf.facilitytypeid IN (356, 358) AND ai.chcapprove = 'C')
        OR (mf.facilitytypeid IN (352, 353, 365, 369, 381) AND a.status = 'C')
      )
  `;

  const dt = await db.execute(strQuery1, { fyId, itmId, distId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  const rows = dt.rows || [];

  if (rows.length > 0) {
    let totalIndentQty = 0;
    for (const r of rows) {
      const ftId = String(r.FACILITYTYPEID || r.facilitytypeid);
      if (ftId === '358' || ftId === '356') {
        totalIndentQty += Number(r.BMOAPPROVEDQTY || r.bmoapprovedqty || 0);
      } else {
        totalIndentQty += Number(r.FACILITYINDENTQTY || r.facilityindentqty || 0);
      }
    }

    for (const r of rows) {
      const ftId = String(r.FACILITYTYPEID || r.facilitytypeid);
      const anualIndentId = r.ANUALINDENTID || r.anualindentid;
      const baseQty = (ftId === '358' || ftId === '356')
        ? Number(r.BMOAPPROVEDQTY || r.bmoapprovedqty || 0)
        : Number(r.FACILITYINDENTQTY || r.facilityindentqty || 0);

      const allocatedQty = totalIndentQty > 0
        ? Math.round((baseQty * mApproveQty) / totalIndentQty)
        : 0;

      const updateSql = `
        UPDATE anualindent 
        SET cmhoapprovedqty = :allocatedQty, cmhoaprstatus = 'C' 
        WHERE anualindentid = :anualIndentId
      `;
      await db.execute(updateSql, { allocatedQty, anualIndentId }, { autoCommit: true });
    }

    const delRemSql = `DELETE FROM annualindentremark WHERE accyrsetid = :fyId AND itemid = :itmId AND facilityid = :facId`;
    await db.execute(delRemSql, { fyId, itmId, facId }, { autoCommit: true }).catch(() => null);

    const cleanRemarks = remarks !== undefined && remarks !== null ? String(remarks).trim() : '';
    const insRemSql = `
      INSERT INTO annualindentremark (itemid, facilityid, remarks, accyrsetid) 
      VALUES (:itmId, :facId, :remarks, :fyId)
    `;
    await db.execute(insRemSql, { itmId, facId, remarks: cleanRemarks || null, fyId }, { autoCommit: true }).catch(() => null);
  }

  return rows.length;
}

// 4. Save CMHO Approved Quantity for an Item (proportionately distributes across district facilities)
async function approveCmhoItem(districtId, finYearId, itemId, usrFacilityId, approveQty, remarks) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;
    const itmId = Number(itemId) || 0;
    const facId = await resolveCmhoFacilityId(usrFacilityId);
    const count = await approveCmhoItemCore(distId, fyId, itmId, facId, approveQty, remarks);
    return { success: true, count };
  } catch (error) {
    console.error('Error approving CMHO item:', error);
    throw error;
  }
}

// 4b. Bulk Save CMHO Approved Quantities for multiple selected items
async function approveCmhoItemsBulk(districtId, finYearId, usrFacilityId, items) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;
    const facId = await resolveCmhoFacilityId(usrFacilityId);
    let savedCount = 0;

    for (const item of items) {
      const itmId = Number(item.itemId) || 0;
      if (itmId <= 0) continue;
      await approveCmhoItemCore(distId, fyId, itmId, facId, item.approveQty, item.remarks);
      savedCount++;
    }

    return { success: true, savedCount };
  } catch (error) {
    console.error('Error bulk approving CMHO items:', error);
    throw error;
  }
}

// 5. Get Dispatch Details (BindDispatch)
async function getCmhoDispatchDetails(usrFacilityId, finYearId) {
  try {
    const facId = await resolveCmhoFacilityId(usrFacilityId);
    const fyId = Number(finYearId) || 547;

    const query = `
      SELECT CMHODispatchNo AS "dispatchNo",
             TO_CHAR(CMHODispatchDate, 'dd-mm-yyyy') AS "dispatchDate",
             CMHOApprove AS "cmhoApprove"
      FROM masAnualIndent 
      WHERE facilityID = :facId 
        AND accyrsetid = :fyId
    `;

    const res = await db.execute(query, { facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if (res.rows && res.rows.length > 0) {
      return {
        dispatchNo: res.rows[0].dispatchNo || res.rows[0].DISPATCHNO || '',
        dispatchDate: res.rows[0].dispatchDate || res.rows[0].DISPATCHDATE || '',
        cmhoApprove: res.rows[0].cmhoApprove || res.rows[0].CMHOAPPROVE || null,
        isFrozen: (res.rows[0].cmhoApprove || res.rows[0].CMHOAPPROVE) === 'C'
      };
    }
    return { dispatchNo: '', dispatchDate: '', cmhoApprove: null, isFrozen: false };
  } catch (error) {
    console.error('Error in getCmhoDispatchDetails:', error);
    return { dispatchNo: '', dispatchDate: '', cmhoApprove: null, isFrozen: false };
  }
}

// 6. Save Dispatch Details (btnsave_Click)
async function saveCmhoDispatchDetails(usrFacilityId, finYearId, dispatchNo, dispatchDate) {
  try {
    const facId = await resolveCmhoFacilityId(usrFacilityId);
    const fyId = Number(finYearId) || 547;
    const cleanDate = String(dispatchDate || '').trim();

    let dateExpr = 'NULL';
    const binds = { dispatchNo: String(dispatchNo || '').trim(), fyId, facId };
    if (cleanDate) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
        dateExpr = `TO_DATE(:dispatchDate, 'YYYY-MM-DD')`;
      } else {
        dateExpr = `TO_DATE(:dispatchDate, 'DD-MM-YYYY')`;
      }
      binds.dispatchDate = cleanDate;
    }

    const query = `
      UPDATE masAnualIndent 
      SET CMHODispatchNo = :dispatchNo,
          CMHODispatchDate = ${dateExpr}
      WHERE accyrsetid = :fyId 
        AND facilityID = :facId
    `;

    await db.execute(query, binds, { autoCommit: true });
    return { success: true };
  } catch (error) {
    console.error('Error in saveCmhoDispatchDetails:', error);
    throw error;
  }
}

// 7. Freeze CMHO Approval (btnFreeze_Click with Getallapprove & GetallapprovedItem checks)
async function freezeCmhoApproval(districtId, finYearId, usrFacilityId) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;
    const facId = await resolveCmhoFacilityId(usrFacilityId);

    // Check 1: All CHC-linked facilities in district must have chcapprove = 'C'
    const pendingFacSql = `
      SELECT facilityid, facilityname
      FROM masfacilities
      WHERE facilitytypeid NOT IN (352, 353, 355, 365, 369, 371, 372, 364, 368, 373, 381)
        AND chcfacilityid IS NOT NULL
        AND isactive = 1
        AND facilityid NOT IN (:facId)
        AND districtid = :distId
        AND facilityid NOT IN (
          SELECT a.facilityid
          FROM masAnualindent a
          INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid
          WHERE a.chcapprove = 'C'
            AND a.accyrsetid = :fyId
            AND mf.facilitytypeid NOT IN (352, 353, 355, 365, 369, 371, 372, 364, 368, 373, 381)
            AND mf.districtid = :distId
        )
    `;
    const pendingFacRes = await db.execute(pendingFacSql, { facId, distId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if (pendingFacRes.rows && pendingFacRes.rows.length > 0) {
      const names = pendingFacRes.rows.map(r => r.FACILITYNAME || r.facilityname).filter(Boolean).join(', ');
      return {
        success: false,
        message: `${names} - This Facility Is not Forwarded`
      };
    }

    // Check 2: All forwarded items with bmoapprovedqty > 0 must have CMHOAPRStatus = 'C'
    const pendingItemSql = `
      SELECT DISTINCT a.itemcode
      FROM Anualindent a
      INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid
      WHERE mf.districtid = :distId
        AND mf.facilityid NOT IN (:facId)
        AND a.status = 'C'
        AND a.bmoapprovedqty > 0
        AND a.accyrsetid = :fyId
        AND a.itemid NOT IN (
          SELECT a2.itemid
          FROM Anualindent a2
          INNER JOIN masfacilities mf2 ON mf2.facilityid = a2.facilityid
          WHERE mf2.districtid = :distId
            AND a2.bmoapprovedqty > 0
            AND a2.status = 'C'
            AND a2.accyrsetid = :fyId
            AND mf2.facilityid NOT IN (:facId)
            AND a2.CMHOAPRStatus = 'C'
        )
    `;
    const pendingItemRes = await db.execute(pendingItemSql, { distId, facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    if (pendingItemRes.rows && pendingItemRes.rows.length > 0) {
      const codes = pendingItemRes.rows.map(r => r.ITEMCODE || r.itemcode).filter(Boolean).join(', ');
      return {
        success: false,
        message: `${codes} - This Item Is not Approved`
      };
    }

    const query = `
      UPDATE masAnualindent 
      SET CMHOApprove = 'C' 
      WHERE accyrsetid = :fyId 
        AND facilityid IN (
          SELECT fm.facilityid 
          FROM masfacilities fm 
          WHERE fm.districtid = :distId 
            AND fm.facilitytypeid NOT IN (371, 364, 372)
        )
    `;

    const result = await db.execute(query, { fyId, distId }, { autoCommit: true });
    return { success: true, updated: result.rowsAffected || 0 };
  } catch (error) {
    console.error('Error in freezeCmhoApproval:', error);
    throw error;
  }
}

// 8. Summary CMHO Approval Report (matches SummaryCMHOApprovalReport.aspx)
async function getCmhoSummaryReport(districtId, usrFacilityId, finYearId) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;

    const query = `
      SELECT 0 AS SlNo,
             m.itemid AS "itemId",
             m.itemcode AS "itemCode",
             m.itemname AS "itemName",
             NVL(MAX(mt.categoryname), '') AS "categoryName",
             CASE
               WHEN MAX(NVL(x.rate, 0)) > 0 THEN MAX(NVL(x.rate, 0))
               ELSE NVL(MAX(vr.singlerate), 0)
             END AS "rate",
             NVL(SUM(cmhoapprovedqty), 0) AS "cmhoApprovedQty",
             SUM(BMOapr) AS "bmoApr",
             SUM(BMOCunsomeQty) AS "bmoConsumeQty",
             SUM(BMOCURRENTSTOCK) AS "bmoCurrentStock",
             SUM(DHSapr) AS "dhsApr",
             SUM(DHSCunsomeQty) AS "dhsConsumeQty",
             SUM(DHSCURRENTSTOCK) AS "dhsCurrentStock",
             SUM(CMHOapr) AS "cmhoApr",
             SUM(CMHOCunsomeQty) AS "cmhoConsumeQty",
             SUM(CMHOCURRENTSTOCK) AS "cmhoCurrentStock",
             SUM(CHapr) AS "chApr",
             SUM(CHCunsomeQty) AS "chConsumeQty",
             SUM(CHCURRENTSTOCK) AS "chCurrentStock",
             SUM(UHWCapr) AS "uhwcApr",
             SUM(UHWCCunsomeQty) AS "uhwcConsumeQty",
             SUM(UHWCCURRENTSTOCK) AS "uhwcCurrentStock",
             SUM(UPHCapr) AS "uphcApr",
             SUM(UPHCCunsomeQty) AS "uphcConsumeQty",
             SUM(UPHCCURRENTSTOCK) AS "uphcCurrentStock"
      FROM (
        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty, NVL(SUM(a.BMOApprovedQty), 0) BMOapr, NVL(SUM(a.PROJECTEDCONSUMPTION), 0) BMOCunsomeQty, NVL(SUM(a.CURRENTSTOCK), 0) BMOCURRENTSTOCK,
               0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK, 0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK, 0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK, 0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK,
               0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a  
        INNER JOIN masAnualindent ai ON ai.indentid = a.indentid 
        INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid = mf.facilitytypeid
        WHERE ai.chcapprove = 'C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (356, 358) 
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty, 0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY), 0) UPHCapr, NVL(SUM(a.PROJECTEDCONSUMPTION), 0) UPHCCunsomeQty, NVL(SUM(a.CURRENTSTOCK), 0) UPHCCURRENTSTOCK, 
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK, 0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK, 0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK, 0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid 
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid = mf.facilitytypeid
        WHERE a.status = 'C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (369) 
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty, 0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK, 0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK, 
               NVL(SUM(a.FACILITYINDENTQTY), 0) DHSapr, NVL(SUM(a.PROJECTEDCONSUMPTION), 0) DHSCunsomeQty, NVL(SUM(a.CURRENTSTOCK), 0) DHSCURRENTSTOCK, 
               0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK, 0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK, 0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid = mf.facilitytypeid
        WHERE a.status = 'C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (352) 
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty, 0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK, 0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK, 0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY), 0) CMHOapr, NVL(SUM(a.PROJECTEDCONSUMPTION), 0) CMHOCunsomeQty, NVL(SUM(a.CURRENTSTOCK), 0) CMHOCURRENTSTOCK, 
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK, 0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid = mf.facilitytypeid
        WHERE a.status = 'C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (353) 
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty, 0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK, 0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK, 0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               NVL(SUM(a.FACILITYINDENTQTY), 0) CHapr, NVL(SUM(a.PROJECTEDCONSUMPTION), 0) CHCunsomeQty, NVL(SUM(a.CURRENTSTOCK), 0) CHCURRENTSTOCK, 0 UHWCapr, 0 UHWCCunsomeQty, 0 UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid = mf.facilitytypeid
        WHERE a.status = 'C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (365) 
        GROUP BY a.itemid

        UNION ALL

        SELECT a.itemid, MAX(NVL(a.rate, 0)) rate, SUM(a.cmhoapprovedqty) cmhoapprovedqty, 0 BMOapr, 0 BMOCunsomeQty, 0 BMOCURRENTSTOCK, 0 UPHCapr, 0 UPHCCunsomeQty, 0 UPHCCURRENTSTOCK,
               0 DHSapr, 0 DHSCunsomeQty, 0 DHSCURRENTSTOCK, 0 CMHOapr, 0 CMHOCunsomeQty, 0 CMHOCURRENTSTOCK,
               0 CHapr, 0 CHCunsomeQty, 0 CHCURRENTSTOCK, NVL(SUM(a.FACILITYINDENTQTY), 0) UHWCapr, NVL(SUM(a.PROJECTEDCONSUMPTION), 0) UHWCCunsomeQty, NVL(SUM(a.CURRENTSTOCK), 0) UHWCCURRENTSTOCK
        FROM Anualindent a 
        INNER JOIN masfacilities mf ON mf.facilityid = a.facilityid
        INNER JOIN masfacilitytypes ms ON ms.facilitytypeid = mf.facilitytypeid
        WHERE a.status = 'C' AND mf.districtid = :distId AND a.accyrsetid = :fyId AND ms.facilitytypeid IN (381) 
        GROUP BY a.itemid
      ) x 
      INNER JOIN masitems m ON m.itemid = x.itemid
      LEFT OUTER JOIN masitemcategories mt ON mt.categoryid = m.categoryid
      LEFT OUTER JOIN v_itemrate vr ON vr.itemid = m.itemid
      GROUP BY m.itemid, m.itemcode, m.itemname 
      ORDER BY
        CASE
          WHEN MAX(mt.mcid) = 1 OR MAX(m.categoryid) = 52 THEN 1
          WHEN MAX(mt.mcid) = 2 OR MAX(m.categoryid) IN (53, 54, 55, 56, 63, 65, 66) THEN 2
          ELSE 3
        END,
        NVL(MAX(mt.categoryname), ''),
        m.itemcode,
        m.itemname
    `;

    const res = await db.execute(query, { distId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (res.rows || []).map((r, idx) => {
      const rate = Number(r.rate ?? r.RATE ?? 0);
      const cmhoApprovedQty = Number(r.cmhoApprovedQty || 0);
      return {
        slNo: idx + 1,
        itemId: r.itemId,
        itemCode: r.itemCode,
        itemName: r.itemName,
        categoryName: r.categoryName || r.CATEGORYNAME || '',
        rate,
        cmhoApprovedQty,
        cmhoApprovedValue: Number((cmhoApprovedQty * rate).toFixed(2)),
        bmoApr: r.bmoApr || 0,
        bmoConsumeQty: r.bmoConsumeQty || 0,
        bmoCurrentStock: r.bmoCurrentStock || 0,
        uphcApr: r.uphcApr || 0,
        uphcConsumeQty: r.uphcConsumeQty || 0,
        uphcCurrentStock: r.uphcCurrentStock || 0,
        dhsApr: r.dhsApr || 0,
        dhsConsumeQty: r.dhsConsumeQty || 0,
        dhsCurrentStock: r.dhsCurrentStock || 0,
        cmhoApr: r.cmhoApr || 0,
        cmhoConsumeQty: r.cmhoConsumeQty || 0,
        cmhoCurrentStock: r.cmhoCurrentStock || 0,
        chApr: r.chApr || 0,
        chConsumeQty: r.chConsumeQty || 0,
        chCurrentStock: r.chCurrentStock || 0,
        uhwcApr: r.uhwcApr || 0,
        uhwcConsumeQty: r.uhwcConsumeQty || 0,
        uhwcCurrentStock: r.uhwcCurrentStock || 0
      };
    });
  } catch (error) {
    console.error('Error in getCmhoSummaryReport:', error);
    return [];
  }
}

/**
 * Fetch distinct Item Code/Name and Facility Name filter options for
 * CMHO Preapproval Report for a district and financial year.
 */
async function getCmhoPreapprovalFilterOptions(districtId, finYearId) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;

    const itemQuery = `
      SELECT DISTINCT m.itemcode, m.itemname
      FROM anualindent a
      INNER JOIN masanualindent ma ON ma.indentid = a.indentid
      INNER JOIN masitems m ON m.itemid = a.itemid
      INNER JOIN masfacilities f ON f.facilityid = a.facilityid
      INNER JOIN masfacilitytypes mft ON mft.facilitytypeid = f.facilitytypeid
      WHERE f.districtid = :distId
        AND mft.hodid = 2
        AND ma.accyrsetid = :fyId
      ORDER BY m.itemcode, m.itemname
    `;

    const facilityQuery = `
      SELECT DISTINCT f.facilityname
      FROM anualindent a
      INNER JOIN masanualindent ma ON ma.indentid = a.indentid
      INNER JOIN masfacilities f ON f.facilityid = a.facilityid
      INNER JOIN masfacilitytypes mft ON mft.facilitytypeid = f.facilitytypeid
      WHERE f.districtid = :distId
        AND mft.hodid = 2
        AND ma.accyrsetid = :fyId
      ORDER BY f.facilityname
    `;

    const [itemRes, facRes] = await Promise.all([
      db.execute(itemQuery, { distId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }),
      db.execute(facilityQuery, { distId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT })
    ]);

    const items = (itemRes.rows || [])
      .map((r) => ({
        itemCode: String(r.ITEMCODE ?? r.itemcode ?? '').trim(),
        itemName: String(r.ITEMNAME ?? r.itemname ?? '').trim()
      }))
      .filter((x) => x.itemCode || x.itemName);

    const facilities = (facRes.rows || [])
      .map((r) => String(r.FACILITYNAME ?? r.facilityname ?? '').trim())
      .filter(Boolean);

    return { items, facilities };
  } catch (error) {
    console.error('Error fetching CMHO Preapproval filter options:', error);
    throw error;
  }
}

/**
 * Fetch paginated CMHO Preapproval Report rows for a district and financial year
 * (DetailCMHOAprovalItemStatus.aspx.cs).
 */
async function getCmhoPreapprovalReport(districtId, finYearId, options = {}) {
  try {
    const distId = Number(districtId) || 0;
    const fyId = Number(finYearId) || 547;
    const all = options.all === true;
    const page = Math.max(1, Number(options.page) || 1);
    const limit = all ? null : Math.min(200, Math.max(1, Number(options.limit) || 50));
    const offset = all ? 0 : (page - 1) * limit;
    const itemCode = options.itemCode ? String(options.itemCode).trim() : '';
    const facilityName = options.facilityName ? String(options.facilityName).trim() : '';

    const binds = { distId, fyId };
    let filterSql = '';

    if (itemCode) {
      filterSql += ` AND m.itemcode = :itemCode`;
      binds.itemCode = itemCode;
    }
    if (facilityName) {
      filterSql += ` AND f.facilityname = :facilityName`;
      binds.facilityName = facilityName;
    }

    let query = `
      SELECT 0 AS SlNo,
             m.itemcode,
             m.itemname,
             m.strength1 AS strength,
             f.facilityname,
             a.facilityindentqty,
             a.consumption,
             a.currentstock,
             NVL(a.bmoapprovedqty, 0) AS bmoapprovedqty,
             NVL(TO_CHAR(cmhoapprovedqty), '-') AS cmhoapprovedqty,
             COUNT(*) OVER() AS total_count,
             SUM(NVL(a.facilityindentqty, 0)) OVER() AS total_fac_indent_qty,
             SUM(NVL(a.bmoapprovedqty, 0)) OVER() AS total_bmo_approved_qty,
             SUM(NVL(a.cmhoapprovedqty, 0)) OVER() AS total_cmho_approved_qty
      FROM anualindent a
      INNER JOIN masanualindent ma ON ma.indentid = a.indentid
      INNER JOIN masitems m ON m.itemid = a.itemid
      INNER JOIN masfacilities f ON f.facilityid = a.facilityid
      INNER JOIN masfacilitytypes mft ON mft.facilitytypeid = f.facilitytypeid
      WHERE f.districtid = :distId
        AND mft.hodid = 2
        AND ma.accyrsetid = :fyId
        ${filterSql}
      ORDER BY m.itemcode, f.facilityname, a.indentid, a.itemid
    `;

    if (!all && limit !== null) {
      query += `\n      OFFSET :offset ROWS FETCH NEXT :limit ROWS ONLY`;
      binds.offset = offset;
      binds.limit = limit;
    }

    const result = await db.execute(
      query,
      binds,
      { outFormat: oracledb.OUT_FORMAT_OBJECT }
    );

    const rawRows = result.rows || [];
    const mappedRows = rawRows.map((r, idx) => {
      const rawCmho = r.CMHOAPPROVEDQTY ?? r.cmhoapprovedqty ?? '-';
      const cmhoApprovedQty =
        rawCmho === null || rawCmho === undefined || String(rawCmho).trim() === ''
          ? '-'
          : String(rawCmho).trim();

      return {
        slNo: offset + idx + 1,
        facilityName: r.FACILITYNAME ?? r.facilityname ?? '',
        itemCode: r.ITEMCODE ?? r.itemcode ?? '',
        itemName: r.ITEMNAME ?? r.itemname ?? '',
        strength: r.STRENGTH ?? r.strength ?? '',
        facilityIndentQty: Number(r.FACILITYINDENTQTY ?? r.facilityindentqty ?? 0),
        consumption: Number(r.CONSUMPTION ?? r.consumption ?? 0),
        currentStock: Number(r.CURRENTSTOCK ?? r.currentstock ?? 0),
        bmoApprovedQty: Number(r.BMOAPPROVEDQTY ?? r.bmoapprovedqty ?? 0),
        cmhoApprovedQty
      };
    });

    const firstRow = rawRows[0];
    const hasTotalMeta =
      firstRow &&
      (firstRow.TOTAL_COUNT !== undefined || firstRow.total_count !== undefined);
    const totalCount = hasTotalMeta
      ? Number(firstRow.TOTAL_COUNT ?? firstRow.total_count ?? 0)
      : offset + mappedRows.length;
    const hasMore = !all && (hasTotalMeta
      ? offset + mappedRows.length < totalCount
      : mappedRows.length === limit);

    const summary = hasTotalMeta
      ? {
          facilityIndentQty: Number(firstRow.TOTAL_FAC_INDENT_QTY ?? firstRow.total_fac_indent_qty ?? 0),
          bmoApprovedQty: Number(firstRow.TOTAL_BMO_APPROVED_QTY ?? firstRow.total_bmo_approved_qty ?? 0),
          cmhoApprovedQty: Number(firstRow.TOTAL_CMHO_APPROVED_QTY ?? firstRow.total_cmho_approved_qty ?? 0)
        }
      : mappedRows.reduce(
          (acc, r) => {
            acc.facilityIndentQty += Number(r.facilityIndentQty) || 0;
            acc.bmoApprovedQty += Number(r.bmoApprovedQty) || 0;
            const cmhoNum = Number(r.cmhoApprovedQty);
            if (!Number.isNaN(cmhoNum)) acc.cmhoApprovedQty += cmhoNum;
            return acc;
          },
          { facilityIndentQty: 0, bmoApprovedQty: 0, cmhoApprovedQty: 0 }
        );

    return {
      rows: mappedRows,
      pagination: {
        page: all ? 1 : page,
        limit: all ? mappedRows.length : limit,
        totalCount,
        hasMore
      },
      summary
    };
  } catch (error) {
    console.error('Error fetching CMHO Preapproval Report:', error);
    throw error;
  }
}

module.exports = {
  getCmhoFinYears,
  getFacilityDistrictId,
  getCmhoIndentStatusReport,
  getBmoApprovedStatus,
  getReportFacilities,
  getApprovedIndentReport,
  getCmhoApprovalOverview,
  getCmhoDrugs,
  getCmhoItemApprovalData,
  getCmhoAllItemsApprovalData,
  approveCmhoItem,
  approveCmhoItemsBulk,
  getCmhoDispatchDetails,
  saveCmhoDispatchDetails,
  freezeCmhoApproval,
  getCmhoSummaryReport,
  getCmhoPreapprovalFilterOptions,
  getCmhoPreapprovalReport
};
