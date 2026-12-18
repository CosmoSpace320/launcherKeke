'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { LAN_OPCODE } = require('../app/assets/js/ipcconstants')
const {
    LAN_OPCODE: rendererOpcodes,
    decodeAccessCode,
    encodeAccessCode,
    getRoleViewState,
    mapFriendsForUi,
    mapLanAlert,
    sanitizeDiagnosticText
} = require('../app/assets/js/scripts/lan')

const roomCode = {
    name: 'keke-0123456789ab',
    secret: 'a'.repeat(64)
}

test('renderer IPC channel names match the main process LAN contract', () => {
    assert.deepEqual(rendererOpcodes, LAN_OPCODE)
})

test('simple panel labels and visible actions follow role, saved code, and tunnel state', () => {
    const disconnected = { state: 'stopped' }
    const connected = { state: 'connected' }
    assert.deepEqual(getRoleViewState('guest', true, disconnected), {
        showHostActions: false,
        showGuestSaved: true,
        showGuestCodeInput: false,
        showGuestAdvancedJoin: true,
        showRoomCodeSettings: true,
        actionLabel: 'Unirse a la sala'
    })
    const guestWithoutCode = getRoleViewState('guest', false, disconnected)
    assert.equal(guestWithoutCode.showGuestCodeInput, true)
    assert.equal(guestWithoutCode.actionLabel, 'Pegar y unirse')
    assert.equal(getRoleViewState('guest', true, connected).actionLabel, 'Salir de la sala')
    assert.equal(getRoleViewState('host', false, disconnected).actionLabel, 'Crear sala')
    const activeHost = getRoleViewState('host', false, connected)
    assert.equal(activeHost.actionLabel, 'Detener sala')
    assert.equal(activeHost.showGuestAdvancedJoin, false)
})

test('shareable access codes strictly encode and decode the current room schema', () => {
    const encoded = encodeAccessCode(roomCode)
    assert.equal(encoded, `${roomCode.name}.${roomCode.secret}`)
    assert.deepEqual(decodeAccessCode(encoded), roomCode)
    assert.deepEqual(decodeAccessCode(encoded.toUpperCase()), roomCode)
    for(const invalid of [
        '',
        `${roomCode.name}:${roomCode.secret}`,
        `${roomCode.name}.${roomCode.secret}.extra`,
        'keke-1234.not-a-secret'
    ]) {
        assert.throws(() => decodeAccessCode(invalid), TypeError)
    }
    assert.throws(() => encodeAccessCode({ name: roomCode.name, secret: 'bad' }), TypeError)
    assert.throws(() => encodeAccessCode({ ...roomCode, extra: true }), TypeError)
})

test('friend mapping keeps UI fields safe and excludes IPs and peer identifiers', () => {
    const friends = mapFriendsForUi([{
        hostname: 'Amigo-1',
        mode: 'p2p',
        lat_ms: '14.2',
        loss_rate: '0.0%',
        ipv4: '10.126.126.1',
        cidr: '10.126.126.2/24',
        id: 'secret-peer-id'
    }, {
        hostname: '10.0.0.9',
        cost: 'relay',
        lat_ms: 20,
        loss_rate: null
    }])
    assert.deepEqual(friends, [
        { hostname: 'Amigo-1', mode: 'p2p', lat_ms: '14.2', loss_rate: '0.0%' },
        { hostname: '[IP redactada]', mode: 'relay', lat_ms: '20', loss_rate: '-' }
    ])
    assert.equal(JSON.stringify(friends).includes('10.126.126.1'), false)
    assert.equal(JSON.stringify(friends).includes('secret-peer-id'), false)
})

test('guided LAN alerts explain the common blocking and connection failures in Spanish', () => {
    const expectedCodes = [
        'BINARY_BLOCKED_OR_MISSING',
        'NODE_UNREACHABLE',
        'HOST_UNREACHABLE',
        'HOST_FIREWALL',
        'PORT_IN_USE',
        'IP_CONFLICT',
        'PROCESS_EXITED',
        'INVALID_PEER_JSON',
        'INVALID_INPUT',
        'START_CANCELLED',
        'IP_POOL_EXHAUSTED'
    ]
    for(const code of expectedCodes) {
        const alert = mapLanAlert(code, 'host')
        assert.ok(alert.title.length > 0)
        assert.ok(alert.message.length > 0)
    }
    assert.match(mapLanAlert('BINARY_BLOCKED_OR_MISSING').message, /Smart App Control|Windows Defender/)
    assert.match(mapLanAlert('NODE_UNREACHABLE', 'host').message, /Firewall de Windows.*TCP 11010/)
    assert.match(mapLanAlert('HOST_UNREACHABLE').message, /Abrir en LAN/)
    assert.match(mapLanAlert('HOST_FIREWALL', 'host').message, /TCP 11010.*Firewall/)
    assert.match(mapLanAlert('PORT_IN_USE', 'guest').message, /puerto local/)
    assert.match(mapLanAlert('IP_CONFLICT').title, /colisión/)
    assert.equal(mapLanAlert('NO_SUCH_ERROR'), null)
    assert.equal(mapLanAlert('__proto__'), null)
})

test('diagnostic sanitizer redacts secrets and network addresses', () => {
    const input = [
        `network_secret = "${roomCode.secret}"`,
        `ET_NETWORK_SECRET=${roomCode.secret}`,
        'ipv4: "10.126.126.7"',
        'remote_addr: 192.168.1.20',
        'host is 2001:db8::1',
        'link-local fe80::1 and loopback ::1'
    ].join('\n')
    const result = sanitizeDiagnosticText(input, roomCode.secret)
    assert.equal(result.includes(roomCode.secret), false)
    assert.equal(result.includes('10.126.126.7'), false)
    assert.equal(result.includes('192.168.1.20'), false)
    assert.equal(result.includes('2001:db8::1'), false)
    assert.equal(result.includes('fe80::1'), false)
    assert.equal(result.includes('::1'), false)
})
