const net = require('net');
const docker = require('./docker');

/**
 * Escape string for TeamSpeak ServerQuery protocol
 */
function escapeTS3(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/\//g, '\\/')
    .replace(/ /g, '\\s')
    .replace(/\|/g, '\\p')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
}

/**
 * Unescape string from TeamSpeak ServerQuery protocol
 */
function unescapeTS3(str) {
  if (!str) return '';
  return String(str)
    .replace(/\\s/g, ' ')
    .replace(/\\p/g, '|')
    .replace(/\\\//g, '/')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\\/g, '\\');
}

/**
 * Parse ServerQuery space-delimited & pipe-delimited output line into array of objects
 */
function parseTS3Response(line) {
  if (!line || line.startsWith('error id=') || line.trim() === '') return [];
  const items = line.split('|');
  return items.map(item => {
    const obj = {};
    const pairs = item.trim().split(' ');
    for (const pair of pairs) {
      if (!pair) continue;
      const idx = pair.indexOf('=');
      if (idx !== -1) {
        const key = pair.substring(0, idx);
        const val = pair.substring(idx + 1);
        obj[key] = unescapeTS3(val);
      } else {
        obj[pair] = true;
      }
    }
    return obj;
  });
}

const credsCache = {};

/**
 * Parse ServerAdmin credentials & token from container logs
 */
async function getServerQueryCredentials(containerId) {
  if (!containerId) return { password: null, apikey: null, token: null };
  if (credsCache[containerId] && credsCache[containerId].password) {
    return credsCache[containerId];
  }

  try {
    // Pass false to get container logs from beginning (not truncated tail)
    const rawLogs = await docker.getContainerLogs(containerId, false);

    const passMatch = rawLogs.match(/password=\s*"([^"]+)"/) || rawLogs.match(/password=\s*"?([^\s"]+)"?\s/);
    const password = passMatch ? passMatch[1] : null;

    const apiMatch = rawLogs.match(/apikey=\s*"([^"]+)"/);
    const apikey = apiMatch ? apiMatch[1] : null;

    const tokenMatch = rawLogs.match(/token=([^\s\r\n]+)/);
    const token = tokenMatch ? tokenMatch[1] : null;

    const res = { password, apikey, token };
    if (password) {
      credsCache[containerId] = res;
    }
    return res;
  } catch (err) {
    return { password: null, apikey: null, token: null };
  }
}

/**
 * Execute a sequence of ServerQuery commands via TCP socket.
 *
 * TS3 ServerQuery protocol (TWO variants observed):
 *  Via localhost: "TS3\n" + "\n" + "Welcome\n" (3 lines) 
 *                 → login → empty + "error id=0" → use → "error id=0" + empty + "error id=0"
 *  Via Docker:   "TS3\n" + "Welcome\n" (2 lines)
 *                 → login → "error id=0" → use → "error id=0"
 */
function runTS3Session(host, port, voicePort, password, commands) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let buffer = '';

    // States: BANNER | LOGGING_IN | USE_SENT | READY
    let state = 'BANNER';
    let bannerLineCount = 0;
    let loginSent = false;
    let useSent = false;
    let useTimer = null;
    let cmdIdx = 0;
    let currentData = '';
    const results = [];
    let settled = false;

    const done = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (useTimer) clearTimeout(useTimer);
      socket.destroy();
      if (err) reject(err);
      else resolve(results);
    };

    const timer = setTimeout(() => {
      done(new Error(`ServerQuery TCP timeout on ${host}:${port}`));
    }, 6000);

    const sendLogin = () => {
      if (!loginSent) {
        loginSent = true;
        state = 'LOGGING_IN';
        socket.write(`login serveradmin ${escapeTS3(password)}\n`);
      }
    };

    const sendUse = () => {
      if (!useSent) {
        useSent = true;
        state = 'USE_SENT';
        // Give 100ms for any extra ACKs from use, then proceed
        useTimer = setTimeout(() => {
          state = 'READY';
          sendNextCmd();
        }, 100);
        socket.write(`use port=${voicePort}\n`);
      }
    };

    const sendNextCmd = () => {
      if (cmdIdx < commands.length) {
        currentData = '';
        socket.write(commands[cmdIdx] + '\n');
      } else {
        done(null);
      }
    };

    socket.connect(port, host, () => {});

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, '').trim();

        if (state === 'BANNER') {
          bannerLineCount++;
          if (line === 'TS3') {
            // First banner line received
          } else if (line.startsWith('Welcome to') || bannerLineCount >= 3) {
            // Got welcome message - send login
            sendLogin();
          }
          // Ignore blank lines in banner phase
        } else if (state === 'LOGGING_IN') {
          if (line.startsWith('error id=')) {
            if (!line.includes('id=0')) return done(new Error(`Login failed: ${line}`));
            sendUse();
          }
          // Skip empty lines while waiting for login response
        } else if (state === 'USE_SENT') {
          // Just collect error responses; timer will advance us to READY
          if (line.startsWith('error id=') && line.includes('id=0')) {
            // Got use ACK - reset timer to extend wait
            clearTimeout(useTimer);
            useTimer = setTimeout(() => {
              state = 'READY';
              sendNextCmd();
            }, 80);
          }
        } else if (state === 'READY') {
          if (line.startsWith('error id=')) {
            results.push(currentData.trim());
            currentData = '';
            cmdIdx++;
            sendNextCmd();
          } else if (line !== '') {
            currentData += (currentData ? '\n' : '') + line;
          }
        }
      }
    });

    socket.on('error', (err) => done(err));
    socket.on('close', () => { if (!settled) done(null); });
  });
}

/**
 * Execute multiple commands on a server
 */
async function runQueries(server, commands) {
  if (!server || !server.container_id) throw new Error('Sunucu konteyneri mevcut değil.');
  const creds = await getServerQueryCredentials(server.container_id);
  if (!creds.password) throw new Error('ServerQuery şifresi loglarda bulunamadı.');

  // Try container hostname first (Docker internal network), fallback to host port mapping
  const containerHost = `teamspeak-${server.id}`;
  const containerQueryPort = 10011; // TS3 server always uses 10011 internally

  try {
    // Internal container TS3 instance listens on default port 9987 / sid=1
    return await runTS3Session(containerHost, containerQueryPort, 9987, creds.password, commands);
  } catch (err1) {
    // Fallback: use host-mapped ports
    return await runTS3Session('127.0.0.1', server.query_port, server.voice_port, creds.password, commands);
  }
}

/**
 * Execute a single command
 */
async function runQuery(server, command) {
  const results = await runQueries(server, [command]);
  return results[0] || '';
}

/**
 * Get server info (name, max_clients, etc.) from serverinfo command
 */
async function getRealServerInfo(server) {
  try {
    const raw = await runQuery(server, 'serverinfo');
    const parsed = parseTS3Response(raw);
    if (!parsed || parsed.length === 0) return {};
    const info = parsed[0];
    const tsName = info.virtualserver_name ? unescapeTS3(info.virtualserver_name) : server.name;

    // If TS3 server is still on default name 'TeamSpeak ]I[ Server', automatically rename to server.name
    if (tsName.includes('TeamSpeak ]I[ Server') && server.name && server.name !== tsName) {
      realEditServer(server, { name: server.name }).catch(() => {});
    }

    return {
      name: tsName.includes('TeamSpeak ]I[ Server') ? server.name : tsName,
      max_clients: parseInt(info.virtualserver_maxclients || 32),
      clients_online: parseInt(info.virtualserver_clientsonline || 0),
      channels_online: parseInt(info.virtualserver_channelsonline || 0),
      uptime: parseInt(info.virtualserver_uptime || 0),
      platform: info.virtualserver_platform || 'Linux',
      version: info.virtualserver_version || '3.13.8',
      welcome_message: info.virtualserver_welcomemessage || '',
      password: info.virtualserver_password || ''
    };
  } catch (err) {
    return {};
  }
}

/**
 * Get authentic live Channels list from TeamSpeak Server
 */
async function getRealChannels(server) {
  try {
    const raw = await runQuery(server, 'channellist -topic -limits');
    const parsed = parseTS3Response(raw);
    if (!parsed || parsed.length === 0) return [];
    return parsed.map(c => ({
      cid: parseInt(c.cid),
      pid: parseInt(c.pid || 0),
      name: c.channel_name || `Kanal #${c.cid}`,
      topic: c.channel_topic || '',
      max_clients: parseInt(c.channel_maxclients || -1),
      total_clients: parseInt(c.total_clients || 0)
    }));
  } catch (err) {
    console.log('getRealChannels error:', err.message);
    return [];
  }
}

/**
 * Get authentic live Clients list from TeamSpeak Server
 */
async function getRealClients(server) {
  try {
    const raw = await runQuery(server, 'clientlist -uid -ip -groups');
    const parsed = parseTS3Response(raw);
    if (!parsed || parsed.length === 0) return [];
    return parsed
      .filter(cl => cl.client_type === '0' || cl.client_type === 0)
      .map(cl => ({
        clid: parseInt(cl.clid),
        cid: parseInt(cl.cid || 1),
        nickname: cl.client_nickname || 'Kullanıcı',
        ip: cl.connection_client_ip || '127.0.0.1',
        group: cl.client_servergroups ? resolveGroupName(cl.client_servergroups) : 'Normal',
        client_type: 0
      }));
  } catch (err) {
    console.log('getRealClients error:', err.message);
    return [];
  }
}

function resolveGroupName(sgids) {
  const ids = String(sgids).split(',');
  if (ids.includes('6')) return 'Server Admin';
  if (ids.includes('5')) return 'Normal';
  return 'Normal';
}

/**
 * Get live server groups
 */
async function getRealServerGroups(server) {
  try {
    const raw = await runQuery(server, 'servergrouplist');
    const parsed = parseTS3Response(raw);
    return parsed.map(g => ({
      sgid: parseInt(g.sgid),
      name: g.name || `Grup #${g.sgid}`,
      type: parseInt(g.type || 1)
    }));
  } catch (err) {
    return [
      { sgid: 6, name: 'Server Admin', type: 1 },
      { sgid: 5, name: 'Normal', type: 1 }
    ];
  }
}

/**
 * Create a channel live on TeamSpeak Server
 */
async function realCreateChannel(server, { name, topic }) {
  const cmd = `channelcreate channel_name=${escapeTS3(name)} channel_topic=${escapeTS3(topic || '')}`;
  const raw = await runQuery(server, cmd);
  const parsed = parseTS3Response(raw);
  const cid = parsed[0] ? parseInt(parsed[0].cid) : 0;
  return { cid, name, topic };
}

/**
 * Edit a channel live on TeamSpeak Server
 */
async function realEditChannel(server, cid, { name, topic, password, max_clients }) {
  let cmd = `channeledit cid=${cid}`;
  if (name) cmd += ` channel_name=${escapeTS3(name)}`;
  if (topic !== undefined) cmd += ` channel_topic=${escapeTS3(topic)}`;
  if (password !== undefined) cmd += ` channel_password=${escapeTS3(password)}`;
  if (max_clients !== undefined) cmd += ` channel_maxclients=${parseInt(max_clients)}`;
  await runQuery(server, cmd);
}

/**
 * Delete a channel live on TeamSpeak Server
 */
async function realDeleteChannel(server, cid) {
  const cmd = `channeldelete cid=${cid} force=1`;
  await runQuery(server, cmd);
}

/**
 * Move a client live on TeamSpeak Server
 */
async function realMoveClient(server, clid, targetCid) {
  const cmd = `clientmove clid=${clid} cid=${targetCid}`;
  await runQuery(server, cmd);
}

/**
 * Kick a client live from TeamSpeak Server
 */
async function realKickClient(server, clid, reason) {
  const cmd = `clientkick clid=${clid} reasonid=5 reasonmsg=${escapeTS3(reason || 'Sunucudan atıldınız')}`;
  await runQuery(server, cmd);
}

/**
 * Ban a client/IP live on TeamSpeak Server
 */
async function realBanClient(server, { clid, nickname, ip, duration, reason }) {
  const cmds = [];
  let banCmd = 'banadd';
  if (ip && ip !== '127.0.0.1' && ip !== '*') banCmd += ` ip=${escapeTS3(ip)}`;
  if (nickname) banCmd += ` name=${escapeTS3(nickname)}`;
  if (reason) banCmd += ` banreason=${escapeTS3(reason)}`;
  // duration in seconds; 0 = permanent
  if (duration && duration !== 'Süresiz') {
    const secs = { '1 Saat': 3600, '1 Gün': 86400, '7 Gün': 604800 };
    banCmd += ` time=${secs[duration] || 0}`;
  }
  cmds.push(banCmd);
  if (clid) cmds.push(`clientkick clid=${clid} reasonid=5 reasonmsg=${escapeTS3(reason || 'Yasaklandınız')}`);

  const results = await runQueries(server, cmds);
  const parsed = parseTS3Response(results[0] || '');
  const banid = parsed[0] ? parseInt(parsed[0].banid) : 1;
  return { id: banid, nickname, ip, duration: duration || 'Süresiz', reason: reason || 'Yasaklandı', created_at: new Date().toISOString() };
}

/**
 * Get live bans list from TeamSpeak Server
 */
async function getRealBans(server) {
  try {
    const raw = await runQuery(server, 'banlist');
    const parsed = parseTS3Response(raw);
    if (!parsed || parsed.length === 0) return [];
    return parsed.map(b => ({
      id: parseInt(b.banid),
      nickname: b.name || '',
      ip: b.ip || '*',
      duration: b.duration === '0' ? 'Süresiz' : `${b.duration} sn`,
      reason: b.reason || '',
      created_at: new Date().toISOString()
    }));
  } catch (err) {
    return [];
  }
}

/**
 * Unban a user live on TeamSpeak Server
 */
async function realUnbanClient(server, banId) {
  const cmd = `bandel banid=${banId}`;
  await runQuery(server, cmd);
}

/**
 * Generate official ServerAdmin privilege token live on TeamSpeak Server
 */
async function realGenerateToken(server, description, group) {
  const creds = await getServerQueryCredentials(server.container_id);
  // Find group ID by fetching server groups first
  let sgid = 6; // default Server Admin
  try {
    const groups = await getRealServerGroups(server);
    const target = groups.find(g => g.name.toLowerCase() === (group || 'server admin').toLowerCase());
    if (target) sgid = target.sgid;
  } catch (e) {}

  const cmd = `tokenadd tokentype=0 tokenid1=${sgid} tokenid2=0 tokendescription=${escapeTS3(description || 'Yetki Anahtarı')}`;
  const raw = await runQuery(server, cmd);
  const parsed = parseTS3Response(raw);
  const token = parsed[0] ? parsed[0].token : null;
  return {
    token,
    group: group || 'Server Admin',
    description: description || 'Yetki Anahtarı',
    created_at: new Date().toISOString()
  };
}

/**
 * Get live token list from TeamSpeak Server
 */
async function getRealTokens(server) {
  try {
    const raw = await runQuery(server, 'tokenlist');
    const parsed = parseTS3Response(raw);
    if (!parsed || parsed.length === 0) return [];
    return parsed.map(t => ({
      token: t.token,
      group: t.tokenid1 === '6' ? 'Server Admin' : 'Normal',
      description: t.tokendescription || '',
      created_at: new Date().toISOString()
    }));
  } catch (err) {
    // Fallback to log-extracted initial token
    const creds = await getServerQueryCredentials(server.container_id);
    if (creds.token) {
      return [{
        token: creds.token,
        group: 'Server Admin',
        description: 'ServerAdmin İlk Kurulum Tokenı',
        created_at: new Date().toISOString()
      }];
    }
    return [];
  }
}

/**
 * Edit virtual server properties LIVE on TeamSpeak Server (Manage Virtual Server)
 */
async function realEditServer(server, { name, description, password, max_clients, welcome_message }) {
  let cmd = 'serveredit';
  if (name) cmd += ` virtualserver_name=${escapeTS3(name)}`;
  if (max_clients !== undefined && max_clients !== null && max_clients !== '') {
    cmd += ` virtualserver_maxclients=${parseInt(max_clients)}`;
  }
  if (password !== undefined) cmd += ` virtualserver_password=${escapeTS3(password)}`;
  if (welcome_message !== undefined || description !== undefined) {
    cmd += ` virtualserver_welcomemessage=${escapeTS3(welcome_message || description || '')}`;
  }

  await runQuery(server, cmd);
  console.log(`Executed real ServerQuery serveredit for #${server.id}: name=${name}, max_clients=${max_clients}`);
}

/**
 * Assign server group to a client
 */
async function realAssignServerGroup(server, clid, sgid) {
  // Need cldbid from clid
  const clientInfoRaw = await runQuery(server, `clientinfo clid=${clid}`);
  const parsed = parseTS3Response(clientInfoRaw);
  const cldbid = parsed[0] ? parsed[0].client_database_id : null;
  if (!cldbid) throw new Error('client_database_id bulunamadı');

  await runQuery(server, `servergroupaddclient sgid=${sgid} cldbid=${cldbid}`);
}

async function syncTS3VirtualServerName(server, name) {
  try {
    await realEditServer(server, { name });
  } catch (err) {
    console.warn(`syncTS3VirtualServerName error for #${server.id}:`, err.message);
  }
}

/**
 * Efficiently fetch all live server info, channels, clients, tokens in a SINGLE ServerQuery TCP session
 */
async function getCompleteServerDetails(server) {
  if (!server || !server.container_id) return null;
  const creds = await getServerQueryCredentials(server.container_id);
  if (!creds.password) return null;

  const commands = [
    'serverinfo',
    'channellist -topic -getflags',
    'clientlist -uid -ip -groups -times',
    'tokenlist'
  ];

  try {
    const results = await runQueries(server, commands);
    if (!results || results.length < 3) return null;

    const rawInfo = results[0] || '';
    const rawChannels = results[1] || '';
    const rawClients = results[2] || '';
    const rawTokens = results[3] || '';

    // Server Info
    const parsedInfoList = parseTS3Response(rawInfo);
    const parsedInfo = parsedInfoList[0] || {};
    const tsName = parsedInfo.virtualserver_name ? unescapeTS3(parsedInfo.virtualserver_name) : server.name;

    if (tsName.includes('TeamSpeak ]I[ Server') && server.name && server.name !== tsName) {
      realEditServer(server, { name: server.name }).catch(() => {});
    }

    const liveInfo = {
      name: tsName.includes('TeamSpeak ]I[ Server') ? server.name : tsName,
      max_clients: parseInt(parsedInfo.virtualserver_maxclients || 32),
      clients_online: parseInt(parsedInfo.virtualserver_clientsonline || 0),
      channels_online: parseInt(parsedInfo.virtualserver_channelsonline || 0),
      uptime: parseInt(parsedInfo.virtualserver_uptime || 0),
      platform: parsedInfo.virtualserver_platform || 'Linux',
      version: parsedInfo.virtualserver_version || '3.13.8',
      welcome_message: parsedInfo.virtualserver_welcomemessage || '',
      status: 'running'
    };

    // Channels
    const parsedChannels = parseTS3Response(rawChannels);
    const channels = parsedChannels.map(c => ({
      cid: parseInt(c.cid),
      pid: parseInt(c.pid || 0),
      name: unescapeTS3(c.channel_name || 'Default Channel'),
      topic: unescapeTS3(c.channel_topic || ''),
      max_clients: parseInt(c.channel_maxclients || -1),
      total_clients: parseInt(c.total_clients || 0)
    }));

    // Clients - filter out ServerQuery admin connection (client_type=1)
    const parsedClients = parseTS3Response(rawClients);
    const clients = parsedClients
      .filter(cl => {
        if (!cl.client_nickname) return false;
        if (cl.client_type === '1' || cl.client_type === 1) return false;
        if (cl.client_nickname.toLowerCase().includes('serveradmin')) return false;
        return true;
      })
      .map(cl => ({
        clid: parseInt(cl.clid),
        cid: parseInt(cl.cid || 1),
        nickname: unescapeTS3(cl.client_nickname || 'Unknown'),
        ip: cl.connection_client_ip || '127.0.0.1',
        group: (cl.client_servergroups && (cl.client_servergroups === '6' || cl.client_servergroups.includes('6'))) ? 'Server Admin' : 'Normal'
      }));

    // Tokens
    const parsedTokens = parseTS3Response(rawTokens);
    const tokens = parsedTokens.map(t => ({
      token: t.token,
      group: t.token_id1 === '6' ? 'Server Admin' : 'Normal',
      description: unescapeTS3(t.token_description || ''),
      created_at: new Date().toISOString()
    }));

    return { liveInfo, channels, clients, tokens };
  } catch (err) {
    console.error(`getCompleteServerDetails error for #${server.id}:`, err.message);
    return null;
  }
}

module.exports = {
  getServerQueryCredentials,
  getRealServerInfo,
  getRealChannels,
  getRealClients,
  getRealServerGroups,
  realCreateChannel,
  realEditChannel,
  realDeleteChannel,
  realMoveClient,
  realKickClient,
  realBanClient,
  getRealBans,
  realUnbanClient,
  realGenerateToken,
  getRealTokens,
  realEditServer,
  realAssignServerGroup,
  syncTS3VirtualServerName,
  getCompleteServerDetails,
  runQueries
};
