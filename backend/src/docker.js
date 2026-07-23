const Docker = require('dockerode');
const fs = require('fs');
const path = require('path');
const { getDb } = require('./db');

const docker = new Docker({ socketPath: process.env.DOCKER_SOCK || '/var/run/docker.sock' });

const TEASPEAK_IMAGE = process.env.TEASPEAK_IMAGE || 'teamspeak:latest';
const NETWORK_NAME = process.env.NETWORK_NAME || 'teamspeak-network';

/**
 * Ensure the Docker network exists.
 */
async function ensureNetwork() {
  try {
    const networks = await docker.listNetworks();
    const exists = networks.find(n => n.Name === NETWORK_NAME);
    if (!exists) {
      await docker.createNetwork({
        Name: NETWORK_NAME,
        Driver: 'bridge',
        CheckDuplicate: true
      });
      console.log(`Created Docker network: ${NETWORK_NAME}`);
    }
  } catch (err) {
    console.error('Error ensuring network:', err.message);
  }
}

/**
 * Ensure the required TeamSpeak Docker image is present locally.
 */
async function ensureImage(imageName) {
  try {
    const images = await docker.listImages();
    const exists = images.some(img => img.RepoTags && img.RepoTags.includes(imageName));
    if (!exists) {
      console.log(`Pulling missing Docker image: ${imageName}...`);
      await new Promise((resolve, reject) => {
        docker.pull(imageName, (err, stream) => {
          if (err) return reject(err);
          docker.modem.followProgress(stream, (err, output) => {
            if (err) reject(err);
            else resolve(output);
          });
        });
      });
      console.log(`Successfully pulled image: ${imageName}`);
    }
  } catch (err) {
    console.warn(`Error ensuring Docker image ${imageName}:`, err.message);
  }
}

/**
 * Create and start a TeamSpeak container.
 * @param {object} server - Server record from DB
 * @returns {Promise<string>} container ID
 */
async function createContainer(server) {
  await ensureImage(TEASPEAK_IMAGE);
  const containerName = `teamspeak-${server.id}`;

  // Ensure host directory structure and config.yml exist before container starts
  prepareServerConfig(server);

  // Remove existing container with same name if any
  try {
    const existing = await docker.getContainer(containerName).inspect();
    if (existing) {
      await docker.getContainer(containerName).remove({ force: true });
      console.log(`Removed existing container: ${containerName}`);
    }
  } catch (err) {
    // Container doesn't exist, that's fine
  }

  const isTS6 = TEASPEAK_IMAGE.includes('teamspeak6') || TEASPEAK_IMAGE.includes('teamspeak6-server');
  const isOfficialTS3 = TEASPEAK_IMAGE.includes('teamspeak') && !TEASPEAK_IMAGE.includes('teaspeak') && !isTS6;

  let containerConfig;

  if (isTS6) {
    containerConfig = {
      name: containerName,
      Image: TEASPEAK_IMAGE,
      User: '0:0',
      Env: [
        'TSSERVER_LICENSE_ACCEPTED=accept',
        'TS3SERVER_LICENSE=accept',
        'TS3SERVER_QUERY_PROTOCOLS=raw,http',
        'TSSERVER_QUERY_PROTOCOLS=raw,http',
        'TS3SERVER_QUERY_IP_ALLOWLIST=0.0.0.0/0',
        'TSSERVER_QUERY_IP_ALLOWLIST=0.0.0.0/0',
        `TSSERVER_DEFAULT_PORT=${server.voice_port}`,
        `TSSERVER_FILE_TRANSFER_PORT=${server.file_port}`,
        `TSSERVER_QUERY_HTTP_PORT=${server.query_port}`
      ],
      ExposedPorts: {
        '9987/udp': {},
        '10011/tcp': {},
        '30033/tcp': {}
      },
      HostConfig: {
        PortBindings: {
          '9987/udp': [{ HostPort: String(server.voice_port) }],
          '10011/tcp': [{ HostPort: String(server.query_port) }],
          '30033/tcp': [{ HostPort: String(server.file_port) }]
        },
        Binds: [
          `${getDataDir()}/${server.id}:/var/tsserver`
        ],
        RestartPolicy: {
          Name: 'unless-stopped'
        }
      },
      NetworkingConfig: {
        EndpointsConfig: {
          [NETWORK_NAME]: {}
        }
      }
    };
  } else if (isOfficialTS3) {
    containerConfig = {
      name: containerName,
      Image: TEASPEAK_IMAGE,
      Env: [
        'TS3SERVER_LICENSE=accept',
        'TS3SERVER_QUERY_IP_ALLOWLIST=0.0.0.0/0'
      ],
      ExposedPorts: {
        '9987/udp': {},
        '10011/tcp': {},
        '30033/tcp': {}
      },
      HostConfig: {
        PortBindings: {
          '9987/udp': [{ HostPort: String(server.voice_port) }],
          '10011/tcp': [{ HostPort: String(server.query_port) }],
          '30033/tcp': [{ HostPort: String(server.file_port) }]
        },
        Binds: [
          `${getDataDir()}/${server.id}/files:/var/ts3server/files`,
          `${getDataDir()}/${server.id}/logs:/var/ts3server/logs`
        ],
        RestartPolicy: {
          Name: 'unless-stopped'
        }
      },
      NetworkingConfig: {
        EndpointsConfig: {
          [NETWORK_NAME]: {}
        }
      }
    };
  } else {
    containerConfig = {
      name: containerName,
      Image: TEASPEAK_IMAGE,
      Env: ['EVENT_NOEPOLL=1'],
      Cmd: [
        '--property:voice.default_port=' + server.voice_port,
        '--property:binding.query.port=' + server.query_port,
        '--property:binding.file.port=' + server.file_port,
        '--property:binding.voice.default_host=0.0.0.0',
        '--property:binding.query.default_host=0.0.0.0',
        '--property:binding.file.default_host=0.0.0.0',
        '--property:protocol.experimental_31=1',
        '--property:general.database.url=sqlite://database/TeaData.sqlite'
      ],
      ExposedPorts: {
        [String(server.voice_port) + '/udp']: {},
        [String(server.query_port) + '/tcp']: {},
        [String(server.file_port) + '/tcp']: {}
      },
      HostConfig: {
        PortBindings: {
          [String(server.voice_port) + '/udp']: [{ HostPort: String(server.voice_port) }],
          [String(server.query_port) + '/tcp']: [{ HostPort: String(server.query_port) }],
          [String(server.file_port) + '/tcp']: [{ HostPort: String(server.file_port) }]
        },
        Binds: [
          `${getDataDir()}/${server.id}/logs:/opt/teaspeak/logs`,
          `${getDataDir()}/${server.id}/files:/opt/teaspeak/files`,
          `${getDataDir()}/${server.id}/database:/opt/teaspeak/database`,
          `${getDataDir()}/${server.id}/config:/opt/teaspeak/config`,
          `${getDataDir()}/${server.id}/crash_dumps:/opt/teaspeak/crash_dumps`,
          `${getDataDir()}/${server.id}/certs:/opt/teaspeak/certs`
        ],
        RestartPolicy: {
          Name: 'unless-stopped'
        }
      },
      NetworkingConfig: {
        EndpointsConfig: {
          [NETWORK_NAME]: {}
        }
      }
    };
  }

  const container = await docker.createContainer(containerConfig);
  await container.start();

  console.log(`Started container ${containerName} (${container.id.substring(0, 12)})`);
  return container.id;
}

/**
 * Stop a container.
 * @param {string} containerId
 */
async function stopContainer(containerId) {
  try {
    const container = docker.getContainer(containerId);
    await container.stop({ t: 10 });
    console.log(`Stopped container ${containerId.substring(0, 12)}`);
  } catch (err) {
    if (err.statusCode === 304) {
      // Already stopped
      return;
    }
    if (err.statusCode === 404) {
      console.warn(`Container ${containerId.substring(0, 12)} not found`);
      return;
    }
    throw err;
  }
}

/**
 * Start a container.
 * @param {string} containerId
 */
async function startContainer(containerId) {
  try {
    const container = docker.getContainer(containerId);
    await container.start();
    console.log(`Started container ${containerId.substring(0, 12)}`);
  } catch (err) {
    if (err.statusCode === 304) {
      // Already running
      return;
    }
    if (err.statusCode === 404) {
      console.warn(`Container ${containerId.substring(0, 12)} not found`);
      return;
    }
    throw err;
  }
}

/**
 * Restart a container.
 * @param {string} containerId
 */
async function restartContainer(containerId) {
  try {
    const container = docker.getContainer(containerId);
    await container.restart({ t: 5 });
    console.log(`Restarted container ${containerId.substring(0, 12)}`);
  } catch (err) {
    if (err.statusCode === 404) {
      console.warn(`Container ${containerId.substring(0, 12)} not found`);
      return;
    }
    throw err;
  }
}

/**
 * Remove a container (force).
 * @param {string} containerId
 */
async function removeContainer(containerId) {
  try {
    const container = docker.getContainer(containerId);
    await container.remove({ force: true });
    console.log(`Removed container ${containerId.substring(0, 12)}`);
  } catch (err) {
    if (err.statusCode === 404) {
      console.warn(`Container ${containerId.substring(0, 12)} not found`);
      return;
    }
    throw err;
  }
}

/**
 * Get container status.
 * @param {string} containerId
 * @returns {Promise<string>} 'running', 'stopped', 'not_found'
 */
async function getContainerStatus(containerId) {
  try {
    const container = docker.getContainer(containerId);
    const info = await container.inspect();
    return info.State.Status === 'running' ? 'running' : 'stopped';
  } catch (err) {
    if (err.statusCode === 404) return 'not_found';
    throw err;
  }
}

/**
 * Get recent container logs.
 * @param {string} containerId
 * @param {number|boolean} tail - Tail count or false for full logs
 * @returns {Promise<string>}
 */
async function getContainerLogs(containerId, tail = 100) {
  try {
    const container = docker.getContainer(containerId);
    const opts = {
      stdout: true,
      stderr: true,
      timestamps: false
    };
    if (tail !== false && tail > 0) {
      opts.tail = tail;
    }
    const logs = await container.logs(opts);
    return logs.toString('utf-8');
  } catch (err) {
    if (err.statusCode === 404) return 'Container bulunamadı.';
    return `Log alma hatası: ${err.message}`;
  }
}

/**
 * Prepare server data directory and config.yml with correct port values
 * before the container starts. This ensures TeaSpeak uses our ports
 * even if the -P flag doesn't take effect for some properties.
 */
function prepareServerConfig(server) {
  const dataDir = getDataDir();
  const serverDir = path.join(dataDir, String(server.id));
  const configDir = path.join(serverDir, 'config');

  // Create directories if they don't exist
  for (const sub of ['logs', 'files', 'database', 'config', 'crash_dumps', 'certs']) {
    const dir = path.join(serverDir, sub);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  // Pre-write query_ip_allowlist.txt to allow Docker network connections cleanly
  const allowlistPath = path.join(serverDir, 'query_ip_allowlist.txt');
  if (!fs.existsSync(allowlistPath)) {
    fs.writeFileSync(allowlistPath, "0.0.0.0/0\n127.0.0.1\n::1\n", 'utf-8');
  }

  // Pre-write tsserver.yaml for TeamSpeak 6 Server Query
  const ts6YamlPath = path.join(serverDir, 'tsserver.yaml');
  if (!fs.existsSync(ts6YamlPath)) {
    const yamlContent = `query:
  raw:
    enabled: true
    port: 10011
    bind_ip: "0.0.0.0"
  ssh:
    enabled: true
    port: 10022
    bind_ip: "0.0.0.0"
  http:
    enabled: true
    port: 10080
    bind_ip: "0.0.0.0"
voice:
  port: ${server.voice_port}
file_transfer:
  port: ${server.file_port}
`;
    fs.writeFileSync(ts6YamlPath, yamlContent, 'utf-8');
  }

  // Copy default certificates if certs folder is empty
  const certsDir = path.join(serverDir, 'certs');
  const sourceCertsCandidates = [
    path.join(process.cwd(), 'teaspeakfiles', 'certs'),
    path.join(__dirname, '..', '..', 'teaspeakfiles', 'certs'),
    '/app/teaspeakfiles/certs'
  ];
  for (const candidate of sourceCertsCandidates) {
    if (fs.existsSync(candidate)) {
      for (const file of fs.readdirSync(candidate)) {
        const srcFile = path.join(candidate, file);
        const destFile = path.join(certsDir, file);
        if (!fs.existsSync(destFile)) {
          try { fs.copyFileSync(srcFile, destFile); } catch (e) {}
        }
      }
      break;
    }
  }

  // Write config.yml with correct port values
  const configPath = path.join(configDir, 'config.yml');
  if (!fs.existsSync(configPath)) {
    const configContent = `# Auto-generated by TeaSpeak Manager
# Port overrides for server ID ${server.id}
log:
  level: trace
  terminal:
    level: trace
protocol:
  experimental_31: 1
binding:
  query:
    port: ${server.query_port}
  file:
    port: ${server.file_port}
  voice:
    default_host: "0.0.0.0,::"
  web:
    port: 9980
    default_host: "0.0.0.0,[::]"
voice:
  default_port: ${server.voice_port}
  handshake:
    puzzle_level: 512
    enforce_cookie: 0
web:
  enabled: 0
  webrtc:
    udp: 0
    tcp: 0
server:
  clients:
    teamspeak: 1
    teaweb: 0
`;
    fs.writeFileSync(configPath, configContent, 'utf-8');
    console.log(`Pre-wrote config.yml for server ${server.id} with query=${server.query_port}, file=${server.file_port}, voice=${server.voice_port}`);
  }
}

/**
 * Get the host data directory for container volume binding.
 */
function getDataDir() {
  return process.env.DATA_DIR || path.resolve(__dirname, '..', 'data');
}

module.exports = {
  ensureNetwork,
  createContainer,
  stopContainer,
  startContainer,
  restartContainer,
  removeContainer,
  getContainerStatus,
  getContainerLogs,
  prepareServerConfig,
  getDataDir
};
