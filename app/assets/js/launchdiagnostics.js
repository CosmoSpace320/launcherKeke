'use strict'

exports.collectJarPaths = function(args, delimiter = require('node:path').delimiter){
    const paths = []
    const pathOptions = new Set(['-cp', '-classpath', '--class-path', '-p', '--module-path'])
    const append = value => {
        for(const candidate of String(value).split(delimiter)){
            const file = candidate.trim().replace(/^["']|["']$/g, '')
            if(file.toLowerCase().endsWith('.jar')){
                paths.push(file)
            }
        }
    }

    for(let i = 0; i < args.length; i++){
        const arg = String(args[i])
        if(pathOptions.has(arg)){
            if(i + 1 < args.length) append(args[++i])
            continue
        }
        const assignment = /^(--class-path|--module-path)=(.*)$/.exec(arg)
        if(assignment != null){
            append(assignment[2])
        }
    }
    return [...new Set(paths)]
}

class LineTailBuffer {
    constructor(limit = 120){
        this.limit = limit
        this.lines = []
        this.pending = new Map()
    }

    append(channel, text){
        const value = `${this.pending.get(channel) || ''}${text}`
        const lines = value.split(/\r?\n/)
        this.pending.set(channel, lines.pop())
        for(const line of lines){
            this.push(`[${channel}] ${line}`)
        }
    }

    finish(){
        for(const [channel, line] of this.pending){
            if(line){
                this.push(`[${channel}] ${line}`)
            }
        }
        this.pending.clear()
    }

    push(line){
        this.lines.push(line)
        if(this.lines.length > this.limit){
            this.lines.splice(0, this.lines.length - this.limit)
        }
    }
}

exports.LineTailBuffer = LineTailBuffer

exports.redactText = function(value, secrets = []){
    let result = String(value)
    for(const secret of secrets){
        if(typeof secret === 'string' && secret.length > 0){
            result = result.replaceAll(secret, '[REDACTED]')
        }
    }
    return result
}

exports.ensureIPv4Stack = function(args, mainClass){
    const property = '-Djava.net.preferIPv4Stack=true'
    const existing = args.findIndex(arg => typeof arg === 'string' && arg.startsWith('-Djava.net.preferIPv4Stack='))
    if(existing >= 0){
        args[existing] = property
    } else {
        const mainClassIndex = args.indexOf(mainClass)
        args.splice(mainClassIndex < 0 ? args.length : mainClassIndex, 0, property)
    }
    return args
}

exports.redactArguments = function(args, secrets = []){
    const result = []
    let redactNext = false
    for(const raw of args){
        const arg = String(raw)
        if(redactNext){
            result.push('[REDACTED]')
            redactNext = false
            continue
        }
        if(/^--?(?:access[-_]?token|auth[_-]?access[_-]?token|client[-_]?token)$/i.test(arg)){
            result.push(arg)
            redactNext = true
            continue
        }
        if(/^--?(?:access[-_]?token|auth[_-]?access[_-]?token|client[-_]?token)=/i.test(arg)){
            result.push(arg.replace(/=.*/, '=[REDACTED]'))
            continue
        }
        result.push(exports.redactText(arg, secrets))
    }
    return result
}
