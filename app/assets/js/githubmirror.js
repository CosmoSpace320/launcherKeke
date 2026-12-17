'use strict'

const CDN_PREFIX = 'https://cdn.jsdelivr.net/gh/adrian320-code/RepositorioMods@main/'
const REPO_PATHS = new Map([
    ['raw.githubusercontent.com', ['/adrian320-code/RepositorioMods/main/']],
    ['github.com', [
        '/adrian320-code/RepositorioMods/raw/refs/heads/main/',
        '/adrian320-code/RepositorioMods/raw/main/'
    ]]
])

const NETWORK_ERROR_CODES = new Set([
    'EAI_AGAIN',
    'ECONNABORTED',
    'ECONNREFUSED',
    'ECONNRESET',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'ENOTFOUND',
    'EPIPE',
    'ETIMEDOUT',
    'ERR_SOCKET_CONNECTION_TIMEOUT',
    'ERR_TLS_HANDSHAKE_TIMEOUT'
])

exports.toMirrorUrl = function(value){
    let url
    try {
        url = new URL(value)
    } catch {
        return null
    }

    const prefixes = REPO_PATHS.get(url.hostname)
    if(prefixes == null){
        return null
    }

    const prefix = prefixes.find(candidate => url.pathname.startsWith(candidate))
    if(prefix == null){
        return null
    }

    return CDN_PREFIX + url.pathname.substring(prefix.length) + url.search
}

exports.isTransientError = function(error){
    const status = error?.response?.statusCode
    if(status != null){
        return status === 408 || status === 425 || status === 429 || status >= 500 && status !== 501
    }
    return error?.name === 'TimeoutError' || NETWORK_ERROR_CODES.has(error?.code)
}

exports.withFallback = async function(url, request, onFallback = () => {}){
    try {
        return await request(url)
    } catch(primaryError) {
        const fallbackUrl = exports.toMirrorUrl(url)
        if(fallbackUrl == null || !exports.isTransientError(primaryError)){
            throw primaryError
        }

        onFallback(url, fallbackUrl, primaryError)
        try {
            return await request(fallbackUrl)
        } catch(fallbackError) {
            fallbackError.primaryError = primaryError
            fallbackError.primaryUrl = url
            fallbackError.fallbackUrl = fallbackUrl
            throw fallbackError
        }
    }
}
