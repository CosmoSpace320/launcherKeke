'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const JavaRequirements = require('../app/assets/js/javarequirements')

function server(minecraftVersion, javaOptions = {}, suggestedMajor = 17){
    return {
        rawServer: { id: 'test-pack', minecraftVersion, javaOptions },
        effectiveJavaOptions: { supported: '>=17.x', suggestedMajor, distribution: 'TEMURIN' }
    }
}

test('maps Minecraft versions to their required Java major', () => {
    for(const [minecraft, expected] of [
        ['1.16.5', 8],
        ['1.17.1', 16],
        ['1.18.2', 17],
        ['1.20.4', 17],
        ['1.20.5', 21],
        ['1.21.1', 21],
        ['26.2', 25]
    ]){
        assert.equal(JavaRequirements.minecraftJavaMajor(minecraft), expected, minecraft)
    }
})

test('pins cached Java ranges to the Minecraft major', () => {
    assert.deepEqual(
        JavaRequirements.resolve(server('1.20.1', { supported: '>=17.x', suggestedMajor: 17 })),
        { supported: '17.x', suggestedMajor: 17, distribution: 'TEMURIN' }
    )
    assert.equal(
        JavaRequirements.resolve(server('1.20.1', { supported: '>=17.x', suggestedMajor: 25 }, 25)).supported,
        '17.x'
    )
    assert.equal(
        JavaRequirements.resolve(server('26.2', { supported: '>=25.x', suggestedMajor: 25 })).supported,
        '25.x'
    )
})

test('rejects Java metadata incompatible with the game runtime floor', () => {
    assert.throws(
        () => JavaRequirements.resolve(server('1.20.1', { supported: '8.x', suggestedMajor: 8 })),
        /does not satisfy the declared range/
    )
    assert.throws(
        () => JavaRequirements.resolve(server('1.20.1', { supported: '21.x', suggestedMajor: 21 })),
        /does not satisfy the declared range/
    )
})
