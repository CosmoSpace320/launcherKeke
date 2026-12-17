'use strict'

const crypto = require('crypto')
const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')

const MD5_PATTERN = /^[a-f\d]{32}$/i
const MAX_PART_SIZE = 100 * 1000 * 1000

function normalizeRelativePath(value){
    if(typeof value !== 'string'
        || value.length === 0
        || value.includes('\\')
        || value.includes(':')
        || path.posix.isAbsolute(value)
        || value.split('/').some(part => part.length === 0 || part === '.' || part === '..')){
        throw new Error(`Invalid chunked-file path: ${value}`)
    }
    return value
}

function getPath(gameDir, relativePath){
    const safePath = normalizeRelativePath(relativePath)
    const root = path.resolve(gameDir)
    const target = path.resolve(root, ...safePath.split('/'))
    const relative = path.relative(root, target)
    if(relative.length === 0 || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)){
        throw new Error(`Chunked-file path escapes the instance directory: ${relativePath}`)
    }
    return { relativePath: safePath, target }
}

async function inspectFile(gameDir, relativePath){
    const resolved = getPath(gameDir, relativePath)
    const segments = resolved.relativePath.split('/')
    let parent = path.resolve(gameDir)
    for(const segment of segments.slice(0, -1)){
        parent = path.join(parent, segment)
        const stat = await fsp.lstat(parent)
        if(stat.isSymbolicLink() || !stat.isDirectory()){
            return { ...resolved, unsafe: true }
        }
    }
    return { ...resolved, stat: await fsp.lstat(resolved.target), unsafe: false }
}

async function ensureSafeParent(gameDir, relativePath){
    const resolved = getPath(gameDir, relativePath)
    const segments = resolved.relativePath.split('/')
    let parent = path.resolve(gameDir)
    await fsp.mkdir(parent, { recursive: true })
    for(const segment of segments.slice(0, -1)){
        parent = path.join(parent, segment)
        try {
            const stat = await fsp.lstat(parent)
            if(stat.isSymbolicLink() || !stat.isDirectory()){
                throw new Error(`Cannot restore ${relativePath}: a parent path is not a regular directory.`)
            }
        } catch(error) {
            if(error.code !== 'ENOENT') throw error
            await fsp.mkdir(parent)
        }
    }
    return resolved.target
}

function validateEntry(entry, seenPaths){
    if(entry == null || typeof entry !== 'object'){
        throw new Error('The chunked-file manifest contains an invalid entry.')
    }
    const relativePath = normalizeRelativePath(entry.path)
    if(!Number.isSafeInteger(entry.size) || entry.size <= 0 || !MD5_PATTERN.test(entry.MD5 || '')){
        throw new Error(`Invalid size or MD5 for chunked file ${relativePath}.`)
    }
    if(seenPaths.has(relativePath)){
        throw new Error(`The chunked-file manifest repeats path ${relativePath}.`)
    }
    seenPaths.add(relativePath)
    if(!Array.isArray(entry.parts) || entry.parts.length === 0){
        throw new Error(`The chunked-file manifest has no parts for ${relativePath}.`)
    }
    let totalSize = 0
    for(const part of entry.parts){
        if(part == null || typeof part !== 'object'){
            throw new Error(`Invalid part in chunked file ${relativePath}.`)
        }
        const partPath = normalizeRelativePath(part.path)
        if(partPath === relativePath || !Number.isSafeInteger(part.size) || part.size <= 0
            || part.size > MAX_PART_SIZE || !MD5_PATTERN.test(part.MD5 || '')){
            throw new Error(`Invalid part metadata for chunked file ${relativePath}.`)
        }
        if(seenPaths.has(partPath)){
            throw new Error(`The chunked-file manifest repeats path ${partPath}.`)
        }
        seenPaths.add(partPath)
        totalSize += part.size
        if(!Number.isSafeInteger(totalSize) || totalSize > entry.size){
            throw new Error(`Part sizes exceed the declared size for ${relativePath}.`)
        }
    }
    if(totalSize !== entry.size){
        throw new Error(`Part sizes do not match the declared size for ${relativePath}.`)
    }
    return relativePath
}

async function md5File(file){
    const hash = crypto.createHash('md5')
    let size = 0
    await new Promise((resolve, reject) => {
        const stream = fs.createReadStream(file)
        stream.on('data', chunk => {
            size += chunk.length
            hash.update(chunk)
        })
        stream.on('error', reject)
        stream.on('end', resolve)
    })
    return { size, MD5: hash.digest('hex') }
}

async function isCurrentFile(gameDir, entry){
    try {
        const inspected = await inspectFile(gameDir, entry.path)
        if(inspected.unsafe || inspected.stat.isSymbolicLink() || !inspected.stat.isFile()){
            return false
        }
        if(inspected.stat.size !== entry.size) return false
        const actual = await md5File(inspected.target)
        return actual.size === entry.size && actual.MD5 === entry.MD5.toLowerCase()
    } catch(error) {
        if(error.code === 'ENOENT') return false
        throw error
    }
}

async function writeRestoredFile(gameDir, entry){
    const target = await ensureSafeParent(gameDir, entry.path)
    const tempPath = path.join(path.dirname(target), `.${path.basename(target)}.${crypto.randomUUID()}.keke-partial`)
    const output = await fsp.open(tempPath, 'wx')
    const fileHash = crypto.createHash('md5')
    let totalSize = 0
    try {
        for(const part of entry.parts){
            const inspected = await inspectFile(gameDir, part.path)
            if(inspected.unsafe || inspected.stat.isSymbolicLink() || !inspected.stat.isFile()){
                throw new Error(`Cannot restore ${entry.path}: fragment ${part.path} is not a regular file.`)
            }
            if(inspected.stat.size !== part.size){
                throw new Error(`Cannot restore ${entry.path}: fragment ${part.path} has an unexpected size.`)
            }
            const partHash = crypto.createHash('md5')
            let partSize = 0
            for await (const chunk of fs.createReadStream(inspected.target)){
                partHash.update(chunk)
                fileHash.update(chunk)
                partSize += chunk.length
                totalSize += chunk.length
                if(totalSize > entry.size){
                    throw new Error(`Cannot restore ${entry.path}: fragments exceed the declared size.`)
                }
                await output.writeFile(chunk)
            }
            if(partSize !== part.size || partHash.digest('hex') !== part.MD5.toLowerCase()){
                throw new Error(`Cannot restore ${entry.path}: fragment ${part.path} failed its MD5 check.`)
            }
        }
        if(totalSize !== entry.size || fileHash.digest('hex') !== entry.MD5.toLowerCase()){
            throw new Error(`Cannot restore ${entry.path}: reconstructed file failed its size or MD5 check.`)
        }
        await output.sync()
    } catch(error) {
        await output.close()
        await fsp.rm(tempPath, { force: true })
        throw error
    }
    await output.close()

    let backupPath = null
    try {
        const current = await fsp.lstat(target)
        if(current.isSymbolicLink() || !current.isFile()){
            throw new Error(`Cannot restore ${entry.path}: the destination is not a regular file.`)
        }
        backupPath = `${target}.${crypto.randomUUID()}.keke-old`
        await fsp.rename(target, backupPath)
    } catch(error) {
        if(error.code !== 'ENOENT'){
            await fsp.rm(tempPath, { force: true })
            throw error
        }
    }

    try {
        await fsp.rename(tempPath, target)
    } catch(error) {
        if(backupPath != null){
            try {
                await fsp.rename(backupPath, target)
            } catch(restoreError) {
                throw new AggregateError(
                    [error, restoreError],
                    `Could not restore ${entry.path} or its previous file.`,
                    { cause: restoreError }
                )
            }
        }
        await fsp.rm(tempPath, { force: true })
        throw error
    }
    if(backupPath != null) await fsp.rm(backupPath)
}

exports.restore = async function(server, gameDir, logger){
    const entries = server.rawServer.kekeChunkedFiles
    if(entries == null) return 0
    if(!Array.isArray(entries)){
        throw new Error('The distribution has an invalid chunked-file list.')
    }

    const seenPaths = new Set()
    const validated = entries.map(entry => {
        validateEntry(entry, seenPaths)
        return entry
    })

    let restored = 0
    for(const entry of validated){
        if(await isCurrentFile(gameDir, entry)) continue
        await writeRestoredFile(gameDir, entry)
        logger.info(`Reassembled ${entry.path} from ${entry.parts.length} downloaded parts.`)
        restored++
    }
    return restored
}
