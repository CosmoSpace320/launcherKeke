require('node:dns').setDefaultResultOrder('ipv4first')

const remoteMain = require('@electron/remote/main')
remoteMain.initialize()

// Requirements
const { app, BrowserWindow, ipcMain, Menu, Notification, powerMonitor, session, shell, Tray } = require('electron')
const autoUpdater                       = require('electron-updater').autoUpdater
const ejse                              = require('ejs-electron')
const fs                                = require('fs')
const isDev                             = require('./app/assets/js/isdev')
const path                              = require('path')
const semver                            = require('semver')
const { pathToFileURL }                 = require('url')
const { AZURE_CLIENT_ID, MSFT_OPCODE, MSFT_REPLY_TYPE, MSFT_ERROR, PROXY_OPCODE, SHELL_OPCODE, LAN_OPCODE } = require('./app/assets/js/ipcconstants')
const LangLoader                        = require('./app/assets/js/langloader')
const {
    DEFAULT_NODE_URL,
    LanConnector,
    LanError,
    generatePeerIp,
    generateRoomCode,
    shouldAutoConnect,
    validateLanConfig
} = require('./app/assets/js/lanconnector')
const MacUpdater                        = require('./app/assets/js/macupdater')
const LinuxUpdater                      = require('./app/assets/js/linuxupdater')
const UpdatePolicy                      = require('./app/assets/js/updatepolicy')

/**
 * A launcher setting saved by the renderer, or undefined before the first save.
 *
 * @param {string} key The key under settings.launcher in config.json.
 */
function readLauncherSetting(key){
    try {
        const config = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8'))
        return config.settings.launcher[key]
    } catch {
        return undefined
    }
}

/**
 * The language selection saved by the renderer, or null before the first save.
 */
function readLanguageSelection(){
    return readLauncherSetting('language') || null
}

// Setup Lang
LangLoader.setupLanguage(readLanguageSelection())

// The renderer changed the language: load it before the page reloads.
ipcMain.on('languageChanged', (event, selection) => {
    LangLoader.setupLanguage(selection)
    event.returnValue = true
})

// The update the last check found, for the macOS updater.
let availableUpdate = null
// The downloaded deb or pacman package, for the Linux updater.
let downloadedPackage = null

// Setup auto updater.
function initAutoUpdater(event, data) {

    if(data){
        autoUpdater.allowPrerelease = true
    } else {
        // Defaults to true if application version contains prerelease components (e.g. 0.12.1-alpha.1)
        // autoUpdater.allowPrerelease = true
    }
    
    if(isDev){
        autoUpdater.autoInstallOnAppQuit = false
        autoUpdater.updateConfigPath = path.join(__dirname, 'dev-app-update.yml')
    }
    // The player is asked first; nothing is downloaded until they agree.
    // On macOS electron-updater only checks; macupdater.js installs.
    autoUpdater.autoDownload = false
    // deb and pacman: installing on quit would freeze the launcher behind the
    // password dialog (linuxupdater.js); they install only when asked.
    if(LinuxUpdater.handles()){
        autoUpdater.autoInstallOnAppQuit = false
    }
    // The page reloads on a language change and initializes again.
    autoUpdater.removeAllListeners()
    autoUpdater.on('update-available', (info) => {
        availableUpdate = info
        event.sender.send('autoUpdateNotification', 'update-available', info)
    })
    autoUpdater.on('download-progress', (progress) => {
        event.sender.send('autoUpdateNotification', 'download-progress', progress)
    })
    autoUpdater.on('update-downloaded', (info) => {
        downloadedPackage = info.downloadedFile
        event.sender.send('autoUpdateNotification', 'update-downloaded', info)
    })
    autoUpdater.on('update-not-available', (info) => {
        event.sender.send('autoUpdateNotification', 'update-not-available', info)
    })
    autoUpdater.on('checking-for-update', () => {
        event.sender.send('autoUpdateNotification', 'checking-for-update')
    })
    autoUpdater.on('error', (err) => {
        event.sender.send('autoUpdateNotification', 'realerror', err)
    }) 
}

// Open channel to listen for update actions.
ipcMain.on('autoUpdateAction', (event, arg, data) => {
    // A package manager installs new versions (updatepolicy.js).
    if(UpdatePolicy.isManagedExternally()){
        return
    }
    switch(arg){
        case 'initAutoUpdater':
            console.log('Initializing auto updater.')
            initAutoUpdater(event, data)
            event.sender.send('autoUpdateNotification', 'ready')
            break
        case 'checkForUpdate':
            autoUpdater.checkForUpdates()
                .catch(err => {
                    event.sender.send('autoUpdateNotification', 'realerror', err)
                })
            break
        case 'allowPrereleaseChange':
            if(!data){
                const preRelComp = semver.prerelease(app.getVersion())
                if(preRelComp != null && preRelComp.length > 0){
                    autoUpdater.allowPrerelease = true
                } else {
                    autoUpdater.allowPrerelease = data
                }
            } else {
                autoUpdater.allowPrerelease = data
            }
            break
        case 'downloadUpdate':
            if(process.platform === 'darwin'){
                // Running from the dmg or Downloads, or a release without a
                // zip: the player installs the dmg by hand.
                if(availableUpdate == null || !MacUpdater.canInstall() || !MacUpdater.hasZip(availableUpdate)){
                    event.sender.send('autoUpdateNotification', 'mac-manual', availableUpdate)
                    break
                }
                const info = availableUpdate
                MacUpdater.download(info, progress => event.sender.send('autoUpdateNotification', 'download-progress', progress))
                    .then(() => event.sender.send('autoUpdateNotification', 'update-downloaded', info))
                    .catch(err => event.sender.send('autoUpdateNotification', 'realerror', err))
                break
            }
            autoUpdater.downloadUpdate()
                .catch(err => {
                    event.sender.send('autoUpdateNotification', 'realerror', err)
                })
            break
        case 'installUpdateNow':
            // Silent: no installer wizard on Windows. The launcher starts
            // again on the new version; config.json and game files live
            // outside the install folder, so settings and accounts stay.
            if(process.platform === 'darwin'){
                MacUpdater.install()
            } else if(downloadedPackage != null && LinuxUpdater.handles()){
                LinuxUpdater.install(downloadedPackage)
                    .catch(err => {
                        console.error('Linux update install failed', err)
                        event.sender.send('autoUpdateNotification', 'install-failed', { cancelled: err.cancelled === true, message: err.message })
                    })
            } else {
                autoUpdater.quitAndInstall(true, true)
            }
            break
        default:
            console.log('Unknown argument', arg)
            break
    }
})
// Redirect distribution index event from preloader to renderer.
ipcMain.on('distributionIndexDone', (event, res) => {
    event.sender.send('distributionIndexDone', res)
})

// Redirect a newer distribution index, fetched after startup, to renderer.
ipcMain.on('distributionIndexRefreshed', (event) => {
    event.sender.send('distributionIndexRefreshed')
})

ipcMain.on('distributionIndexUnavailable', (event) => {
    event.sender.send('distributionIndexUnavailable')
})

// Handle trash item.
ipcMain.handle(SHELL_OPCODE.TRASH_ITEM, async (event, ...args) => {
    try {
        await shell.trashItem(args[0])
        return {
            result: true
        }
    } catch(error) {
        return {
            result: false,
            error: error
        }
    }
})

// Proxy for Chromium traffic (Microsoft login window, auto updater).
// Node traffic in the renderer is proxied separately, see proxymanager.js.
let proxyCredentials = null
// Answers with the system proxy Chromium uses when the launcher has none
// (see ProxyManager.apply), as session.resolveProxy() puts it.
ipcMain.handle(PROXY_OPCODE.SET, async (event, proxy) => {
    if(proxy?.enabled && proxy.host && proxy.port){
        await session.defaultSession.setProxy({
            proxyRules: `${proxy.type === 'socks5' ? 'socks5' : 'http'}://${proxy.host}:${proxy.port}`,
            proxyBypassRules: '<local>'
        })
        proxyCredentials = proxy.username ? { username: proxy.username, password: proxy.password || '' } : null
        await session.defaultSession.closeAllConnections()
        return null
    }
    await session.defaultSession.setProxy({ mode: 'system' })
    proxyCredentials = null
    await session.defaultSession.closeAllConnections()
    return await session.defaultSession.resolveProxy('https://api.minecraftservices.com/')
})

let lanConnector = null
let lanConfig = null
let lanConfigPath = null
let lanStatusError = null
let lanShutdownStarted = false
let lanShutdownComplete = false
let lanQuitRequested = false
let lanSystemShutdown = false
let lanStopInProgress = false
let lanCurrentStatus = { state: 'stopped' }
let lanTray = null
let lanCloseNotificationShown = false

app.on('before-quit', () => {
    lanQuitRequested = true
    destroyLanTray()
})

function assertLanIpc(event, args, expectedArgs) {
    if(win == null || event.sender !== win.webContents) {
        throw new LanError('INVALID_INPUT', 'La solicitud LAN no proviene de la ventana del launcher.')
    }
    if(args.length !== expectedArgs) {
        throw new LanError('INVALID_INPUT', 'La solicitud LAN contiene argumentos inesperados.')
    }
    if(lanConnector == null) {
        throw new LanError('BINARY_BLOCKED_OR_MISSING', 'El servicio LAN aún no está inicializado.')
    }
}

function handleLanIpc(event, args, expectedArgs, callback) {
    try {
        assertLanIpc(event, args, expectedArgs)
        return Promise.resolve(callback())
            .then(value => ({ ok: true, value }))
            .catch(error => ({
                ok: false,
                error: {
                    code: typeof error.code === 'string' ? error.code : 'PROCESS_EXITED',
                    message: error.message || 'La operación LAN falló.'
                }
            }))
    } catch(error) {
        return Promise.resolve({
            ok: false,
            error: {
                code: typeof error.code === 'string' ? error.code : 'INVALID_INPUT',
                message: error.message
            }
        })
    }
}

function makeDefaultLanConfig() {
    return validateLanConfig({
        lanEnabled: false,
        lanRole: 'guest',
        lanPeerIp: generatePeerIp(),
        lanRoomCode: generateRoomCode(),
        lanNodeUrl: DEFAULT_NODE_URL,
        lanLocalPort: 25565,
        lanNoListener: false,
        lanAutoConnect: true,
        lanGuestCodeSaved: false,
        lanCloseBehavior: 'minimize'
    })
}

function copyLanConfig(settings) {
    return {
        ...settings,
        lanRoomCode: { ...settings.lanRoomCode },
        lanNodeUrl: [...settings.lanNodeUrl]
    }
}

function writeLanConfig(settings) {
    const temporaryPath = `${lanConfigPath}.tmp`
    fs.mkdirSync(path.dirname(lanConfigPath), { recursive: true })
    try {
        fs.writeFileSync(temporaryPath, JSON.stringify(settings, null, 2), 'utf8')
        fs.renameSync(temporaryPath, lanConfigPath)
    } catch(error) {
        if(fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath)
        throw error
    }
}

function readLanConfig() {
    lanConfigPath = path.join(app.getPath('userData'), 'lan.json')
    let parsed
    try {
        parsed = JSON.parse(fs.readFileSync(lanConfigPath, 'utf8'))
    } catch(error) {
        if(error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
        if(error.code !== 'ENOENT') {
            console.warn('[KekeLauncher LAN] Invalid lan.json; generating defaults.')
        }
        const defaults = makeDefaultLanConfig()
        writeLanConfig(defaults)
        return defaults
    }
    try {
        const settings = validateLanConfig(parsed)
        const needsMigration = parsed.lanEnabled
            || parsed.lanAutoConnect === undefined
            || parsed.lanGuestCodeSaved === undefined
            || parsed.lanCloseBehavior === undefined
        settings.lanEnabled = false
        if(needsMigration) writeLanConfig(settings)
        return settings
    } catch(error) {
        if(error.code !== 'INVALID_INPUT') throw error
        console.warn('[KekeLauncher LAN] Invalid lan.json settings; generating defaults.')
        const defaults = makeDefaultLanConfig()
        writeLanConfig(defaults)
        return defaults
    }
}

function persistLanSettings(settings) {
    if(lanConfig == null) throw new LanError('PROCESS_EXITED', 'La configuración LAN no está inicializada.')
    const merged = validateLanConfig({ ...lanConfig, ...settings })
    writeLanConfig(merged)
    lanConfig = merged
    return copyLanConfig(lanConfig)
}

ipcMain.handle(LAN_OPCODE.GET_CONFIG, (event, ...args) => handleLanIpc(
    event,
    args,
    0,
    () => copyLanConfig(lanConfig)
))

ipcMain.handle(LAN_OPCODE.SET_CONFIG, (event, settings, ...args) => handleLanIpc(
    event,
    [settings, ...args],
    1,
    () => {
        if(settings == null || typeof settings !== 'object' || Array.isArray(settings)) {
            throw new LanError('INVALID_INPUT', 'La configuración LAN debe ser un objeto.')
        }
        const allowedKeys = new Set([
            'lanRole', 'lanPeerIp', 'lanRoomCode', 'lanNodeUrl',
            'lanLocalPort', 'lanNoListener', 'lanAutoConnect',
            'lanGuestCodeSaved', 'lanCloseBehavior'
        ])
        if(Object.keys(settings).some(key => !allowedKeys.has(key))) {
            throw new LanError('INVALID_INPUT', 'La configuración LAN contiene campos no permitidos.')
        }
        return persistLanSettings(settings)
    }
))

ipcMain.handle(LAN_OPCODE.START, (event, ...args) => handleLanIpc(
    event,
    args,
    0,
    async () => {
        publishLanStatus({
            state: 'connecting',
            nodeConnected: false,
            hostReachable: false,
            friends: [],
            logs: [...lanConnector.logs]
        })
        try {
            const status = await lanConnector.start(copyLanConfig(lanConfig))
            persistLanSettings({ lanEnabled: true })
            lanStatusError = null
            publishLanStatus(status)
            return status
        } catch(error) {
            lanStatusError = {
                code: typeof error.code === 'string' ? error.code : 'PROCESS_EXITED',
                message: error.message || 'No se pudo iniciar la conexión LAN.'
            }
            publishLanStatus({
                state: 'error',
                ...lanStatusError,
                friends: [],
                logs: [...lanConnector.logs]
            })
            throw error
        }
    }
))

ipcMain.handle(LAN_OPCODE.STOP, (event, ...args) => handleLanIpc(
    event,
    args,
    0,
    async () => {
        lanStopInProgress = true
        try {
            const status = await lanConnector.stop()
            persistLanSettings({ lanEnabled: false })
            lanStatusError = null
            publishLanStatus(await lanConnector.getStatus())
            return status
        } finally {
            lanStopInProgress = false
        }
    }
))

ipcMain.handle(LAN_OPCODE.STATUS, (event, ...args) => handleLanIpc(
    event,
    args,
    0,
    async () => {
        const status = await lanConnector.getStatus()
        if((status.state === 'stopped' || status.state === 'error') && lanConfig.lanEnabled) {
            persistLanSettings({ lanEnabled: false })
        }
        if(status.state === 'stopped' && lanStatusError != null) {
            const errorStatus = { ...status, state: 'error', ...lanStatusError }
            updateLanTrayStatus(errorStatus)
            return errorStatus
        }
        updateLanTrayStatus(status)
        return status
    }
))

function publishLanStatus(status) {
    lanCurrentStatus = status
    updateLanTrayStatus(status)
    if(win == null || win.isDestroyed()) return
    win.webContents.send(LAN_OPCODE.STATUS_CHANGED, status)
}

function getLanTrayStatusLabel(status) {
    switch(status.state) {
        case 'connecting':
            return 'Estado LAN: Conectando'
        case 'connected':
            return 'Estado LAN: Conectado'
        case 'error':
            return 'Estado LAN: Error'
        default:
            return 'Estado LAN: Desconectado'
    }
}

function openLanWindow() {
    if(win == null || win.isDestroyed()) return
    if(win.isMinimized()) win.restore()
    win.show()
    win.focus()
}

function quitLanApp() {
    lanQuitRequested = true
    app.quit()
}

function updateLanTrayStatus(status) {
    lanCurrentStatus = status
    if(lanTray == null) return
    const label = getLanTrayStatusLabel(status)
    lanTray.setToolTip(`KekeLauncher · ${label}`)
    lanTray.setContextMenu(Menu.buildFromTemplate([
        { label, enabled: false },
        { type: 'separator' },
        { label: 'Abrir KekeLauncher', click: openLanWindow },
        { label: 'Salir y desconectar', click: quitLanApp }
    ]))
}

function createLanTray() {
    if(lanTray != null) return true
    try {
        lanTray = new Tray(getPlatformIcon('SealCircle'))
    } catch(error) {
        console.warn('[KekeLauncher LAN] Tray unavailable; minimizing instead:', error.message)
        return false
    }
    lanTray.on('click', openLanWindow)
    lanTray.on('double-click', openLanWindow)
    updateLanTrayStatus(lanCurrentStatus)
    return true
}

function destroyLanTray() {
    if(lanTray == null) return
    const tray = lanTray
    lanTray = null
    try {
        tray.destroy()
    } catch(error) {
        console.warn('[KekeLauncher LAN] Unable to destroy system tray icon:', error.message)
    }
}

function showLanCloseNotification() {
    if(lanCloseNotificationShown) return
    lanCloseNotificationShown = true
    if(!Notification.isSupported()) return
    try {
        const notification = new Notification({
            title: 'KekeLauncher sigue activo',
            body: 'La sala LAN continúa activa. Abre KekeLauncher desde el icono junto al reloj o la barra de tareas.',
            icon: getPlatformIcon('SealCircle')
        })
        notification.show()
    } catch(error) {
        console.warn('[KekeLauncher LAN] Unable to show close notification:', error.message)
    }
}

function isLanConnectingOrConnected() {
    if(lanQuitRequested || lanSystemShutdown || lanStopInProgress || lanConfig == null) return false
    if(lanCurrentStatus.state === 'connecting') return true
    return lanCurrentStatus.state === 'connected'
        && lanConnector != null
        && lanConnector.child != null
        && lanConnector.childExit == null
}

ipcMain.handle(LAN_OPCODE.MINIMIZE, (event, ...args) => handleLanIpc(
    event,
    args,
    0,
    () => {
        if(win == null) throw new LanError('PROCESS_EXITED', 'La ventana del launcher no está disponible.')
        win.minimize()
        return true
    }
))

ipcMain.handle(LAN_OPCODE.QUIT, (event, ...args) => handleLanIpc(
    event,
    args,
    0,
    () => {
        setImmediate(quitLanApp)
        return true
    }
))

function initializeLanConnector() {
    lanConfig = readLanConfig()
    lanConnector = new LanConnector({
        onSettingsChanged: settings => persistLanSettings(settings)
    })
    lanConnector.cleanupOrphan().then(async () => {
        if(!shouldAutoConnect(lanConfig)) return
        publishLanStatus({
            state: 'connecting',
            nodeConnected: false,
            hostReachable: false,
            friends: [],
            logs: [...lanConnector.logs]
        })
        try {
            const status = await lanConnector.start(copyLanConfig(lanConfig))
            persistLanSettings({ lanEnabled: true })
            lanStatusError = null
            publishLanStatus(status)
        } catch(error) {
            lanStatusError = {
                code: typeof error.code === 'string' ? error.code : 'PROCESS_EXITED',
                message: error.message || 'No se pudo iniciar la conexión LAN automática.'
            }
            publishLanStatus({
                state: 'error',
                ...lanStatusError,
                friends: [],
                logs: [...lanConnector.logs]
            })
            console.warn('[KekeLauncher LAN] Automatic connection failed:', lanStatusError.code)
        }
    }).catch(error => {
        lanStatusError = {
            code: typeof error.code === 'string' ? error.code : 'PROCESS_EXITED',
            message: error.message || 'No se pudo preparar la conexión LAN.'
        }
        console.error('[KekeLauncher LAN] Orphan cleanup failed:', lanStatusError.code)
    })
}

app.on('will-quit', event => {
    destroyLanTray()
    if(lanConnector == null || lanShutdownComplete) return
    event.preventDefault()
    if(lanShutdownStarted) return
    lanShutdownStarted = true
    lanConnector.stop()
        .catch(error => {
            console.error('[KekeLauncher LAN] Shutdown failed:', error.code || error.message)
        })
        .finally(() => {
            try {
                persistLanSettings({ lanEnabled: false })
            } catch(error) {
                console.error('[KekeLauncher LAN] Unable to save stopped state:', error.code || error.message)
            }
            lanShutdownComplete = true
            app.quit()
        })
})

// Answer proxy authentication challenges (HTTP proxies only, Chromium has no SOCKS5 auth).
app.on('login', (event, webContents, details, authInfo, callback) => {
    if(authInfo.isProxy && proxyCredentials != null){
        event.preventDefault()
        callback(proxyCredentials.username, proxyCredentials.password)
    }
})

// The GPU composites the wallpaper drift, blurs and fades; without it every
// animated frame is redrawn on the CPU. Players whose driver misbehaves can
// turn it off (Settings > Launcher), which applies on the next start.
if(readLauncherSetting('hardwareAcceleration') === false){
    app.disableHardwareAcceleration()
}


const REDIRECT_URI_PREFIX = 'https://login.microsoftonline.com/common/oauth2/nativeclient?'

// Microsoft Auth Login
let msftAuthWindow
let msftAuthSuccess
let msftAuthViewSuccess
let msftAuthViewOnClose
ipcMain.on(MSFT_OPCODE.OPEN_LOGIN, (ipcEvent, ...arguments_) => {
    if (msftAuthWindow) {
        ipcEvent.reply(MSFT_OPCODE.REPLY_LOGIN, MSFT_REPLY_TYPE.ERROR, MSFT_ERROR.ALREADY_OPEN, msftAuthViewOnClose)
        return
    }
    msftAuthSuccess = false
    msftAuthViewSuccess = arguments_[0]
    msftAuthViewOnClose = arguments_[1]
    msftAuthWindow = new BrowserWindow({
        title: LangLoader.queryJS('index.microsoftLoginTitle'),
        backgroundColor: '#222222',
        width: 520,
        height: 600,
        frame: true,
        icon: getPlatformIcon('SealCircle')
    })

    msftAuthWindow.on('closed', () => {
        msftAuthWindow = undefined
    })

    msftAuthWindow.on('close', () => {
        if(!msftAuthSuccess) {
            ipcEvent.reply(MSFT_OPCODE.REPLY_LOGIN, MSFT_REPLY_TYPE.ERROR, MSFT_ERROR.NOT_FINISHED, msftAuthViewOnClose)
        }
    })

    msftAuthWindow.webContents.on('did-navigate', (_, uri) => {
        if (uri.startsWith(REDIRECT_URI_PREFIX)) {
            let queryMap = {}
            
            new URL(uri).searchParams.forEach((v, k) => {
                queryMap[k] = v
            })

            ipcEvent.reply(MSFT_OPCODE.REPLY_LOGIN, MSFT_REPLY_TYPE.SUCCESS, queryMap, msftAuthViewSuccess)

            msftAuthSuccess = true
            msftAuthWindow.close()
            msftAuthWindow = null
        }
    })

    msftAuthWindow.removeMenu()
    msftAuthWindow.loadURL(`https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?prompt=select_account&client_id=${AZURE_CLIENT_ID}&response_type=code&scope=XboxLive.signin%20offline_access&redirect_uri=https://login.microsoftonline.com/common/oauth2/nativeclient`)
})

// Microsoft Auth Logout
let msftLogoutWindow
let msftLogoutSuccess
let msftLogoutSuccessSent
ipcMain.on(MSFT_OPCODE.OPEN_LOGOUT, (ipcEvent, uuid, isLastAccount) => {
    if (msftLogoutWindow) {
        ipcEvent.reply(MSFT_OPCODE.REPLY_LOGOUT, MSFT_REPLY_TYPE.ERROR, MSFT_ERROR.ALREADY_OPEN)
        return
    }

    msftLogoutSuccess = false
    msftLogoutSuccessSent = false
    msftLogoutWindow = new BrowserWindow({
        title: LangLoader.queryJS('index.microsoftLogoutTitle'),
        backgroundColor: '#222222',
        width: 520,
        height: 600,
        frame: true,
        icon: getPlatformIcon('SealCircle')
    })

    msftLogoutWindow.on('closed', () => {
        msftLogoutWindow = undefined
    })

    msftLogoutWindow.on('close', () => {
        if(!msftLogoutSuccess) {
            ipcEvent.reply(MSFT_OPCODE.REPLY_LOGOUT, MSFT_REPLY_TYPE.ERROR, MSFT_ERROR.NOT_FINISHED)
        } else if(!msftLogoutSuccessSent) {
            msftLogoutSuccessSent = true
            ipcEvent.reply(MSFT_OPCODE.REPLY_LOGOUT, MSFT_REPLY_TYPE.SUCCESS, uuid, isLastAccount)
        }
    })
    
    msftLogoutWindow.webContents.on('did-navigate', (_, uri) => {
        if(uri.startsWith('https://login.microsoftonline.com/common/oauth2/v2.0/logoutsession')) {
            msftLogoutSuccess = true
            setTimeout(() => {
                if(!msftLogoutSuccessSent) {
                    msftLogoutSuccessSent = true
                    ipcEvent.reply(MSFT_OPCODE.REPLY_LOGOUT, MSFT_REPLY_TYPE.SUCCESS, uuid, isLastAccount)
                }

                if(msftLogoutWindow) {
                    msftLogoutWindow.close()
                    msftLogoutWindow = null
                }
            }, 5000)
        }
    })
    
    msftLogoutWindow.removeMenu()
    msftLogoutWindow.loadURL('https://login.microsoftonline.com/common/oauth2/v2.0/logout')
})

// Keep a global reference of the window object, if you don't, the window will
// be closed automatically when the JavaScript object is garbage collected.
let win

ipcMain.on('landingVideoDiagnostic', (event, diagnostic) => {
    if(win == null || event.sender !== win.webContents || diagnostic == null){
        return
    }
    const output = diagnostic.level === 'error' ? console.error : console.info
    output(`[KekeLauncher media] ${diagnostic.message}`, JSON.stringify(diagnostic.details || {}))
})

function createWindow() {

    // System locales are only reliable once the app is ready.
    LangLoader.setupLanguage(readLanguageSelection())

    win = new BrowserWindow({
        width: 1280,
        height: 720,
        // Smaller than the layout: the page scales down to fit (see zoom.js).
        minWidth: 640,
        minHeight: 400,
        icon: getPlatformIcon('SealCircle'),
        frame: false,
        webPreferences: {
            preload: path.join(__dirname, 'app', 'assets', 'js', 'preloader.js'),
            nodeIntegration: true,
            contextIsolation: false
        },
        backgroundColor: '#171614'
    })
    remoteMain.enable(win.webContents)

    const data = {
        bkid: Math.floor((Math.random() * fs.readdirSync(path.join(__dirname, 'app', 'assets', 'images', 'backgrounds')).length)),
        lang: (str, placeHolders) => LangLoader.queryEJS(str, placeHolders),
        langTag: () => LangLoader.getCurrent().tag
    }
    Object.entries(data).forEach(([key, val]) => ejse.data(key, val))

    win.loadURL(pathToFileURL(path.join(__dirname, 'app', 'app.ejs')).toString())

    /*win.once('ready-to-show', () => {
        win.show()
    })*/

    win.removeMenu()

    win.resizable = true

    win.on('closed', () => {
        win = null
    })
    win.on('close', event => {
        if(lanConfig != null
            && lanConfig.lanCloseBehavior === 'minimize'
            && isLanConnectingOrConnected()) {
            event.preventDefault()
            if(createLanTray()) {
                win.hide()
            } else {
                win.minimize()
            }
            showLanCloseNotification()
        }
    })
}

function createMenu() {
    
    if(process.platform === 'darwin') {

        // Extend default included application menu to continue support for quit keyboard shortcut
        let applicationSubMenu = {
            label: 'Application',
            submenu: [{
                label: 'About Application',
                selector: 'orderFrontStandardAboutPanel:'
            }, {
                type: 'separator'
            }, {
                label: 'Quit',
                accelerator: 'Command+Q',
                click: () => {
                    app.quit()
                }
            }]
        }

        // New edit menu adds support for text-editing keyboard shortcuts
        let editSubMenu = {
            label: 'Edit',
            submenu: [{
                label: 'Undo',
                accelerator: 'CmdOrCtrl+Z',
                selector: 'undo:'
            }, {
                label: 'Redo',
                accelerator: 'Shift+CmdOrCtrl+Z',
                selector: 'redo:'
            }, {
                type: 'separator'
            }, {
                label: 'Cut',
                accelerator: 'CmdOrCtrl+X',
                selector: 'cut:'
            }, {
                label: 'Copy',
                accelerator: 'CmdOrCtrl+C',
                selector: 'copy:'
            }, {
                label: 'Paste',
                accelerator: 'CmdOrCtrl+V',
                selector: 'paste:'
            }, {
                label: 'Select All',
                accelerator: 'CmdOrCtrl+A',
                selector: 'selectAll:'
            }]
        }

        // Bundle submenus into a single template and build a menu object with it
        let menuTemplate = [applicationSubMenu, editSubMenu]
        let menuObject = Menu.buildFromTemplate(menuTemplate)

        // Assign it to the application
        Menu.setApplicationMenu(menuObject)

    }

}

function getPlatformIcon(filename){
    let ext
    switch(process.platform) {
        case 'win32':
            ext = 'ico'
            break
        case 'darwin':
        case 'linux':
        default:
            ext = 'png'
            break
    }

    return path.join(__dirname, 'app', 'assets', 'images', `${filename}.${ext}`)
}

app.on('ready', initializeLanConnector)
app.on('ready', createWindow)
app.on('ready', createMenu)
app.on('ready', () => {
    powerMonitor.on('shutdown', () => {
        lanSystemShutdown = true
    })
})

app.on('window-all-closed', () => {
    // On macOS it is common for applications and their menu bar
    // to stay active until the user quits explicitly with Cmd + Q
    if (process.platform !== 'darwin') {
        app.quit()
    }
})

app.on('activate', () => {
    // On macOS it's common to re-create a window in the app when the
    // dock icon is clicked and there are no other windows open.
    if (win === null) {
        createWindow()
    }
})
