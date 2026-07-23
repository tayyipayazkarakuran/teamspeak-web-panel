const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'teamspeak.db');

// Ensure data directory exists
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

let db;

function getDb() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    initSchema();
    seedPortPool();
  }
  return db;
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT DEFAULT 'user' CHECK(role IN ('admin', 'user')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      username TEXT NOT NULL,
      role TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS servers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      voice_port INTEGER NOT NULL UNIQUE,
      query_port INTEGER NOT NULL UNIQUE,
      file_port INTEGER NOT NULL UNIQUE,
      container_id TEXT,
      status TEXT DEFAULT 'stopped' CHECK(status IN ('running', 'stopped', 'error')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS port_pool (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      voice_port INTEGER NOT NULL UNIQUE,
      query_port INTEGER NOT NULL UNIQUE,
      file_port INTEGER NOT NULL UNIQUE,
      status TEXT DEFAULT 'free' CHECK(status IN ('free', 'in_use'))
    );
  `);

  // Migration: Add user_id column if upgrading existing DB
  try {
    const columns = db.prepare("PRAGMA table_info(servers)").all();
    const hasUserId = columns.some(c => c.name === 'user_id');
    if (!hasUserId) {
      db.exec("ALTER TABLE servers ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL");
      console.log("Migrated servers table: added user_id column");
    }
  } catch (err) {
    console.error("Migration error:", err.message);
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_port_pool_status ON port_pool(status);
    CREATE INDEX IF NOT EXISTS idx_servers_status ON servers(status);
    CREATE INDEX IF NOT EXISTS idx_servers_container ON servers(container_id);
    CREATE INDEX IF NOT EXISTS idx_servers_user ON servers(user_id);
  `);
}

function seedPortPool() {
  const count = db.prepare('SELECT COUNT(*) as cnt FROM port_pool').get();
  if (count.cnt > 0) return; // Already seeded

  console.log('Seeding port pool with 1000 blocks...');

  const insert = db.prepare(
    'INSERT INTO port_pool (voice_port, query_port, file_port, status) VALUES (?, ?, ?, ?)'
  );

  const insertMany = db.transaction((blocks) => {
    for (const block of blocks) {
      insert.run(block.voice_port, block.query_port, block.file_port, 'free');
    }
  });

  const blocks = [];
  for (let n = 1; n <= 1000; n++) {
    blocks.push({
      voice_port: 9986 + n,
      query_port: 10010 + n,
      file_port: 30010 + n
    });
  }
  insertMany(blocks);
  console.log(`Seeded ${blocks.length} port blocks.`);
}

// Close database connection gracefully
function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

module.exports = { getDb, closeDb };
