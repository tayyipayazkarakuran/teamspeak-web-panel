const docker = require('./docker');
const ts3query = require('./ts3query');

async function getServerCredentials(containerId) {
  return await ts3query.getServerQueryCredentials(containerId);
}

async function getServerChannels(server) {
  const channels = await ts3query.getRealChannels(server);
  if (channels && channels.length > 0) return channels;
  // Fallback default only when server is unreachable
  return [
    { cid: 1, pid: 0, name: 'Default Channel', topic: '', max_clients: -1, total_clients: 0 }
  ];
}

async function getServerClients(server) {
  return await ts3query.getRealClients(server);
}

async function getServerInfo(server) {
  let status = 'offline';
  try {
    if (server.container_id) {
      status = await docker.getContainerStatus(server.container_id);
    }
  } catch {}

  // Auto-heal container if not running or container missing
  if (status !== 'running') {
    try {
      const newContainerId = await docker.createContainer(server);
      const { getDb } = require('./db');
      getDb().prepare('UPDATE servers SET container_id = ?, status = ? WHERE id = ?').run(newContainerId, 'running', server.id);
      server.container_id = newContainerId;
      status = 'running';
    } catch (err) {
      console.warn(`Auto-heal container creation error for #${server.id}:`, err.message);
    }
  }

  const creds = await ts3query.getServerQueryCredentials(server.container_id);

  let liveInfo = {};
  let channels = [];
  let clients = [];

  if (status === 'running') {
    const details = await ts3query.getCompleteServerDetails(server);
    if (details) {
      liveInfo = details.liveInfo || {};
      channels = details.channels || [];
      clients = details.clients || [];
    }
  }

  if (channels.length === 0) {
    channels = [{ cid: 1, pid: 0, name: 'Default Channel', topic: '', max_clients: -1, total_clients: 0 }];
  }

  return {
    id: server.id,
    name: liveInfo.name || server.name,
    description: server.description || '',
    status,
    voice_port: server.voice_port,
    query_port: server.query_port,
    file_port: server.file_port,
    clients_online: liveInfo.clients_online !== undefined ? liveInfo.clients_online : clients.length,
    max_clients: liveInfo.max_clients || server.max_clients || 32,
    reserved_slots: server.reserved_slots || 0,
    uptime: liveInfo.uptime || 0,
    platform: liveInfo.platform || 'Linux',
    version: liveInfo.version || '3.13.8',
    welcome_message: liveInfo.welcome_message || server.welcome_message || '',
    privilege_key: creds.token,
    query_admin: 'serveradmin',
    query_password: creds.password,
    query_apikey: creds.apikey,
    channels,
    clients
  };
}

async function createChannel(server, { name, topic }) {
  return await ts3query.realCreateChannel(server, { name, topic });
}

async function updateChannel(server, cid, { name, topic, password, max_clients }) {
  await ts3query.realEditChannel(server, cid, { name, topic, password, max_clients });
  return { cid, name, topic };
}

async function deleteChannel(server, cid) {
  await ts3query.realDeleteChannel(server, cid);
}

async function moveClient(server, clid, targetCid) {
  await ts3query.realMoveClient(server, clid, targetCid);
}

async function assignUserGroup(server, clid, group) {
  // Find sgid from group name
  const groups = await ts3query.getRealServerGroups(server);
  const target = groups.find(g => g.name.toLowerCase() === (group || '').toLowerCase());
  if (target) {
    await ts3query.realAssignServerGroup(server, clid, target.sgid);
  }
}

async function kickClient(server, clid, reason) {
  await ts3query.realKickClient(server, clid, reason);
}

async function banClient(server, { clid, nickname, ip, duration, reason }) {
  return await ts3query.realBanClient(server, { clid, nickname, ip, duration, reason });
}

async function getBans(server) {
  return await ts3query.getRealBans(server);
}

async function unbanClient(server, banId) {
  await ts3query.realUnbanClient(server, banId);
}

async function getServerTokens(server) {
  return await ts3query.getRealTokens(server);
}

async function generateToken(server, description, group) {
  return await ts3query.realGenerateToken(server, description, group);
}

module.exports = {
  getServerCredentials,
  getServerInfo,
  getServerChannels,
  getServerClients,
  createChannel,
  updateChannel,
  deleteChannel,
  moveClient,
  assignUserGroup,
  kickClient,
  banClient,
  getBans,
  unbanClient,
  getServerTokens,
  generateToken
};
