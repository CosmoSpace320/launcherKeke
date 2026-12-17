const CURSEFORGE_DOWNLOAD = 'https://www.curseforge.com/api/v1/mods'
const MODRINTH_CDN = 'cdn.modrinth.com'

function invalid(reason){
    throw new Error(`Invalid curated modpack metadata: ${reason}`)
}

function jarName(name){
    if(typeof name !== 'string' || name.length === 0 || name.length > 255 || !/^[^/\\]+\.jar$/i.test(name) || name === '.' || name === '..'){
        invalid('unsafe mod file name')
    }
    return name
}

function positiveInteger(value, field){
    if(!Number.isSafeInteger(value) || value <= 0){
        invalid(`${field} must be a positive integer`)
    }
    return value
}

function resolveAddress(address){
    if(typeof address !== 'string' || address.length === 0){
        invalid('server address is missing')
    }
    try {
        const url = new URL(`http://${address}`)
        const port = Number(url.port)
        if(url.username || url.password || url.pathname !== '/' || url.search || url.hash || !url.hostname || !url.port || port < 1 || port > 65535){
            invalid('server address is invalid')
        }
    } catch(err) {
        if(String(err.message).startsWith('Invalid curated modpack metadata:')) throw err
        invalid('server address is invalid')
    }
    return address
}

function resolve(manifest){
    if(manifest == null || typeof manifest !== 'object' || Array.isArray(manifest)){
        invalid('manifest must be an object')
    }
    const pack = manifest.kekePack
    if(pack == null) return null
    if(typeof pack !== 'object' || Array.isArray(pack)){
        invalid('kekePack must be an object')
    }

    if(!Array.isArray(manifest.files)){
        invalid('files must be an array')
    }
    const refs = manifest.files.filter(file => file == null || file.required !== false)
    if(refs.length === 0){
        invalid('no required CurseForge files were provided')
    }
    const names = new Set()
    const files = refs.map(ref => {
        if(ref == null || typeof ref !== 'object' || Array.isArray(ref)){
            invalid('a CurseForge file entry is invalid')
        }
        const projectId = positiveInteger(ref.projectID, 'projectID')
        const fileId = positiveInteger(ref.fileID, 'fileID')
        const metadata = ref.kekeFile
        if(metadata == null || typeof metadata !== 'object' || Array.isArray(metadata)){
            invalid(`metadata is missing for CurseForge file ${fileId}`)
        }
        const fileName = jarName(metadata.fileName)
        const fileLength = positiveInteger(metadata.fileLength, `${fileName} fileLength`)
        const md5 = String(metadata.md5 || '').toLowerCase()
        if(!/^[a-f0-9]{32}$/.test(md5)){
            invalid(`MD5 is invalid for ${fileName}`)
        }
        const key = fileName.toLowerCase()
        if(names.has(key)){
            invalid(`duplicate mod file name ${fileName}`)
        }
        names.add(key)
        return {
            id: fileId,
            modId: projectId,
            fileName,
            fileLength,
            displayName: fileName,
            downloadUrl: `${CURSEFORGE_DOWNLOAD}/${projectId}/files/${fileId}/download`,
            hashes: [{ algo: 2, value: md5 }]
        }
    })

    if(!Array.isArray(pack.additionalFiles)){
        invalid('additionalFiles must be an array')
    }
    for(const extra of pack.additionalFiles){
        if(extra == null || typeof extra !== 'object' || Array.isArray(extra)){
            invalid('an additional file entry is invalid')
        }
        const fileName = jarName(extra.fileName)
        const fileLength = positiveInteger(extra.fileLength, `${fileName} fileLength`)
        const sha1 = String(extra.sha1 || '').toLowerCase()
        if(!/^[a-f0-9]{40}$/.test(sha1)){
            invalid(`SHA-1 is invalid for ${fileName}`)
        }
        let url
        try {
            url = new URL(extra.url)
        } catch {
            invalid(`download URL is invalid for ${fileName}`)
        }
        if(url.protocol !== 'https:' || url.hostname !== MODRINTH_CDN || url.username || url.password){
            invalid(`download URL is not an official Modrinth CDN URL for ${fileName}`)
        }
        const key = fileName.toLowerCase()
        if(names.has(key)){
            invalid(`duplicate mod file name ${fileName}`)
        }
        names.add(key)
        files.push({
            id: `additional-${files.length}`,
            modId: null,
            source: 'modrinth',
            fileName,
            fileLength,
            displayName: fileName,
            downloadUrl: url.href,
            hashes: [{ algo: 1, value: sha1 }]
        })
    }

    return {
        files,
        address: resolveAddress(pack.serverAddress)
    }
}

module.exports = { resolve }
