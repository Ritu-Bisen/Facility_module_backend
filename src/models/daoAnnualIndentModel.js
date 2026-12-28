const db = require('../config/db');
const oracledb = require('oracledb');
const cache = require('../utils/memoryCache');

const MASTER_TTL_MS = 5 * 60 * 1000;

/**
 * Get Financial Years for DAO Approval
 * Only returns the upcoming/future financial year (starting from the next 1 April;
 * rolls over automatically on 1 April when a new financial year starts).
 */
async function getDaoFinYears() {
  const now = new Date();
  const nextFyStartYear = now.getMonth() >= 3 ? now.getFullYear() + 1 : now.getFullYear();
  return cache.getOrLoad(`dao:fin-years:${nextFyStartYear}`, MASTER_TTL_MS, async () => {
    try {
      const query = `
        select accyrsetid, accyear,
               case when sysdate between startdate and enddate then 'Y' else 'N' end as is_current
        from masaccyearsettings
        where trunc(startdate) >= to_date(
          (case when extract(month from sysdate) >= 4
                then extract(year from sysdate) + 1
                else extract(year from sysdate)
           end) || '-04-01',
          'YYYY-MM-DD'
        )
          and trunc(startdate) < add_months(
            to_date(
              (case when extract(month from sysdate) >= 4
                    then extract(year from sysdate) + 1
                    else extract(year from sysdate)
               end) || '-04-01',
              'YYYY-MM-DD'
            ),
            12
          )
        order by startdate asc, accyrsetid asc
      `;
      const res = await db.execute(query, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      return (res.rows || []).map(r => ({
        accYrSetId: r.ACCYRSETID || r.accyrsetid,
        accYear: r.ACCYEAR || r.accyear,
        isCurrent: (r.IS_CURRENT || r.is_current) === 'Y'
      }));
    } catch (error) {
      console.error('Error fetching DAO Fin Years:', error);
      throw error;
    }
  });
}

/**
 * Fill Category (FillCategory)
 * Select categories from MasSubItemCategory for AYUSH: categoryid in (61,59,60,58,54)
 */
async function getDaoCategories() {
  return cache.getOrLoad('dao:categories', MASTER_TTL_MS, async () => {
    try {
      const strquery = `
        select sc.subcatid, c.categoryid, sc.catname || ' (' || categoryname || ')' as categoryname
        from masitemcategories c
        inner join MasSubItemCategory sc on sc.categoryid = c.categoryid
        where c.categoryid in (61, 59, 60, 58, 54) 
        order by sc.subcatid
      `;
      const res = await db.execute(strquery, {}, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      return (res.rows || []).map(r => ({
        subcatId: r.SUBCATID,
        categoryId: r.CATEGORYID,
        categoryName: r.CATEGORYNAME
      }));
    } catch (error) {
      console.error('Error fetching DAO Categories:', error);
      throw error;
    }
  });
}

/**
 * Get Drugs for DAO approval dropdown (BindItems)
 */
async function getDaoDrugs(facilityId, finYearId, subcatId) {
  try {
    const facId = Number(facilityId) || 0;
    const fyId = Number(finYearId) || 547;
    const catId = Number(subcatId) || 0;

    let whereClause = '';
    const binds = { facId, fyId };
    if (catId > 0) {
      whereClause = ' and m.SUBCATID = :catId ';
      binds.catId = catId;
    }

    const strQuery = `
      select distinct (itemcode || '-' || itemname) as itemname, itemid from (
        select null SlNo, nvl(a.ANUALINDENTID, 0) ANUALINDENTID, mf.facilityid,
               mf.facilityname, m.itemcode, m.itemid as itemid, itemname, 
               sum(nvl(a.CMHOAPPROVEDQTY, 0)) BMOApprovedQty1,
               case when sum(nvl(a.CMHOAPPROVEDQTY, 0)) = '0' then sum(nvl(a.facilityindentqty, 0)) else sum(nvl(a.CMHOAPPROVEDQTY, 0)) end BMOApprovedQtyold,
               case when sum(a.CMHOAPPROVEDQTY) is null then sum(nvl(a.facilityindentqty, 0)) else sum(nvl(a.CMHOAPPROVEDQTY, 0)) end BMOApprovedQty, 
               sum(nvl(a.facilityindentqty, 0)) anlQty,
               sum(nvl(a.consumption, 0)) consumption,
               sum(nvl(a.currentstock, 0)) currentstock
        from Anualindent a 
        inner join masAnualindent ma on ma.indentid = a.indentid
        inner join masfacilities mf on mf.facilityid = a.facilityid 
        inner join masitems m on m.itemid = a.itemid 
        where a.status = 'C' 
          and m.categoryid not in (62) 
          and mf.facilitytypeid = 371 
          and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14)
          and a.CMHOAPRSTATUS is null
          and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)
          and a.accyrsetid = :fyId 
          ${whereClause}
        group by mf.facilityid, mf.facilityname, m.itemcode, itemname, m.itemid, a.ANUALINDENTID
      ) order by itemname
    `;

    const res = await db.execute(strQuery, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (res.rows || []).map(r => ({
      itemId: r.ITEMID,
      itemName: r.ITEMNAME
    }));
  } catch (error) {
    console.error('Error fetching DAO Drugs:', error);
    throw error;
  }
}

/**
 * Get Facility Indent Items for a selected Drug (PopulateData)
 */
async function getDaoFacilityItems(facilityId, finYearId, itemId) {
  try {
    const facId = Number(facilityId) || 0;
    const fyId = Number(finYearId) || 547;
    const itmId = Number(itemId) || 0;

    const strSQL = `
      select 0 SlNo, nvl(a.ANUALINDENTID, 0) ANUALINDENTID, mf.facilityid, mf.facilityname, 
             m.itemcode, m.itemid as itemid, itemname,
             sum(nvl(a.CMHOAPPROVEDQTY, 0)) BMOApprovedQty1,
             case when sum(nvl(a.CMHOAPPROVEDQTY, 0)) = '0' then sum(nvl(a.facilityindentqty, 0)) else sum(nvl(a.CMHOAPPROVEDQTY, 0)) end BMOApprovedQtyold,
             case when sum(a.CMHOAPPROVEDQTY) is null then sum(nvl(a.facilityindentqty, 0)) else sum(nvl(a.CMHOAPPROVEDQTY, 0)) end BMOApprovedQty,
             sum(nvl(a.facilityindentqty, 0)) anlQty,
             sum(nvl(a.consumption, 0)) consumption,
             sum(nvl(a.currentstock, 0)) currentstock,
             max(nvl(a.CMHOAPRSTATUS, 'N')) as cmhoAprStatus
      from Anualindent a 
      inner join masAnualindent ma on ma.indentid = a.indentid 
      inner join masfacilities mf on mf.facilityid = a.facilityid 
      inner join masitems m on m.itemid = a.itemid 
      where a.status = 'C' 
        and mf.facilitytypeid = 371 
        and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14)
        and a.CMHOAPRSTATUS is null
        and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)
        and m.itemid = :itmId 
        and a.accyrsetid = :fyId  
      group by mf.facilityid, mf.facilityname, m.itemcode, itemname, m.itemid, a.ANUALINDENTID
      order by mf.facilityname
    `;

    const res = await db.execute(strSQL, { facId, fyId, itmId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    return (res.rows || []).map((r, idx) => {
      const bmoApprovedQty =
        r.BMOAPPROVEDQTY !== undefined && r.BMOAPPROVEDQTY !== null
          ? Number(r.BMOAPPROVEDQTY)
          : Number(r.ANLQTY || 0);
      const isApproved = r.CMHOAPRSTATUS === 'Y';
      return {
        slNo: idx + 1,
        anualIndentId: r.ANUALINDENTID,
        facilityId: r.FACILITYID,
        facilityName: r.FACILITYNAME,
        itemCode: r.ITEMCODE,
        itemId: r.ITEMID,
        itemName: r.ITEMNAME,
        consumption: Number(r.CONSUMPTION || 0),
        currentStock: Number(r.CURRENTSTOCK || 0),
        anlQty: Number(r.ANLQTY || 0),
        bmoApprovedQty: bmoApprovedQty,
        cmhoAprStatus: r.CMHOAPRSTATUS || 'N',
        isApproved: isApproved
      };
    });
  } catch (error) {
    console.error('Error fetching DAO Facility Items:', error);
    throw error;
  }
}

/**
 * Approve Single Item (imgBtnAdd_Click)
 */
async function approveDaoItem(anualIndentId, itemId, facilityId, finYearId, approveQty) {
  try {
    const aiId = Number(anualIndentId);
    const itmId = Number(itemId);
    const facId = Number(facilityId);
    const fyId = Number(finYearId) || 547;
    const aprQty = Math.max(0, Number(approveQty ?? 0) || 0);

    const strQuery = `
      update Anualindent 
      set CMHOAPPROVEDQTY = :aprQty, CMHOAPRSTATUS = 'Y'  
      where ANUALINDENTID = :aiId 
        and itemid = :itmId 
        and facilityid = :facId  
        and accyrsetid = :fyId
    `;

    await db.execute(strQuery, { aprQty, aiId, itmId, facId, fyId }, { autoCommit: true });
    return { success: true };
  } catch (error) {
    console.error('Error approving DAO Item:', error);
    throw error;
  }
}

/**
 * Approve Batch Items
 */
async function approveDaoBatchItems(items, finYearId) {
  let connection;
  try {
    connection = await db.getConnection();
    const fyId = Number(finYearId) || 547;

    const binds = items.map(item => ({
      aprQty: Math.max(0, Number(item.bmoApprovedQty ?? item.anlQty ?? 0) || 0),
      aiId: Number(item.anualIndentId),
      itmId: Number(item.itemId),
      facId: Number(item.facilityId),
      fyId
    }));

    const strQuery = `
      update Anualindent 
      set CMHOAPPROVEDQTY = :aprQty, CMHOAPRSTATUS = 'Y'  
      where ANUALINDENTID = :aiId 
        and itemid = :itmId 
        and facilityid = :facId  
        and accyrsetid = :fyId
    `;
    await connection.executeMany(strQuery, binds, { autoCommit: true });

    return { success: true, count: items.length };
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (e) {}
    }
    console.error('Error in approveDaoBatchItems:', error);
    throw error;
  } finally {
    if (connection) {
      try { await connection.close(); } catch (e) {}
    }
  }
}

/**
 * Approve ALL pending facility indent items across all drugs/categories
 * for the district and financial year, optionally saving any edited rows on the current page first.
 */
async function approveAllDaoItems(facilityId, finYearId, currentItems = []) {
  let connection;
  try {
    connection = await db.getConnection();
    const facId = Number(facilityId) || 0;
    const fyId = Number(finYearId) || 547;
    let batchUpdatedCount = 0;

    if (Array.isArray(currentItems) && currentItems.length > 0) {
      const unapprovedCurrentItems = currentItems.filter(item => item && item.isApproved !== true);
      if (unapprovedCurrentItems.length > 0) {
        const binds = unapprovedCurrentItems.map(item => ({
          aprQty: Math.max(0, Number(item.bmoApprovedQty ?? item.anlQty ?? 0) || 0),
          aiId: Number(item.anualIndentId),
          itmId: Number(item.itemId),
          facId: Number(item.facilityId),
          fyId
        }));

        const batchSql = `
          update /*+ NO_PARALLEL */ Anualindent
          set CMHOAPPROVEDQTY = :aprQty, CMHOAPRSTATUS = 'Y'
          where ANUALINDENTID = :aiId
            and itemid = :itmId
            and facilityid = :facId
            and accyrsetid = :fyId
        `;
        const batchRes = await connection.executeMany(batchSql, binds, { autoCommit: false });
        batchUpdatedCount = Number(batchRes?.rowsAffected || binds.length);
      }
    }

    const bulkSql = `
      update /*+ NO_PARALLEL */ Anualindent a
      set a.CMHOAPPROVEDQTY = NVL(a.CMHOAPPROVEDQTY, NVL(a.facilityindentqty, 0)),
          a.CMHOAPRSTATUS = 'Y'
      where a.accyrsetid = :fyId
        and a.status = 'C'
        and a.facilityindentqty > 0
        and (a.CMHOAPRSTATUS is null or a.CMHOAPRSTATUS <> 'Y')
        and a.facilityid in (
          select mf.facilityid
          from masfacilities mf
          where mf.isactive = 1
            and mf.facilitytypeid = 371
            and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14)
            and mf.districtid in (
              select distinct districtid from masfacilities where facilityid = :facId
            )
        )
    `;
    const bulkRes = await connection.execute(bulkSql, { fyId, facId }, { autoCommit: false });
    const bulkUpdatedCount = Number(bulkRes?.rowsAffected || 0);

    await connection.commit();
    return {
      success: true,
      batchUpdatedCount,
      bulkUpdatedCount,
      count: batchUpdatedCount + bulkUpdatedCount
    };
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (e) {}
    }
    console.error('Error in approveAllDaoItems:', error);
    throw error;
  } finally {
    if (connection) {
      try { await connection.close(); } catch (e) {}
    }
  }
}

/**
 * Fetch active Ayush facilities in the district that have not submitted/freezed
 * their annual indent (status = 'C') for the selected financial year.
 */
async function getPendingDaoFacilities(executor, facId, fyId) {
  const sql = `
    SELECT mf.facilityid, mf.facilityname
    FROM masfacilities mf
    WHERE mf.isactive = 1
      AND mf.facilitytypeid = 371
      AND nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14)
      AND mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)
      AND mf.facilityid not in (:facId)
      AND NOT EXISTS (
        SELECT 1
        FROM masAnualindent a
        WHERE a.facilityid = mf.facilityid
          AND a.status = 'C'
          AND a.accyrsetid = :fyId
      )
    ORDER BY mf.facilityname
  `;
  const res = await executor.execute(sql, { facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
  return (res.rows || [])
    .map(r => ({
      facilityId: r.FACILITYID || r.facilityid,
      facilityName: (r.FACILITYNAME || r.facilityname || '').trim()
    }))
    .filter(f => f.facilityName);
}

/**
 * Bind Dispatch Detail (BindDispatchDedail)
 */
async function getDaoDispatchDetails(facilityId, finYearId) {
  try {
    const facId = Number(facilityId) || 0;
    const fyId = Number(finYearId) || 547;

    const strQuery = `
      select distinct dispatchno, to_char(dispatchdate, 'dd-mm-yyyy') as dispatchdate, chcapprove, cmhoapprove 
      from masanualindent a 
      inner join masfacilities mf on mf.facilityid = a.facilityid   
      where a.status = 'C' 
        and mf.isactive = 1 
        and mf.facilitytypeid = 371 
        and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14)
        and a.accyrsetid = :fyId 
        and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)
    `;

    const countsQuery = `
      select
        count(1) as total_cnt,
        sum(case when (a.CMHOAPRSTATUS is null or a.CMHOAPRSTATUS <> 'Y') then 1 else 0 end) as pending_cnt
      from Anualindent a
      inner join masfacilities mf on mf.facilityid = a.facilityid
      where a.status = 'C'
        and mf.isactive = 1
        and mf.facilitytypeid = 371
        and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14)
        and a.accyrsetid = :fyId
        and a.facilityindentqty > 0
        and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)
    `;

    const [res, countsRes, pendingFacilities] = await Promise.all([
      db.execute(strQuery, { facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }),
      db.execute(countsQuery, { facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }),
      getPendingDaoFacilities(db, facId, fyId)
    ]);

    const countsRow = countsRes.rows?.[0] || {};
    const totalItemsCount = Number(countsRow.TOTAL_CNT || countsRow.total_cnt || 0);
    const pendingItemsCount = Number(countsRow.PENDING_CNT || countsRow.pending_cnt || 0);

    if (res.rows && res.rows.length > 0) {
      const row = res.rows[0];
      const chcApprove = row.CHCAPPROVE || '';
      const cmhoApprove = row.CMHOAPPROVE || '';
      const isCompleted = (cmhoApprove === 'C' || chcApprove === 'C');
      const hideGeneralTab = (chcApprove === 'C');
      return {
        dispatchNo: row.DISPATCHNO || '',
        dispatchDate: row.DISPATCHDATE || '',
        chcApprove,
        cmhoApprove,
        isCompleted,
        hideGeneralTab,
        totalItemsCount,
        pendingItemsCount,
        pendingFacilities
      };
    }
    return {
      dispatchNo: '',
      dispatchDate: '',
      chcApprove: '',
      cmhoApprove: '',
      isCompleted: false,
      hideGeneralTab: false,
      totalItemsCount,
      pendingItemsCount,
      pendingFacilities
    };
  } catch (error) {
    console.error('Error fetching DAO dispatch details:', error);
    throw error;
  }
}

/**
 * Save Dispatch Details (btnsave_Click)
 */
async function saveDaoDispatchDetails(facilityId, finYearId, dispatchNo, dispatchDate) {
  try {
    const facId = Number(facilityId) || 0;
    const fyId = Number(finYearId) || 547;
    const dispNo = String(dispatchNo || '').trim();
    const dispDate = String(dispatchDate || '').trim();

    const updateSql = `
      update masAnualIndent
      set dispatchno = :dispNo,
          dispatchdate = TO_DATE(:dispDate, 'DD-MM-YYYY')
      where accyrsetid = :fyId
        and indentid in (
          select a.indentid
          from masAnualindent a
          inner join masfacilities mf on mf.facilityid = a.facilityid
          where a.accyrsetid = :fyId
            and mf.facilitytypeid = 371
            and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14)
            and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)
        )
    `;

    const res = await db.execute(updateSql, { dispNo, dispDate, fyId, facId }, { autoCommit: true });
    return { success: true, count: res.rowsAffected || 0 };
  } catch (error) {
    console.error('Error saving DAO dispatch details:', error);
    throw error;
  }
}

/**
 * Freeze DAO Indent (btnComplete_Click)
 */
async function freezeDaoIndent(facilityId, finYearId) {
  let connection;
  try {
    connection = await db.getConnection();
    const facId = Number(facilityId) || 0;
    const fyId = Number(finYearId) || 547;

    // 1. Validation: Getallapprove()
    const strSubmitted = `
      select count(distinct a.facilityid) as cnt    
      from masAnualindent a 
      inner join masfacilities mf on mf.facilityid = a.facilityid 
      where a.status = 'C' and mf.isactive = 1 and mf.facilitytypeid = 371 
        and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14) 
        and a.accyrsetid = :fyId 
        and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId) 
        and a.facilityid not in (:facId)
    `;
    const strTotal = `
      select count(facilityid) as cnt 
      from masfacilities 
      where isactive = 1 and facilitytypeid = 371 
        and nvl(AYFACTYPEID, 0) not in (11, 12, 13, 14) 
        and districtid in (select distinct districtid from masfacilities where facilityid = :facId) 
        and facilityid not in (:facId)
    `;
    const [resSubmitted, resTotal] = await Promise.all([
      connection.execute(strSubmitted, { fyId, facId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }),
      connection.execute(strTotal, { facId }, { outFormat: oracledb.OUT_FORMAT_OBJECT }),
    ]);
    const submittedCount = Number(resSubmitted.rows?.[0]?.CNT || 0);
    const totalCount = Number(resTotal.rows?.[0]?.CNT || 0);

    if (submittedCount !== totalCount) {
      const pendingFacilities = await getPendingDaoFacilities(connection, facId, fyId);
      const facNames = pendingFacilities.map(f => f.facilityName).join(', ');

      return {
        success: false,
        validationError: 'FACILITIES_NOT_SUBMITTED',
        message: 'Your all facilities have not freezed/submitted annual indents.',
        detail: facNames,
        pendingFacilities
      };
    }

    // 2. Validation: All items across all submitted facilities under the DAO must be approved (CMHOAPRSTATUS = 'Y')
    const strApprovedItems = `
      select sum(totAIcnt) as totAIcnt, sum(CHCaprovcnt) as CHCaprovcnt 
      from ( 
        select count(a.facilityid) as totAIcnt, 0 as CHCaprovcnt 
        from Anualindent a 
        inner join masfacilities mf on mf.facilityid = a.facilityid 
        where mf.isactive = 1 and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14) 
          and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)  
          and mf.facilitytypeid = 371 and a.status = 'C' 
          and a.accyrsetid = :fyId and a.facilityindentqty > 0  
        union all 
        select 0 as totAIcnt, count(a.facilityid) as CHCaprovcnt 
        from Anualindent a 
        inner join masfacilities mf on mf.facilityid = a.facilityid 
        where mf.isactive = 1 and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14) 
          and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)   
          and a.facilityindentqty > 0 and mf.facilitytypeid = 371 and a.status = 'C'
          and a.accyrsetid = :fyId and a.CMHOAPRSTATUS = 'Y'
      )
    `;
    const resApprItems = await connection.execute(strApprovedItems, { facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
    const totItems = Number(resApprItems.rows?.[0]?.TOTAICNT || 0);
    const approvedItems = Number(resApprItems.rows?.[0]?.CHCAPROVCNT || 0);
    const pendingItemsCount = Math.max(0, totItems - approvedItems);

    if (totItems === 0 || totItems !== approvedItems) {
      // Get unapproved items grouped/listed with facility name
      const strNotAppr = `
        select a.itemid, a.facilityid, mf.facilityname, a.itemcode 
        from Anualindent a   
        inner join masfacilities mf on mf.facilityid = a.facilityid  
        where nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14) 
          and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)  
          and a.status = 'C' and mf.facilitytypeid = 371 and mf.isactive = 1 
          and a.accyrsetid = :fyId 
          and a.facilityindentqty > 0 
          and (a.CMHOAPRSTATUS is null or a.CMHOAPRSTATUS <> 'Y')
        order by mf.facilityname, a.itemcode
      `;
      const resNotAppr = await connection.execute(strNotAppr, { facId, fyId }, { outFormat: oracledb.OUT_FORMAT_OBJECT });
      const pendingRows = resNotAppr.rows || [];
      const detailText = pendingRows.length > 0
        ? pendingRows
            .slice(0, 50)
            .map(r => `${(r.FACILITYNAME || '').trim()}: ${r.ITEMCODE}`)
            .join(', ') + (pendingRows.length > 50 ? `, ... (+${pendingRows.length - 50} more)` : '')
        : 'No approved annual indent items found across facilities under this DAO.';

      return {
        success: false,
        validationError: 'ITEMS_NOT_APPROVED',
        message: 'Cannot freeze until all items of all facilities under this DAO are approved.',
        pendingItemsCount,
        detail: detailText
      };
    }

    // 3. Freeze update: CMHOAPPROVE = 'C'
    const freezeSql = `
      update /*+ NO_PARALLEL */ masAnualindent
      set CMHOAPPROVE = 'C'
      where accyrsetid = :fyId
        and indentid in (
          select a.indentid
          from masAnualindent a
          inner join masfacilities mf on mf.facilityid = a.facilityid
          where a.accyrsetid = :fyId
            and nvl(mf.AYFACTYPEID, 0) not in (11, 12, 13, 14)
            and mf.facilitytypeid = 371
            and mf.districtid in (select distinct districtid from masfacilities where facilityid = :facId)
        )
    `;
    const freezeRes = await connection.execute(freezeSql, { fyId, facId }, { autoCommit: true });
    return { success: true, message: 'Approved & Freezed Successfully', count: freezeRes.rowsAffected || 0 };
  } catch (error) {
    if (connection) {
      try { await connection.rollback(); } catch (e) {}
    }
    console.error('Error freezing DAO Indent:', error);
    throw error;
  } finally {
    if (connection) {
      try { await connection.close(); } catch (e) {}
    }
  }
}

module.exports = {
  getDaoFinYears,
  getDaoCategories,
  getDaoDrugs,
  getDaoFacilityItems,
  approveDaoItem,
  approveDaoBatchItems,
  approveAllDaoItems,
  getDaoDispatchDetails,
  saveDaoDispatchDetails,
  freezeDaoIndent
};
