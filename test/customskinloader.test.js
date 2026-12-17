const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const CustomSkinLoader = require('../app/assets/js/customskinloader')

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])

test('selected local skin is copied to CustomSkinLoader and prioritized', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-custom-skin-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const instance = path.join(root, 'instance')
    const mods = path.join(instance, 'mods')
    const customSkinLoader = path.join(instance, 'CustomSkinLoader')
    fs.mkdirSync(mods, { recursive: true })
    fs.mkdirSync(customSkinLoader, { recursive: true })
    fs.writeFileSync(path.join(mods, 'CustomSkinLoader_Universal-15.1.jar'), '')
    fs.writeFileSync(path.join(customSkinLoader, 'CustomSkinLoader.json'), JSON.stringify({
        version: '15.1',
        loadlist: [
            { name: 'Mojang', type: 'MojangAPI' },
            { name: 'LocalSkin', type: 'Legacy', skin: 'LocalSkin/skins/{USERNAME}.png' }
        ]
    }))
    const skin = path.join(root, 'selected.png')
    fs.writeFileSync(skin, PNG)

    const result = CustomSkinLoader.syncLocalSkin(instance, 'Player_1', skin)
    const config = JSON.parse(fs.readFileSync(result.configPath, 'utf8'))

    assert.equal(result.skinPath, path.join(customSkinLoader, 'LocalSkin', 'skins', 'Player_1.png'))
    assert.deepEqual(fs.readFileSync(result.skinPath), PNG)
    assert.equal(config.loadlist[0].name, 'LocalSkin')
    assert.equal(config.loadlist[1].name, 'Mojang')
    assert.equal(config.version, '15.1')
})

test('local skin usernames cannot escape the instance folder', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-custom-skin-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const skin = path.join(root, 'selected.png')
    fs.writeFileSync(skin, PNG)

    assert.throws(() => CustomSkinLoader.syncLocalSkin(root, '../outside', skin), /valid Minecraft username/)
})
