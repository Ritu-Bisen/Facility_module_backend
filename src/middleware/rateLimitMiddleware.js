const net = require('node:net');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

/**
 * Normalizes a candidate IP string that may include a port (e.g. IIS ARR
 * forwarding "117.198.11.163:52044" or "[2001:db8::1]:52044") or zone ID.
 * Returns '' if no valid IPv4/IPv6 address can be extracted.
 */
function normalizeClientIp(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let candidate = raw.trim();
  if (!candidate) return '';

  if (net.isIP(candidate)) {
    return candidate;
  }

  // Bracketed IPv6 (or IPv4-mapped IPv6) with optional port: [2001:db8::1]:52044
  const bracketMatch = candidate.match(/^\[([^\]]+)\](?::\d{1,5})?$/);
  if (bracketMatch) {
    const inner = bracketMatch[1];
    if (net.isIP(inner)) return inner;
    const innerZone = inner.indexOf('%');
    if (innerZone > 0 && net.isIP(inner.slice(0, innerZone))) {
      return inner.slice(0, innerZone);
    }
  }

  // IPv4 (or ::ffff:IPv4) with trailing port: 117.198.11.163:52044
  const ipv4PortMatch = candidate.match(/^((?:::ffff:)?\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/i);
  if (ipv4PortMatch && net.isIP(ipv4PortMatch[1])) {
    return ipv4PortMatch[1];
  }

  // Unbracketed IPv6 with zone ID: fe80::1%eth0
  const zoneIdx = candidate.indexOf('%');
  if (zoneIdx > 0) {
    const withoutZone = candidate.slice(0, zoneIdx);
    if (net.isIP(withoutZone)) return withoutZone;
  }

  return '';
}

/**
 * Extracts and normalizes the client IP from Express req.ip (respecting trust proxy)
 * with fallback to socket remoteAddress, then applies ipKeyGenerator for IPv6 subnet safety.
 */
function extractClientIp(req) {
  return (
    normalizeClientIp(req.ip) ||
    normalizeClientIp(req.socket?.remoteAddress) ||
    ''
  );
}

function rateLimitKeyGenerator(req) {
  const clientIp =
    normalizeClientIp(req.ip) ||
    normalizeClientIp(req.socket?.remoteAddress) ||
    '127.0.0.1';
  return ipKeyGenerator(clientIp);
}

// Configurable window and thresholds with secure, production-tested defaults
const LOGIN_RATE_LIMIT_WINDOW_MS = (parseInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MINUTES, 10) || 5) * 60 * 1000;
const LOGIN_RATE_LIMIT_MAX = parseInt(process.env.LOGIN_RATE_LIMIT_MAX, 10) || 20;

const OTP_RATE_LIMIT_WINDOW_MS = (parseInt(process.env.OTP_RATE_LIMIT_WINDOW_MINUTES, 10) || 5) * 60 * 1000;
const OTP_RATE_LIMIT_MAX = parseInt(process.env.OTP_RATE_LIMIT_MAX, 10) || 5;

const MFA_RATE_LIMIT_WINDOW_MS = (parseInt(process.env.MFA_RATE_LIMIT_WINDOW_MINUTES, 10) || 5) * 60 * 1000;
const MFA_RATE_LIMIT_MAX = parseInt(process.env.MFA_RATE_LIMIT_MAX, 10) || 10;

// Rate limiter for login endpoints (email/phone credentials + CAPTCHA)
// skipSuccessfulRequests: true ensures legitimate users logging in successfully
// do not deplete the quota for other users sharing the same NAT / public IP.
// Failed attempts (401/400) continue counting towards the limit.
const loginRateLimiter = rateLimit({
  windowMs: LOGIN_RATE_LIMIT_WINDOW_MS,
  max: LOGIN_RATE_LIMIT_MAX,
  skipSuccessfulRequests: true,
  keyGenerator: rateLimitKeyGenerator,
  message: {
    success: false,
    message: 'Too many login attempts from this IP, please try again after 5 minutes'
  },
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
});

// Rate limiter for OTP generation/send endpoint
const otpRateLimiter = rateLimit({
  windowMs: OTP_RATE_LIMIT_WINDOW_MS,
  max: OTP_RATE_LIMIT_MAX,
  keyGenerator: rateLimitKeyGenerator,
  message: {
    success: false,
    message: 'Too many OTP requests from this IP, please try again after 5 minutes'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Dedicated rate limiter for MFA verification (Step 2)
// Separated from initial login so MFA attempts do not collide with Step 1 quota
const mfaRateLimiter = rateLimit({
  windowMs: MFA_RATE_LIMIT_WINDOW_MS,
  max: MFA_RATE_LIMIT_MAX,
  skipSuccessfulRequests: true,
  keyGenerator: rateLimitKeyGenerator,
  message: {
    success: false,
    message: 'Too many MFA verification attempts from this IP, please try again after 5 minutes'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

module.exports = {
  loginRateLimiter,
  otpRateLimiter,
  mfaRateLimiter,
  normalizeClientIp,
  extractClientIp,
  rateLimitKeyGenerator
};
