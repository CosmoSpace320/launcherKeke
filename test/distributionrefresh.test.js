'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { RestResponseStatus } = require('helios-core/common')
const refreshRemoteDistribution = require('../app/assets/js/distributionrefresh')

test('manual distribution refresh applies and saves a successful remote catalog', async t => {
    const launcherDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'keke-distro-refresh-'))
    t.after(() => fs.rmSync(launcherDirectory, { recursive: true, force: true }))
    const raw = {
        version: '1.0.0',
        servers: [{
            id: 'remote',
            name: 'Remote',
            address: 'example.invalid:25565',
            minecraftVersion: '1.20.1',
            version: '2',
            modules: []
        }]
    }
    let saved
    const api = {
        launcherDirectory,
        commonDir: path.join(launcherDirectory, 'common'),
        instanceDir: path.join(launcherDirectory, 'instances'),
        pullRemote: async () => ({ data: raw, responseStatus: RestResponseStatus.SUCCESS }),
        writeDistributionToDisk: async data => { saved = data }
    }

    const result = await refreshRemoteDistribution(api)

    assert.equal(result.success, true)
    assert.equal(api.rawDistribution.servers[0].id, 'remote')
    assert.equal(api.distribution.getServerById('remote').rawServer.version, '2')
    assert.equal(saved, api.rawDistribution)
})

test('manual distribution refresh leaves the current catalog intact on remote failure', async () => {
    const currentRaw = { version: '1.0.0', servers: [] }
    let writes = 0
    const api = {
        rawDistribution: currentRaw,
        distribution: { cached: true },
        pullRemote: async () => ({ data: null, responseStatus: RestResponseStatus.ERROR }),
        writeDistributionToDisk: async () => { writes++ }
    }

    const result = await refreshRemoteDistribution(api)

    assert.deepEqual(result, { success: false })
    assert.equal(api.rawDistribution, currentRaw)
    assert.deepEqual(api.distribution, { cached: true })
    assert.equal(writes, 0)
})
