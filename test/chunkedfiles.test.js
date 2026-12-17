'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('fs-extra')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { HeliosDistribution } = require('helios-core/common')
const ChunkedFiles = require('../app/assets/js/chunkedfiles')

function hash(value){
    return crypto.createHash('md5').update(value).digest('hex')
}

function logger(){
    return { info(){}, warn(){}, error(){} }
}

test('reassembles chunked files and skips an already valid result', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keke-chunked-files-'))
    t.after(() => fs.remove(root))
    const gameDir = path.join(root, 'instance')
    const parts = [Buffer.from('original '), Buffer.from('mod bytes')]
    const partMetadata = []
    for(let index = 0; index < parts.length; index++){
        const relativePath = `.__keke_pack_parts__/large.${index}.part`
        const partPath = path.join(gameDir, ...relativePath.split('/'))
        await fs.ensureDir(path.dirname(partPath))
        await fs.writeFile(partPath, parts[index])
        partMetadata.push({ path: relativePath, size: parts[index].length, MD5: hash(parts[index]) })
    }
    const contents = Buffer.concat(parts)
    const server = {
        rawServer: {
            id: 'test',
            kekeChunkedFiles: [{
                path: 'mods/large.jar',
                size: contents.length,
                MD5: hash(contents),
                parts: partMetadata
            }]
        }
    }

    assert.equal(await ChunkedFiles.restore(server, gameDir, logger()), 1)
    assert.equal(await fs.readFile(path.join(gameDir, 'mods', 'large.jar'), 'utf8'), contents.toString('utf8'))
    assert.equal(await ChunkedFiles.restore(server, gameDir, logger()), 0)
})

test('does not replace an existing file when a part fails its checksum', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keke-chunked-files-'))
    t.after(() => fs.remove(root))
    const gameDir = path.join(root, 'instance')
    const destination = path.join(gameDir, 'mods', 'large.jar')
    await fs.ensureDir(path.dirname(destination))
    await fs.writeFile(destination, 'keep previous file')
    const partPath = '.__keke_pack_parts__/bad.part'
    await fs.ensureDir(path.join(gameDir, '.__keke_pack_parts__'))
    await fs.writeFile(path.join(gameDir, partPath), 'bad part')
    const server = {
        rawServer: {
            id: 'test',
            kekeChunkedFiles: [{
                path: 'mods/large.jar',
                size: 8,
                MD5: hash('new file'),
                parts: [{ path: partPath, size: 8, MD5: hash('different') }]
            }]
        }
    }

    await assert.rejects(ChunkedFiles.restore(server, gameDir, logger()), /failed its MD5/)
    assert.equal(await fs.readFile(destination, 'utf8'), 'keep previous file')
})

test('rejects chunk metadata that escapes the instance directory', async () => {
    const server = {
        rawServer: {
            id: 'test',
            kekeChunkedFiles: [{
                path: '../outside.jar',
                size: 1,
                MD5: hash('x'),
                parts: [{ path: '.__keke_pack_parts__/one.part', size: 1, MD5: hash('x') }]
            }]
        }
    }
    await assert.rejects(ChunkedFiles.restore(server, os.tmpdir(), logger()), /Invalid chunked-file path/)
})

test('Helios keeps chunk metadata on the raw server and resolves part modules normally', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'keke-chunked-files-'))
    t.after(() => fs.remove(root))
    const partPath = '.__keke_pack_parts__/large.000000.part'
    const original = {
        path: 'mods/large.jar',
        size: 4,
        MD5: hash('data'),
        parts: [{ path: partPath, size: 4, MD5: hash('data') }]
    }
    const rawServer = {
        id: 'test',
        name: 'Test',
        address: 'localhost:25565',
        minecraftVersion: '1.20.1',
        modules: [{
            id: partPath,
            name: partPath,
            type: 'File',
            artifact: { path: partPath, size: 4, MD5: hash('data'), url: 'https://example.invalid/part' }
        }],
        kekeChunkedFiles: [original]
    }
    const instanceDirectory = path.join(root, 'instances')
    const distribution = new HeliosDistribution({ servers: [rawServer] }, path.join(root, 'common'), instanceDirectory)
    const server = distribution.getServerById('test')

    assert.deepEqual(server.rawServer.kekeChunkedFiles, [original])
    assert.equal(server.modules[0].getPath(), path.join(instanceDirectory, 'test', ...partPath.split('/')))
})
