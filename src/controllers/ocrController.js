const ocrModel = require('../models/ocrModel');
const logger = require('../utils/logger');

async function sendOcrUsers(res, next, loader) {
  try {
    const users = await loader();
    res.status(200).json({
      success: true,
      count: users.length,
      data: users
    });
  } catch (error) {
    logger.error('Error in getOcrUsers controller: ' + error.message);
    next(error);
  }
}

/**
 * GET /api/ocr/users
 * Returns OCR users for the external OCR project.
 * Optional query filters: ?isocr=Y | ?isocrdev=Y
 */
async function getOcrUsers(req, res, next) {
  const isocr = req.query.isocr ?? req.query.ISOCR;
  const isocrdev = req.query.isocrdev ?? req.query.ISOCRDEV;
  return sendOcrUsers(res, next, () => ocrModel.getOcrUsers({ isocr, isocrdev }));
}

/**
 * GET /api/ocr/users/isocr
 * Returns users where ISOCR = 'Y'
 */
async function getOcrOnlyUsers(req, res, next) {
  return sendOcrUsers(res, next, () => ocrModel.getOcrOnlyUsers());
}

/**
 * GET /api/ocr/users/isocrdev
 * Returns users where ISOCR IS NULL AND ISOCRDEV = 'Y'
 */
async function getOcrDevUsers(req, res, next) {
  return sendOcrUsers(res, next, () => ocrModel.getOcrDevOnlyUsers());
}

module.exports = {
  getOcrUsers,
  getOcrOnlyUsers,
  getOcrDevUsers
};
