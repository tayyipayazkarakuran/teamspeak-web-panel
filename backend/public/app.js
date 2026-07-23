// ─── API Base ──────────────────────────────────────────────────
const API = '/api';
let currentUser = null;

// ─── Utility ───────────────────────────────────────────────────
async function apiFetch(url, options = {}) {
  const res = await fetch(`${API}${url}`, {
    headers: { 'Content-Type': 'application/json', ...options.headers },
    ...options
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'API Hatası');
  return data;
}

function statusBadge(status) {
  const labels = {
    running: () => t('common.status.running'),
    stopped: () => t('common.status.stopped'),
    error: () => t('common.status.error'),
    not_found: () => t('common.status.offline'),
    offline: () => t('common.status.offline')
  };
  const label = labels[status] ? labels[status]() : status;
  return `<span class="status-badge status-${status}"></span>${label}`;
}

function showAlert(id, message, type = 'danger') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = message;
  el.className = `alert alert-${type}`;
  el.classList.remove('d-none');
}

function hideAlert(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('d-none');
}

function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function copyAddress(addr) {
  navigator.clipboard.writeText(addr);
  alert(`${t('common.btn.connect')}: ${addr}`);
}

// ─── Auth System ───────────────────────────────────────────────
async function checkAuth() {
  try {
    const data = await apiFetch('/auth/me');
    const authNav = document.getElementById('authNav');
    if (data.loggedIn) {
      currentUser = data.user;
      if (authNav) {
        authNav.innerHTML = `
          ${currentUser.role === 'admin' ? `<a href="admin.html" class="btn btn-outline-warning btn-sm me-3 fw-bold">${t('nav.admin_panel')}</a>` : ''}
          <span class="navbar-text me-3 text-dark">${escapeHtml(currentUser.username)} <span class="badge bg-secondary">${currentUser.role}</span></span>
          <button class="btn btn-outline-danger btn-sm" onclick="logout()">${t('nav.logout')}</button>
        `;
      }
    } else {
      currentUser = null;
      if (authNav) {
        authNav.innerHTML = `
          <button class="btn btn-outline-secondary btn-sm me-2" data-bs-toggle="modal" data-bs-target="#loginModal">${t('common.login')}</button>
          <button class="btn btn-primary btn-sm" data-bs-toggle="modal" data-bs-target="#registerModal">${t('common.register')}</button>
        `;
      }
    }
  } catch (err) {
    console.error('Auth check error:', err);
  }
}

async function login() {
  hideAlert('loginError');
  const u = document.getElementById('loginUsername').value;
  const p = document.getElementById('loginPassword').value;

  try {
    await apiFetch('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: u, password: p })
    });
    const modal = bootstrap.Modal.getInstance(document.getElementById('loginModal'));
    if (modal) modal.hide();
    window.location.reload();
  } catch (err) {
    showAlert('loginError', err.message);
  }
}

async function register() {
  hideAlert('registerError');
  const u = document.getElementById('regUsername').value;
  const p = document.getElementById('regPassword').value;

  try {
    await apiFetch('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username: u, password: p })
    });
    const modal = bootstrap.Modal.getInstance(document.getElementById('registerModal'));
    if (modal) modal.hide();
    window.location.reload();
  } catch (err) {
    showAlert('registerError', err.message);
  }
}

async function logout() {
  try {
    await apiFetch('/auth/logout', { method: 'POST' });
    window.location.href = '/index.html';
  } catch (err) {
    alert(err.message);
  }
}

// ─── Dashboard & Public Servers ───────────────────────────────
async function loadDashboard() {
  try {
    const data = await apiFetch('/status');
    if (document.getElementById('totalServers')) document.getElementById('totalServers').textContent = data.servers.total || 0;
    if (document.getElementById('runningServers')) document.getElementById('runningServers').textContent = data.servers.running || 0;
    if (document.getElementById('stoppedServers')) document.getElementById('stoppedServers').textContent = data.servers.stopped || 0;
    if (document.getElementById('freePorts')) document.getElementById('freePorts').textContent = data.ports.free || 0;
  } catch (err) {
    console.error('Dashboard load error:', err);
  }
}

async function loadPublicServers() {
  const tbody = document.getElementById('publicServerTableBody');
  if (!tbody) return;

  try {
    const servers = await apiFetch('/public-servers');

    if (servers.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">Aktif çalışan sunucu bulunmamaktadır.</td></tr>';
      return;
    }

    const host = window.location.hostname || 'localhost';

    tbody.innerHTML = servers.map(s => {
      const ts3Url = `ts3server://${host}?port=${s.voice_port}`;
      const addressText = `${host}:${s.voice_port}`;
      const detailUrl = `/server-detail.html?id=${s.id}`;

      return `
        <tr>
          <td>
            <a href="${detailUrl}" class="fw-bold text-decoration-none text-primary fs-6">
              ${escapeHtml(s.name)}
            </a>
          </td>
          <td><span class="badge bg-secondary">${escapeHtml(s.owner_name || 'Sistem')}</span></td>
          <td><span class="badge bg-primary fs-6">${s.voice_port}</span></td>
          <td><span class="badge bg-info text-dark fs-6">${s.clients_online || 0} / ${s.max_clients || 32}</span></td>
          <td>${statusBadge(s.status)}</td>
          <td>
            <a href="${ts3Url}" class="btn btn-sm btn-outline-primary" title="TeamSpeak ile Bağlan">
              Bağlan (${addressText})
            </a>
            <button class="btn btn-sm btn-light border ms-1" onclick="copyAddress('${addressText}')">Kopyala</button>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-danger">Yükleme hatası: ${err.message}</td></tr>`;
  }
}

// ─── User Servers Table ─────────────────────────────────────────
async function loadServerTable() {
  const tbody = document.getElementById('serverTableBody');
  if (!tbody) return;

  try {
    const servers = await apiFetch('/servers');

    if (servers.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="text-center text-muted">Henüz sunucunuz bulunmuyor. "+ Yeni Sunucu Ekle" butonundan ilk sunucunuzu açın.</td></tr>';
      return;
    }

    const host = window.location.hostname || 'localhost';

    tbody.innerHTML = servers.map(s => {
      const ts3Url = `ts3server://${host}?port=${s.voice_port}`;
      const addressText = `${host}:${s.voice_port}`;
      const manageUrl = `/server-manage.html?id=${s.id}`;
      const detailUrl = `/server-detail.html?id=${s.id}`;

      return `
        <tr>
          <td><strong>#${s.id}</strong></td>
          <td>
            <a href="${detailUrl}" class="fw-bold text-decoration-none text-primary">
              ${escapeHtml(s.name)}
            </a>
          </td>
          <td><small class="text-muted">${escapeHtml(s.description || '-')}</small></td>
          <td><span class="badge bg-primary fs-6">${s.voice_port}</span></td>
          <td><span class="badge bg-secondary">${s.query_port}</span></td>
          <td><span class="badge bg-secondary">${s.file_port}</span></td>
          <td>
            <a href="${ts3Url}" class="btn btn-sm btn-outline-primary">
              Bağlan
            </a>
            <button class="btn btn-sm btn-light border ms-1" onclick="copyAddress('${addressText}')">Kopyala</button>
          </td>
          <td>${statusBadge(s.container_status || s.status)}</td>
          <td class="btn-action-group">
            <a href="${manageUrl}" class="btn btn-sm btn-warning fw-bold">Yönet</a>
            ${s.status !== 'running' ? `<button class="btn btn-sm btn-success" title="Başlat" onclick="serverAction(${s.id}, 'start')">Başlat</button>` : ''}
            ${s.status === 'running' ? `<button class="btn btn-sm btn-secondary" title="Durdur" onclick="serverAction(${s.id}, 'stop')">Durdur</button>` : ''}
            <button class="btn btn-sm btn-info text-white" title="Yeniden Başlat" onclick="serverAction(${s.id}, 'restart')">Yeniden Başlat</button>
            <button class="btn btn-sm btn-dark" title="Logları Gör" onclick="viewLogs(${s.id})">Log</button>
            <button class="btn btn-sm btn-danger" title="Sil" onclick="deleteServer(${s.id})">Sil</button>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="9" class="text-center text-muted">Lütfen sunucularınızı görmek için giriş yapınız.</td></tr>`;
  }
}

// ─── Dedicated Server Detail Page ──────────────────────────────
async function loadServerDetail() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  if (!id) return;

  try {
    const data = await apiFetch(`/servers/${id}/details`);
    const s = data.server;

    document.getElementById('detailLoading').classList.add('d-none');
    document.getElementById('detailContent').classList.remove('d-none');

    document.getElementById('serverDetailName').textContent = s.name;
    document.getElementById('serverDetailDesc').textContent = s.description || '';
    document.getElementById('serverDetailOwner').textContent = `Sahibi: ${s.owner_name}`;

    const host = window.location.hostname || 'localhost';
    document.getElementById('connectBtn').href = `ts3server://${host}?port=${s.voice_port}`;

    if (currentUser && (currentUser.username === s.owner_name || currentUser.role === 'admin')) {
      const manageBtn = document.getElementById('manageBtn');
      manageBtn.classList.remove('d-none');
      manageBtn.onclick = () => window.location.href = `/server-manage.html?id=${s.id}`;
    }

    document.getElementById('infoId').textContent = `#${s.id}`;
    document.getElementById('infoAddress').textContent = `${host}:${s.voice_port}`;
    document.getElementById('infoVersion').textContent = s.version || '3.13.8 Linux';
    document.getElementById('infoPlatform').textContent = s.platform || 'Linux';
    document.getElementById('infoUptime').textContent = s.uptime_str || '0 hour(s) 0 minute(s) 0 second(s)';
    document.getElementById('infoClients').textContent = `${data.clients.length} / ${s.max_clients || 32}`;
    document.getElementById('infoMaxClients').textContent = s.max_clients || 32;
    document.getElementById('infoChannels').textContent = data.channels.length;
    document.getElementById('infoVoice').textContent = s.voice_port;
    document.getElementById('infoQuery').textContent = s.query_port;
    document.getElementById('infoFile').textContent = s.file_port;
    document.getElementById('serverDetailStatus').innerHTML = statusBadge(s.status);
    document.getElementById('infoCreated').textContent = new Date(s.created_at).toLocaleString('tr-TR');

    // Welcome message
    if (s.welcome_message) {
      document.getElementById('welcomeCard').style.display = '';
      document.getElementById('infoWelcome').textContent = s.welcome_message;
    }

    // Online badge
    document.getElementById('onlineBadge').textContent = `${data.clients.length} / ${s.max_clients || 32} Online`;

    // Render Live Room & Client Tree
    const treeEl = document.getElementById('channelTree');
    if (!data.channels || data.channels.length === 0) {
      treeEl.innerHTML = '<p class="text-muted">Henüz oda oluşturulmamış.</p>';
      return;
    }

    treeEl.innerHTML = data.channels.map(c => {
      const roomClients = data.clients.filter(cl => cl.cid === c.cid);
      return `
        <div class="channel-item mb-1">
          <div class="d-flex justify-content-between align-items-center">
            <div class="channel-name fw-bold">${escapeHtml(c.name)}</div>
            <span class="badge bg-secondary">${roomClients.length} / ${c.max_clients === -1 ? 'Sınırsız' : c.max_clients}</span>
          </div>
          ${c.topic ? `<div class="channel-topic text-muted small">${escapeHtml(c.topic)}</div>` : ''}
        </div>
        ${roomClients.map(cl => `
          <div class="client-item d-flex justify-content-between align-items-center ps-3 py-1 border-start">
            <span><strong>${escapeHtml(cl.nickname)}</strong> <small class="text-muted">${cl.ip || ''}</small></span>
            <span class="badge bg-success">${cl.group || 'Normal'}</span>
          </div>
        `).join('')}
      `;
    }).join('');
  } catch (err) {
    document.getElementById('detailLoading').innerHTML = `<p class="text-danger">Sunucu verisi alınamadı: ${err.message}</p>`;
  }
}

// ─── Dedicated Server Management Page & TS3 Client View ──────────
let currentManageServerId = null;
let currentServerDetailsData = null;

async function loadServerManage() {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  if (!id) return;
  currentManageServerId = id;

  try {
    const data = await apiFetch(`/servers/${id}/details`);
    currentServerDetailsData = data;
    const s = data.server;

    document.getElementById('manageTitle').textContent = `${s.name} - Yönetim Paneli`;
    document.getElementById('settingsName').value = s.name;
    document.getElementById('settingsDesc').value = s.welcome_message || s.description || '';
    if (document.getElementById('settingsMaxClients')) {
      document.getElementById('settingsMaxClients').value = s.max_clients || 32;
    }

    // Render TS3 Client Interface Tree
    renderTS3ClientTree(data);

    // Render Channels Table
    const chBody = document.getElementById('channelsTableBody');
    if (data.channels.length === 0) {
      chBody.innerHTML = `<tr><td colspan="5" class="text-center text-muted">${t('manage.no_channels')}</td></tr>`;
    } else {
      chBody.innerHTML = data.channels.map(c => `
        <tr>
          <td><strong>#${c.cid}</strong></td>
          <td><strong>${escapeHtml(c.name)}</strong></td>
          <td><small class="text-muted">${escapeHtml(c.topic || '-')}</small></td>
          <td><span class="badge bg-info text-dark">${c.max_clients === -1 ? t('common.unlimited') : c.max_clients}</span></td>
          <td>
            <button class="btn btn-sm btn-outline-primary me-1" onclick="openEditChannelModal(${c.cid})">${t('manage.btn.edit')}</button>
            <button class="btn btn-sm btn-danger" onclick="deleteChannel(${c.cid})">${t('manage.btn.delete')}</button>
          </td>
        </tr>
      `).join('');
    }

    // Render Clients Table
    const clBody = document.getElementById('clientsTableBody');
    if (data.clients.length === 0) {
      clBody.innerHTML = `<tr><td colspan="6" class="text-center text-muted">${t('manage.no_clients')}</td></tr>`;
    } else {
      clBody.innerHTML = data.clients.map(cl => `
        <tr>
          <td>#${cl.clid}</td>
          <td><strong>${escapeHtml(cl.nickname)}</strong></td>
          <td><span class="badge bg-warning text-dark">${cl.group || 'Server Admin'}</span></td>
          <td>Oda #${cl.cid}</td>
          <td><code>${cl.ip || '127.0.0.1'}</code></td>
          <td>
            <button class="btn btn-sm btn-outline-info me-1" onclick="openAssignGroupModal(${cl.clid}, '${cl.group || 'Server Admin'}')">${t('manage.btn.perm')}</button>
            <button class="btn btn-sm btn-warning text-dark me-1" onclick="kickClient(${cl.clid})">${t('manage.btn.kick')}</button>
            <button class="btn btn-sm btn-danger" onclick="openBanUserModal(${cl.clid}, '${escapeHtml(cl.nickname)}', '${cl.ip}')">${t('manage.btn.ban')}</button>
          </td>
        </tr>
      `).join('');
    }

    // Render Bans Table
    loadBans();

    // Render Tokens Table
    const tkBody = document.getElementById('tokensTableBody');
    if (data.tokens.length === 0) {
      tkBody.innerHTML = `<tr><td colspan="5" class="text-center text-muted">${t('manage.no_tokens')}</td></tr>`;
    } else {
      tkBody.innerHTML = data.tokens.map(tData => `
        <tr>
          <td><code class="text-primary fw-bold">${tData.token}</code></td>
          <td><span class="badge bg-warning text-dark">${tData.group || 'Server Admin'}</span></td>
          <td>${escapeHtml(tData.description || '-')}</td>
          <td><small>${new Date(tData.created_at).toLocaleString()}</small></td>
          <td>
            <button class="btn btn-sm btn-outline-secondary" onclick="copyAddress('${tData.token}')">${t('manage.btn.copy')}</button>
          </td>
        </tr>
      `).join('');
    }
  } catch (err) {
    alert(`${err.message}`);
  }
}

// ─── Render TS3 Client Interactive Tree ────────────────────────
function renderTS3ClientTree(data) {
  const treePane = document.getElementById('ts3TreePane');
  if (!treePane) return;

  treePane.oncontextmenu = (e) => showContextMenu(e, 'background');

  const s = data.server;
  let html = `
    <div class="ts3-tree-item fw-bold text-primary mb-2" onclick="inspectItem('server')" oncontextmenu="showContextMenu(event, 'server')">
      ${escapeHtml(s.name)}
    </div>
  `;

  for (const c of data.channels) {
    const roomClients = data.clients.filter(cl => cl.cid === c.cid);

    html += `
      <div class="ts3-tree-item channel-drop-target text-dark border-bottom py-1" 
           data-cid="${c.cid}"
           onclick="inspectItem('channel', ${c.cid})" 
           oncontextmenu="showContextMenu(event, 'channel', ${c.cid})"
           ondragover="handleDragOver(event)"
           ondragleave="handleDragLeave(event)"
           ondrop="handleDrop(event, ${c.cid})">
        [Ch] <strong>${escapeHtml(c.name)}</strong>
        <span class="badge bg-light text-muted ms-1">${roomClients.length}${c.max_clients !== -1 ? '/' + c.max_clients : ''}</span>
        ${c.topic ? `<small class="text-muted ms-2">${escapeHtml(c.topic)}</small>` : ''}
      </div>
    `;

    for (const cl of roomClients) {
      html += `
        <div class="ts3-tree-item ts3-tree-client" 
             draggable="true"
             data-clid="${cl.clid}"
             data-cid="${c.cid}"
             onclick="inspectItem('client', ${cl.clid})" 
             oncontextmenu="showContextMenu(event, 'client', ${cl.clid})"
             ondragstart="handleDragStart(event, ${cl.clid})">
          [U] ${escapeHtml(cl.nickname)} <small class="badge bg-warning text-dark ms-1">${cl.group || 'Normal'}</small>
        </div>
      `;
    }
  }

  treePane.innerHTML = html;
  inspectItem('server');
}

function inspectItem(type, id) {
  if (!currentServerDetailsData) return;
  const s = currentServerDetailsData.server;
  const infoPane = document.getElementById('inspectContent');
  const title = document.getElementById('inspectTitle');

  if (type === 'server') {
    title.textContent = `Sunucu: ${s.name}`;
    infoPane.innerHTML = `
      <table class="table table-sm align-middle mt-2">
        <tr><th>Address:</th><td>localhost:${s.voice_port}</td></tr>
        <tr><th>Version:</th><td>${s.version || '3.13.8'}</td></tr>
        <tr><th>Platform:</th><td>${s.platform || 'Linux'}</td></tr>
        <tr><th>License:</th><td>No License</td></tr>
        <tr><th>Uptime:</th><td>${s.uptime_str || '-'}</td></tr>
        <tr><th>Current Clients:</th><td>${s.clients_online !== undefined ? s.clients_online : currentServerDetailsData.clients.length} / ${s.max_clients || 32}</td></tr>
        <tr><th>Current Channels:</th><td>${currentServerDetailsData.channels.length}</td></tr>
        <tr><th>Query Port:</th><td>${s.query_port}</td></tr>
        <tr><th>File Port:</th><td>${s.file_port}</td></tr>
      </table>
    `;
  } else if (type === 'channel') {
    const ch = currentServerDetailsData.channels.find(c => c.cid === id);
    if (!ch) return;
    title.textContent = `Oda: ${ch.name}`;
    infoPane.innerHTML = `
      <table class="table table-sm align-middle mt-2">
        <tr><th>CID:</th><td>#${ch.cid}</td></tr>
        <tr><th>Oda Adı:</th><td>${escapeHtml(ch.name)}</td></tr>
        <tr><th>Topic:</th><td>${escapeHtml(ch.topic || 'Yok')}</td></tr>
        <tr><th>Maks İstemci:</th><td>${ch.max_clients === -1 ? 'Sınırsız' : ch.max_clients}</td></tr>
      </table>
      <button class="btn btn-sm btn-primary mt-2" onclick="openEditChannelModal(${ch.cid})">Odayı Düzenle</button>
    `;
  } else if (type === 'client') {
    const cl = currentServerDetailsData.clients.find(c => c.clid === id);
    if (!cl) return;
    title.textContent = `Kullanıcı: ${cl.nickname}`;
    infoPane.innerHTML = `
      <table class="table table-sm align-middle mt-2">
        <tr><th>CLID:</th><td>#${cl.clid}</td></tr>
        <tr><th>Nick:</th><td>${escapeHtml(cl.nickname)}</td></tr>
        <tr><th>IP:</th><td>${cl.ip || '127.0.0.1'}</td></tr>
        <tr><th>Yetki Grubu:</th><td><span class="badge bg-warning text-dark">${cl.group || 'Server Admin'}</span></td></tr>
      </table>
      <div class="mt-2">
        <button class="btn btn-sm btn-warning text-dark me-1" onclick="kickClient(${cl.clid})">Kick</button>
        <button class="btn btn-sm btn-danger" onclick="openBanUserModal(${cl.clid}, '${escapeHtml(cl.nickname)}', '${cl.ip}')">Ban</button>
      </div>
    `;
  }
}

// ─── Drag and Drop Client Moving ───────────────────────────────
let draggedClid = null;

function handleDragStart(e, clid) {
  draggedClid = clid;
  e.dataTransfer.setData('text/plain', clid);
}

function handleDragOver(e) {
  e.preventDefault();
  e.currentTarget.classList.add('drag-over');
}

function handleDragLeave(e) {
  e.currentTarget.classList.remove('drag-over');
}

async function handleDrop(e, targetCid) {
  e.preventDefault();
  e.currentTarget.classList.remove('drag-over');
  if (!draggedClid) return;

  try {
    await apiFetch(`/servers/${currentManageServerId}/clients/move`, {
      method: 'POST',
      body: JSON.stringify({ clid: draggedClid, targetCid })
    });
    logTS3Console(`Client #${draggedClid} moved to channel #${targetCid}`);
    loadServerManage();
  } catch (err) {
    alert(err.message);
  } finally {
    draggedClid = null;
  }
}

function logTS3Console(msg) {
  const buf = document.getElementById('ts3LogBuffer');
  if (buf) {
    const time = new Date().toLocaleTimeString();
    buf.innerHTML += `<br>[${time}] ${escapeHtml(msg)}`;
  }
}

// ─── Context Menu ──────────────────────────────────────────────
function showContextMenu(e, type, id) {
  e.preventDefault();
  e.stopPropagation();
  const menu = document.getElementById('contextMenu');
  if (!menu) return;

  let items = '';
  if (type === 'channel') {
    items = `
      <div class="context-menu-item" onclick="openEditChannelModal(${id}); hideContextMenu();">${t('manage.btn.edit')}</div>
      <div class="context-menu-item" onclick="deleteChannel(${id}); hideContextMenu();">${t('manage.btn.delete')}</div>
    `;
  } else if (type === 'client') {
    items = `
      <div class="context-menu-item" onclick="kickClient(${id}); hideContextMenu();">${t('manage.btn.kick')}</div>
      <div class="context-menu-item" onclick="openBanUserModal(${id}, '', '127.0.0.1'); hideContextMenu();">${t('manage.btn.ban')}</div>
      <div class="context-menu-item" onclick="assignGroup(${id}, 'Server Admin'); hideContextMenu();">Server Admin</div>
      <div class="context-menu-item" onclick="assignGroup(${id}, 'Normal'); hideContextMenu();">Normal</div>
    `;
  } else {
    items = `
      <div class="context-menu-item" onclick="openAddChannelModal(); hideContextMenu();">${t('manage.channel.add_title')}</div>
      <div class="context-menu-item" onclick="openServerSettingsTab(); hideContextMenu();">${t('manage.settings.title')}</div>
      <div class="context-menu-item" onclick="loadServerManage(); hideContextMenu();">${t('manage.ts3.refresh')}</div>
    `;
  }

  menu.innerHTML = items;
  menu.style.left = `${e.pageX}px`;
  menu.style.top = `${e.pageY}px`;
  menu.style.display = 'block';
}

function openAddChannelModal() {
  const modal = new bootstrap.Modal(document.getElementById('addChannelModal'));
  modal.show();
}

function openServerSettingsTab() {
  const tabBtn = document.getElementById('settings-tab');
  if (tabBtn) {
    const tab = new bootstrap.Tab(tabBtn);
    tab.show();
  }
}

function hideContextMenu() {
  const menu = document.getElementById('contextMenu');
  if (menu) menu.style.display = 'none';
}

document.addEventListener('click', hideContextMenu);

// ─── Channel Edit Modal Logic ──────────────────────────────────
function openEditChannelModal(cid) {
  if (!currentServerDetailsData) return;
  const ch = currentServerDetailsData.channels.find(c => c.cid === cid);
  if (!ch) return;

  document.getElementById('editCid').value = ch.cid;
  document.getElementById('editChannelName').value = ch.name;
  document.getElementById('editChannelTopic').value = ch.topic || '';
  document.getElementById('editChannelPassword').value = ch.password || '';
  document.getElementById('editChannelMaxClients').value = ch.max_clients !== undefined ? ch.max_clients : -1;

  const modal = new bootstrap.Modal(document.getElementById('editChannelModal'));
  modal.show();
}

async function submitEditChannel() {
  const cid = document.getElementById('editCid').value;
  const name = document.getElementById('editChannelName').value;
  const topic = document.getElementById('editChannelTopic').value;
  const password = document.getElementById('editChannelPassword').value;
  const max_clients = document.getElementById('editChannelMaxClients').value;

  try {
    await apiFetch(`/servers/${currentManageServerId}/channels/${cid}`, {
      method: 'PUT',
      body: JSON.stringify({ name, topic, password, max_clients })
    });
    const modal = bootstrap.Modal.getInstance(document.getElementById('editChannelModal'));
    if (modal) modal.hide();
    logTS3Console(`Channel #${cid} properties updated: ${name}`);
    loadServerManage();
  } catch (err) {
    alert(err.message);
  }
}

// ─── Ban & Group Management ────────────────────────────────────
function openBanUserModal(clid, nickname, ip) {
  document.getElementById('banClid').value = clid || '';
  document.getElementById('banNickname').value = nickname || '';
  document.getElementById('banIp').value = ip || '127.0.0.1';

  const modal = new bootstrap.Modal(document.getElementById('banUserModal'));
  modal.show();
}

function openBanModal() {
  openBanUserModal('', '', '127.0.0.1');
}

async function submitBanUser() {
  const clid = document.getElementById('banClid').value;
  const nickname = document.getElementById('banNickname').value;
  const ip = document.getElementById('banIp').value;
  const duration = document.getElementById('banDuration').value;
  const reason = document.getElementById('banReason').value;

  try {
    await apiFetch(`/servers/${currentManageServerId}/clients/ban`, {
      method: 'POST',
      body: JSON.stringify({ clid, nickname, ip, duration, reason })
    });
    const modal = bootstrap.Modal.getInstance(document.getElementById('banUserModal'));
    if (modal) modal.hide();
    logTS3Console(`User ${nickname} (${ip}) banned`);
    loadServerManage();
  } catch (err) {
    alert(err.message);
  }
}

async function loadBans() {
  const tbody = document.getElementById('bansTableBody');
  if (!tbody || !currentManageServerId) return;

  try {
    const bans = await apiFetch(`/servers/${currentManageServerId}/bans`);
    if (bans.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">Yasaklı kullanıcı bulunmuyor.</td></tr>';
    } else {
      tbody.innerHTML = bans.map(b => `
        <tr>
          <td>#${b.id}</td>
          <td><strong>${escapeHtml(b.nickname)}</strong></td>
          <td><code>${b.ip}</code></td>
          <td><span class="badge bg-warning text-dark">${b.duration}</span></td>
          <td><small>${escapeHtml(b.reason)}</small></td>
          <td>
            <button class="btn btn-sm btn-outline-danger" onclick="unbanUser(${b.id})">Yasağı Kaldır</button>
          </td>
        </tr>
      `).join('');
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-danger">${err.message}</td></tr>`;
  }
}

async function unbanUser(banId) {
  if (!confirm(`Yasak #${banId} kaldırılacak. Emin misiniz?`)) return;
  try {
    await apiFetch(`/servers/${currentManageServerId}/bans/${banId}`, { method: 'DELETE' });
    loadServerManage();
  } catch (err) {
    alert(err.message);
  }
}

async function assignGroup(clid, group) {
  try {
    await apiFetch(`/servers/${currentManageServerId}/clients/group`, {
      method: 'POST',
      body: JSON.stringify({ clid, group })
    });
    logTS3Console(`Client #${clid} assigned to group '${group}'`);
    loadServerManage();
  } catch (err) {
    alert(err.message);
  }
}

function openAssignGroupModal(clid, currentGroup) {
  const group = prompt('Kullanıcıya atanacak yetki grubunu girin (Server Admin / Normal / Guest):', currentGroup);
  if (group) assignGroup(clid, group);
}

function openTokenModal() {
  const desc = prompt('Yetki anahtarı açıklaması:', 'Yönetici Yetki Anahtarı');
  if (desc === null) return;
  const group = prompt('Yetki Grubu (Server Admin / Normal):', 'Server Admin');
  if (group === null) return;

  generateNewTokenWithGroup(desc, group);
}

async function generateNewTokenWithGroup(desc, group) {
  try {
    const res = await apiFetch(`/servers/${currentManageServerId}/tokens`, {
      method: 'POST',
      body: JSON.stringify({ description: desc, group })
    });
    alert(`Yeni yetki anahtarı üretildi:\n\n${res.token.token}`);
    loadServerManage();
  } catch (err) {
    alert(err.message);
  }
}

// ─── Actions & Handlers ────────────────────────────────────────
async function addChannel() {
  hideAlert('channelAlert');
  const name = document.getElementById('channelName').value;
  const topic = document.getElementById('channelTopic').value;
  const password = document.getElementById('channelPassword').value;

  try {
    await apiFetch(`/servers/${currentManageServerId}/channels`, {
      method: 'POST',
      body: JSON.stringify({ name, topic, password })
    });
    const modal = bootstrap.Modal.getInstance(document.getElementById('addChannelModal'));
    if (modal) modal.hide();
    document.getElementById('addChannelForm').reset();
    logTS3Console(`New channel created: ${name}`);
    loadServerManage();
  } catch (err) {
    showAlert('channelAlert', err.message);
  }
}

async function deleteChannel(cid) {
  if (!confirm(`Oda #${cid} silinecek. Emin misiniz?`)) return;
  try {
    await apiFetch(`/servers/${currentManageServerId}/channels/${cid}`, { method: 'DELETE' });
    logTS3Console(`Channel #${cid} deleted`);
    loadServerManage();
  } catch (err) {
    alert(err.message);
  }
}

async function kickClient(clid) {
  if (!confirm(`Kullanıcı #${clid} sunucudan atılacak. Emin misiniz?`)) return;
  try {
    await apiFetch(`/servers/${currentManageServerId}/clients/kick`, {
      method: 'POST',
      body: JSON.stringify({ clid, reason: 'Yönetici tarafından atıldı' })
    });
    logTS3Console(`Client #${clid} kicked from server`);
    loadServerManage();
  } catch (err) {
    alert(err.message);
  }
}

async function saveSettings() {
  hideAlert('settingsAlert');
  const name = document.getElementById('settingsName').value;
  const password = document.getElementById('settingsPassword').value;
  const max_clients = document.getElementById('settingsMaxClients').value;
  const reserved_slots = document.getElementById('settingsReservedSlots').value;
  const welcome_message = document.getElementById('settingsDesc').value;

  try {
    await apiFetch(`/servers/${currentManageServerId}/settings`, {
      method: 'PUT',
      body: JSON.stringify({ name, password, max_clients, reserved_slots, welcome_message, description: welcome_message })
    });
    alert('Sunucu ayarları kaydedildi ve canlı TeamSpeak 3 sunucusuna uygulandı.');
    logTS3Console(`Server properties edited: name=${name}, max_clients=${max_clients}`);
    loadServerManage();
  } catch (err) {
    showAlert('settingsAlert', err.message);
  }
}

async function serverAction(id, action) {
  try {
    await apiFetch(`/servers/${id}/${action}`, { method: 'POST' });
    loadServerTable();
    loadDashboard();
  } catch (err) {
    alert(`Hata: ${err.message}`);
  }
}

async function addServer() {
  const btn = document.getElementById('addServerBtn');
  btn.disabled = true;
  hideAlert('addError');

  const body = {
    name: document.getElementById('serverName').value,
    description: document.getElementById('serverDesc').value
  };

  try {
    await apiFetch('/servers', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    const modal = bootstrap.Modal.getInstance(document.getElementById('addServerModal'));
    if (modal) modal.hide();
    document.getElementById('addServerForm').reset();
    loadServerTable();
    loadDashboard();
  } catch (err) {
    showAlert('addError', err.message);
  } finally {
    btn.disabled = false;
  }
}

async function deleteServer(id) {
  if (!confirm(`Sunucu #${id} ve tüm disk dosyaları kalıcı olarak silinecek. Emin misiniz?`)) return;

  try {
    await apiFetch(`/servers/${id}`, { method: 'DELETE' });
    loadServerTable();
    loadDashboard();
    loadPublicServers();
  } catch (err) {
    alert(`Silme hatası: ${err.message}`);
  }
}

async function viewLogs(id) {
  try {
    const data = await apiFetch(`/servers/${id}/logs`);
    document.getElementById('logsContent').textContent = data.logs || 'Log bulunamadı.';
    document.getElementById('logsModalTitle').textContent = `Sunucu #${id} Konteyner Logları`;
    const modal = new bootstrap.Modal(document.getElementById('logsModal'));
    modal.show();
  } catch (err) {
    alert(`Log hatası: ${err.message}`);
  }
}

async function loadPortMap() {
  const container = document.getElementById('portMap');
  if (!container) return;

  try {
    const ports = await apiFetch('/ports?status=');
    const free = ports.filter(p => p.status === 'free').length;
    const used = ports.filter(p => p.status === 'in_use').length;

    if (document.getElementById('freeCount')) document.getElementById('freeCount').textContent = `Boş: ${free}`;
    if (document.getElementById('usedCount')) document.getElementById('usedCount').textContent = `Kullanımda: ${used}`;

    const showPorts = ports.slice(0, 200);

    container.innerHTML = showPorts.map(p => `
      <div class="port-block ${p.status}" title="Voice: ${p.voice_port} | Query: ${p.query_port} | File: ${p.file_port}${p.server ? ' | ' + p.server.name : ''}">
        <div class="block-id">#${p.id}</div>
        <div class="block-ports">V:${p.voice_port}</div>
        <div class="block-ports">Q:${p.query_port}</div>
        ${p.server ? `<div class="block-server">${escapeHtml(p.server.name)}</div>` : ''}
      </div>
    `).join('');

    if (ports.length > 200) {
      container.innerHTML += `<p class="text-muted text-center mt-3">...ve ${ports.length - 200} port bloğu daha (ilk 200 gösteriliyor)</p>`;
    }
  } catch (err) {
    container.innerHTML = `<p class="text-danger text-center">Yüklenirken hata: ${err.message}</p>`;
  }
}

async function syncPorts() {
  try {
    const result = await apiFetch('/sync', { method: 'POST' });
    alert(`Senkronizasyon tamamlandı! ${result.orphaned_ports_freed} port bloğu temizlendi.`);
    loadPortMap();
    loadServerTable();
    loadDashboard();
  } catch (err) {
    alert(`Senkronizasyon hatası: ${err.message}`);
  }
}

// ─── Admin Panel Route Guard & Load ────────────────────────────
async function loadAdminPanel() {
  if (!document.getElementById('adminUsersTableBody')) return;

  try {
    const me = await apiFetch('/auth/me');
    if (!me.loggedIn || me.user.role !== 'admin') {
      alert('Bu sayfaya yalnızca sistem yöneticileri (Admin) erişebilir.');
      window.location.href = 'index.html';
      return;
    }

    // Load Users
    const users = await apiFetch('/admin/users');
    document.getElementById('statUsers').textContent = users.length;
    document.getElementById('userCountBadge').textContent = `${users.length} Kullanıcı`;

    const uTbody = document.getElementById('adminUsersTableBody');
    if (users.length === 0) {
      uTbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">Kullanıcı bulunmuyor.</td></tr>';
    } else {
      uTbody.innerHTML = users.map(u => `
        <tr>
          <td><strong>#${u.id}</strong></td>
          <td><strong>${escapeHtml(u.username)}</strong></td>
          <td>
            <span class="badge ${u.role === 'admin' ? 'bg-warning text-dark' : 'bg-secondary'}">${u.role}</span>
          </td>
          <td><span class="badge bg-primary">${u.server_count} Sunucu</span></td>
          <td><small class="text-muted">${new Date(u.created_at).toLocaleString()}</small></td>
          <td>
            <button class="btn btn-sm ${u.role === 'admin' ? 'btn-outline-secondary' : 'btn-outline-warning text-dark'} me-1" onclick="toggleUserRole(${u.id}, '${u.role}')">
              ${u.role === 'admin' ? 'User Yap' : 'Admin Yap'}
            </button>
            <button class="btn btn-sm btn-danger" onclick="deleteUser(${u.id})">Sil</button>
          </td>
        </tr>
      `).join('');
    }

    // Load All Servers for Admin
    const servers = await apiFetch('/public-servers');
    document.getElementById('statTotalServers').textContent = servers.length;
    document.getElementById('statRunningServers').textContent = servers.filter(s => s.status === 'running').length;
    document.getElementById('serverCountBadge').textContent = `${servers.length} Sunucu`;

    const sTbody = document.getElementById('adminServersTableBody');
    if (servers.length === 0) {
      sTbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">Sistemde açık sunucu bulunmuyor.</td></tr>';
    } else {
      sTbody.innerHTML = servers.map(s => {
        const manageUrl = `/server-manage.html?id=${s.id}`;
        return `
          <tr>
            <td><strong>#${s.id}</strong></td>
            <td><a href="/server-detail.html?id=${s.id}" class="fw-bold text-decoration-none text-primary">${escapeHtml(s.name)}</a></td>
            <td><span class="badge bg-secondary">${escapeHtml(s.owner_name || 'Sistem')}</span></td>
            <td><span class="badge bg-primary fs-6">${s.voice_port}</span></td>
            <td><span class="badge bg-secondary">${s.query_port}</span></td>
            <td>${statusBadge(s.status)}</td>
            <td class="btn-action-group">
              <a href="${manageUrl}" class="btn btn-sm btn-warning fw-bold">Yönet</a>
              ${s.status !== 'running' ? `<button class="btn btn-sm btn-success" onclick="serverAction(${s.id}, 'start')">Başlat</button>` : ''}
              ${s.status === 'running' ? `<button class="btn btn-sm btn-secondary" onclick="serverAction(${s.id}, 'stop')">Durdur</button>` : ''}
              <button class="btn btn-sm btn-info text-white" onclick="serverAction(${s.id}, 'restart')">Yeniden Başlat</button>
              <button class="btn btn-sm btn-dark" onclick="viewLogs(${s.id})">Log</button>
              <button class="btn btn-sm btn-danger" onclick="deleteServer(${s.id})">Sil</button>
            </td>
          </tr>
        `;
      }).join('');
    }

    // Load Port Stats
    const statusData = await apiFetch('/status');
    if (statusData && statusData.ports) {
      document.getElementById('statFreePorts').textContent = statusData.ports.free || 0;
    }
  } catch (err) {
    console.error('Admin load error:', err);
    window.location.href = 'index.html';
  }
}

async function toggleUserRole(id, currentRole) {
  const newRole = currentRole === 'admin' ? 'user' : 'admin';
  if (!confirm(`Kullanıcı #${id} rolü '${newRole}' olarak değiştirilecek. Emin misiniz?`)) return;

  try {
    await apiFetch(`/admin/users/${id}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role: newRole })
    });
    loadAdminPanel();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteUser(id) {
  if (!confirm(`Kullanıcı #${id} ve kullanıcıya ait TÜM sunucular ve dosyalar kalıcı olarak silinecek. Emin misiniz?`)) return;

  try {
    await apiFetch(`/admin/users/${id}`, { method: 'DELETE' });
    loadAdminPanel();
  } catch (err) {
    alert(`Silme hatası: ${err.message}`);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  checkAuth();
  if (document.getElementById('publicServerTableBody')) loadPublicServers();
  if (document.getElementById('serverTableBody')) loadServerTable();
  if (document.getElementById('totalServers')) loadDashboard();
  if (document.getElementById('adminUsersTableBody')) loadAdminPanel();
});

document.addEventListener('langchange', () => {
  checkAuth();
  if (document.getElementById('publicServerTableBody')) loadPublicServers();
  if (document.getElementById('serverTableBody')) loadServerTable();
  if (document.getElementById('totalServers')) loadDashboard();
  if (document.getElementById('adminUsersTableBody')) loadAdminPanel();
  if (typeof currentManageServerId !== 'undefined' && currentManageServerId) loadServerManage();
  if (typeof loadServerDetail === 'function' && document.getElementById('detailContent')) loadServerDetail();
});
