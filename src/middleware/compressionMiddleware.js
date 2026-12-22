const zlib = require('zlib');

const COMPRESSIBLE_RE = /(json|text|javascript|xml|svg)/i;
const MIN_COMPRESS_BYTES = 1024;

/**
 * Lightweight gzip/deflate response compression middleware using Node's built-in zlib.
 */
function compressionMiddleware(req, res, next) {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const useGzip = /\bgzip\b/i.test(acceptEncoding);
  const useDeflate = !useGzip && /\bdeflate\b/i.test(acceptEncoding);

  if (!useGzip && !useDeflate) {
    return next();
  }

  const origSend = res.send.bind(res);

  res.send = function compressedSend(body) {
    if (res.headersSent || res.getHeader('Content-Encoding')) {
      return origSend(body);
    }

    // Let Express serialize objects first; res.json calls res.send with a JSON string
    if (typeof body !== 'string' && !Buffer.isBuffer(body)) {
      return origSend(body);
    }

    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    const contentType = String(res.getHeader('Content-Type') || '');

    if (buf.length < MIN_COMPRESS_BYTES || (contentType && !COMPRESSIBLE_RE.test(contentType))) {
      return origSend(body);
    }

    const encode = useGzip ? zlib.gzip : zlib.deflate;
    const encodingName = useGzip ? 'gzip' : 'deflate';

    encode(buf, (err, compressed) => {
      if (err || !compressed || compressed.length >= buf.length) {
        return origSend(body);
      }
      res.setHeader('Content-Encoding', encodingName);
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      return origSend(compressed);
    });

    return res;
  };

  next();
}

module.exports = { compressionMiddleware };
