'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { resolve } = require('../app/assets/js/curatedcurseforge')

test('curated CurseForge metadata maps official downloads, extra mods, and server address', () => {
    const result = resolve({
        files: [
            {
                projectID: 42,
                fileID: 88,
                required: true,
                kekeFile: { fileName: 'example.jar', fileLength: 123, md5: 'a'.repeat(32) }
            },
            { projectID: 1, fileID: 2, required: false }
        ],
        kekePack: {
            serverAddress: 'example.test:25565',
            additionalFiles: [{
                fileName: 'extra.jar',
                fileLength: 456,
                sha1: 'b'.repeat(40),
                url: 'https://cdn.modrinth.com/data/project/versions/version/extra.jar'
            }]
        }
    })

    assert.equal(result.address, 'example.test:25565')
    assert.deepEqual(result.files.map(file => file.fileName), ['example.jar', 'extra.jar'])
    assert.equal(result.files[0].downloadUrl, 'https://www.curseforge.com/api/v1/mods/42/files/88/download')
    assert.deepEqual(result.files[0].hashes, [{ algo: 2, value: 'a'.repeat(32) }])
    assert.equal(result.files[1].source, 'modrinth')
    assert.equal(result.files[1].downloadUrl, 'https://cdn.modrinth.com/data/project/versions/version/extra.jar')
    assert.deepEqual(result.files[1].hashes, [{ algo: 1, value: 'b'.repeat(40) }])
})

test('ordinary CurseForge manifests keep using the normal API path', () => {
    assert.equal(resolve({ files: [{ projectID: 1, fileID: 2, required: true }] }), null)
})

test('curated metadata rejects unsafe names, missing hashes, and untrusted download hosts', () => {
    const makeManifest = (file) => ({
        files: [{ projectID: 42, fileID: 88, required: true, kekeFile: file }],
        kekePack: { serverAddress: 'example.test:25565', additionalFiles: [] }
    })
    const valid = { fileName: 'example.jar', fileLength: 123, md5: 'a'.repeat(32) }
    const additional = {
        fileName: 'extra.jar',
        fileLength: 456,
        sha1: 'b'.repeat(40),
        url: 'https://example.test/extra.jar'
    }

    assert.throws(() => resolve(makeManifest({ ...valid, fileName: '..\\outside.jar' })), /unsafe mod file name/)
    assert.throws(() => resolve(makeManifest({ ...valid, md5: 'bad' })), /MD5 is invalid/)
    assert.throws(() => resolve({
        files: [{ projectID: 42, fileID: 88, required: true, kekeFile: valid }],
        kekePack: {
            serverAddress: 'example.test:25565',
            additionalFiles: [additional]
        }
    }), /not an official Modrinth CDN URL/)
    assert.throws(() => resolve({
        files: [],
        kekePack: { serverAddress: 'example.test:25565', additionalFiles: [] }
    }), /no required CurseForge files/)
    assert.throws(() => resolve({
        files: [null],
        kekePack: { serverAddress: 'example.test:25565', additionalFiles: [] }
    }), /file entry is invalid/)
})
