'use strict'

const semver = require('semver')

function minecraftJavaMajor(minecraftVersion){
    const version = semver.coerce(minecraftVersion)
    if(version == null){
        throw new Error(`Cannot determine a Java requirement for Minecraft ${minecraftVersion}.`)
    }

    if(version.major >= 26) return 25
    if(version.major > 1) return 21
    if(version.minor <= 16) return 8
    if(version.minor === 17) return 16
    if(version.minor < 20 || version.minor === 20 && version.patch < 5) return 17
    return 21
}

exports.resolve = function(server){
    if(server?.rawServer == null){
        throw new Error('Cannot determine Java requirements without a server definition.')
    }
    const raw = server.rawServer.javaOptions || {}
    const major = minecraftJavaMajor(server.rawServer.minecraftVersion)
    const majorRange = `${major}.x`
    const supported = raw.supported == null || semver.subset(majorRange, raw.supported)
        ? majorRange
        : `${majorRange} ${raw.supported}`

    if(raw.supported != null && !semver.satisfies(`${major}.0.0`, raw.supported)){
        throw new Error(`Java ${major} does not satisfy the declared range '${raw.supported}' for ${server.rawServer.id}.`)
    }

    return {
        ...server.effectiveJavaOptions,
        supported,
        suggestedMajor: major
    }
}

exports.minecraftJavaMajor = minecraftJavaMajor
