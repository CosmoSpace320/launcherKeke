'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const {
    EASYTIER_FILES,
    EASYTIER_VERSION,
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
} = require('../app/assets/js/lanconnector')

const peerFixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'peer.json'), 'utf8')

function makeLanConfig(overrides = {}) {
    return {
        lanEnabled: false,
        lanRole: 'guest',
        lanPeerIp: '10.126.126.20',
        lanRoomCode: { name: 'keke-0123456789ab', secret: 'a'.repeat(64) },
        lanNodeUrl: 'tcp://225284.xyz:11010',
        lanLocalPort: 25565,
        lanNoListener: false,
        lanAutoConnect: false,
        lanGuestCodeSaved: false,
        lanCloseBehavior: 'quit',
        ...overrides
    }
}

function mockFileSystem(initialFiles = {}) {
    const files = new Map(Object.entries(initialFiles).map(([filePath, value]) => [
        filePath,
        Buffer.isBuffer(value) ? value : Buffer.from(String(value))
    ]))
    let copyCount = 0
    return {
        files,
        get copyCount() { return copyCount },
        async access(filePath) {
            if(!files.has(filePath)) {
                const error = new Error('not found')
                error.code = 'ENOENT'
                throw error
            }
        },
        async readFile(filePath, encoding) {
            if(!files.has(filePath)) {
                const error = new Error('not found')
                error.code = 'ENOENT'
                throw error
            }
            const value = files.get(filePath)
            return encoding ? value.toString(encoding) : Buffer.from(value)
        },
        async mkdir() {},
        async copyFile(source, destination) {
            if(!files.has(source)) {
                const error = new Error('not found')
                error.code = 'ENOENT'
                throw error
            }
            files.set(destination, Buffer.from(files.get(source)))
            copyCount++
        },
        async rename(source, destination) {
            if(!files.has(source)) {
                const error = new Error('not found')
                error.code = 'ENOENT'
                throw error
            }
            files.set(destination, files.get(source))
            files.delete(source)
        },
        async writeFile(filePath, value) {
            files.set(filePath, Buffer.from(String(value)))
        },
        async unlink(filePath) {
            files.delete(filePath)
        }
    }
}

function mockNet({ busyPorts = [] } = {}) {
    let ephemeralPort = 42000
    return {
        createServer() {
            const server = new EventEmitter()
            server.listen = (port, _host, callback) => {
                if(busyPorts.includes(port)) {
                    const error = new Error('address already in use')
                    error.code = 'EADDRINUSE'
                    setImmediate(() => server.emit('error', error))
                    return server
                }
                const boundPort = port || ephemeralPort++
                server.address = () => ({ port: boundPort })
                setImmediate(callback)
                return server
            }
            server.close = callback => {
                setImmediate(() => callback())
                return server
            }
            return server
        }
    }
}

function mockChild(pid = 4321) {
    const child = new EventEmitter()
    child.pid = pid
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => setImmediate(() => child.emit('exit', 0, null))
    return child
}

function spawnWithOutput(output, calls = []) {
    return (executable, args, options) => {
        calls.push({ executable, args, options })
        const child = mockChild()
        setImmediate(() => {
            child.stdout.emit('data', Buffer.from(output))
            child.emit('close', 0, null)
        })
        return child
    }
}

test('room codes are generated with cryptographic name and secret material and strictly validated', () => {
    const roomCode = generateRoomCode(size => Buffer.alloc(size, size))
    assert.equal(roomCode.name, 'keke-060606060606')
    assert.equal(roomCode.secret, '20'.repeat(32))
    assert.equal(validateRoomCode(roomCode), true)
    assert.equal(validateRoomCode({ ...roomCode, secret: 'short' }), false)
    assert.equal(validateRoomCode({ ...roomCode, name: 'keke-invalid' }), false)
})

test('guest IPv4 stays within the /24 pool, avoids the host and all excluded addresses', () => {
    assert.equal(validatePeerIp('10.126.126.2'), true)
    assert.equal(validatePeerIp('10.126.126.254'), true)
    assert.equal(validatePeerIp('10.126.126.1'), false)
    assert.equal(validatePeerIp('10.126.126.02'), false)
    assert.equal(validatePeerIp('10.126.125.20'), false)
    assert.equal(generatePeerIp([], () => 0), '10.126.126.2')
    assert.equal(generatePeerIp(['10.126.126.2'], () => 0), '10.126.126.3')
    assert.throws(
        () => generatePeerIp(Array.from({ length: 253 }, (_, index) => `10.126.126.${index + 2}`)),
        { code: 'IP_POOL_EXHAUSTED' }
    )
})

test('node URLs accept configured TCP lists and reject unsupported or malformed URLs', () => {
    assert.equal(validateNodeUrl('tcp://225284.xyz:11010'), true)
    assert.deepEqual(normalizeNodeUrls('tcp://node.example:11010,\ntcp://backup.example:12000'), [
        'tcp://node.example:11010',
        'tcp://backup.example:12000'
    ])
    assert.throws(() => normalizeNodeUrls(['https://node.example:11010']), { code: 'INVALID_INPUT' })
    assert.throws(() => normalizeNodeUrls('tcp://node.example'), { code: 'INVALID_INPUT' })
})

test('host and guest arguments use only verified flags and never include the room secret', () => {
    const roomCode = makeLanConfig().lanRoomCode
    const hostArgs = buildCoreArgs({
        role: 'host',
        peerIp: '10.126.126.20',
        roomCode,
        nodeUrl: 'tcp://225284.xyz:11010',
        localPort: 25565,
        rpcPort: 15889,
        noListener: true,
        hostname: 'KekeLauncher_Test'
    })
    assert.deepEqual(hostArgs, [
        '--hostname', 'KekeLauncher_Test',
        '--rpc-portal', '127.0.0.1:15889',
        '--rpc-portal-whitelist', '127.0.0.1',
        '--no-tun',
        '--ipv4', '10.126.126.1',
        '--tcp-whitelist', '25565',
        '--no-listener',
        '-p', 'tcp://225284.xyz:11010'
    ])
    assert.equal(hostArgs.includes(roomCode.secret), false)

    const listeningHostArgs = buildCoreArgs({
        role: 'host',
        peerIp: '10.126.126.20',
        roomCode,
        nodeUrl: 'tcp://225284.xyz:11010',
        localPort: 25565,
        rpcPort: 15889,
        noListener: false,
        hostname: 'KekeLauncher_Test'
    })
    assert.ok(listeningHostArgs.includes('-l'))
    assert.ok(listeningHostArgs.includes('tcp://0.0.0.0:11010'))

    const guestArgs = buildCoreArgs({
        role: 'guest',
        peerIp: '10.126.126.20',
        roomCode,
        nodeUrl: 'tcp://225284.xyz:11010',
        localPort: 42000,
        rpcPort: 15889,
        noListener: false,
        hostname: 'KekeLauncher_Test'
    })
    assert.ok(guestArgs.includes('--no-listener'))
    assert.ok(guestArgs.includes('--tcp-whitelist'))
    assert.ok(guestArgs.includes('25565'))
    assert.ok(guestArgs.includes('tcp://127.0.0.1:42000/10.126.126.1:25565'))
})

test('real peer JSON treats PublicServer_ as a signaling node, not a friend or host', () => {
    const peers = readPeerList(peerFixture)
    assert.equal(typeof peers[0].lat_ms, 'string')
    assert.equal(typeof peers[0].rx_bytes, 'string')
    assert.equal(peers[0].cost, 'Local')
    const guestStatus = summarizePeers(peers, 'KekeLauncher_Test', 'guest')
    assert.equal(guestStatus.nodeConnected, true)
    assert.equal(guestStatus.hostReachable, true)
    assert.deepEqual(guestStatus.friends.map(peer => peer.hostname), ['LanPeer_Test'])
    assert.deepEqual(guestStatus.friends[0], {
        hostname: 'LanPeer_Test',
        mode: 'p2p',
        lat_ms: '12.34',
        loss_rate: '0.0%'
    })
    assert.equal(Object.keys(guestStatus.friends[0]).some(key => /ipv4|cidr|addr|id/i.test(key)), false)
    assert.equal(guestStatus.friends.some(peer => peer.hostname.startsWith('PublicServer_')), false)

    const hostStatus = summarizePeers(peers, 'LanPeer_Test', 'guest')
    assert.equal(hostStatus.hostReachable, false)
    assert.deepEqual(hostStatus.friends, [])
})

test('LAN config defaults to auto-connect and minimize while preserving explicit saved values', () => {
    const legacy = makeLanConfig()
    delete legacy.lanAutoConnect
    delete legacy.lanGuestCodeSaved
    delete legacy.lanCloseBehavior
    const migrated = validateLanConfig(legacy)
    assert.equal(migrated.lanAutoConnect, true)
    assert.equal(migrated.lanGuestCodeSaved, false)
    assert.equal(migrated.lanCloseBehavior, 'minimize')
    const savedPreferences = validateLanConfig(makeLanConfig({
        lanAutoConnect: false,
        lanCloseBehavior: 'quit'
    }))
    assert.equal(savedPreferences.lanAutoConnect, false)
    assert.equal(savedPreferences.lanCloseBehavior, 'quit')
    assert.equal(validateLanConfig(makeLanConfig({
        lanAutoConnect: true,
        lanGuestCodeSaved: true,
        lanCloseBehavior: 'minimize'
    })).lanAutoConnect, true)
    assert.throws(
        () => validateLanConfig(makeLanConfig({ lanAutoConnect: 'yes' })),
        { code: 'INVALID_INPUT' }
    )
    assert.throws(
        () => validateLanConfig(makeLanConfig({ lanGuestCodeSaved: 'yes' })),
        { code: 'INVALID_INPUT' }
    )
    assert.equal(validateLanConfig(makeLanConfig({
        lanAutoConnect: true,
        lanGuestCodeSaved: false
    })).lanAutoConnect, true)
    assert.throws(
        () => validateLanConfig(makeLanConfig({ lanCloseBehavior: 'hide' })),
        { code: 'INVALID_INPUT' }
    )
})

test('automatic startup requires the preference and either a host role or a saved guest code', () => {
    assert.equal(shouldAutoConnect({ lanAutoConnect: true, lanRole: 'host' }), true)
    assert.equal(shouldAutoConnect({
        lanAutoConnect: true,
        lanRole: 'guest',
        lanGuestCodeSaved: true
    }), true)
    assert.equal(shouldAutoConnect({
        lanAutoConnect: true,
        lanRole: 'guest',
        lanGuestCodeSaved: false
    }), false)
    assert.equal(shouldAutoConnect({ lanAutoConnect: false, lanRole: 'host' }), false)
    assert.equal(shouldAutoConnect(null), false)
})

test('peer parser normalizes numeric and absent output fields without rejecting valid peer objects', () => {
    const peers = readPeerList(JSON.stringify([{
        ipv4: 123,
        hostname: 456,
        cost: 'p2p',
        lat_ms: 12.5,
        loss_rate: null,
        rx_bytes: 0,
        tx_bytes: '42'
    }]))
    assert.deepEqual(peers[0], {
        ipv4: '123',
        hostname: '456',
        cost: 'p2p',
        lat_ms: '12.5',
        loss_rate: '-',
        rx_bytes: '0',
        tx_bytes: '42'
    })
})

test('logs redact exact secrets and complete TOML secret lines before retaining a bounded tail', () => {
    assert.equal(redactLogLine('room secret aabbcc', ['aabbcc']), 'room secret [REDACTED]')
    assert.equal(redactLogLine('network_secret = "aabbcc"', ['aabbcc']), 'network_secret = "[REDACTED]"')
    assert.equal(
        redactLogLine('local_addr: Some(Url { url: "tcp://10.126.126.42:11010" })'),
        'local_addr: "[REDACTED]"'
    )
    const connector = new LanConnector({ logLimit: 2 })
    connector.settings = {
        lanRoomCode: { name: 'private-name', secret: 'private-secret' }
    }
    connector.addLog('stderr', 'private-secret\nnetwork_secret = "private-secret"\nthird')
    assert.deepEqual(connector.logs, [
        '[stderr] [REDACTED]',
        '[stderr] network_secret = "[REDACTED]"',
    ])
    connector.flushLogs()
    assert.deepEqual(connector.logs, [
        '[stderr] network_secret = "[REDACTED]"',
        '[stderr] third'
    ])
    connector.logs = []
    connector.addLog('stderr', 'network_secr')
    connector.addLog('stderr', 'et = "another-secret"')
    connector.addLog('stderr', '\n')
    assert.deepEqual(connector.logs, ['[stderr] network_secret = "[REDACTED]"'])
})

test('version marker includes the pinned version and hashes; verified binaries are not recopied', async () => {
    const sourceDir = 'C:\\vendor\\easytier'
    const installDir = 'C:\\local\\KekeLauncher\\bin\\easytier'
    const sourceFiles = Object.fromEntries(EASYTIER_FILES.map((file, index) => [
        path.join(sourceDir, file),
        `binary-${index}`
    ]))
    const fileSystem = mockFileSystem(sourceFiles)
    const connector = new LanConnector({
        fs: fileSystem,
        platform: 'win32',
        sourceDir,
        installDir,
        pidFile: 'C:\\temp\\lan.pid'
    })
    const first = await connector.ensureBinaries()
    assert.equal(first.version, EASYTIER_VERSION)
    assert.match(first.marker, /^version=2\.6\.4-8428a89d\n/)
    assert.equal(fileSystem.copyCount, EASYTIER_FILES.length)
    await connector.ensureBinaries()
    assert.equal(fileSystem.copyCount, EASYTIER_FILES.length)
    fileSystem.files.delete(path.join(installDir, 'easytier-version.txt'))
    await connector.ensureBinaries()
    assert.equal(fileSystem.copyCount, EASYTIER_FILES.length)
    assert.ok(fileSystem.files.has(path.join(installDir, 'easytier-version.txt')))
    fileSystem.files.set(path.join(sourceDir, EASYTIER_FILES[0]), Buffer.from('new binary'))
    await connector.ensureBinaries()
    assert.equal(fileSystem.copyCount, EASYTIER_FILES.length * 2)
    assert.match(makeVersionMarker({ [EASYTIER_FILES[0]]: 'sha' }), /easytier-core\.exe=sha/)
})

test('missing vendor binaries return BINARY_BLOCKED_OR_MISSING without throwing a generic error', async () => {
    const connector = new LanConnector({
        fs: mockFileSystem(),
        platform: 'win32',
        sourceDir: 'C:\\vendor\\easytier',
        installDir: 'C:\\local\\KekeLauncher\\bin\\easytier'
    })
    await assert.rejects(connector.ensureBinaries(), { code: 'BINARY_BLOCKED_OR_MISSING' })
})

test('RPC allocation probes 15888 and falls back to an explicitly selected free port', async () => {
    const connector = new LanConnector({
        net: mockNet({ busyPorts: [15888] }),
        platform: 'win32'
    })
    assert.equal(await connector.allocateRpcPort(), 42000)
})

test('guest port allocation selects and persists an available local port when 25565 is busy', async () => {
    const changedSettings = []
    const connector = new LanConnector({
        fs: mockFileSystem(),
        net: mockNet({ busyPorts: [15888, 25565] }),
        platform: 'win32',
        pidFile: 'C:\\temp\\port-test.pid',
        onSettingsChanged: settings => changedSettings.push(settings)
    })
    connector.ensureBinaries = async () => ({})
    connector.launchCore = async () => {
        connector.child = { pid: 4321 }
    }
    connector.waitForNode = async () => ({
        result: {
            state: 'connecting',
            nodeConnected: true,
            hostReachable: false,
            friends: [],
            localPort: connector.settings.lanLocalPort
        },
        peers: [],
        conflict: false
    })
    const status = await connector.start(makeLanConfig())
    assert.equal(status.nodeConnected, true)
    assert.equal(status.localPort, 42001)
    assert.equal(connector.settings.lanLocalPort, 42001)
    assert.match(connector.hostname, /^KekeLauncher_[a-f0-9]{6}$/)
    assert.deepEqual(changedSettings, [{ lanLocalPort: 42001 }])
    connector.child = null
})

test('node fallback advances after timeout and guest IP collisions trigger bounded regeneration and restart', async () => {
    const urls = ['tcp://first.example:11010', 'tcp://backup.example:11010']
    const launched = []
    let stopCount = 0
    let waitCount = 0
    let changedPeerIp = null
    const connector = new LanConnector({
        fs: mockFileSystem(),
        platform: 'win32',
        pidFile: 'C:\\temp\\fallback-test.pid',
        onSettingsChanged: settings => {
            if(settings.lanPeerIp) changedPeerIp = settings.lanPeerIp
        }
    })
    connector.ensureBinaries = async () => ({})
    connector.allocateRpcPort = async () => 15888
    connector.launchCore = async url => {
        launched.push(url)
        connector.child = { pid: 4321 }
    }
    connector.stopCore = async () => {
        stopCount++
        connector.child = null
    }
    connector.waitForNode = async () => {
        waitCount++
        if(waitCount === 1) return null
        if(waitCount === 2) {
            return {
                result: { state: 'connecting', nodeConnected: true, hostReachable: false, friends: [] },
                peers: [{ hostname: 'OtherGuest', ipv4: '10.126.126.20' }],
                conflict: true
            }
        }
        return {
            result: { state: 'connecting', nodeConnected: true, hostReachable: false, friends: [] },
            peers: [{ hostname: 'PublicServer_Test', ipv4: '' }],
            conflict: false
        }
    }
    const status = await connector.start(makeLanConfig({
        lanNodeUrl: urls,
        lanPeerIp: '10.126.126.20'
    }))
    assert.equal(status.nodeConnected, true)
    assert.deepEqual(launched, [urls[0], urls[1], urls[1]])
    assert.equal(stopCount, 2)
    assert.notEqual(changedPeerIp, '10.126.126.20')
    assert.equal(validatePeerIp(changedPeerIp), true)
})

test('waitForNode retries two early CLI failures and then accepts the recovered RPC peer list', async () => {
    const connector = new LanConnector({
        platform: 'win32',
        nodeTimeout: 1000,
        pollInterval: 1,
        sleep: async () => {}
    })
    connector.child = { pid: 4321 }
    connector.settings = makeLanConfig()
    connector.rpcPort = 15888
    connector.hostname = 'KekeLauncher_Test'
    let cliCalls = 0
    connector.runCommand = async () => {
        cliCalls++
        if(cliCalls < 3) throw new LanError('PROCESS_EXITED', 'RPC not ready')
        return { stdout: peerFixture }
    }
    const connected = await connector.waitForNode()
    assert.equal(cliCalls, 3)
    assert.equal(connected.result.nodeConnected, true)
    assert.equal(connected.result.hostReachable, true)
    assert.equal(connector.logs.length, 1)
    assert.match(connector.logs[0], /PROCESS_EXITED: RPC not ready/)
})

test('shutdown cancels a pending start before it can create an orphan process', async () => {
    let releaseBinaries
    let signalBinariesStarted
    const binariesStarted = new Promise(resolve => { signalBinariesStarted = resolve })
    const binariesReady = new Promise(resolve => { releaseBinaries = resolve })
    const connector = new LanConnector({
        fs: mockFileSystem(),
        platform: 'win32',
        pidFile: 'C:\\temp\\cancel-test.pid'
    })
    connector.ensureBinaries = async () => {
        signalBinariesStarted()
        return binariesReady
    }
    let launched = false
    connector.launchCore = async () => { launched = true }
    const starting = connector.start(makeLanConfig())
    await binariesStarted
    const stopping = connector.stop()
    releaseBinaries({})
    await assert.rejects(starting, { code: 'START_CANCELLED' })
    assert.deepEqual(await stopping, { state: 'stopped' })
    assert.equal(launched, false)
})

test('spawn failures map to actionable LAN error codes', async () => {
    assert.equal(mapSpawnError({ code: 'ENOENT' }).code, 'BINARY_BLOCKED_OR_MISSING')
    assert.equal(mapSpawnError({ code: 'EACCES' }).code, 'BINARY_BLOCKED_OR_MISSING')
    assert.equal(mapSpawnError(null, true).code, 'BINARY_BLOCKED_OR_MISSING')
    assert.equal(mapSpawnError({ code: 'EADDRINUSE' }).code, 'PORT_IN_USE')
    assert.equal(mapSpawnError(null, false).code, 'PROCESS_EXITED')

    const spawnCalls = []
    const connector = new LanConnector({
        platform: 'win32',
        spawn: (executable, args, options) => {
            spawnCalls.push({ executable, args, options })
            const child = mockChild()
            setImmediate(() => {
                const error = new Error('not found')
                error.code = 'ENOENT'
                child.emit('error', error)
            })
            return child
        }
    })
    await assert.rejects(connector.runCommand('missing.exe', []), { code: 'BINARY_BLOCKED_OR_MISSING' })
    assert.equal(spawnCalls[0].options.shell, false)
    assert.equal(spawnCalls[0].options.windowsHide, true)
})

test('orphan cleanup verifies the executable name before taskkill and always clears stale PID data', async () => {
    const pidFile = 'C:\\temp\\KekeLauncher-easytier.pid'
    const fileSystem = mockFileSystem({ [pidFile]: '1234' })
    const calls = []
    const connector = new LanConnector({
        fs: fileSystem,
        platform: 'win32',
        pidFile,
        spawn: spawnWithOutput('"notepad.exe","1234","Console","1","1,000 K"\n', calls)
    })
    assert.equal(await connector.cleanupOrphan(), false)
    assert.equal(fileSystem.files.has(pidFile), false)
    assert.deepEqual(calls.map(call => call.executable), ['tasklist'])

    fileSystem.files.set(pidFile, Buffer.from('5678'))
    calls.length = 0
    const validPidConnector = new LanConnector({
        fs: fileSystem,
        platform: 'win32',
        pidFile,
        spawn: (executable, args, options) => {
            calls.push({ executable, args, options })
            const output = executable === 'tasklist'
                ? '"easytier-core.exe","5678","Console","1","1,000 K"\n'
                : ''
            return spawnWithOutput(output)(executable, args, options)
        }
    })
    assert.equal(await validPidConnector.cleanupOrphan(), true)
    assert.deepEqual(calls.map(call => call.executable), ['tasklist', 'taskkill'])
    assert.deepEqual(calls[1].args, ['/PID', '5678', '/T', '/F'])
    assert.equal(calls[1].options.shell, false)
    assert.equal(fileSystem.files.has(pidFile), false)
})

test('core receives the room credentials only through its environment', async () => {
    const fileSystem = mockFileSystem()
    const calls = []
    const connector = new LanConnector({
        fs: fileSystem,
        platform: 'win32',
        installDir: 'C:\\local\\KekeLauncher\\bin\\easytier',
        pidFile: 'C:\\temp\\lan.pid',
        spawn: (executable, args, options) => {
            calls.push({ executable, args, options })
            const child = mockChild()
            setImmediate(() => child.emit('spawn'))
            return child
        }
    })
    connector.settings = makeLanConfig()
    connector.rpcPort = 15888
    connector.hostname = 'KekeLauncher_Test'
    await connector.launchCore('tcp://225284.xyz:11010')
    assert.equal(calls[0].options.shell, false)
    assert.equal(calls[0].options.windowsHide, true)
    assert.equal(calls[0].options.env.ET_NETWORK_NAME, connector.settings.lanRoomCode.name)
    assert.equal(calls[0].options.env.ET_NETWORK_SECRET, connector.settings.lanRoomCode.secret)
    assert.equal(calls[0].args.includes(connector.settings.lanRoomCode.secret), false)
    await connector.stopCore()
})
