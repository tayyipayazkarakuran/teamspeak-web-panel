# TeaSpeak Management Panel

A web-based management panel for deploying and managing multiple **TeamSpeak 3** and **TeaSpeak** server instances using Docker. Create, start, stop, and monitor voice servers directly from your browser with full ServerQuery integration.

## Features

- **Multi-Server Management** — Spin up unlimited TeamSpeak 3 / TeaSpeak instances with isolated Docker containers
- **Automatic Port Allocation** — 1000 pre-configured port blocks (voice/query/file) assigned on creation, freed on deletion
- **Full ServerQuery API** — Real-time channel/client listing, kick/ban/move, token generation, server settings
- **Dual Image Support** — Works with `teamspeak:latest` (official TS3), `teamspeak6-server`, and `teaspeak` images
- **Admin Panel** — User management, role assignment, server ownership transfer
- **Bilingual UI** — Turkish (default) and English interface with live language switching
- **Public Server Directory** — Browse all public servers with live status, online clients, and connection info
- **Docker-Native** — Runs as a container itself, managing sibling containers via the Docker socket
- **Persistent Sessions** — 7-day login sessions with PBKDF2 password hashing

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                      Docker Host                             │
│                                                              │
│  ┌─────────────────────┐      ┌─────────────────────────┐   │
│  │  Management Panel    │      │  TeamSpeak Instance #1  │   │
│  │  (Node.js / Express) │      │  (teamspeak:latest)     │   │
│  │                      │      │                         │   │
│  │  Port 3001 ──► :3000 │      │  Voice :9987/udp        │   │
│  │                      │      │  Query :10011/tcp       │   │
│  │  SQLite (teamspeak.db)│     │  File  :30033/tcp       │   │
│  │  Docker Socket (R/W) │      └─────────────────────────┘   │
│  └─────────────────────┘      ┌─────────────────────────┐   │
│                                │  TeamSpeak Instance #2  │   │
│                                │  (TeaSpeak)             │   │
│                                │  Voice :9988/udp        │   │
│                                │  Query :10011/tcp       │   │
│                                │  File  :30033/tcp       │   │
│                                └─────────────────────────┘   │
│                              ... up to 1000 instances       │
└─────────────────────────────────────────────────────────────┘
```

## Prerequisites

- **Docker Engine** 20.10+ (with Compose V2)
- Node.js 20+ (only for local development)
- A TeamSpeak 3 / TeaSpeak / TeamSpeak 6 Docker image pulled or available

## Quick Start

### Using Docker Compose (Recommended)

```bash
# 1. Clone the repository
git clone https://github.com/<your-username>/teamspeak-web-panel.git
cd teamspeak-web-panel

# 2. Build and start
docker compose up -d --build

# 3. Open in browser
# http://localhost:3001
```

### Local Development

```bash
# 1. Install dependencies
cd backend
npm install

# 2. Create .env file from example
cp ../.env.example ../.env
# Edit .env to match your Docker setup

# 3. Start the backend
npm start

# 4. Open in browser
# http://localhost:3000
```

## Configuration

Copy `.env.example` to `.env` and adjust:

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3000` | Web panel listen port |
| `DB_PATH` | `./data/teamspeak.db` | SQLite database path |
| `DOCKER_SOCK` | `/var/run/docker.sock` | Docker socket path |
| `TEASPEAK_IMAGE` | `teamspeak:latest` | Default TS image for instances |
| `NETWORK_NAME` | `teamspeak-network` | Docker bridge network name |
| `DATA_DIR` | `./data` | Host data directory for server files |

## Project Structure

```
teamspeak-web-panel/
├── backend/                          # Node.js application
│   ├── src/
│   │   ├── index.js                  # Express server entry point
│   │   ├── auth.js                   # Authentication (PBKDF2, sessions, cookies)
│   │   ├── db.js                     # SQLite database schema & connection
│   │   ├── docker.js                 # Docker container lifecycle management
│   │   ├── ports.js                  # Port pool allocation & release
│   │   ├── query.js                  # High-level ServerQuery wrapper
│   │   ├── routes.js                 # All API route definitions
│   │   └── ts3query.js               # Low-level TS3 ServerQuery protocol
│   ├── public/                       # Frontend (static SPA)
│   │   ├── index.html                # Public server directory
│   │   ├── servers.html              # Server management dashboard
│   │   ├── server-detail.html        # Server detail & live view
│   │   ├── server-manage.html        # Server settings & control
│   │   ├── admin.html                # Admin panel (users)
│   │   ├── ports.html                # Port pool viewer
│   │   ├── app.js                    # Main frontend application (~1057 lines)
│   │   ├── i18n.js                   # Turkish/English translations
│   │   └── style.css                 # Stylesheet
│   ├── Dockerfile                    # Backend container build
│   └── package.json
├── docker/                           # TeamSpeak/TeaSpeak Dockerfiles
│   ├── Dockerfile.official           # Official TeamSpeak 3 image config
│   ├── Dockerfile.teaspeak           # TeaSpeak image config
│   ├── Dockerfile.test               # Test instance image
│   └── entrypoint.sh                 # Container entrypoint script
├── teaspeakfiles/                    # Shared TeaSpeak assets (certs, etc.)
├── docker-compose.yml                # Full stack orchestration
├── .env.example                      # Environment variable template
├── .gitignore
└── README.md
```

## API Endpoints

### Authentication
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/register` | Register a new user (first user becomes admin) |
| POST | `/api/auth/login` | Login and receive session token |
| POST | `/api/auth/logout` | Destroy current session |
| GET | `/api/auth/me` | Get current user info |

### Server Management (requires auth)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/servers` | List user's servers |
| POST | `/api/servers` | Create a new server (auto-assigns ports) |
| GET | `/api/public-servers` | List all public servers |
| GET | `/api/servers/:id/details` | Get server details, channels, clients |
| POST | `/api/servers/:id/start` | Start server container |
| POST | `/api/servers/:id/stop` | Stop server container |
| POST | `/api/servers/:id/restart` | Restart server container |
| DELETE | `/api/servers/:id` | Delete server and purge data |
| GET | `/api/servers/:id/logs` | Fetch container logs |
| GET | `/api/servers/:id/query` | Get ServerQuery info |
| PUT | `/api/servers/:id/settings` | Update server settings (live) |

### Channel & Client Management (requires auth)
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/servers/:id/channels` | Create a channel |
| PUT | `/api/servers/:id/channels/:cid` | Update channel |
| DELETE | `/api/servers/:id/channels/:cid` | Delete a channel |
| POST | `/api/servers/:id/clients/kick` | Kick a client |
| POST | `/api/servers/:id/clients/move` | Move client to channel |
| POST | `/api/servers/:id/clients/group` | Assign server group |
| POST | `/api/servers/:id/clients/ban` | Ban a client |

### Moderation & Tokens (requires auth)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/servers/:id/bans` | List active bans |
| DELETE | `/api/servers/:id/bans/:banId` | Unban a client |
| POST | `/api/servers/:id/tokens` | Generate privilege key |

### Port Pool (requires auth for management, stats public)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/ports` | List all port blocks (filter by `?status=free\|in_use`) |
| GET | `/api/ports/stats` | Port pool usage statistics |

### System
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/status` | Overall system status |
| POST | `/api/sync` | Sync port pool (free orphans) |
| GET | `/health` | Health check |

### Admin (requires admin role)
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/admin/users` | List all users |
| PUT | `/api/admin/users/:id/role` | Change user role |
| DELETE | `/api/admin/users/:id` | Delete user and all their servers |

## Docker Images

The panel supports three types of TeamSpeak server images:

1. **Official TeamSpeak 3** — `teamspeak:latest`
2. **TeaSpeak** — Custom TeaSpeak builds with advanced config
3. **TeamSpeak 6** — `teamspeak6-server` with yaml-based config

Image selection is controlled via the `TEASPEAK_IMAGE` environment variable.

## Security Considerations

- **Docker Socket Exposure** — The panel mounts `/var/run/docker.sock` to manage containers. This is equivalent to root access on the host. Run only in trusted environments.
- **Authentication** — Passwords are hashed with PBKDF2 (SHA-512, 1000 iterations). Sessions use cryptographically random tokens stored in HttpOnly cookies.
- **Port Isolation** — Each server instance gets a unique port block. No two servers share voice/query/file ports.
- **First User Admin** — The very first registered user automatically receives the `admin` role.
- **HTTPS** — For production, place behind a reverse proxy (nginx, Caddy, Traefik) with TLS termination.

## License

MIT
