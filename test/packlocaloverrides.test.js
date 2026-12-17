'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('fs-extra')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const PackCleanup = require('../app/assets/js/packcleanup')
const PackLocalOverrides = require('../app/assets/js/packlocaloverrides')

function moduleForFile(gameDir, relativePath, contents){
    return {
        rawModule: {
            type: 'File',
            id: relativePath,
            artifact: {
                MD5: crypto.createHash('md5').update(contents).digest('hex'),
                path: relativePath
            }
        },
        subModules: [],
        getPath: () => path.join(gameDir, ...relativePath.split('/')),
        hasSubModules: () => false
    }
}

function createServer(gameDir, contents){
    const rawServer = { id: 'sample', minecraftVersion: '1.20.1' }
    return {
        rawServer,
        modules: [moduleForFile(gameDir, 'saves/world/level.dat', contents)]
    }
}

function makeLogger(){
    return { info(){}, warn(){}, error(){} }
}

test('local pack changes stay until the published file hash changes', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keke-pack-overrides-'))
    t.after(() => fs.remove(root))
    const instanceDirectory = path.join(root, 'instances')
    const gameDir = path.join(instanceDirectory, 'sample')
    const manifestDirectory = path.join(root, 'manifests')
    const file = path.join(gameDir, 'saves', 'world', 'level.dat')
    const logger = makeLogger()

    await fs.ensureDir(path.dirname(file))
    await fs.writeFile(file, 'published world')
    const published = createServer(gameDir, 'published world')
    await PackCleanup.clean(published, gameDir, logger, { manifestDirectory })
    await fs.writeFile(file, 'player world progress')

    class TestIndexProcessor {
        constructor(server){
            this.serverId = server.rawServer.id
            this.distribution = { getServerById: () => server }
        }

        async validateModules(modules, invalid){
            for(const module of modules){
                const actual = crypto.createHash('md5').update(await fs.readFile(module.getPath())).digest('hex')
                if(actual !== module.rawModule.artifact.MD5){
                    invalid.push(module.rawModule.id)
                }
                if(module.subModules.length > 0){
                    await this.validateModules(module.subModules, invalid)
                }
            }
        }
    }

    PackLocalOverrides.patchIndexProcessor(TestIndexProcessor, {
        instanceDirectory,
        manifestDirectory,
        logger
    })

    const unchangedInvalid = []
    await new TestIndexProcessor(published).validateModules(published.modules, unchangedInvalid)
    assert.deepEqual(unchangedInvalid, [])

    const updated = createServer(gameDir, 'publisher update')
    const updateInvalid = []
    await new TestIndexProcessor(updated).validateModules(updated.modules, updateInvalid)
    assert.deepEqual(updateInvalid, ['saves/world/level.dat'])
})
