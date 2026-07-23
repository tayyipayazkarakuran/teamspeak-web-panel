const crypto = require('crypto');
const { getDb } = require('./db');

/**
 * Hash a plain password using PBKDF2
 * @param {string} password 
 * @returns {string} salt:hash
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

/**
 * Verify a plain password against salt:hash
 * @param {string} password 
 * @param {string} storedHash 
 * @returns {boolean}
 */
function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, originalHash] = storedHash.split(':');
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return hash === originalHash;
}

/**
 * Create a new session token for a user (stored persistently in DB)
 * @param {object} user - User record { id, username, role }
 * @returns {string} session token
 */
function createSession(user) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
  const db = getDb();
  db.prepare(
    'INSERT INTO sessions (token, user_id, username, role, expires_at) VALUES (?, ?, ?, ?, ?)'
  ).run(token, user.id, user.username, user.role || 'user', expiresAt);
  return token;
}

/**
 * Get session user from token
 * @param {string} token 
 * @returns {object|null}
 */
function getSessionUser(token) {
  if (!token) return null;
  const db = getDb();
  const session = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
  if (!session) return null;

  if (Date.now() > session.expires_at) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }

  return {
    userId: session.user_id,
    username: session.username,
    role: session.role
  };
}

/**
 * Destroy session token
 * @param {string} token 
 */
function destroySession(token) {
  if (!token) return;
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

/**
 * Express Middleware: Extract token from Authorization header or cookie
 */
function extractUser(req, res, next) {
  let token = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  } else if (req.headers.cookie) {
    const cookies = req.headers.cookie.split(';').reduce((acc, cookie) => {
      const [key, value] = cookie.trim().split('=');
      acc[key] = value;
      return acc;
    }, {});
    token = cookies.token || null;
  }

  req.user = getSessionUser(token);
  req.token = token;
  next();
}

/**
 * Express Middleware: Require logged in user
 */
function requireAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Giriş yapmanız gerekmektedir.' });
  }
  next();
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  getSessionUser,
  destroySession,
  extractUser,
  requireAuth
};
