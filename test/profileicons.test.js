const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const { fileURLToPath } = require('url')
const ProfileIcons = require('../app/assets/js/profileicons')

test('known launcher profiles use their bundled name and image', () => {
    for(const [id, name, file] of [
        ['KekeCraft-1.20.1', 'BINGO', 'bingo.png'],
        ['local-squid-game-123abc', 'Squid Game', 'squidgame.png'],
        ['local-lucky-blocks-1-8-5017b6', 'Lucky Block', 'lucky-block.png'],
        ['local-lucky-blocks-1-8-123abc', 'Lucky Block', 'lucky-block.png']
    ]){
        const url = ProfileIcons.forProfile(id)
        assert.ok(url.startsWith('file:'))
        assert.ok(fs.existsSync(fileURLToPath(url)))
        assert.equal(fileURLToPath(url).endsWith(file), true)
        assert.equal(ProfileIcons.nameForProfile(id), name)
    }
})

test('unknown profiles have no bundled image override', () => {
    assert.equal(ProfileIcons.forProfile('other-profile'), null)
    assert.equal(ProfileIcons.nameForProfile('other-profile'), null)
    assert.equal(ProfileIcons.forProfile(null), null)
    assert.equal(ProfileIcons.nameForProfile(null), null)
})
