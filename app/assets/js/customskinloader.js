const fs = require('fs-extra')
const path = require('path')

const MOD_ID = 'CustomSkinLoader'
const LOCAL_SKIN = {
    name: 'LocalSkin',
    type: 'Legacy',
    checkPNG: false,
    skin: 'LocalSkin/skins/{USERNAME}.png',
    model: 'auto',
    cape: 'LocalSkin/capes/{USERNAME}.png',
    elytra: 'LocalSkin/elytras/{USERNAME}.png'
}

/**
 * Copy a player's selected local skin into CustomSkinLoader's per-instance
 * LocalSkin folder and prefer it over other providers.
 *
 * @param {string} instanceDirectory The selected pack's game directory.
 * @param {string} username The Minecraft account name.
 * @param {string} skinFile The selected skin PNG.
 * @returns {{ skinPath: string, configPath: string } | null} The installed paths, or null if no mod/config exists.
 */
exports.syncLocalSkin = function(instanceDirectory, username, skinFile){
    if(typeof username !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(username)){
        throw new Error('CustomSkinLoader needs a valid Minecraft username to install a local skin.')
    }
    if(!fs.existsSync(skinFile) || !fs.statSync(skinFile).isFile()){
        throw new Error(`The selected local skin file does not exist: ${skinFile}`)
    }
    if(path.extname(skinFile).toLowerCase() !== '.png'){
        throw new Error('CustomSkinLoader local skins must be PNG files.')
    }
    const bytes = fs.readFileSync(skinFile)
    if(bytes.length < 8 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))){
        throw new Error('The selected local skin is not a valid PNG file.')
    }

    const root = path.join(instanceDirectory, MOD_ID)
    const modsDirectory = path.join(instanceDirectory, 'mods')
    const configPath = path.join(root, `${MOD_ID}.json`)
    if(!fs.existsSync(modsDirectory)
        || !fs.readdirSync(modsDirectory).some(file => /^customskinloader.*\.jar$/i.test(file))
        || !fs.existsSync(configPath)){
        return null
    }

    const config = fs.readJsonSync(configPath)
    if(config == null || typeof config !== 'object' || Array.isArray(config)
        || !Array.isArray(config.loadlist)){
        throw new Error(`CustomSkinLoader configuration has no valid loadlist: ${configPath}`)
    }

    const localIndex = config.loadlist.findIndex(entry =>
        entry != null && typeof entry === 'object'
        && (entry.name === LOCAL_SKIN.name
            || (entry.type === LOCAL_SKIN.type && entry.skin === LOCAL_SKIN.skin)))
    if(localIndex === -1){
        config.loadlist.unshift(LOCAL_SKIN)
    } else if(localIndex > 0){
        config.loadlist.unshift(config.loadlist.splice(localIndex, 1)[0])
    }

    const skinsDirectory = path.join(root, 'LocalSkin', 'skins')
    fs.ensureDirSync(skinsDirectory)
    const skinPath = path.join(skinsDirectory, `${username}.png`)
    fs.copyFileSync(skinFile, skinPath)
    fs.writeJsonSync(configPath, config, { spaces: 2 })
    return { skinPath, configPath }
}
