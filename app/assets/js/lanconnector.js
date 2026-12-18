'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const EASYTIER_VERSION = '2.6.4-8428a89d'
const EASYTIER_FILES = ['easytier-core.exe', 'easytier-cli.exe', 'Packet.dll']
const DEFAULT_NODE_URL = 'tcp://225284.xyz:11010'
const HOST_IP = '10.126.126.1'
const GUEST_IP_PREFIX = '10.126.126.'
const DEFAULT_LOG_LIMIT = 100
const DEFAULT_NODE_TIMEOUT = 12000
const DEFAULT_STOP_TIMEOUT = 3000
const DEFAULT_RPC_PORT = 15888
const PORT_FORWARD_TARGET = `${HOST_IP}:25565`

class LanError extends Error {
    constructor(code, message, cause) {
        super(message)
        this.name = 'LanError'
        this.code = code
        if(cause) this.cause = cause
    }
}

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function generateRoomCode(randomBytes = crypto.randomBytes) {
    return {
        name: `keke-${randomBytes(6).toString('hex')}`,
        secret: randomBytes(32).toString('hex')
    }
}

function validateRoomCode(roomCode) {
    return isPlainObject(roomCode)
        && typeof roomCode.name === 'string'
        && /^keke-[a-f0-9]{12}$/i.test(roomCode.name)
        && typeof roomCode.secret === 'string'
        && /^[a-f0-9]{64}$/i.test(roomCode.secret)
}

function validatePeerIp(ip) {
    return typeof ip === 'string'
        && /^10\.126\.126\.(?:[2-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-4])$/.test(ip)
}

function generatePeerIp(excluded = [], randomInt = crypto.randomInt) {
    const unavailable = new Set(excluded)
    const available = []
    for(let octet = 2; octet <= 254; octet++) {
        const address = `${GUEST_IP_PREFIX}${octet}`
        if(!unavailable.has(address)) available.push(address)
    }
    if(available.length === 0) {
        throw new LanError('IP_POOL_EXHAUSTED', 'No quedan direcciones IPv4 disponibles en la subred LAN.')
    }
    return available[randomInt(0, available.length)]
}

function validateNodeUrl(value) {
    if(typeof value !== 'string' || value.length > 255) return false
    const match = /^tcp:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:.]+\]):([0-9]{1,5})$/i.exec(value.trim())
    if(!match) return false
    const port = Number(match[1])
    return port >= 1 && port <= 65535
}

function normalizeNodeUrls(value) {
    const entries = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\r\n]+/) : null
    if(!entries || entries.length === 0 || entries.length > 8) {
        throw new LanError('INVALID_INPUT', 'lanNodeUrl debe contener entre uno y ocho nodos TCP.')
    }
    const urls = entries.map(entry => typeof entry === 'string' ? entry.trim() : '')
    if(urls.some(url => !validateNodeUrl(url))) {
        throw new LanError('INVALID_INPUT', 'Cada nodo LAN debe ser una URL TCP válida con puerto explícito.')
    }
    return [...new Set(urls)]
}

function shouldAutoConnect(config) {
    return isPlainObject(config)
        && config.lanAutoConnect === true
        && (config.lanRole === 'host'
            || (config.lanRole === 'guest' && config.lanGuestCodeSaved === true))
}

function validateLanConfig(config) {
    if(!isPlainObject(config)) throw new LanError('INVALID_INPUT', 'La configuración LAN debe ser un objeto.')
    if(typeof config.lanEnabled !== 'boolean') throw new LanError('INVALID_INPUT', 'lanEnabled debe ser booleano.')
    if(!['host', 'guest'].includes(config.lanRole)) throw new LanError('INVALID_INPUT', 'lanRole debe ser host o guest.')
    if(!validatePeerIp(config.lanPeerIp)) throw new LanError('INVALID_INPUT', 'lanPeerIp debe estar entre 10.126.126.2 y 10.126.126.254.')
    if(!validateRoomCode(config.lanRoomCode)) throw new LanError('INVALID_INPUT', 'El código de sala no tiene el formato esperado.')
    if(!Number.isInteger(config.lanLocalPort) || config.lanLocalPort < 1 || config.lanLocalPort > 65535) {
        throw new LanError('INVALID_INPUT', 'lanLocalPort debe ser un puerto entre 1 y 65535.')
    }
    if(typeof config.lanNoListener !== 'boolean') throw new LanError('INVALID_INPUT', 'lanNoListener debe ser booleano.')
    const lanAutoConnect = config.lanAutoConnect === undefined ? true : config.lanAutoConnect
    const lanCloseBehavior = config.lanCloseBehavior === undefined ? 'minimize' : config.lanCloseBehavior
    if(typeof lanAutoConnect !== 'boolean') {
        throw new LanError('INVALID_INPUT', 'lanAutoConnect debe ser booleano.')
    }
    const lanGuestCodeSaved = config.lanGuestCodeSaved === undefined ? false : config.lanGuestCodeSaved
    if(typeof lanGuestCodeSaved !== 'boolean') {
        throw new LanError('INVALID_INPUT', 'lanGuestCodeSaved debe ser booleano.')
    }
    if(!['quit', 'minimize'].includes(lanCloseBehavior)) {
        throw new LanError('INVALID_INPUT', 'lanCloseBehavior debe ser quit o minimize.')
    }
    return {
        lanEnabled: config.lanEnabled,
        lanRole: config.lanRole,
        lanPeerIp: config.lanPeerIp,
        lanRoomCode: { name: config.lanRoomCode.name, secret: config.lanRoomCode.secret },
        lanNodeUrl: normalizeNodeUrls(config.lanNodeUrl),
        lanLocalPort: config.lanLocalPort,
        lanNoListener: config.lanNoListener,
        lanAutoConnect,
        lanGuestCodeSaved,
        lanCloseBehavior
    }
}

function buildCoreArgs(config) {
    const settings = validateLanConfig({
        lanEnabled: true,
        lanRole: config.role,
        lanPeerIp: config.peerIp,
        lanRoomCode: config.roomCode,
        lanNodeUrl: [config.nodeUrl],
        lanLocalPort: config.localPort,
        lanNoListener: config.noListener
    })
    if(!Number.isInteger(config.rpcPort) || config.rpcPort < 1 || config.rpcPort > 65535) {
        throw new LanError('INVALID_INPUT', 'El puerto RPC debe ser un puerto válido.')
    }
    if(typeof config.hostname !== 'string' || !/^[A-Za-z0-9_-]{1,63}$/.test(config.hostname)) {
        throw new LanError('INVALID_INPUT', 'El hostname LAN no es válido.')
    }
    const args = [
        '--hostname', config.hostname,
        '--rpc-portal', `127.0.0.1:${config.rpcPort}`,
        '--rpc-portal-whitelist', '127.0.0.1',
        '--no-tun',
        '--ipv4', settings.lanRole === 'host' ? HOST_IP : settings.lanPeerIp,
        '--tcp-whitelist', '25565'
    ]
    if(settings.lanRole === 'host') {
        if(settings.lanNoListener) {
            args.push('--no-listener')
        } else {
            args.push('-l', 'tcp://0.0.0.0:11010')
        }
    } else {
        args.push(
            '--no-listener',
            '--port-forward',
            `tcp://127.0.0.1:${settings.lanLocalPort}/${PORT_FORWARD_TARGET}`
        )
    }
    args.push('-p', config.nodeUrl)
    return args
}

function mapSpawnError(error, immediateExit = false, output = '') {
    const code = error && error.code
    if(code === 'ENOENT' || code === 'EACCES' || code === 'EPERM') {
        return new LanError(
            'BINARY_BLOCKED_OR_MISSING',
            'EasyTier no pudo iniciarse. Comprueba Smart App Control y Windows Defender.',
            error
        )
    }
    if(code === 'EADDRINUSE' || /address already in use|only one usage of each socket address/i.test(String(output))) {
        return new LanError('PORT_IN_USE', 'Un puerto requerido por EasyTier ya está ocupado.', error)
    }
    if(immediateExit) {
        return new LanError(
            'BINARY_BLOCKED_OR_MISSING',
            'EasyTier terminó inmediatamente. Comprueba Smart App Control y Windows Defender.',
            error
        )
    }
    return new LanError('PROCESS_EXITED', 'El proceso EasyTier terminó inesperadamente.', error)
}

function redactLogLine(line, secrets = []) {
    let redacted = String(line)
    for(const secret of secrets) {
        if(typeof secret !== 'string' || secret.length === 0) continue
        const escaped = secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        redacted = redacted.replace(new RegExp(escaped, 'g'), '[REDACTED]')
    }
    return redacted
        .replace(/network_secret\s*=\s*.*/ig, 'network_secret = "[REDACTED]"')
        .replace(/local_addr\s*:\s*Some\(Url\s*\{\s*url\s*:\s*"[^"]*"\s*\}\s*\)/ig, 'local_addr: "[REDACTED]"')
}

function readPeerList(jsonText) {
    let parsed
    try {
        parsed = JSON.parse(jsonText)
    } catch(error) {
        throw new LanError('INVALID_PEER_JSON', 'EasyTier devolvió JSON de peers no válido.', error)
    }
    if(!Array.isArray(parsed)) {
        throw new LanError('INVALID_PEER_JSON', 'El JSON de peers debe ser una lista.')
    }
    return parsed.map(peer => {
        if(!isPlainObject(peer)) throw new LanError('INVALID_PEER_JSON', 'Cada peer EasyTier debe ser un objeto.')
        const normalized = {
            ...peer,
            ipv4: String(peer.ipv4 ?? ''),
            hostname: String(peer.hostname ?? '')
        }
        for(const key of ['lat_ms', 'loss_rate', 'rx_bytes', 'tx_bytes']) {
            const value = peer[key]
            normalized[key] = value == null
                ? '-'
                : typeof value === 'number' || typeof value === 'string'
                    ? String(value)
                    : '-'
        }
        return normalized
    })
}

function isPublicServer(peer) {
    return peer.hostname.startsWith('PublicServer_')
}

function isLocalPeer(peer, localHostname) {
    return String(peer.cost || '').toLowerCase() === 'local' || peer.hostname === localHostname
}

function summarizePeers(peers, localHostname, role) {
    const remotePeers = peers.filter(peer => !isLocalPeer(peer, localHostname))
    const nonPublicPeers = remotePeers.filter(peer => !isPublicServer(peer))
    const hostReachable = role === 'guest'
        && nonPublicPeers.some(peer => peer.ipv4 === HOST_IP)
    const friends = nonPublicPeers
        .filter(peer => peer.ipv4 !== '')
        .map(peer => ({
            hostname: peer.hostname,
            mode: String(peer.cost || '').toLowerCase() === 'p2p' ? 'p2p' : 'relay',
            lat_ms: peer.lat_ms,
            loss_rate: peer.loss_rate
        }))
    const nodeConnected = remotePeers.some(peer => peer.ipv4 === '' || isPublicServer(peer))
    return { nodeConnected, hostReachable, friends }
}

function makeVersionMarker(hashes) {
    return [
        `version=${EASYTIER_VERSION}`,
        ...EASYTIER_FILES.map(file => `${file}=${hashes[file]}`)
    ].join('\n') + '\n'
}

function sha256(buffer) {
    return crypto.createHash('sha256').update(buffer).digest('hex')
}

async function fileExists(fileSystem, filePath) {
    try {
        await fileSystem.access(filePath)
        return true
    } catch(error) {
        if(error.code === 'ENOENT') return false
        throw error
    }
}

function listenAndRelease(netModule, port) {
    return new Promise((resolve, reject) => {
        const server = netModule.createServer()
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => {
            const address = server.address()
            server.close(error => error ? reject(error) : resolve(address.port))
        })
    })
}

async function getFreePort(netModule, preferredPort) {
    try {
        return await listenAndRelease(netModule, preferredPort)
    } catch(error) {
        if(error.code !== 'EADDRINUSE' || preferredPort === 0) throw error
        return listenAndRelease(netModule, 0)
    }
}

class LanConnector {
    constructor(options = {}) {
        this.fs = options.fs || fs
        this.net = options.net || net
        this.spawn = options.spawn || spawn
        this.platform = options.platform || process.platform
        this.localAppData = options.localAppData || process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
        this.sourceDir = options.sourceDir || path.join(__dirname, '..', '..', '..', 'vendor', 'easytier')
        this.installDir = options.installDir || path.join(this.localAppData, 'KekeLauncher', 'bin', 'easytier')
        this.pidFile = options.pidFile || path.join(os.tmpdir(), 'KekeLauncher-easytier.pid')
        this.nodeTimeout = options.nodeTimeout || DEFAULT_NODE_TIMEOUT
        this.stopTimeout = options.stopTimeout || DEFAULT_STOP_TIMEOUT
        this.pollInterval = options.pollInterval || 500
        this.sleep = options.sleep || (milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)))
        this.onSettingsChanged = options.onSettingsChanged || (() => {})
        this.logLimit = options.logLimit || DEFAULT_LOG_LIMIT
        this.logs = []
        this.logRemainders = Object.create(null)
        this.lastRpcError = null
        this.child = null
        this.childExit = null
        this.cleanupPromise = null
        this.startPromise = null
        this.stopPromise = null
        this.shuttingDown = false
        this._coreReady = false
        this.settings = null
        this.rpcPort = null
        this.hostname = null
        this.activeNodeUrl = null
    }

    addLog(stream, chunk) {
        const secrets = this.settings ? [this.settings.lanRoomCode.name, this.settings.lanRoomCode.secret] : []
        const parts = `${this.logRemainders[stream] || ''}${String(chunk)}`.split(/\r?\n/)
        this.logRemainders[stream] = parts.pop()
        this.retainLogLines(stream, parts, secrets)
    }

    flushLogs(streams = Object.keys(this.logRemainders)) {
        const secrets = this.settings ? [this.settings.lanRoomCode.name, this.settings.lanRoomCode.secret] : []
        for(const stream of streams) {
            const remainder = this.logRemainders[stream]
            if(remainder) this.retainLogLines(stream, [remainder], secrets)
            delete this.logRemainders[stream]
        }
    }

    retainLogLines(stream, lines, secrets) {
        for(const line of lines) {
            if(!line) continue
            this.logs.push(`[${stream}] ${redactLogLine(line, secrets).slice(0, 4096)}`)
        }
        if(this.logs.length > this.logLimit) this.logs.splice(0, this.logs.length - this.logLimit)
    }

    async ensureBinaries() {
        if(this.platform !== 'win32') {
            throw new LanError('BINARY_BLOCKED_OR_MISSING', 'Los binarios EasyTier de esta fase solo están disponibles para Windows.')
        }
        const sourceHashes = {}
        for(const file of EASYTIER_FILES) {
            const sourcePath = path.join(this.sourceDir, file)
            if(!(await fileExists(this.fs, sourcePath))) {
                throw new LanError(
                    'BINARY_BLOCKED_OR_MISSING',
                    `Falta ${file} en vendor/easytier. El launcher seguirá disponible sin la función LAN.`
                )
            }
            sourceHashes[file] = sha256(await this.fs.readFile(sourcePath))
        }
        const marker = makeVersionMarker(sourceHashes)
        const markerPath = path.join(this.installDir, 'easytier-version.txt')
        const targetHashes = {}
        let allTargetsExist = true
        for(const file of EASYTIER_FILES) {
            const targetPath = path.join(this.installDir, file)
            if(!(await fileExists(this.fs, targetPath))) {
                allTargetsExist = false
                break
            }
            targetHashes[file] = sha256(await this.fs.readFile(targetPath))
        }
        const markerMatches = await fileExists(this.fs, markerPath)
            && (await this.fs.readFile(markerPath, 'utf8')) === marker
        const binariesMatch = allTargetsExist
            && EASYTIER_FILES.every(file => targetHashes[file] === sourceHashes[file])
        if(binariesMatch) {
            if(!markerMatches) await this.writeMarker(markerPath, marker)
            return { directory: this.installDir, version: EASYTIER_VERSION, marker }
        }
        if(this.child) await this.stopCore()
        await this.fs.mkdir(this.installDir, { recursive: true })
        for(const file of EASYTIER_FILES) {
            const temporaryPath = path.join(this.installDir, `${file}.tmp`)
            const targetPath = path.join(this.installDir, file)
            try {
                await this.fs.copyFile(path.join(this.sourceDir, file), temporaryPath)
                await this.fs.rename(temporaryPath, targetPath)
            } finally {
                if(await fileExists(this.fs, temporaryPath)) await this.fs.unlink(temporaryPath)
            }
        }
        await this.writeMarker(markerPath, marker)
        return { directory: this.installDir, version: EASYTIER_VERSION, marker }
    }

    async writeMarker(markerPath, marker) {
        const temporaryMarker = `${markerPath}.tmp`
        try {
            await this.fs.writeFile(temporaryMarker, marker, 'utf8')
            await this.fs.rename(temporaryMarker, markerPath)
        } finally {
            if(await fileExists(this.fs, temporaryMarker)) await this.fs.unlink(temporaryMarker)
        }
    }

    async allocateRpcPort() {
        this.rpcPort = await getFreePort(this.net, DEFAULT_RPC_PORT)
        return this.rpcPort
    }

    async runCommand(executable, args, options = {}) {
        return new Promise((resolve, reject) => {
            let child
            let stdout = ''
            let stderr = ''
            let finished = false
            const timeout = options.timeout || 5000
            let timer
            const finish = (error, result) => {
                if(finished) return
                finished = true
                clearTimeout(timer)
                if(error) reject(error)
                else resolve(result)
            }
            try {
                child = this.spawn(executable, args, {
                    shell: false,
                    windowsHide: true,
                    env: options.env || process.env
                })
            } catch(error) {
                finish(mapSpawnError(error))
                return
            }
            if(child.stdout) child.stdout.on('data', chunk => { stdout += chunk.toString() })
            if(child.stderr) child.stderr.on('data', chunk => {
                const text = chunk.toString()
                stderr += text
                this.addLog('cli-stderr', text)
            })
            child.once('error', error => {
                this.flushLogs(['cli-stderr'])
                finish(mapSpawnError(error))
            })
            child.once('close', (code, signal) => {
                this.flushLogs(['cli-stderr'])
                if(code === 0) finish(null, { stdout, stderr })
                else finish(mapSpawnError(null, false, stderr || stdout || String(signal || code)))
            })
            timer = setTimeout(() => {
                if(child.kill) child.kill()
                finish(new LanError('PROCESS_EXITED', 'EasyTier CLI no respondió dentro del tiempo esperado.'))
            }, timeout)
        })
    }

    async getStatus() {
        if(!this.child || this.childExit) {
            return {
                state: this.childExit ? 'error' : 'stopped',
                code: this.childExit ? this.childExit.code : null,
                nodeConnected: false,
                hostReachable: false,
                friends: [],
                nodeUrl: this.activeNodeUrl,
                localPort: this.settings ? this.settings.lanLocalPort : null,
                logs: [...this.logs]
            }
        }
        const peers = await this.readPeers()
        const summary = summarizePeers(peers, this.hostname, this.settings.lanRole)
        return {
            state: summary.hostReachable || (this.settings.lanRole === 'host' && summary.nodeConnected)
                ? 'connected'
                : 'connecting',
            nodeConnected: summary.nodeConnected,
            hostReachable: summary.hostReachable,
            friends: summary.friends,
            nodeUrl: this.activeNodeUrl,
            localPort: this.settings.lanLocalPort,
            logs: [...this.logs]
        }
    }

    async readPeers() {
        const executable = path.join(this.installDir, 'easytier-cli.exe')
        const result = await this.runCommand(executable, [
            '-p', `127.0.0.1:${this.rpcPort}`, '-o', 'json', 'peer'
        ])
        return readPeerList(result.stdout)
    }

    async launchCore(nodeUrl) {
        this.childExit = null
        this._coreReady = false
        this.activeNodeUrl = nodeUrl
        const args = buildCoreArgs({
            role: this.settings.lanRole,
            peerIp: this.settings.lanPeerIp,
            roomCode: this.settings.lanRoomCode,
            nodeUrl,
            localPort: this.settings.lanLocalPort,
            rpcPort: this.rpcPort,
            noListener: this.settings.lanNoListener,
            hostname: this.hostname
        })
        const executable = path.join(this.installDir, 'easytier-core.exe')
        const env = {
            ...process.env,
            ET_NETWORK_NAME: this.settings.lanRoomCode.name,
            ET_NETWORK_SECRET: this.settings.lanRoomCode.secret
        }
        let child
        try {
            child = this.spawn(executable, args, { shell: false, windowsHide: true, env })
        } catch(error) {
            throw mapSpawnError(error)
        }
        this.child = child
        child.stdout?.on('data', chunk => this.addLog('core-stdout', chunk))
        child.stderr?.on('data', chunk => this.addLog('core-stderr', chunk))
        child.once('error', error => {
            this.flushLogs(['core-stdout', 'core-stderr'])
            this.childExit = mapSpawnError(error)
            this.child = null
        })
        child.once('exit', (code, _signal) => {
            this.flushLogs(['core-stdout', 'core-stderr'])
            const immediate = !this._coreReady
            const output = this.logs.slice(-5).join('\n')
            this.childExit = mapSpawnError({ code: code === 0 ? null : undefined }, immediate, output)
            this.child = null
            this.removePidFile().catch(error => this.addLog('internal', error.message))
        })
        try {
            await new Promise((resolve, reject) => {
                let complete = false
                const timer = setTimeout(() => {
                    if(complete) return
                    complete = true
                    reject(new LanError('PROCESS_EXITED', 'EasyTier no confirmó el inicio del proceso.'))
                }, 2000)
                child.once('spawn', () => {
                    if(complete) return
                    complete = true
                    clearTimeout(timer)
                    this._coreReady = true
                    resolve()
                })
                child.once('error', error => {
                    if(complete) return
                    complete = true
                    clearTimeout(timer)
                    reject(mapSpawnError(error))
                })
                child.once('exit', (code, signal) => {
                    if(complete) return
                    complete = true
                    clearTimeout(timer)
                    const output = this.logs.slice(-5).join('\n')
                    reject(mapSpawnError({ code: code === 0 ? null : undefined }, true, output || signal))
                })
            })
        } catch(error) {
            await this.stopCore()
            throw error
        }
        if(!Number.isInteger(child.pid)) {
            await this.stopCore()
            throw new LanError('PROCESS_EXITED', 'No se pudo obtener el PID del proceso EasyTier.')
        }
        try {
            await this.fs.writeFile(this.pidFile, String(child.pid), 'utf8')
        } catch(error) {
            await this.stopCore()
            throw new LanError('PROCESS_EXITED', 'No se pudo guardar el PID temporal de EasyTier.', error)
        }
    }

    async inspectForIpConflict() {
        const peers = await this.readPeers()
        const summary = summarizePeers(peers, this.hostname, this.settings.lanRole)
        const result = {
            state: summary.hostReachable || (this.settings.lanRole === 'host' && summary.nodeConnected)
                ? 'connected'
                : 'connecting',
            nodeConnected: summary.nodeConnected,
            hostReachable: summary.hostReachable,
            friends: summary.friends,
            nodeUrl: this.activeNodeUrl,
            localPort: this.settings.lanLocalPort,
            logs: [...this.logs]
        }
        const conflict = peers.some(peer => !isLocalPeer(peer, this.hostname)
            && !isPublicServer(peer)
            && peer.ipv4 === this.settings.lanPeerIp)
        return { result, peers, conflict }
    }

    async waitForNode() {
        const deadline = Date.now() + this.nodeTimeout
        while(Date.now() < deadline) {
            if(this.shuttingDown) {
                throw new LanError('START_CANCELLED', 'El inicio LAN se canceló durante el cierre del launcher.')
            }
            if(this.childExit) throw this.childExit
            if(!this.child) throw mapSpawnError(null, true, this.logs.slice(-5).join('\n'))
            try {
                const { result, peers, conflict } = await this.inspectForIpConflict()
                this.lastRpcError = null
                if(result.nodeConnected) return { result, peers, conflict }
            } catch(error) {
                if(!(this.child && !this.childExit && !this.shuttingDown)) throw error
                const briefError = String([
                    error.code || '',
                    error.message || 'RPC not ready'
                ].filter(Boolean).join(': '))
                    .replace(/\s+/g, ' ')
                    .slice(0, 160)
                if(briefError !== this.lastRpcError) this.addLog('rpc', `${briefError}\n`)
                this.lastRpcError = briefError
            }
            await this.sleep(this.pollInterval)
        }
        return null
    }

    start(config) {
        if(this.stopPromise) return this.stopPromise.then(() => this.start(config))
        if(this.child && !this.childExit) return this.getStatus()
        if(this.startPromise) return this.startPromise
        this.shuttingDown = false
        const pending = this.startInternal(config)
        this.startPromise = pending
        pending.then(
            () => {
                if(this.startPromise === pending) this.startPromise = null
            },
            () => {
                if(this.startPromise === pending) this.startPromise = null
            }
        )
        return pending
    }

    async startInternal(config) {
        this.settings = validateLanConfig(config)
        await this.cleanupOrphan()
        if(this.shuttingDown) throw new LanError('START_CANCELLED', 'El inicio LAN se canceló.')
        const binaryState = await this.ensureBinaries()
        if(!binaryState) throw new LanError('BINARY_BLOCKED_OR_MISSING', 'No se pudieron preparar los binarios EasyTier.')
        if(this.shuttingDown) throw new LanError('START_CANCELLED', 'El inicio LAN se canceló.')
        this.logs = []
        this.logRemainders = Object.create(null)
        this.lastRpcError = null
        this.hostname = `KekeLauncher_${crypto.randomBytes(3).toString('hex')}`
        await this.allocateRpcPort()
        if(this.settings.lanRole === 'guest') {
            const freePort = await getFreePort(this.net, this.settings.lanLocalPort)
            if(freePort !== this.settings.lanLocalPort) {
                this.settings.lanLocalPort = freePort
                this.onSettingsChanged({ lanLocalPort: freePort })
            }
        }
        if(this.shuttingDown) throw new LanError('START_CANCELLED', 'El inicio LAN se canceló.')
        for(const nodeUrl of this.settings.lanNodeUrl) {
            this.activeNodeUrl = nodeUrl
            for(let retry = 0; retry <= 3; retry++) {
                if(this.shuttingDown) throw new LanError('START_CANCELLED', 'El inicio LAN se canceló.')
                await this.launchCore(nodeUrl)
                let connected
                try {
                    connected = await this.waitForNode()
                } catch(error) {
                    await this.stopCore()
                    throw error
                }
                if(!connected) {
                    await this.stopCore()
                    break
                }
                if(this.settings.lanRole !== 'guest' || !connected.conflict) {
                    return connected.result
                }
                if(retry === 3) {
                    await this.stopCore()
                    throw new LanError('IP_CONFLICT', 'No se pudo resolver la colisión de IP tras tres reintentos.')
                }
                const excluded = connected.peers.map(peer => peer.ipv4).filter(Boolean)
                const updatedPeerIp = generatePeerIp(excluded)
                await this.stopCore()
                this.settings.lanPeerIp = updatedPeerIp
                this.onSettingsChanged({ lanPeerIp: updatedPeerIp })
            }
        }
        throw new LanError('NODE_UNREACHABLE', 'No se pudo conectar con ninguno de los nodos LAN configurados.')
    }

    async isExpectedCorePid(pid) {
        if(this.platform !== 'win32' || !Number.isInteger(pid) || pid < 1) return false
        const { stdout } = await this.runCommand('tasklist', [
            '/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'
        ])
        const match = /^"([^"]+)","([0-9]+)"/m.exec(stdout)
        return Boolean(match && match[1].toLowerCase() === 'easytier-core.exe' && Number(match[2]) === pid)
    }

    async taskkillIfExpected(pid) {
        if(!(await this.isExpectedCorePid(pid))) return false
        await this.runCommand('taskkill', ['/PID', String(pid), '/T', '/F'])
        return true
    }

    async removePidFile() {
        if(await fileExists(this.fs, this.pidFile)) await this.fs.unlink(this.pidFile)
    }

    cleanupOrphan() {
        if(!this.cleanupPromise) this.cleanupPromise = this.performOrphanCleanup()
        return this.cleanupPromise
    }

    async performOrphanCleanup() {
        if(this.platform !== 'win32' || !(await fileExists(this.fs, this.pidFile))) return false
        const pidText = (await this.fs.readFile(this.pidFile, 'utf8')).trim()
        const pid = /^[1-9][0-9]*$/.test(pidText) ? Number(pidText) : NaN
        if(!Number.isInteger(pid) || !(await this.isExpectedCorePid(pid))) {
            await this.removePidFile()
            return false
        }
        await this.runCommand('taskkill', ['/PID', String(pid), '/T', '/F'])
        await this.removePidFile()
        return true
    }

    async stopCore() {
        const child = this.child
        if(!child) {
            await this.removePidFile()
            return
        }
        const pid = child.pid
        let exited = this.childExit !== null
        if(!exited) {
            const exitPromise = new Promise(resolve => {
                const timer = setTimeout(() => resolve(false), this.stopTimeout)
                child.once('exit', () => {
                    clearTimeout(timer)
                    resolve(true)
                })
            })
            if(child.kill) child.kill()
            exited = await exitPromise
        }
        if(!exited && Number.isInteger(pid)) {
            await this.taskkillIfExpected(pid)
        }
        this.child = null
        await this.removePidFile()
    }

    stop() {
        if(this.stopPromise) return this.stopPromise
        this.shuttingDown = true
        const pending = this.stopInternal()
        this.stopPromise = pending
        pending.then(
            () => {
                if(this.stopPromise === pending) this.stopPromise = null
            },
            () => {
                if(this.stopPromise === pending) this.stopPromise = null
            }
        )
        return pending
    }

    async stopInternal() {
        let startError = null
        if(this.startPromise) {
            try {
                await this.startPromise
            } catch(error) {
                if(error.code !== 'START_CANCELLED') {
                    startError = { code: error.code || 'PROCESS_EXITED', message: error.message }
                }
            }
        }
        await this.stopCore()
        this.settings = null
        this.rpcPort = null
        this.activeNodeUrl = null
        this.childExit = null
        this.shuttingDown = false
        return startError ? { state: 'stopped', error: startError } : { state: 'stopped' }
    }
}

module.exports = {
    DEFAULT_NODE_URL,
    EASYTIER_FILES,
    EASYTIER_VERSION,
    HOST_IP,
    LanConnector,
    LanError,
    buildCoreArgs,
    generatePeerIp,
    generateRoomCode,
    makeVersionMarker,
    mapSpawnError,
    normalizeNodeUrls,
    readPeerList,
    redactLogLine,
    shouldAutoConnect,
    summarizePeers,
    validateLanConfig,
    validateNodeUrl,
    validatePeerIp,
    validateRoomCode
}
