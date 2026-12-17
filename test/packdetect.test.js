const { test } = require('node:test')
const assert = require('node:assert/strict')
const AdmZip = require('adm-zip')
const fs = require('fs')
const os = require('os')
const path = require('path')
const PackDetect = require('../app/assets/js/packdetect')

function addMod(modsDir, filename, mcversions){
    const info = Array.isArray(mcversions)
        ? mcversions.map(mcversion => ({ modid: filename, mcversion }))
        : [{ modid: filename, mcversion: mcversions }]
    const jar = new AdmZip()
    jar.addFile('mcmod.info', Buffer.from(JSON.stringify(info)))
    jar.writeZip(path.join(modsDir, filename))
}

test('duplicate mcmod entries in one dependency do not outweigh the pack version', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-pack-detect-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const modsDir = path.join(root, 'mods')
    fs.mkdirSync(modsDir)

    addMod(modsDir, 'unimixins-all-1.7.10.jar', Array(8).fill('1.7.10'))
    addMod(modsDir, 'e4mc-retro_forge-1.0.2.jar', ['1.8,1.8.1,1.8.2,1.8.9'])
    addMod(modsDir, 'jei_1.8.jar', '1.8')
    addMod(modsDir, 'lucky-block-forge-1.8.0.jar', '1.8')

    assert.deepEqual(await PackDetect.detect(root), {
        minecraft: '1.8',
        loader: 'forge',
        loaderVersion: null,
        clientJar: null,
        name: null
    })
})
