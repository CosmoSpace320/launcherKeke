/**
 * Remove obsolete pack files only when explicitly enabled. The default keeps
 * local extras; pruning only deletes unchanged files the launcher delivered.
 */
const fs     = require('fs-extra')
const path   = require('path')
const crypto = require('crypto')

const MODS_MANIFEST = '.meridian-mods.json'
const FILES_MANIFEST_VERSION = 1
const MOD_DIRS = ['mods', 'coremods']
const MD5_PATTERN = /^[a-f\d]{32}$/i

function walk(modules, fn){
    for(const module of modules){
        fn(module)
        if(Array.isArray(module.subModules) && module.subModules.length > 0){
            walk(module.subModules, fn)
        }
    }
}

function md5(file){
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('md5')
        fs.createReadStream(file).on('error', reject).on('data', data => hash.update(data)).on('end', () => resolve(hash.digest('hex')))
    })
}

function underModDirs(relativePath){
    return MOD_DIRS.some(directory => relativePath.startsWith(`${directory}/`))
}

function safeRelativePath(gameDir, filePath){
    const relative = path.relative(path.resolve(gameDir), path.resolve(filePath))
    if(relative.length === 0 || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)){
        throw new Error(`Pack file path escapes its instance directory: ${filePath}`)
    }
    const normalized = relative.split(path.sep).join('/')
    if(normalized.split('/').some(part => part.length === 0 || part === '.' || part === '..')){
        throw new Error(`Pack file path is invalid: ${filePath}`)
    }
    return normalized
}

function safeStoredPath(relativePath){
    return typeof relativePath === 'string'
        && relativePath.length > 0
        && !relativePath.includes('\\')
        && !relativePath.includes(':')
        && !path.posix.isAbsolute(relativePath)
        && !relativePath.split('/').some(part => part.length === 0 || part === '.' || part === '..')
}

async function inspectFileWithoutSymlinkParents(gameDir, relativePath){
    const parts = relativePath.split('/')
    let parent = path.resolve(gameDir)
    for(const part of parts.slice(0, -1)){
        parent = path.join(parent, part)
        const stat = await fs.lstat(parent)
        if(stat.isSymbolicLink() || !stat.isDirectory()){
            return { unsafe: true }
        }
    }
    const file = path.join(path.resolve(gameDir), ...parts)
    return { file, stat: await fs.lstat(file), unsafe: false }
}

function pathKey(relativePath){
    return process.platform === 'win32' ? relativePath.toLocaleLowerCase('en-US') : relativePath
}

function managedFilesPath(directory, serverId){
    const idHash = crypto.createHash('sha256').update(serverId).digest('hex')
    return path.join(directory, `${idHash}.json`)
}

async function readManagedFiles(file, logger){
    try {
        const saved = await fs.readJson(file)
        if(saved.version !== FILES_MANIFEST_VERSION || saved.files == null || typeof saved.files !== 'object' || Array.isArray(saved.files)){
            throw new Error('Unsupported or malformed managed-file manifest.')
        }
        const files = new Map()
        for(const [relativePath, hash] of Object.entries(saved.files)){
            if(!safeStoredPath(relativePath) || (hash != null && !MD5_PATTERN.test(hash))){
                logger.warn(`Ignoring invalid managed-file entry: ${relativePath}`)
                continue
            }
            files.set(pathKey(relativePath), { relativePath, hash: hash == null ? null : hash.toLowerCase() })
        }
        return files
    } catch(error) {
        if(error.code !== 'ENOENT'){
            logger.warn('Unable to read the managed pack-file manifest; removed files will be preserved.', error)
        }
        return new Map()
    }
}

async function writeManagedFiles(file, files){
    await fs.ensureDir(path.dirname(file))
    const entries = [...files.values()]
        .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
        .map(entry => [entry.relativePath, entry.hash])
    await fs.writeJson(file, {
        version: FILES_MANIFEST_VERSION,
        files: Object.fromEntries(entries)
    })
}

function collectPackFiles(server, gameDir){
    const deliveredMods = new Set()
    const currentFiles = new Map()
    const packMods = new Set()
    walk(server.modules, module => {
        const raw = module.rawModule
        if(raw.type === 'File'){
            const relativePath = safeRelativePath(gameDir, module.getPath())
            const key = pathKey(relativePath)
            const hash = raw.artifact && typeof raw.artifact.MD5 === 'string' && MD5_PATTERN.test(raw.artifact.MD5)
                ? raw.artifact.MD5.toLowerCase()
                : null
            currentFiles.set(key, { relativePath, hash })
            if(underModDirs(relativePath)){
                deliveredMods.add(relativePath)
            }
        } else if(['ForgeMod', 'LiteMod', 'FabricMod'].includes(raw.type) && raw.artifact && raw.artifact.MD5){
            packMods.add(raw.artifact.MD5.toLowerCase())
        }
    })
    const chunkedFiles = server.rawServer.kekeChunkedFiles || []
    if(!Array.isArray(chunkedFiles)){
        throw new Error('The distribution contains an invalid chunked-file list.')
    }
    for(const file of chunkedFiles){
        if(file == null || !safeStoredPath(file.path) || !MD5_PATTERN.test(file.MD5 || '')){
            throw new Error('The distribution contains invalid chunked-file metadata.')
        }
        const relativePath = safeRelativePath(
            gameDir,
            path.join(gameDir, ...file.path.split('/'))
        )
        const key = pathKey(relativePath)
        currentFiles.set(key, { relativePath, hash: file.MD5.toLowerCase() })
        if(underModDirs(relativePath)){
            deliveredMods.add(relativePath)
        }
    }
    return { currentFiles, deliveredMods, packMods }
}

async function updateManagedFiles(server, gameDir, logger, options, currentFiles){
    const serverId = server.rawServer && server.rawServer.id
    if(typeof serverId !== 'string' || serverId.length === 0){
        throw new Error('Cannot track delivered files without a server ID.')
    }
    const manifestDirectory = options.manifestDirectory || path.join(gameDir, '.keke-managed')
    const manifest = managedFilesPath(manifestDirectory, serverId)
    const previous = await readManagedFiles(manifest, logger)
    const next = new Map(previous)
    let removed = 0

    if(options.removeUnlistedFiles){
        for(const [key, entry] of previous){
            if(currentFiles.has(key)) continue
            let inspected
            try {
                inspected = await inspectFileWithoutSymlinkParents(gameDir, entry.relativePath)
            } catch(error) {
                if(error.code === 'ENOENT'){
                    next.delete(key)
                    continue
                }
                throw error
            }
            if(inspected.unsafe){
                logger.info(`Preserving ${entry.relativePath}: a parent directory is not a regular directory.`)
                next.delete(key)
                continue
            }
            const { file, stat } = inspected
            if(!stat.isFile() || stat.isSymbolicLink()){
                logger.info(`Preserving ${entry.relativePath}: it is no longer a regular pack file.`)
                next.delete(key)
                continue
            }
            if(entry.hash == null){
                logger.warn(`Preserving ${entry.relativePath}: no previous hash is available to verify it.`)
                next.delete(key)
                continue
            }
            if(await md5(file) === entry.hash){
                await fs.remove(file)
                logger.info(`Removed ${entry.relativePath}: it was removed from the pack.`)
                removed++
            } else {
                logger.info(`Preserving ${entry.relativePath}: it was changed locally.`)
            }
            next.delete(key)
        }
    }

    for(const [key, entry] of currentFiles){
        let hash = entry.hash
        try {
            const inspected = await inspectFileWithoutSymlinkParents(gameDir, entry.relativePath)
            if(inspected.unsafe){
                logger.warn(`Cannot track ${entry.relativePath}: a parent directory is not a regular directory.`)
                continue
            }
            const { file, stat } = inspected
            if(stat.isSymbolicLink() || !stat.isFile()){
                logger.warn(`Cannot track ${entry.relativePath}: it is not a regular file.`)
                continue
            }
            if(hash == null) hash = await md5(file)
            next.set(key, { relativePath: entry.relativePath, hash })
        } catch(error) {
            if(error.code !== 'ENOENT') throw error
            logger.warn(`Cannot track ${entry.relativePath}: the file is missing after download.`)
        }
    }

    await writeManagedFiles(manifest, next)
    return removed
}

/**
 * Get existing pack files whose published hash has not changed since the
 * launcher last recorded them. They can stay local instead of being restored
 * over player changes on every launch.
 *
 * @param {Object} server The HeliosServer being launched.
 * @param {string} gameDir The instance folder.
 * @param {Object} logger Where to report manifest errors.
 * @param {{ manifestDirectory?: string }} options The managed-file directory.
 * @returns {Promise.<Set.<string>>} Absolute paths safe to keep locally.
 */
exports.unchangedManagedFiles = async function(server, gameDir, logger, options = {}){
    const serverId = server.rawServer && server.rawServer.id
    if(typeof serverId !== 'string' || serverId.length === 0){
        throw new Error('Cannot check delivered files without a server ID.')
    }
    const manifestDirectory = options.manifestDirectory || path.join(gameDir, '.keke-managed')
    const manifest = managedFilesPath(manifestDirectory, serverId)
    const previous = await readManagedFiles(manifest, logger)
    const { currentFiles } = collectPackFiles(server, gameDir)
    const unchanged = new Set()

    for(const [key, entry] of currentFiles){
        if(entry.hash == null || previous.get(key)?.hash !== entry.hash) continue
        let inspected
        try {
            inspected = await inspectFileWithoutSymlinkParents(gameDir, entry.relativePath)
        } catch(error) {
            if(error.code === 'ENOENT') continue
            throw error
        }
        if(inspected.unsafe || inspected.stat.isSymbolicLink() || !inspected.stat.isFile()) continue
        unchanged.add(path.resolve(inspected.file))
    }
    return unchanged
}

/**
 * Clean a pack's game folder after files have been downloaded.
 *
 * @param {Object} server The HeliosServer being launched.
 * @param {string} gameDir The instance folder.
 * @param {Object} logger Where to report cleanup decisions.
 * @param {{ removeUnlistedFiles?: boolean, manifestDirectory?: string }} options Optional stale-file cleanup.
 * @returns {Promise.<number>} How many files were removed.
 */
exports.clean = async function(server, gameDir, logger, options = {}){
    const { currentFiles, deliveredMods, packMods } = collectPackFiles(server, gameDir)

    const modsManifest = path.join(gameDir, MODS_MANIFEST)

    const version = server.rawServer.minecraftVersion
    let removed = 0
    for(const directory of ['mods', `mods/${version}`]){
        let entries
        try {
            const dirPath = path.join(gameDir, directory)
            const stat = await fs.lstat(dirPath)
            if(stat.isSymbolicLink() || !stat.isDirectory()) continue
            entries = await fs.readdir(dirPath, { withFileTypes: true })
        } catch(error) {
            if(error.code === 'ENOENT') continue
            throw error
        }
        for(const entry of entries){
            const relativePath = `${directory}/${entry.name}`
            if(!entry.isFile() || !/\.jar$/i.test(entry.name) || deliveredMods.has(relativePath)){
                continue
            }
            if(packMods.has(await md5(path.join(gameDir, relativePath)))){
                const inspected = await inspectFileWithoutSymlinkParents(gameDir, relativePath)
                if(inspected.unsafe || inspected.stat.isSymbolicLink() || !inspected.stat.isFile()) continue
                await fs.remove(inspected.file)
                logger.info(`Removed ${relativePath}: duplicate of a mod in the current pack.`)
                removed++
            }
        }
    }

    await fs.writeJson(modsManifest, [...deliveredMods].sort())
    const removedStaleFiles = await updateManagedFiles(server, gameDir, logger, options, currentFiles)
    return removed + removedStaleFiles
}
