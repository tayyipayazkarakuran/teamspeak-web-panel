const express = require('express');
const cors = require('cors');
const path = require('path');
const { getDb, closeDb } = require('./db');
const { syncPorts } = require('./ports');
const apiRoutes = require('./routes');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());

// Prevent browser caching of JS/CSS files so changes are always reflected
const APP_VERSION = Date.now();
app.use((req, res, next) => {
  if (req.path.endsWith('.js') || req.path.endsWith('.css')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
  }
  next();
});

// Serve static frontend files
app.use(express.static(path.join(__dirname, '..', 'public')));

// API routes
app.use('/api', apiRoutes);

// Serve index.html for root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Initialize database
getDb();

// Sync ports on startup
try {
  const freed = syncPorts();
  if (freed > 0) {
    console.log(`Startup port sync: freed ${freed} orphaned port(s)`);
  }
} catch (err) {
  console.error('Startup port sync error:', err);
}

// Start server
app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n========================================`);
  console.log(`  TeaSpeak Management Panel`);
  console.log(`  http://0.0.0.0:${PORT}`);
  console.log(`========================================\n`);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\nShutting down...');
  closeDb();
  process.exit(0);
});

process.on('SIGTERM', () => {
  closeDb();
  process.exit(0);
});
