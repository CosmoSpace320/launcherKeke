'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('fs-extra')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const PackCleanup = require('../app/assets/js/packcleanup')

function moduleForFile(gameDir, relativePath, contents){
    return {
        rawModule: {
            type: 'File',
            artifact: {
                MD5: crypto.createHash('md5').update(contents).digest('hex'),
                path: relativePath
            }
        },
        subModules: [],
        getPath: () => path.join(gameDir, ...relativePath.split('/'))
    }
}

function createServer(id, modules){
    return {
        rawServer: { id, minecraftVersion: '1.20.1' },
        modules
    }
}

function makeLogger(){
    return { info(){}, warn(){}, error(){} }
}

test('removed pack files stay by default and can later be pruned', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keke-pack-cleanup-'))
    t.after(() => fs.remove(root))
    const gameDir = path.join(root, 'instance')
    const manifestDirectory = path.join(root, 'manifests')
    await fs.ensureDir(path.join(gameDir, 'config'))
    await fs.writeFile(path.join(gameDir, 'config', 'old.txt'), 'pack default')
    await fs.writeFile(path.join(gameDir, 'config', 'current.txt'), 'current')

    await PackCleanup.clean(
        createServer('sample', [
            moduleForFile(gameDir, 'config/old.txt', 'pack default'),
            moduleForFile(gameDir, 'config/current.txt', 'current')
        ]),
        gameDir,
        makeLogger(),
        { manifestDirectory }
    )

    const updatedServer = createServer('sample', [
        moduleForFile(gameDir, 'config/current.txt', 'current')
    ])
    await PackCleanup.clean(updatedServer, gameDir, makeLogger(), { manifestDirectory })
    assert.equal(await fs.readFile(path.join(gameDir, 'config', 'old.txt'), 'utf8'), 'pack default')

    const removed = await PackCleanup.clean(updatedServer, gameDir, makeLogger(), {
        manifestDirectory,
        removeUnlistedFiles: true
    })
    assert.equal(removed, 1)
    assert.equal(await fs.pathExists(path.join(gameDir, 'config', 'old.txt')), false)
    assert.equal(await fs.readFile(path.join(gameDir, 'config', 'current.txt'), 'utf8'), 'current')
})

test('strict cleanup preserves locally changed files and unrelated files', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keke-pack-cleanup-'))
    t.after(() => fs.remove(root))
    const gameDir = path.join(root, 'instance')
    const manifestDirectory = path.join(root, 'manifests')
    await fs.ensureDir(path.join(gameDir, 'config'))
    await fs.writeFile(path.join(gameDir, 'config', 'old.txt'), 'original')
    await fs.writeFile(path.join(gameDir, 'notes.txt'), 'local only')

    await PackCleanup.clean(
        createServer('sample', [moduleForFile(gameDir, 'config/old.txt', 'original')]),
        gameDir,
        makeLogger(),
        { manifestDirectory }
    )
    await fs.writeFile(path.join(gameDir, 'config', 'old.txt'), 'changed locally')

    const removed = await PackCleanup.clean(createServer('sample', []), gameDir, makeLogger(), {
        manifestDirectory,
        removeUnlistedFiles: true
    })
    assert.equal(removed, 0)
    assert.equal(await fs.readFile(path.join(gameDir, 'config', 'old.txt'), 'utf8'), 'changed locally')
    assert.equal(await fs.readFile(path.join(gameDir, 'notes.txt'), 'utf8'), 'local only')
})

test('legacy mod manifests do not cause unverified files to be deleted', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keke-pack-cleanup-'))
    t.after(() => fs.remove(root))
    const gameDir = path.join(root, 'instance')
    await fs.ensureDir(path.join(gameDir, 'mods'))
    await fs.writeFile(path.join(gameDir, 'mods', 'legacy.jar'), 'possibly changed')
    await fs.writeJson(path.join(gameDir, '.meridian-mods.json'), ['mods/legacy.jar'])

    await PackCleanup.clean(createServer('sample', []), gameDir, makeLogger())

    assert.equal(await fs.readFile(path.join(gameDir, 'mods', 'legacy.jar'), 'utf8'), 'possibly changed')
})

test('assembled large pack files are tracked as delivered files', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keke-pack-cleanup-'))
    t.after(() => fs.remove(root))
    const gameDir = path.join(root, 'instance')
    const manifestDirectory = path.join(root, 'manifests')
    await fs.ensureDir(path.join(gameDir, 'mods'))
    await fs.writeFile(path.join(gameDir, 'mods', 'large.jar'), 'assembled original')
    const metadata = {
        path: 'mods/large.jar',
        size: Buffer.byteLength('assembled original'),
        MD5: crypto.createHash('md5').update('assembled original').digest('hex'),
        parts: []
    }

    await PackCleanup.clean({
        ...createServer('sample', []),
        rawServer: { id: 'sample', minecraftVersion: '1.20.1', kekeChunkedFiles: [metadata] }
    }, gameDir, makeLogger(), { manifestDirectory })

    const removed = await PackCleanup.clean(createServer('sample', []), gameDir, makeLogger(), {
        manifestDirectory,
        removeUnlistedFiles: true
    })
    assert.equal(removed, 1)
    assert.equal(await fs.pathExists(path.join(gameDir, 'mods', 'large.jar')), false)
})
