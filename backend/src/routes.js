const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const { getDb } = require('./db');
const { allocatePorts, releasePorts, getAllPorts, getPortStats, syncPorts } = require('./ports');
const docker = require('./docker');
const auth = require('./auth');
const query = require('./query');

// Apply extractUser middleware to all routes
router.use(auth.extractUser);

// ———————————————————————————————————————————————————————————————————————————————— Auth Routes ————————————————————————————————————————————————————————————————————————————————

router.post('/auth/register', (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !username.trim() || !password || password.length < 4) {
      return res.status(400).json({ error: 'Kullanıcı adı ve en az 4 karakterli şifre zorunludur.' });
    }

    const db = getDb();
    const cleanUsername = username.trim();

    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUsername);
    if (existing) {
      return res.status(409).json({ error: 'Bu kullanıcı adı zaten kullanılmaktadır.' });
    }

    const passwordHash = auth.hashPassword(password);
    const count = db.prepare('SELECT COUNT(*) as cnt FROM users').get();
    const role = count.cnt === 0 ? 'admin' : 'user';

    const result = db.prepare(
      'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)'
    ).run(cleanUsername, passwordHash, role);

    const user = { id: result.lastInsertRowid, username: cleanUsername, role };
    const token = auth.createSession(user);

    res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
    res.status(201).json({ message: 'Kayıt başarılı', token, user });
  } catch (err) {
    console.error('POST /auth/register error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/auth/login', (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Kullanıcı adı ve şifre gereklidir.' });
    }

    const db = getDb();
    const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username.trim());
    if (!user || !auth.verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Geçersiz kullanıcı adı veya şifre.' });
    }

    const token = auth.createSession(user);
    res.cookie('token', token, { httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 });
    res.json({ message: 'Giriş başarılı', token, user: { id: user.id, username: user.username, role: user.role } });
  } catch (err) {
    console.error('POST /auth/login error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/auth/logout', (req, res) => {
  if (req.token) {
    auth.destroySession(req.token);
  }
  res.clearCookie('token');
  res.json({ message: 'Çıkış yapıldı' });
});

router.get('/auth/me', (req, res) => {
  if (!req.user) {
    return res.json({ loggedIn: false, user: null });
  }
  res.json({ loggedIn: true, user: req.user });
});

// ———————————————————————————————————————————————————————————————————————————————— Public Server Directory ————————————————————————————————————————————————————————————————————————————————

router.get('/public-servers', async (req, res) => {
  try {
    const db = getDb();
    const servers = db.prepare(`
      SELECT s.id, s.name, s.description, s.voice_port, s.status, s.created_at, u.username as owner_name
      FROM servers s
      LEFT JOIN users u ON s.user_id = u.id
      ORDER BY s.created_at DESC
    `).all();

    const enriched = await Promise.all(servers.map(async (s) => {
      let containerStatus = 'stopped';
      const serverRow = db.prepare('SELECT container_id FROM servers WHERE id = ?').get(s.id);
      if (serverRow && serverRow.container_id) {
        try {
          containerStatus = await docker.getContainerStatus(serverRow.container_id);
        } catch {
          containerStatus = 'stopped';
        }
      }

      const serverFull = db.prepare('SELECT * FROM servers WHERE id = ?').get(s.id);
      let realInfo = {};
      if (serverRow && serverRow.container_id && containerStatus === 'running' && serverFull) {
        try {
          realInfo = await query.getServerInfo(serverFull);
        } catch {}
      }
      return {
        ...s,
        status: containerStatus,
        clients_online: realInfo.clients ? realInfo.clients.length : 0,
        max_clients: realInfo.max_clients || 32
      };
    }));

    res.json(enriched);
  } catch (err) {
    console.error('GET /public-servers error:', err);
    res.status(500).json({ error: err.message });
  }
});

// ———————————————————————————————————————————————————————————————————————————————— Protected Server Management ————————————————————————————————————————————————————————————————————————————————

router.get('/servers', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    let servers;
    if (req.user.role === 'admin') {
      servers = db.prepare(`
        SELECT s.*, u.username as owner_name 
        FROM servers s 
        LEFT JOIN users u ON s.user_id = u.id 
        ORDER BY s.created_at DESC
      `).all();
    } else {
      servers = db.prepare(`
        SELECT s.*, u.username as owner_name 
        FROM servers s 
        LEFT JOIN users u ON s.user_id = u.id 
        WHERE s.user_id = ? 
        ORDER BY s.created_at DESC
      `).all(req.user.userId);
    }

    const enriched = await Promise.all(servers.map(async (s) => {
      let containerStatus = 'not_found';
      if (s.container_id) {
        try {
          containerStatus = await docker.getContainerStatus(s.container_id);
        } catch {
          containerStatus = 'error';
        }
      }
      return { ...s, container_status: containerStatus };
    }));

    res.json(enriched);
  } catch (err) {
    console.error('GET /servers error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/servers - Create server (Ports are ALWAYS automatically assigned)
 */
router.post('/servers', auth.requireAuth, async (req, res) => {
  try {
    const { name, description } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Sunucu adı gereklidir.' });
    }

    const ports = allocatePorts();
    if (!ports) {
      return res.status(503).json({ error: 'Kullanılabilir boş port havuzu tükenmiştir.' });
    }

    const db = getDb();
    const result = db.prepare(
      'INSERT INTO servers (user_id, name, description, voice_port, query_port, file_port, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      req.user.userId,
      name.trim(),
      (description || '').trim(),
      ports.voice_port,
      ports.query_port,
      ports.file_port,
      'stopped'
    );

    const serverId = result.lastInsertRowid;
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(serverId);

    try {
      await docker.ensureNetwork();
      const containerId = await docker.createContainer(server);
      db.prepare('UPDATE servers SET container_id = ?, status = ? WHERE id = ?')
        .run(containerId, 'running', serverId);
      server.container_id = containerId;
      server.status = 'running';
      // Sync virtual server name with TS3 container after 2 seconds
      setTimeout(() => {
        const ts3query = require('./ts3query');
        ts3query.syncTS3VirtualServerName(server, server.name);
      }, 2500);
    } catch (dockerErr) {
      console.error('Docker container creation failed:', dockerErr);
      server.status = 'error';
      db.prepare('UPDATE servers SET status = ? WHERE id = ?').run('error', serverId);
    }

    res.status(201).json(server);
  } catch (err) {
    console.error('POST /servers error:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/servers/:id - Delete server and purge files
 */
router.delete('/servers/:id', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) {
      return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    }

    if (server.user_id !== req.user.userId && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Bu sunucuyu silme yetkiniz bulunmamaktadır.' });
    }

    if (server.container_id) {
      try {
        await docker.stopContainer(server.container_id);
        await docker.removeContainer(server.container_id);
      } catch (containerErr) {
        console.error('Container removal error:', containerErr);
      }
    }

    const serverDir = path.join(docker.getDataDir(), String(server.id));
    if (fs.existsSync(serverDir)) {
      try {
        fs.rmSync(serverDir, { recursive: true, force: true });
        console.log(`Purged server data folder: ${serverDir}`);
      } catch (fsErr) {
        console.error(`Failed to purge server folder ${serverDir}:`, fsErr);
      }
    }

    releasePorts(server.voice_port);
    db.prepare('DELETE FROM servers WHERE id = ?').run(server.id);

    res.json({ message: 'Sunucu ve dosyaları başarıyla silindi, port boşa çıkarıldı.', server });
  } catch (err) {
    console.error('DELETE /servers/:id error:', err);
    res.status(500).json({ error: err.message });
  }
});

router.post('/servers/:id/start', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    let containerStatus = 'not_found';
    if (server.container_id) {
      try { containerStatus = await docker.getContainerStatus(server.container_id); } catch { containerStatus = 'not_found'; }
    }

    if (!server.container_id || containerStatus === 'not_found') {
      await docker.ensureNetwork();
      const containerId = await docker.createContainer(server);
      db.prepare('UPDATE servers SET container_id = ?, status = ? WHERE id = ?').run(containerId, 'running', server.id);
      return res.json({ message: 'Sunucu başlatıldı', status: 'running' });
    }

    await docker.startContainer(server.container_id);
    db.prepare('UPDATE servers SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run('running', server.id);
    res.json({ message: 'Sunucu başlatıldı', status: 'running' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/servers/:id/stop', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    if (server.container_id) await docker.stopContainer(server.container_id);
    db.prepare('UPDATE servers SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run('stopped', server.id);
    res.json({ message: 'Sunucu durduruldu', status: 'stopped' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/servers/:id/restart', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    if (server.container_id) await docker.restartContainer(server.container_id);
    db.prepare('UPDATE servers SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run('running', server.id);
    res.json({ message: 'Sunucu yeniden başlatıldı', status: 'running' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/servers/:id/logs', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    if (!server.container_id) return res.json({ logs: 'Konteyner henüz oluşturulmadı.' });
    const logs = await docker.getContainerLogs(server.container_id);
    res.json({ logs });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/servers/:id/query - ServerQuery info
 */
router.get('/servers/:id/query', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const info = await query.getServerInfo(server);
    res.json(info);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/servers/:id/details - Public/User Server Details (channels & clients tree)
 */
router.get('/servers/:id/details', async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare(`
      SELECT s.*, u.username as owner_name 
      FROM servers s 
      LEFT JOIN users u ON s.user_id = u.id 
      WHERE s.id = ?
    `).get(req.params.id);

    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });

    const info = await query.getServerInfo(server);
    const tokens = (req.user && (req.user.userId === server.user_id || req.user.role === 'admin'))
      ? await query.getServerTokens(server)
      : [];

    // Calculate uptime string
    const uptimeSec = info.uptime || 0;
    const h = Math.floor(uptimeSec / 3600);
    const m = Math.floor((uptimeSec % 3600) / 60);
    const s = uptimeSec % 60;
    const uptimeStr = `${h} hour(s) ${m} minute(s) ${s} second(s)`;

    res.json({
      server: {
        id: server.id,
        name: info.name || server.name,
        description: server.description,
        voice_port: server.voice_port,
        query_port: server.query_port,
        file_port: server.file_port,
        status: info.status,
        clients_online: info.clients ? info.clients.length : (info.clients_online || 0),
        max_clients: info.max_clients || 32,
        uptime: uptimeSec,
        uptime_str: uptimeStr,
        platform: info.platform || 'Linux',
        version: info.version || '3.13.8',
        welcome_message: info.welcome_message || '',
        created_at: server.created_at,
        owner_name: server.owner_name || 'Sistem'
      },
      channels: info.channels,
      clients: info.clients,
      tokens
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/servers/:id/channels - Create Room
 */
router.post('/servers/:id/channels', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const { name, topic } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Oda adı zorunludur.' });

    const channel = query.createChannel(server, { name, topic });
    res.status(201).json({ message: 'Oda başarıyla oluşturuldu.', channel });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/servers/:id/channels/:cid - Delete Room
 */
router.delete('/servers/:id/channels/:cid', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    query.deleteChannel(server, req.params.cid);
    res.json({ message: 'Oda silindi.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/servers/:id/clients/kick - Kick User
 */
router.post('/servers/:id/clients/kick', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const { clid, reason } = req.body;
    query.kickClient(server, clid, reason);
    res.json({ message: 'Kullanıcı sunucudan atıldı.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * PUT /api/servers/:id/channels/:cid - Update Channel
 */
router.put('/servers/:id/channels/:cid', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const updated = await query.updateChannel(server, req.params.cid, req.body);
    res.json({ message: 'Oda başarıyla güncellendi.', channel: updated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/servers/:id/clients/move - Move Client to Channel
 */
router.post('/servers/:id/clients/move', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const { clid, targetCid } = req.body;
    await query.moveClient(server, clid, targetCid);
    res.json({ message: 'Kullanıcı odaya taşındı.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/servers/:id/clients/group - Assign Group
 */
router.post('/servers/:id/clients/group', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const { clid, group } = req.body;
    await query.assignUserGroup(server, clid, group);
    res.json({ message: 'Kullanıcı yetki grubu güncellendi.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/servers/:id/clients/ban - Ban Client
 */
router.post('/servers/:id/clients/ban', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const banObj = await query.banClient(server, req.body);
    res.status(201).json({ message: 'Kullanıcı yasaklandı.', ban: banObj });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/servers/:id/bans - Get Active Bans
 */
router.get('/servers/:id/bans', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    const bans = await query.getBans(server);
    res.json(bans);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/servers/:id/bans/:banId - Unban User
 */
router.delete('/servers/:id/bans/:banId', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    await query.unbanClient(server, req.params.banId);
    res.json({ message: 'Yasaklama kaldırıldı.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/servers/:id/tokens - Generate Token
 */
router.post('/servers/:id/tokens', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const { description, group } = req.body;
    const tokenObj = await query.generateToken(server, description, group);
    res.status(201).json({ message: 'Yeni yetki anahtarı üretildi.', token: tokenObj });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * PUT /api/servers/:id/settings - Update Server Settings (Manage Virtual Server)
 */
router.put('/servers/:id/settings', auth.requireAuth, async (req, res) => {
  try {
    const db = getDb();
    const server = db.prepare('SELECT * FROM servers WHERE id = ?').get(req.params.id);
    if (!server) return res.status(404).json({ error: 'Sunucu bulunamadı.' });
    if (server.user_id !== req.user.userId && req.user.role !== 'admin') return res.status(403).json({ error: 'Yetkisiz erişim.' });

    const { name, description, password, max_clients, reserved_slots, welcome_message } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Sunucu adı zorunludur.' });

    db.prepare('UPDATE servers SET name = ?, description = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(name.trim(), (description || '').trim(), server.id);

    // Execute real ServerQuery serveredit LIVE on running container
    const ts3query = require('./ts3query');
    await ts3query.realEditServer(server, { name: name.trim(), description, password, max_clients, welcome_message });

    res.json({ message: 'Sunucu ayarları başarıyla güncellendi ve canlı sunucuya uygulandı.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ———————————————————————————————————————————————————————————————————————————————— Ports & Status ————————————————————————————————————————————————————————————————————————————————

router.get('/ports', (req, res) => {
  try {
    const db = getDb();
    const statusFilter = req.query.status || null;
    const ports = getAllPorts(statusFilter);
    const enriched = ports.map(p => {
      if (p.status === 'in_use') {
        const server = db.prepare('SELECT id, name FROM servers WHERE voice_port = ?').get(p.voice_port);
        return { ...p, server: server || null };
      }
      return { ...p, server: null };
    });
    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/ports/stats', (req, res) => {
  try {
    res.json(getPortStats());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/status', async (req, res) => {
  try {
    const db = getDb();
    const serverStats = db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) as running,
        SUM(CASE WHEN status = 'stopped' THEN 1 ELSE 0 END) as stopped,
        SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error
      FROM servers
    `).get();

    res.json({
      servers: serverStats,
      ports: getPortStats(),
      docker_available: true
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/sync', (req, res) => {
  try {
    const freed = syncPorts();
    res.json({ message: 'Sync complete', orphaned_ports_freed: freed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ———————————————————————————————————————————————————————————————————————————————— Admin Routes ————————————————————————————————————————————————————————————————————————————————

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Bu işlem için Yönetici (Admin) yetkisi gereklidir.' });
  }
  next();
}

router.get('/admin/users', requireAdmin, (req, res) => {
  try {
    const db = getDb();
    const users = db.prepare(`
      SELECT u.id, u.username, u.role, u.created_at, COUNT(s.id) as server_count
      FROM users u
      LEFT JOIN servers s ON s.user_id = u.id
      GROUP BY u.id
      ORDER BY u.id ASC
    `).all();
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/admin/users/:id/role', requireAdmin, (req, res) => {
  try {
    const { role } = req.body;
    if (!['user', 'admin'].includes(role)) {
      return res.status(400).json({ error: 'Geçersiz rol.' });
    }
    const db = getDb();
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, req.params.id);
    res.json({ message: 'Kullanıcı rolü güncellendi.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    const userId = req.params.id;
    if (parseInt(userId) === req.user.id) {
      return res.status(400).json({ error: 'Kendi hesabınızı silemezsiniz.' });
    }
    const db = getDb();

    // Find all user's servers and delete containers & files
    const userServers = db.prepare('SELECT * FROM servers WHERE user_id = ?').all(userId);
    for (const s of userServers) {
      try { await docker.removeContainer(s.container_id); } catch (e) {}
      releasePorts(s.voice_port);
      const serverDir = path.join(docker.getDataDir(), String(s.id));
      if (fs.existsSync(serverDir)) {
        try { fs.rmSync(serverDir, { recursive: true, force: true }); } catch (e) {}
      }
    }

    db.prepare('DELETE FROM servers WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);

    res.json({ message: 'Kullanıcı ve tüm sunucuları kalıcı olarak silindi.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

