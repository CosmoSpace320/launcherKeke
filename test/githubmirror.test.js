'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const GitHubMirror = require('../app/assets/js/githubmirror')

test('maps only this repository raw content URLs to jsDelivr', () => {
    assert.equal(
        GitHubMirror.toMirrorUrl('https://raw.githubusercontent.com/adrian320-code/RepositorioMods/main/servers/Squidgames1/mods/a%20b.jar'),
        'https://cdn.jsdelivr.net/gh/adrian320-code/RepositorioMods@main/servers/Squidgames1/mods/a%20b.jar'
    )
    assert.equal(
        GitHubMirror.toMirrorUrl('https://github.com/adrian320-code/RepositorioMods/raw/refs/heads/main/distribution.json'),
        'https://cdn.jsdelivr.net/gh/adrian320-code/RepositorioMods@main/distribution.json'
    )
    assert.equal(GitHubMirror.toMirrorUrl('https://raw.githubusercontent.com/other/repo/main/file.jar'), null)
    assert.equal(GitHubMirror.toMirrorUrl('https://github.com/adrian320-code/RepositorioMods'), null)
})

test('retries through jsDelivr after a transient repository failure', async () => {
    const urls = []
    const result = await GitHubMirror.withFallback(
        'https://raw.githubusercontent.com/adrian320-code/RepositorioMods/main/distribution.json',
        async url => {
            urls.push(url)
            if(url.includes('raw.githubusercontent.com')){
                throw Object.assign(new Error('request timed out'), { name: 'TimeoutError' })
            }
            return { statusCode: 200 }
        }
    )

    assert.equal(urls.length, 2)
    assert.ok(urls[1].startsWith('https://cdn.jsdelivr.net/'))
    assert.equal(result.statusCode, 200)
})

test('does not retry missing files or unrelated hosts', async () => {
    let attempts = 0
    const missing = Object.assign(new Error('not found'), { response: { statusCode: 404 } })
    await assert.rejects(
        GitHubMirror.withFallback(
            'https://raw.githubusercontent.com/adrian320-code/RepositorioMods/main/missing.jar',
            async () => { attempts++; throw missing }
        ),
        error => error === missing
    )
    assert.equal(attempts, 1)

    const timeout = Object.assign(new Error('request timed out'), { name: 'TimeoutError' })
    await assert.rejects(
        GitHubMirror.withFallback('https://example.com/file.jar', async () => { throw timeout }),
        error => error === timeout
    )
})
