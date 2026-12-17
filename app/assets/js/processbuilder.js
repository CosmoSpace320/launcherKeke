const AdmZip                = require('adm-zip')
const child_process         = require('child_process')
const crypto                = require('crypto')
const fs                    = require('fs-extra')
const { LoggerUtil }        = require('helios-core')
const { getMojangOS, isLibraryCompatible, mcVersionAtLeast }  = require('helios-core/common')
const { Type }              = require('helios-distribution-types')
const got                   = require('got')
const os                    = require('os')
const path                  = require('path')
const { pipeline }          = require('stream/promises')
const { Writable }          = require('stream')

const ConfigManager            = require('./configmanager')
const LocalPacks               = require('./localpacks')
const ProxyManager             = require('./proxymanager')
const LaunchDiagnostics        = require('./launchdiagnostics')
const GitHubMirror             = require('./githubmirror')

const logger = LoggerUtil.getLogger('ProcessBuilder')
const MAVEN_BASE_URLS = [
    'https://maven.minecraftforge.net/',
    'https://libraries.minecraft.net/',
    'https://repo1.maven.org/maven2/',
    'https://maven.neoforged.net/releases/'
]

async function fileDigest(file, algorithm){
    const hash = crypto.createHash(algorithm)
    await pipeline(fs.createReadStream(file), new Writable({
        write(chunk, _encoding, callback){
            hash.update(chunk)
            callback()
        }
    }))
    return hash.digest('hex')
}

function normalizedFileKey(file){
    const resolved = path.resolve(file)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

// Java agent giving Minecraft before 1.6 a native window on macOS, see
// java/LegacyWindow. Outside app.asar (extraResources), where Java can read it.
const LEGACY_WINDOW_AGENT = path.join(
    __dirname.includes('app.asar') ? process.resourcesPath : path.join(__dirname, '..', '..', '..'),
    'libraries', 'java', 'LegacyWindow.jar')


/**
 * Only forge and fabric are top level mod loaders.
 * 
 * Forge 1.13+ launch logic is similar to fabrics, for now using usingFabricLoader flag to
 * change minor details when needed.
 * 
 * Rewrite of this module may be needed in the future.
 */
class ProcessBuilder {

    constructor(distroServer, vanillaManifest, modManifest, authUser, launcherVersion){
        this.gameDir = path.join(ConfigManager.getInstanceDirectory(), distroServer.rawServer.id)
        this.commonDir = ConfigManager.getCommonDirectory()
        this.server = distroServer
        this.vanillaManifest = vanillaManifest
        this.modManifest = modManifest
        this.authUser = authUser
        this.launcherVersion = launcherVersion
        this.forgeModListFile = path.join(this.gameDir, 'forgeMods.list') // 1.13+
        this.fmlDir = path.join(this.gameDir, 'forgeModList.json')
        this.llDir = path.join(this.gameDir, 'liteloaderModList.json')
        this.libPath = path.join(this.commonDir, 'libraries')

        this.usingLiteLoader = false
        this.usingFabricLoader = false
        this.usingVanilla = false
        this.llPath = null
    }
    
    /**
     * Convienence method to run the functions typically used to build a process.
     */
    async build(onRepair = () => {}){
        fs.ensureDirSync(this.gameDir)
        const tempNativePath = path.join(os.tmpdir(), ConfigManager.getTempNativeFolder(), crypto.pseudoRandomBytes(16).toString('hex'))
        process.throwDeprecation = true
        this.setupLiteLoader()
        logger.info('Using liteloader:', this.usingLiteLoader)
        this.usingFabricLoader = this.server.modules.some(mdl => mdl.rawModule.type === Type.Fabric)
        logger.info('Using fabric loader:', this.usingFabricLoader)
        this.usingVanilla = LocalPacks.isVanilla(this.server)
        logger.info('Using vanilla:', this.usingVanilla)
        const modObj = this.resolveModConfiguration(ConfigManager.getModConfiguration(this.server.rawServer.id).mods, this.server.modules)
        
        // Mod list below 1.13
        // Fabric only supports 1.14+
        if(!mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
            this.constructJSONModList('forge', modObj.fMods, true)
            if(this.usingLiteLoader){
                this.constructJSONModList('liteloader', modObj.lMods, true)
            }
        }
        
        const uberModArr = modObj.fMods.concat(modObj.lMods)
        let args = this.constructJVMArguments(uberModArr, tempNativePath)

        if(mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)){
            //args = args.concat(this.constructModArguments(modObj.fMods))
            args = args.concat(this.constructModList(modObj.fMods))
        }

        const javaPath = ConfigManager.getJavaExecutable(this.server.rawServer.id)
        const secrets = [this.authUser.accessToken, this.authUser.clientToken]
        const loggableArgs = LaunchDiagnostics.redactArguments(args, secrets)
        const mainClassIndex = args.indexOf(this.modManifest.mainClass)
        const jvmArgs = mainClassIndex < 0 ? args : args.slice(0, mainClassIndex)
        const gameArgs = mainClassIndex < 0 ? [] : args.slice(mainClassIndex + 1)

        try {
            await this.repairLaunchLibraries(args, onRepair)
        } catch(error) {
            await fs.remove(tempNativePath)
            throw error
        }

        let javaVersion
        try {
            javaVersion = child_process.spawnSync(javaPath, ['-version'], {
                encoding: 'utf8',
                timeout: 5000,
                windowsHide: true
            })
        } catch(error) {
            javaVersion = { error }
        }
        const javaVersionText = LaunchDiagnostics.redactText(
            [javaVersion.stdout, javaVersion.stderr].filter(Boolean).join('\n').trim() || javaVersion.error?.message || 'Unavailable',
            secrets
        )
        const logDirectory = path.join(this.gameDir, 'logs')
        fs.ensureDirSync(logDirectory)
        const logPath = path.join(logDirectory, 'launcher-session.log')
        const logStream = fs.createWriteStream(logPath, { flags: 'w', encoding: 'utf8' })
        const startedAt = Date.now()
        const tail = new LaunchDiagnostics.LineTailBuffer(120)
        const stderrTail = new LaunchDiagnostics.LineTailBuffer(120)
        let logAvailable = true
        logStream.on('error', error => {
            logAvailable = false
            logger.warn('Unable to write the Minecraft session log.', error)
        })
        const writeSessionLog = value => {
            if(logAvailable && !logStream.destroyed){
                logStream.write(value)
            }
        }
        const timestamp = () => new Date().toISOString()
        writeSessionLog([
            `KekeLauncher session started: ${timestamp()}`,
            `Java executable: ${javaPath}`,
            `Java version: ${javaVersionText}`,
            `Minecraft: ${this.server.rawServer.minecraftVersion}`,
            `Modpack: ${this.server.rawServer.id}`,
            `JVM arguments: ${JSON.stringify(LaunchDiagnostics.redactArguments(jvmArgs, secrets))}`,
            `Main class: ${this.modManifest.mainClass}`,
            `Game arguments: ${JSON.stringify(LaunchDiagnostics.redactArguments(gameArgs, secrets))}`,
            ''
        ].join('\n'))

        logger.info('Launch Arguments:', loggableArgs)

        const child = child_process.spawn(javaPath, args, {
            cwd: this.gameDir,
            detached: ConfigManager.getLaunchDetached(),
            ...(this.modManifest.jarMod && process.platform === 'win32' ? { env: { ...process.env, APPDATA: this.gameDir } } : {})
        })
        child.launchDiagnosticLogPath = logPath
        child.launchStartedAt = startedAt

        if(ConfigManager.getLaunchDetached()){
            child.unref()
        }

        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')

        child.stdout.on('data', data => {
            const safeData = LaunchDiagnostics.redactText(data, secrets)
            tail.append('stdout', safeData)
            writeSessionLog(`[${timestamp()}] [stdout]\n${safeData}${safeData.endsWith('\n') ? '' : '\n'}`)
            safeData.trim().split('\n').forEach(x => console.log(`\x1b[32m[Minecraft]\x1b[0m ${x}`))
        })
        child.stderr.on('data', data => {
            const safeData = LaunchDiagnostics.redactText(data, secrets)
            tail.append('stderr', safeData)
            stderrTail.append('stderr', safeData)
            writeSessionLog(`[${timestamp()}] [stderr]\n${safeData}${safeData.endsWith('\n') ? '' : '\n'}`)
            safeData.trim().split('\n').forEach(x => console.log(`\x1b[31m[Minecraft]\x1b[0m ${x}`))
        })
        child.on('error', error => {
            const message = LaunchDiagnostics.redactText(error.stack || error.message || String(error), secrets)
            writeSessionLog(`[${timestamp()}] [process error] ${message}\n`)
        })
        child.on('close', (code, signal) => {
            logger.info('Exited with code', code)
            tail.finish()
            stderrTail.finish()
            writeSessionLog(`[${timestamp()}] Exit code: ${code}; signal: ${signal || 'none'}; duration: ${Date.now() - startedAt}ms\n`)
            const summary = {
                exitCode: code,
                signal,
                durationMs: Date.now() - startedAt,
                logPath,
                stderrLines: stderrTail.lines.map(line => line.substring(9)),
                recentLines: tail.lines.slice()
            }
            const emitSummary = () => child.emit('diagnosticsComplete', summary)
            logStream.end(emitSummary)
            fs.remove(tempNativePath, err => {
                if(err){
                    logger.warn('Error while deleting temp dir', err)
                } else {
                    logger.info('Temp dir deleted successfully.')
                }
            })
        })

        return child
    }

    async repairLaunchLibraries(args, onRepair){
        const required = LaunchDiagnostics.collectJarPaths(args, path.delimiter)
        const moduleArtifacts = new Map()
        const visit = modules => {
            for(const module of modules || []){
                const raw = module.rawModule || module
                const artifact = raw.artifact
                if(artifact != null && typeof artifact.path === 'string'){
                    const file = typeof module.getPath === 'function'
                        ? module.getPath()
                        : path.join(this.libPath, path.normalize(artifact.path))
                    moduleArtifacts.set(normalizedFileKey(file), artifact)
                }
                visit(module.subModules || raw.subModules)
            }
        }
        visit(this.server.modules)

        const failed = []
        for(const entry of required){
            const file = path.isAbsolute(entry) ? path.normalize(entry) : path.resolve(this.gameDir, entry)
            const insideLibraries = normalizedFileKey(file).startsWith(
                normalizedFileKey(this.libPath) + path.sep.toLowerCase()
            )
            const artifact = moduleArtifacts.get(normalizedFileKey(file))
            if(await this.isLaunchLibraryValid(file, artifact)){
                continue
            }
            if(!insideLibraries){
                failed.push(`${file} (no está dentro del directorio de bibliotecas administrado por el launcher)`)
                continue
            }

            onRepair(file)
            try {
                await this.downloadLaunchLibrary(file, artifact)
            } catch(error) {
                failed.push(`${file} (${error.message})`)
            }
        }

        const remaining = []
        for(const entry of required){
            const file = path.isAbsolute(entry) ? path.normalize(entry) : path.resolve(this.gameDir, entry)
            if(!await this.isLaunchLibraryValid(file, moduleArtifacts.get(normalizedFileKey(file)))){
                remaining.push(file)
            }
        }
        if(remaining.length > 0){
            const details = failed.length > 0 ? `\n${failed.join('\n')}` : ''
            throw new Error(`No se pudieron reparar las bibliotecas requeridas para iniciar Minecraft:\n${remaining.join('\n')}${details}`)
        }
    }

    async isLaunchLibraryValid(file, artifact){
        try {
            const stat = await fs.stat(file)
            if(!stat.isFile() || stat.size <= 0){
                return false
            }
            if(artifact?.MD5){
                return (await fileDigest(file, 'md5')).toLowerCase() === artifact.MD5.toLowerCase()
            }
            if(artifact?.SHA1 || artifact?.sha1){
                return (await fileDigest(file, 'sha1')).toLowerCase() === String(artifact.SHA1 || artifact.sha1).toLowerCase()
            }
            return true
        } catch(error) {
            if(error.code === 'ENOENT' || error.code === 'ENOTDIR'){
                return false
            }
            throw error
        }
    }

    async downloadLaunchLibrary(file, artifact){
        const relative = path.relative(this.libPath, file)
        if(path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)){
            throw new Error('la ruta no está bajo libraries/.')
        }
        const relativeUrlPath = relative.split(path.sep).join('/')
        const urls = [
            artifact?.url,
            ...MAVEN_BASE_URLS.map(base => `${base}${relativeUrlPath}`)
        ].filter((url, index, list) => typeof url === 'string' && url.length > 0 && list.indexOf(url) === index)
        const errors = []

        await fs.ensureDir(path.dirname(file))
        for(const url of urls){
            const temporary = `${file}.repair-${crypto.randomBytes(6).toString('hex')}`
            try {
                await GitHubMirror.withFallback(
                    url,
                    candidate => pipeline(
                        got.stream(candidate, { timeout: { request: 15000 }, retry: { limit: 0 } }),
                        fs.createWriteStream(temporary)
                    ),
                    (primary, mirror, error) => logger.warn(`Library download failed from ${primary}; retrying ${mirror}.`, error)
                )
                const stat = await fs.stat(temporary)
                if(!stat.isFile() || stat.size <= 0){
                    throw new Error('el servidor entregó un archivo vacío.')
                }
                if(artifact?.MD5 && (await fileDigest(temporary, 'md5')).toLowerCase() !== artifact.MD5.toLowerCase()){
                    throw new Error('el archivo descargado no coincide con el MD5 del manifiesto.')
                }
                if((artifact?.SHA1 || artifact?.sha1)
                    && (await fileDigest(temporary, 'sha1')).toLowerCase() !== String(artifact.SHA1 || artifact.sha1).toLowerCase()){
                    throw new Error('el archivo descargado no coincide con el SHA-1 del manifiesto.')
                }
                await fs.move(temporary, file, { overwrite: true })
                logger.info(`Repaired launch library: ${file}`)
                return
            } catch(error) {
                errors.push(`${url}: ${error.message}`)
            } finally {
                await fs.remove(temporary).catch(cleanupError => logger.warn('Unable to remove a temporary library download.', cleanupError))
            }
        }
        throw new Error(errors.join(' | ') || 'no hay una fuente de descarga disponible.')
    }

    /**
     * Get the platform specific classpath separator. On windows, this is a semicolon.
     * On Unix, this is a colon.
     * 
     * @returns {string} The classpath separator for the current operating system.
     */
    static getClasspathSeparator() {
        return process.platform === 'win32' ? ';' : ':'
    }

    /**
     * Determine if an optional mod is enabled from its configuration value. If the
     * configuration value is null, the required object will be used to
     * determine if it is enabled.
     * 
     * A mod is enabled if:
     *   * The configuration is not null and one of the following:
     *     * The configuration is a boolean and true.
     *     * The configuration is an object and its 'value' property is true.
     *   * The configuration is null and one of the following:
     *     * The required object is null.
     *     * The required object's 'def' property is null or true.
     * 
     * @param {Object | boolean} modCfg The mod configuration object.
     * @param {Object} required Optional. The required object from the mod's distro declaration.
     * @returns {boolean} True if the mod is enabled, false otherwise.
     */
    static isModEnabled(modCfg, required = null){
        return modCfg != null ? ((typeof modCfg === 'boolean' && modCfg) || (typeof modCfg === 'object' && (typeof modCfg.value !== 'undefined' ? modCfg.value : true))) : required != null ? required.def : true
    }

    /**
     * Function which performs a preliminary scan of the top level
     * mods. If liteloader is present here, we setup the special liteloader
     * launch options. Note that liteloader is only allowed as a top level
     * mod. It must not be declared as a submodule.
     */
    setupLiteLoader(){
        for(let ll of this.server.modules){
            if(ll.rawModule.type === Type.LiteLoader){
                if(!ll.getRequired().value){
                    const modCfg = ConfigManager.getModConfiguration(this.server.rawServer.id).mods
                    if(ProcessBuilder.isModEnabled(modCfg[ll.getVersionlessMavenIdentifier()], ll.getRequired())){
                        if(fs.existsSync(ll.getPath())){
                            this.usingLiteLoader = true
                            this.llPath = ll.getPath()
                        }
                    }
                } else {
                    if(fs.existsSync(ll.getPath())){
                        this.usingLiteLoader = true
                        this.llPath = ll.getPath()
                    }
                }
            }
        }
    }

    /**
     * Resolve an array of all enabled mods. These mods will be constructed into
     * a mod list format and enabled at launch.
     * 
     * @param {Object} modCfg The mod configuration object.
     * @param {Array.<Object>} mdls An array of modules to parse.
     * @returns {{fMods: Array.<Object>, lMods: Array.<Object>}} An object which contains
     * a list of enabled forge mods and litemods.
     */
    resolveModConfiguration(modCfg, mdls){
        let fMods = []
        let lMods = []

        for(let mdl of mdls){
            const type = mdl.rawModule.type
            if(type === Type.ForgeMod || type === Type.LiteMod || type === Type.LiteLoader || type === Type.FabricMod){
                const o = !mdl.getRequired().value
                const e = ProcessBuilder.isModEnabled(modCfg[mdl.getVersionlessMavenIdentifier()], mdl.getRequired())
                if(!o || (o && e)){
                    if(mdl.subModules.length > 0){
                        const v = this.resolveModConfiguration(modCfg[mdl.getVersionlessMavenIdentifier()].mods, mdl.subModules)
                        fMods = fMods.concat(v.fMods)
                        lMods = lMods.concat(v.lMods)
                        if(type === Type.LiteLoader){
                            continue
                        }
                    }
                    if(type === Type.ForgeMod || type === Type.FabricMod){
                        fMods.push(mdl)
                    } else {
                        lMods.push(mdl)
                    }
                }
            }
        }

        return {
            fMods,
            lMods
        }
    }

    /**
     * Where versions before 1.7.10 look for assets. Their indexes ask for the
     * files by name rather than hash: in the instance's resources folder
     * (before 1.6) or a virtual folder (1.6 to 1.7.2). Files missing there
     * are copied from the object store.
     *
     * @returns {string} The directory to pass as game_assets.
     */
    _prepareLegacyAssets(){
        const assetsDir = path.join(this.commonDir, 'assets')
        let index
        try {
            index = fs.readJsonSync(path.join(assetsDir, 'indexes', `${this.vanillaManifest.assets}.json`))
        } catch(err) {
            logger.warn('Unable to read the asset index.', err)
            return assetsDir
        }
        let target
        if(index.map_to_resources){
            target = path.join(this.gameDir, 'resources')
        } else if(index.virtual){
            target = path.join(assetsDir, 'virtual', this.vanillaManifest.assets)
        } else {
            return assetsDir
        }
        for(const [name, obj] of Object.entries(index.objects || {})){
            const dest = path.join(target, path.normalize(name))
            if(!fs.existsSync(dest)){
                const src = path.join(assetsDir, 'objects', obj.hash.substring(0, 2), obj.hash)
                if(fs.existsSync(src)){
                    fs.ensureDirSync(path.dirname(dest))
                    fs.copyFileSync(src, dest)
                }
            }
        }
        return target
    }

    _lteMinorVersion(version) {
        return Number(this.modManifest.id.split('-')[0].split('.')[1]) <= Number(version)
    }

    /**
     * Test to see if this version of forge requires the absolute: prefix
     * on the modListFile repository field.
     */
    _requiresAbsolute(){
        try {
            if(this._lteMinorVersion(9)) {
                return false
            }
            const ver = this.modManifest.id.split('-')[2]
            const pts = ver.split('.')
            const min = [14, 23, 3, 2655]
            for(let i=0; i<pts.length; i++){
                const parsed = Number.parseInt(pts[i])
                if(parsed < min[i]){
                    return false
                } else if(parsed > min[i]){
                    return true
                }
            }
        } catch (_err) {
            // We know old forge versions follow this format.
            // Error must be caused by newer version.
        }
        
        // Equal or errored
        return true
    }

    /**
     * Construct a mod list json object.
     * 
     * @param {'forge' | 'liteloader'} type The mod list type to construct.
     * @param {Array.<Object>} mods An array of mods to add to the mod list.
     * @param {boolean} save Optional. Whether or not we should save the mod list file.
     */
    constructJSONModList(type, mods, save = false){
        const modList = {
            repositoryRoot: ((type === 'forge' && this._requiresAbsolute()) ? 'absolute:' : '') + path.join(this.commonDir, 'modstore')
        }

        const ids = []
        if(type === 'forge'){
            for(let mod of mods){
                ids.push(mod.getExtensionlessMavenIdentifier())
            }
        } else {
            for(let mod of mods){
                ids.push(mod.getMavenIdentifier())
            }
        }
        modList.modRef = ids
        
        if(save){
            const json = JSON.stringify(modList, null, 4)
            fs.writeFileSync(type === 'forge' ? this.fmlDir : this.llDir, json, 'UTF-8')
        }

        return modList
    }

    // /**
    //  * Construct the mod argument list for forge 1.13
    //  * 
    //  * @param {Array.<Object>} mods An array of mods to add to the mod list.
    //  */
    // constructModArguments(mods){
    //     const argStr = mods.map(mod => {
    //         return mod.getExtensionlessMavenIdentifier()
    //     }).join(',')

    //     if(argStr){
    //         return [
    //             '--fml.mavenRoots',
    //             path.join('..', '..', 'common', 'modstore'),
    //             '--fml.mods',
    //             argStr
    //         ]
    //     } else {
    //         return []
    //     }
        
    // }

    /**
     * Construct the mod argument list for forge 1.13 and Fabric
     * 
     * @param {Array.<Object>} mods An array of mods to add to the mod list.
     */
    constructModList(mods) {
        const writeBuffer = mods.map(mod => {
            return this.usingFabricLoader ? mod.getPath() : mod.getExtensionlessMavenIdentifier()
        }).join('\n')

        if(writeBuffer) {
            fs.writeFileSync(this.forgeModListFile, writeBuffer, 'UTF-8')
            return this.usingFabricLoader ? [
                '--fabric.addMods',
                `@${this.forgeModListFile}`
            ] : [
                '--fml.mavenRoots',
                path.join('..', '..', 'common', 'modstore'),
                '--fml.modLists',
                this.forgeModListFile
            ]
        } else {
            return []
        }

    }

    _processAutoConnectArg(args){
        if(ConfigManager.getAutoConnect() && this.server.rawServer.autoconnect){
            if(mcVersionAtLeast('1.20', this.server.rawServer.minecraftVersion)){
                args.push('--quickPlayMultiplayer')
                args.push(`${this.server.hostname}:${this.server.port}`)
            } else {
                args.push('--server')
                args.push(this.server.hostname)
                args.push('--port')
                args.push(this.server.port)
            }
        }
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    constructJVMArguments(mods, tempNativePath){
        const args = mcVersionAtLeast('1.13', this.server.rawServer.minecraftVersion)
            ? this._constructJVMArguments113(mods, tempNativePath)
            : this._constructJVMArguments112(mods, tempNativePath)
        return LaunchDiagnostics.ensureIPv4Stack(args, this.modManifest.mainClass)
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * This function is for 1.12 and below.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    _constructJVMArguments112(mods, tempNativePath){

        let args = []

        // Classpath Argument
        args.push('-cp')
        args.push(this.classpathArg(mods, tempNativePath).join(ProcessBuilder.getClasspathSeparator()))

        // Java Arguments
        if(process.platform === 'darwin'){
            args.push('-Xdock:name=Meridian')
            args.push('-Xdock:icon=' + path.join(__dirname, '..', 'images', 'minecraft.icns'))
        }
        args.push('-Xmx' + ConfigManager.getMaxRAM(this.server.rawServer.id))
        args.push('-Xms' + ConfigManager.getMinRAM(this.server.rawServer.id))
        args = args.concat(ConfigManager.getJVMOptions(this.server.rawServer.id))
        args.push('-Djava.library.path=' + tempNativePath)
        if(process.platform === 'darwin' && !mcVersionAtLeast('1.6', this.server.rawServer.minecraftVersion)){
            // These draw into an AWT Canvas, which LWJGL 2 on macOS copies
            // through a CALayer: slow, wrong colors, not resizable.
            args.push('-javaagent:' + LEGACY_WINDOW_AGENT)
        }
        if(this.modManifest.jarMod){
            // FML before 1.5.2 ignores --gameDir and would use ~/.minecraft,
            // and so do mods of that time that find the folder themselves
            // (from user.home, or %APPDATA% on Windows, see build).
            args.push('-Dminecraft.applet.TargetDirectory=' + this.gameDir)
            args.push('-Duser.home=' + this.gameDir)
        }

        // Main Java Class
        args.push(this.modManifest.mainClass)

        // Forge Arguments
        args = args.concat(this._resolveForgeArgs())

        return args
    }

    /**
     * Construct the argument array that will be passed to the JVM process.
     * This function is for 1.13+
     * 
     * Note: Required Libs https://github.com/MinecraftForge/MinecraftForge/blob/af98088d04186452cb364280340124dfd4766a5c/src/fmllauncher/java/net/minecraftforge/fml/loading/LibraryFinder.java#L82
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the full JVM arguments for this process.
     */
    _constructJVMArguments113(mods, tempNativePath){

        const argDiscovery = /\$\{([^}]+)\}/g
        // Loader version_name refers to its profile, vanilla's to the server.
        // Preserve rule objects until the shared argument-resolution pass.
        const loaderArguments = list => structuredClone(list || []).map(arg => {
            const expandVersion = value => value.replaceAll('${version_name}', this.modManifest.id)
            if(typeof arg === 'string') return expandVersion(arg)
            arg.value = Array.isArray(arg.value) ? arg.value.map(expandVersion) : expandVersion(arg.value)
            return arg
        })

        // JVM Arguments First
        let args = structuredClone(this.vanillaManifest.arguments.jvm)

        // Debug securejarhandler
        // args.push('-Dbsl.debug=true')

        if(this.modManifest.arguments.jvm != null) {
            args.push(...loaderArguments(this.modManifest.arguments.jvm))
        }

        //args.push('-Dlog4j.configurationFile=D:\\WesterosCraft\\game\\common\\assets\\log_configs\\client-1.12.xml')

        // Java Arguments
        if(process.platform === 'darwin'){
            args.push('-Xdock:name=Meridian')
            args.push('-Xdock:icon=' + path.join(__dirname, '..', 'images', 'minecraft.icns'))
        }
        args.push('-Xmx' + ConfigManager.getMaxRAM(this.server.rawServer.id))
        args.push('-Xms' + ConfigManager.getMinRAM(this.server.rawServer.id))
        args = args.concat(ConfigManager.getJVMOptions(this.server.rawServer.id))

        // Main Java Class
        args.push(this.modManifest.mainClass)

        // Vanilla Arguments
        args = args.concat(structuredClone(this.vanillaManifest.arguments.game))
        args = args.concat(loaderArguments(this.modManifest.arguments.game))

        for(let i=0; i<args.length; i++){
            if(typeof args[i] === 'object' && args[i].rules != null){
                
                // Rules are ordered: the last matching rule decides. No match
                // means disallowed, including on a different OS/architecture.
                let allowed = false
                for(let rule of args[i].rules){
                    const matchesOS = rule.os == null || (
                        (rule.os.name == null || rule.os.name === getMojangOS()) &&
                        (rule.os.version == null || new RegExp(rule.os.version).test(os.release())) &&
                        (rule.os.arch == null || new RegExp(rule.os.arch).test(process.arch))
                    )
                    const features = { has_custom_resolution: true }
                    const matchesFeatures = Object.entries(rule.features || {}).every(([name, value]) => (features[name] ?? false) === value)
                    if(matchesOS && matchesFeatures) allowed = rule.action === 'allow'
                }

                if(allowed){
                    if(args[i].rules.some(rule => rule.features?.has_custom_resolution === true) && ConfigManager.getFullscreen()){
                        args[i].value = ['--fullscreen', 'true']
                    }
                    if(typeof args[i].value === 'string'){
                        args[i] = args[i].value
                    } else if(typeof args[i].value === 'object'){
                        //args = args.concat(args[i].value)
                        args.splice(i, 1, ...args[i].value)
                    }

                    // Decrement i to reprocess the resolved value
                    i--
                } else {
                    args[i] = null
                }

            } else if(typeof args[i] === 'string'){
                args[i] = args[i].replace(argDiscovery, (placeholder, identifier) => {
                    let val = null
                    switch(identifier){
                        case 'auth_player_name':
                            val = this.authUser.displayName.trim()
                            break
                        case 'version_name':
                            //val = vanillaManifest.id
                            val = this.server.rawServer.id
                            break
                        case 'game_directory':
                            val = this.gameDir
                            break
                        case 'assets_root':
                            val = path.join(this.commonDir, 'assets')
                            break
                        case 'assets_index_name':
                            val = this.vanillaManifest.assets
                            break
                        case 'auth_uuid':
                            val = this.authUser.uuid.trim()
                            break
                        case 'auth_access_token':
                            val = this.authUser.accessToken
                            break
                        case 'user_type':
                            val = this.authUser.type === 'microsoft' ? 'msa' : this.authUser.type === 'offline' ? 'legacy' : 'mojang'
                            break
                        case 'version_type':
                            val = this.vanillaManifest.type
                            break
                        case 'resolution_width':
                            val = ConfigManager.getGameWidth()
                            break
                        case 'resolution_height':
                            val = ConfigManager.getGameHeight()
                            break
                        case 'natives_directory':
                            val = tempNativePath
                            break
                        case 'library_directory':
                            val = this.libPath
                            break
                        case 'classpath_separator':
                            val = ProcessBuilder.getClasspathSeparator()
                            break
                        case 'launcher_name':
                            val = 'Meridian'
                            break
                        case 'launcher_version':
                            val = this.launcherVersion
                            break
                        case 'classpath':
                            val = this.classpathArg(mods, tempNativePath).join(ProcessBuilder.getClasspathSeparator())
                            break
                    }
                    return val ?? placeholder
                })
            }
        }

        // Autoconnect
        this._processAutoConnectArg(args)

        // Proxy
        args = args.concat(ProxyManager.getGameArgs(ConfigManager.getProxy()))
        

        // Filter null values
        args = args.filter(arg => {
            return arg != null
        })

        return args
    }

    /**
     * Resolve the arguments required by forge.
     * 
     * @returns {Array.<string>} An array containing the arguments required by forge.
     */
    _resolveForgeArgs(){
        const mcArgs = this.modManifest.minecraftArguments.split(' ')
        const argDiscovery = /\${*(.*)}/

        // Replace the declared variables with their proper values.
        for(let i=0; i<mcArgs.length; ++i){
            if(argDiscovery.test(mcArgs[i])){
                const identifier = mcArgs[i].match(argDiscovery)[1]
                let val = null
                switch(identifier){
                    case 'auth_player_name':
                        val = this.authUser.displayName.trim()
                        break
                    case 'version_name':
                        //val = vanillaManifest.id
                        val = this.server.rawServer.id
                        break
                    case 'game_directory':
                        val = this.gameDir
                        break
                    case 'assets_root':
                        val = path.join(this.commonDir, 'assets')
                        break
                    case 'assets_index_name':
                        val = this.vanillaManifest.assets
                        break
                    case 'auth_uuid':
                        val = this.authUser.uuid.trim()
                        break
                    case 'auth_access_token':
                        val = this.authUser.accessToken
                        break
                    case 'user_type':
                        val = this.authUser.type === 'microsoft' ? 'msa' : this.authUser.type === 'offline' ? 'legacy' : 'mojang'
                        break
                    case 'user_properties': // 1.8.9 and below.
                        val = '{}'
                        break
                    case 'auth_session': // 1.7.2 and below.
                        val = `token:${this.authUser.accessToken}:${this.authUser.uuid.trim()}`
                        break
                    case 'game_assets': // 1.7.2 and below.
                        val = this._prepareLegacyAssets()
                        break
                    case 'version_type':
                        val = this.vanillaManifest.type
                        break
                }
                if(val != null){
                    mcArgs[i] = val
                }
            }
        }

        // Autoconnect to the selected server.
        this._processAutoConnectArg(mcArgs)

        // Proxy
        mcArgs.push(...ProxyManager.getGameArgs(ConfigManager.getProxy()))

        // Prepare game resolution
        if(ConfigManager.getFullscreen()){
            mcArgs.push('--fullscreen')
            mcArgs.push(true)
        } else {
            mcArgs.push('--width')
            mcArgs.push(ConfigManager.getGameWidth())
            mcArgs.push('--height')
            mcArgs.push(ConfigManager.getGameHeight())
        }
        
        // Mod List File Argument (Forge only, from 1.5.2)
        if(!this.usingVanilla && !this.modManifest.jarMod) {
            mcArgs.push('--modListFile')
            if(this._lteMinorVersion(9)) {
                mcArgs.push(path.basename(this.fmlDir))
            } else {
                mcArgs.push('absolute:' + this.fmlDir)
            }
        }
        

        // LiteLoader
        if(this.usingLiteLoader){
            mcArgs.push('--modRepo')
            mcArgs.push(this.llDir)

            // Set first arg to liteloader tweak class
            mcArgs.unshift('com.mumfrey.liteloader.launch.LiteLoaderTweaker')
            mcArgs.unshift('--tweakClass')
        }

        return mcArgs
    }

    /**
     * Ensure that the classpath entries all point to jar files.
     * 
     * @param {Array.<String>} list Array of classpath entries.
     */
    _processClassPathList(list) {

        const ext = '.jar'
        const extLen = ext.length
        for(let i=0; i<list.length; i++) {
            const extIndex = list[i].indexOf(ext)
            if(extIndex > -1 && extIndex  !== list[i].length - extLen) {
                list[i] = list[i].substring(0, extIndex + extLen)
            }
        }

    }

    /**
     * Resolve the full classpath argument list for this process. This method will resolve all Mojang-declared
     * libraries as well as the libraries declared by the server. Since mods are permitted to declare libraries,
     * this method requires all enabled mods as an input
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {Array.<string>} An array containing the paths of each library required by this process.
     */
    classpathArg(mods, tempNativePath){
        let cpArgs = []

        const usingNeoForgeClient = this.modManifest.mainClass === 'net.neoforged.fml.startup.Client'
        if((!mcVersionAtLeast('1.17', this.server.rawServer.minecraftVersion) || this.usingFabricLoader || this.usingVanilla || usingNeoForgeClient) && !this.modManifest.jarMod) {
            // Add the version.jar to the classpath.
            // NeoForge's direct Client entrypoint needs the vanilla jar too.
            // Must not be added to the classpath for Forge/NeoForge with BootstrapLauncher, nor for
            // Forge before 1.5.2, whose jar contains Minecraft.
            const version = this.vanillaManifest.id
            cpArgs.push(path.join(this.commonDir, 'versions', version, version + '.jar'))
        }
        

        if(this.usingLiteLoader){
            cpArgs.push(this.llPath)
        }

        // Resolve the Mojang declared libraries.
        const mojangLibs = this._resolveMojangLibraries(tempNativePath)

        // Resolve the server declared libraries.
        const servLibs = this._resolveServerLibraries(mods)

        // Merge libraries, server libs with the same
        // maven identifier will override the mojang ones.
        // Ex. 1.7.10 forge overrides mojang's guava with newer version.
        const finalLibs = {...mojangLibs, ...servLibs}
        cpArgs = cpArgs.concat(Object.values(finalLibs))

        this._processClassPathList(cpArgs)

        return cpArgs
    }

    /**
     * Resolve the libraries defined by Mojang's version data. This method will also extract
     * native libraries and point to the correct location for its classpath.
     * 
     * TODO - clean up function
     * 
     * @param {string} tempNativePath The path to store the native libraries.
     * @returns {{[id: string]: string}} An object containing the paths of each library mojang declares.
     */
    _resolveMojangLibraries(tempNativePath){
        const nativesRegex = /.+:natives-([^-]+)(?:-(.+))?/
        const libs = {}

        const libArr = this.vanillaManifest.libraries
        fs.ensureDirSync(tempNativePath)
        for(let i=0; i<libArr.length; i++){
            const lib = libArr[i]
            if(isLibraryCompatible(lib.rules, lib.natives)){

                // Pre-1.19 has a natives object.
                if(lib.natives != null) {
                    // Extract the native library.
                    const exclusionArr = lib.extract != null ? lib.extract.exclude : ['META-INF/']
                    const artifact = lib.downloads.classifiers[lib.natives[getMojangOS()].replace('${arch}', process.arch.replace('x', ''))]

                    // Location of native zip.
                    const to = path.join(this.libPath, artifact.path)

                    let zip = new AdmZip(to)
                    let zipEntries = zip.getEntries()

                    // Unzip the native zip.
                    for(let i=0; i<zipEntries.length; i++){
                        const fileName = zipEntries[i].entryName

                        let shouldExclude = false

                        // Exclude noted files.
                        exclusionArr.forEach(function(exclusion){
                            if(fileName.indexOf(exclusion) > -1){
                                shouldExclude = true
                            }
                        })

                        // Extract the file.
                        if(!shouldExclude){
                            fs.writeFile(path.join(tempNativePath, fileName), zipEntries[i].getData(), (err) => {
                                if(err){
                                    logger.error('Error while extracting native library:', err)
                                }
                            })
                        }

                    }
                }
                // 1.19+ logic
                else if(lib.name.includes('natives-')) {

                    const regexTest = nativesRegex.exec(lib.name)
                    // const os = regexTest[1]
                    const arch = regexTest[2] ?? 'x64'

                    if(arch != process.arch) {
                        continue
                    }

                    // Extract the native library.
                    const exclusionArr = lib.extract != null ? lib.extract.exclude : ['META-INF/', '.git', '.sha1']
                    const artifact = lib.downloads.artifact

                    // Location of native zip.
                    const to = path.join(this.libPath, artifact.path)

                    let zip = new AdmZip(to)
                    let zipEntries = zip.getEntries()

                    // Unzip the native zip.
                    for(let i=0; i<zipEntries.length; i++){
                        if(zipEntries[i].isDirectory) {
                            continue
                        }

                        const fileName = zipEntries[i].entryName

                        let shouldExclude = false

                        // Exclude noted files.
                        exclusionArr.forEach(function(exclusion){
                            if(fileName.indexOf(exclusion) > -1){
                                shouldExclude = true
                            }
                        })

                        const extractName = fileName.includes('/') ? fileName.substring(fileName.lastIndexOf('/')) : fileName

                        // Extract the file.
                        if(!shouldExclude){
                            fs.writeFile(path.join(tempNativePath, extractName), zipEntries[i].getData(), (err) => {
                                if(err){
                                    logger.error('Error while extracting native library:', err)
                                }
                            })
                        }

                    }

                    // Since 26.x the game points java.library.path at a subfolder and has
                    // LWJGL unpack its natives from the classpath, like the vanilla launcher.
                    // Keyed with the classifier so it doesn't replace the main jar.
                    const [group, name, , classifier] = lib.name.split(':')
                    libs[`${group}:${name}:${classifier}`] = to
                }
                // No natives
                else {
                    const dlInfo = lib.downloads
                    const artifact = dlInfo.artifact
                    const to = path.join(this.libPath, artifact.path)
                    const versionIndependentId = lib.name.substring(0, lib.name.lastIndexOf(':'))
                    libs[versionIndependentId] = to
                }
            }
        }

        return libs
    }

    /**
     * Resolve the libraries declared by this server in order to add them to the classpath.
     * This method will also check each enabled mod for libraries, as mods are permitted to
     * declare libraries.
     * 
     * @param {Array.<Object>} mods An array of enabled mods which will be launched with this process.
     * @returns {{[id: string]: string}} An object containing the paths of each library this server requires.
     */
    _resolveServerLibraries(mods){
        const mdls = this.server.modules
        let libs = {}

        // Locate Forge/Fabric/Libraries
        for(let mdl of mdls){
            const type = mdl.rawModule.type
            if(type === Type.ForgeHosted || type === Type.Fabric || type === Type.Library){
                libs[mdl.getVersionlessMavenIdentifier()] = mdl.getPath()
                if(mdl.subModules.length > 0){
                    const res = this._resolveModuleLibraries(mdl)
                    libs = {...libs, ...res}
                }
            }
        }

        //Check for any libraries in our mod list.
        for(let i=0; i<mods.length; i++){
            if(mods.sub_modules != null){
                const res = this._resolveModuleLibraries(mods[i])
                libs = {...libs, ...res}
            }
        }

        return libs
    }

    /**
     * Recursively resolve the path of each library required by this module.
     * 
     * @param {Object} mdl A module object from the server distro index.
     * @returns {{[id: string]: string}} An object containing the paths of each library this module requires.
     */
    _resolveModuleLibraries(mdl){
        if(mdl.subModules.length === 0){
            return {}
        }
        let libs = {}
        for(let sm of mdl.subModules){
            if(sm.rawModule.type === Type.Library){

                if(sm.rawModule.classpath ?? true) {
                    libs[sm.getVersionlessMavenIdentifier()] = sm.getPath()
                }
            }
            // If this module has submodules, we need to resolve the libraries for those.
            // To avoid unnecessary recursive calls, base case is checked here.
            if(mdl.subModules.length > 0){
                const res = this._resolveModuleLibraries(sm)
                libs = {...libs, ...res}
            }
        }
        return libs
    }

}

module.exports = ProcessBuilder
