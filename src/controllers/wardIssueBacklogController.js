const wardIssueBacklogModel = require('../models/wardIssueBacklogModel');

async function resolveBacklogIssueDate(data) {
    if (data?.issueDate) return data.issueDate;
    if (!data?.issueId) return null;
    const header = await wardIssueBacklogModel.getHeaderInfo(data.issueId).catch(() => null);
    return header?.ISSUEDATE ?? header?.IssueDate ?? null;
}

/**
 * Validate quantity, expired batch availability, and requested quantity constraints for a backlog issue item.
 * Returns null if valid, or an error message string if invalid.
 */
async function validateIssueItemPayload(facilityId, data, existingIssueItemId, resolvedIssueDate = null) {
    const multiple = Number(await wardIssueBacklogModel.getMultiple(data.itemId)) || 0;
    const issueQtyVal = parseFloat(data.issueQty || 0);
    if (issueQtyVal <= 0 || (multiple > 0 && issueQtyVal % multiple !== 0)) {
        return `Enter Quantity Should be Multiple of ${multiple || 1}`;
    }

    const allottedVal = parseFloat(data.allotted || 0);
    if (allottedVal > 0 && issueQtyVal > allottedVal) {
        return 'Issue Qty cannot be greater than Requested Qty';
    }

    const issueDate = resolvedIssueDate ?? await resolveBacklogIssueDate(data);
    const availableExpiredStock = await wardIssueBacklogModel.getExpiredBatchStock(
        facilityId,
        data.itemId,
        existingIssueItemId,
        issueDate
    );
    if (availableExpiredStock <= 0) {
        return 'No expired batch available for this item. Item cannot be saved.';
    }
    if (issueQtyVal > availableExpiredStock) {
        return `Issue Qty cannot be greater than Available Expired Batch Stock (${availableExpiredStock})`;
    }

    return null;
}

async function getWards(req, res) {
    try {
        const { facilityId } = req.query;
        if (!facilityId) {
            return res.status(400).json({ error: 'facilityId is required' });
        }
        const wards = await wardIssueBacklogModel.getWards(facilityId);
        res.json(wards);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function generateIssueNo(req, res) {
    try {
        const { facilityId } = req.query;
        if (!facilityId) {
            return res.status(400).json({ error: 'facilityId is required' });
        }
        const issueNo = await wardIssueBacklogModel.generateIssueNo(facilityId);
        res.json({ issueNo });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getItems(req, res) {
    try {
        const { facilityId, issueDate } = req.query;
        if (!facilityId) {
            return res.status(400).json({ error: 'facilityId is required' });
        }
        const items = await wardIssueBacklogModel.getItems(facilityId, issueDate || null);
        res.json(items);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getItemDetails(req, res) {
    try {
        const { itemId } = req.params;
        if (!itemId) {
            return res.status(400).json({ error: 'itemId is required' });
        }
        const details = await wardIssueBacklogModel.getItemDetails(itemId);
        if (!details) {
            return res.status(404).json({ success: false, message: 'Item not found' });
        }
        res.json(details);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getMasItems(req, res) {
    try {
        const items = await wardIssueBacklogModel.getMasItems();
        res.json(items);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getFacilityStock(req, res) {
    try {
        const { facilityId, itemId, issueDate } = req.query;
        if (!facilityId || !itemId) {
            return res.status(400).json({ error: 'facilityId and itemId are required' });
        }
        const stock = await wardIssueBacklogModel.getFacilityStock(facilityId, itemId, issueDate || null);
        res.json({ facilityStock: stock });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getHeaderInfo(req, res) {
    try {
        const { id } = req.params;
        const info = await wardIssueBacklogModel.getHeaderInfo(id);
        if (!info) return res.status(404).json({ error: 'Not found' });
        res.json(info);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function saveHeaderInfo(req, res) {
    try {
        const data = req.body;
        if (!data.facilityId || !data.wardId) {
            return res.status(400).json({ error: 'facilityId and wardId are required' });
        }

        if (!data.issueNo || data.issueNo === 'Auto generated') {
            data.issueNo = await wardIssueBacklogModel.generateIssueNo(data.facilityId);
        }

        let issueId;
        if (!data.issueId || data.issueId == 0) {
            issueId = await wardIssueBacklogModel.createHeaderInfo(data);
        } else {
            await wardIssueBacklogModel.updateHeaderInfo(data);
            issueId = data.issueId;
        }

        res.json({ message: 'Updated Successfully', issueId, issueNo: data.issueNo });
    } catch (error) {
        console.error('Error in ward issue backlog saveHeaderInfo:', error);
        res.status(500).json({ error: error.message });
    }
}

async function getIssueItems(req, res) {
    try {
        const { id } = req.params;
        const { facilityId } = req.query;
        if (!facilityId) {
            return res.status(400).json({ error: 'facilityId is required' });
        }
        const items = await wardIssueBacklogModel.getIssueItems(id, facilityId);
        res.json(items);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function saveIssueItem(req, res) {
    try {
        const { id } = req.params;
        const data = req.body;
        data.issueId = id;

        if (!data.issueItemId || data.issueItemId == 0) {
            const isDuplicate = await wardIssueBacklogModel.checkDuplicateItem(id, data.itemId);
            if (isDuplicate) {
                return res.status(400).json({ error: 'it alredy in your item list update then qty' });
            }
        }

        const issueDate = await resolveBacklogIssueDate(data);
        const validationError = await validateIssueItemPayload(req.user.facilityId, data, data.issueItemId, issueDate);
        if (validationError) {
            return res.status(400).json({ error: validationError });
        }

        let issueItemId;
        if (!data.issueItemId || data.issueItemId == 0) {
            issueItemId = await wardIssueBacklogModel.addIssueItem(data);
        } else {
            await wardIssueBacklogModel.updateIssueItem(data);
            issueItemId = data.issueItemId;
        }

        await wardIssueBacklogModel.updateFacilityAllotQtyOP(req.user.facilityId, data.itemId, data.issueQty, issueItemId, issueDate);

        res.json({ message: 'Saved Successfully', issueItemId });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function updateIssueItem(req, res) {
    try {
        const { issueItemId } = req.params;
        const data = req.body;
        data.issueItemId = issueItemId;

        const issueDate = await resolveBacklogIssueDate(data);
        const validationError = await validateIssueItemPayload(req.user.facilityId, data, issueItemId, issueDate);
        if (validationError) {
            return res.status(400).json({ error: validationError });
        }

        await wardIssueBacklogModel.updateIssueItem(data);
        await wardIssueBacklogModel.updateFacilityAllotQtyOP(req.user.facilityId, data.itemId, data.issueQty, issueItemId, issueDate);

        res.json({ message: 'Updated Successfully' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function deleteIssueItem(req, res) {
    try {
        const { issueItemId } = req.params;
        await wardIssueBacklogModel.deleteIssueItem(Number(issueItemId));
        res.json({ message: 'Item Deleted' });
    } catch (error) {
        res.status(500).json({ error: 'Delete not allowed, references found' });
    }
}

async function completeIssue(req, res) {
    try {
        const { id } = req.params;
        await wardIssueBacklogModel.completeIssue(Number(id));
        res.json({ message: 'Status changed successfully' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function deleteIssue(req, res) {
    try {
        const { id } = req.params;
        await wardIssueBacklogModel.deleteIssue(Number(id));
        res.json({ message: 'Deleted successfully' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getBatches(req, res) {
    try {
        const { issueItemId } = req.params;
        const facilityId = req.user.facilityId;
        const rows = await wardIssueBacklogModel.getBatches(facilityId, issueItemId);
        return res.status(200).json({ success: true, data: rows });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
}

async function getIncompleteIssue(req, res) {
    try {
        const facilityId = req.user.facilityId;
        const issue = await wardIssueBacklogModel.getIncompleteIssue(facilityId);
        res.json(issue || null);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getAccYears(req, res) {
    try {
        const years = await wardIssueBacklogModel.getAccYears();
        res.json(years);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function checkOpeningStock(req, res) {
    try {
        const facilityId = req.user.facilityId;
        const exists = await wardIssueBacklogModel.checkOpeningStockReceipt(facilityId);
        res.json({ exists });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getWardIssueBacklogsList(req, res) {
    try {
        const facilityId = req.user.facilityId;
        const { status, accYrSetId, itemId } = req.query;
        const list = await wardIssueBacklogModel.getWardIssueBacklogsList(facilityId, status, accYrSetId, itemId);
        res.json(list);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

async function getPrintDetails(req, res) {
    try {
        const { id } = req.params;
        const facilityId = req.user.facilityId;
        const details = await wardIssueBacklogModel.getPrintDetails(id, facilityId);
        if (!details) return res.status(404).json({ error: 'Ward Issue Backlog not found' });
        res.json(details);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
}

module.exports = {
    getWards,
    generateIssueNo,
    getItems,
    getItemDetails,
    getMasItems,
    getFacilityStock,
    getHeaderInfo,
    saveHeaderInfo,
    getIssueItems,
    saveIssueItem,
    updateIssueItem,
    deleteIssueItem,
    completeIssue,
    deleteIssue,
    getBatches,
    getIncompleteIssue,
    getAccYears,
    checkOpeningStock,
    getWardIssueBacklogsList,
    getPrintDetails
};
