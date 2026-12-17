const path = require('path')
const { pathToFileURL } = require('url')

const LUCKY_PROFILE = Object.freeze({ name: 'Lucky Block', icon: 'lucky-block.png' })
const SQUID_GAME_PROFILE = Object.freeze({ name: 'Squid Game', icon: 'squidgame.png' })
const PROFILES = Object.freeze({
    'KekeCraft-1.20.1': Object.freeze({ name: 'BINGO', icon: 'bingo.png' }),
    'local-lucky-blocks-1-8-5017b6': LUCKY_PROFILE
})

function profileFor(id){
    if(typeof id !== 'string') return null
    if(id.startsWith('local-squid-game-')) return SQUID_GAME_PROFILE
    return PROFILES[id] || (id.startsWith('local-lucky-blocks-1-8-') ? LUCKY_PROFILE : null)
}

exports.forProfile = function(id){
    const profile = profileFor(id)
    return profile == null ? null : pathToFileURL(path.join(__dirname, '..', 'images', 'profile-icons', profile.icon)).href
}

exports.nameForProfile = function(id){
    return profileFor(id)?.name || null
}
