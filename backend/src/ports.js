const { getDb } = require('./db');

/**
 * Port Manager �?" Handles allocation and release of port blocks.
 * Each server needs 3 ports: voice (UDP), query (TCP), file (TCP).
 * Port blocks are stored in the port_pool table.
 */

/**
 * Allocate the next available free port block.
 * @returns {object|null} { id, voice_port, query_port, file_port } or null if none available
 */
function allocatePorts() {
  const db = getDb();

  // Find the first free port block
  const block = db.prepare(
    'SELECT id, voice_port, query_port, file_port FROM port_pool WHERE status = ? ORDER BY id ASC LIMIT 1'
  ).get('free');

  if (!block) {
    console.error('No free port blocks available!');
    return null;
  }

  // Mark as in_use
  db.prepare('UPDATE port_pool SET status = ? WHERE id = ?').run('in_use', block.id);

  console.log(`Allocated ports: voice=${block.voice_port}, query=${block.query_port}, file=${block.file_port}`);
  return block;
}

/**
 * Release port block back to the pool.
 * @param {number} voicePort - Voice port to release
 * @returns {boolean} success
 */
function releasePorts(voicePort) {
  const db = getDb();

  const result = db.prepare(
    'UPDATE port_pool SET status = ? WHERE voice_port = ? AND status = ?'
  ).run('free', voicePort, 'in_use');

  if (result.changes > 0) {
    console.log(`Released ports for voice_port=${voicePort}`);
    return true;
  }

  console.warn(`No in-use port block found for voice_port=${voicePort}`);
  return false;
}

/**
 * Get port block by voice port.
 * @param {number} voicePort
 * @returns {object|null}
 */
function getPortBlock(voicePort) {
  const db = getDb();
  return db.prepare('SELECT * FROM port_pool WHERE voice_port = ?').get(voicePort);
}

/**
 * Get all port blocks with optional status filter.
 * @param {string|null} status - 'free', 'in_use', or null for all
 * @returns {Array}
 */
function getAllPorts(status = null) {
  const db = getDb();
  if (status) {
    return db.prepare('SELECT * FROM port_pool WHERE status = ? ORDER BY id ASC').all(status);
  }
  return db.prepare('SELECT * FROM port_pool ORDER BY id ASC').all();
}

/**
 * Get port usage statistics.
 * @returns {object}
 */
function getPortStats() {
  const db = getDb();
  const stats = db.prepare(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN status = 'free' THEN 1 ELSE 0 END) as free,
      SUM(CASE WHEN status = 'in_use' THEN 1 ELSE 0 END) as in_use
    FROM port_pool
  `).get();
  return stats;
}

/**
 * Sync port_pool with servers table �?" mark any orphaned in_use blocks as free.
 * This is a safety/recovery function.
 */
function syncPorts() {
  const db = getDb();

  // Find all in_use ports that don't have a corresponding server
  const orphaned = db.prepare(`
    SELECT p.id, p.voice_port
    FROM port_pool p
    LEFT JOIN servers s ON p.voice_port = s.voice_port
    WHERE p.status = 'in_use' AND s.id IS NULL
  `).all();

  const update = db.prepare('UPDATE port_pool SET status = ? WHERE id = ?');
  const syncTx = db.transaction((orphans) => {
    for (const orp of orphans) {
      update.run('free', orp.id);
      console.log(`Synced: freed orphaned port block id=${orp.id} voice=${orp.voice_port}`);
    }
  });

  syncTx(orphaned);
  return orphaned.length;
}

module.exports = {
  allocatePorts,
  releasePorts,
  getPortBlock,
  getAllPorts,
  getPortStats,
  syncPorts
};
