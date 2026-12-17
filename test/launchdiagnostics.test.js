'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const LaunchDiagnostics = require('../app/assets/js/launchdiagnostics')

test('redacts only session tokens without changing versions, dates, resolutions, or UUIDs', () => {
    assert.deepEqual(
        LaunchDiagnostics.redactArguments([
            '--accessToken', 'secret-access',
            '--clientToken', 'secret-client',
            '--auth_access_token=secret-access',
            '--uuid', 'player-uuid',
            '1.20.1',
            '2026-11-20',
            '1280',
            'token:secret-access:player-uuid'
        ], ['secret-access', 'secret-client']),
        [
            '--accessToken', '[REDACTED]',
            '--clientToken', '[REDACTED]',
            '--auth_access_token=[REDACTED]',
            '--uuid', 'player-uuid',
            '1.20.1',
            '2026-11-20',
            '1280',
            'token:[REDACTED]:player-uuid'
        ]
    )
})

test('collects jar entries from classpath and module-path arguments', () => {
    assert.deepEqual(
        LaunchDiagnostics.collectJarPaths([
            '-cp', 'C:\\game\\libraries\\a.jar;C:\\game\\libraries\\b.jar',
            '-p', 'C:\\game\\libraries\\c.jar;C:\\game\\libraries\\d.jar',
            '--module-path=C:\\game\\libraries\\e.jar;C:\\game\\libraries\\f.jar',
            '--class-path', 'C:\\game\\libraries\\a.jar;C:\\game\\libraries\\g.jar',
            'example.Main'
        ], ';'),
        [
            'C:\\game\\libraries\\a.jar',
            'C:\\game\\libraries\\b.jar',
            'C:\\game\\libraries\\c.jar',
            'C:\\game\\libraries\\d.jar',
            'C:\\game\\libraries\\e.jar',
            'C:\\game\\libraries\\f.jar',
            'C:\\game\\libraries\\g.jar'
        ]
    )
})

test('ensures IPv4 preference is enabled once before the Java main class', () => {
    const args = ['-Xmx4G', 'example.Main', '--username', 'player']
    assert.deepEqual(
        LaunchDiagnostics.ensureIPv4Stack(args, 'example.Main'),
        ['-Xmx4G', '-Djava.net.preferIPv4Stack=true', 'example.Main', '--username', 'player']
    )
    assert.deepEqual(
        LaunchDiagnostics.ensureIPv4Stack(['-Djava.net.preferIPv4Stack=false', 'example.Main'], 'example.Main'),
        ['-Djava.net.preferIPv4Stack=true', 'example.Main']
    )
})

test('retains the most recent bounded lines across chunk boundaries', () => {
    const tail = new LaunchDiagnostics.LineTailBuffer(3)
    tail.append('stderr', 'one\ntw')
    tail.append('stderr', 'o\nthree\nfour')
    tail.finish()
    assert.deepEqual(tail.lines, ['[stderr] two', '[stderr] three', '[stderr] four'])
})
