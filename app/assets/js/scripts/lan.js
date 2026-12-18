'use strict'

const ACCESS_CODE_PATTERN = /^(keke-[a-f0-9]{12})\.([a-f0-9]{64})$/i
const IPV4_PATTERN = /\b(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}\b/g
const IPV6_PATTERN = /(?<![a-z0-9])(?:[a-f0-9]{0,4}:){2,}[a-f0-9:.%]*(?![a-z0-9])/ig
const LAN_OPCODE = {
    GET_CONFIG: 'LAN_GET_CONFIG',
    SET_CONFIG: 'LAN_SET_CONFIG',
    START: 'LAN_START',
    STOP: 'LAN_STOP',
    STATUS: 'LAN_STATUS',
    MINIMIZE: 'LAN_MINIMIZE',
    STATUS_CHANGED: 'LAN_STATUS_CHANGED',
    QUIT: 'LAN_QUIT'
}

function isRoomCode(value) {
    return value !== null
        && typeof value === 'object'
        && !Array.isArray(value)
        && Object.getPrototypeOf(value) === Object.prototype
        && Object.keys(value).length === 2
        && typeof value.name === 'string'
        && /^keke-[a-f0-9]{12}$/i.test(value.name)
        && typeof value.secret === 'string'
        && /^[a-f0-9]{64}$/i.test(value.secret)
}

function encodeAccessCode(roomCode) {
    if(!isRoomCode(roomCode)) {
        throw Object.assign(new TypeError('El código de sala no tiene el formato esperado.'), { code: 'INVALID_INPUT' })
    }
    return `${roomCode.name.toLowerCase()}.${roomCode.secret.toLowerCase()}`
}

function decodeAccessCode(value) {
    if(typeof value !== 'string') {
        throw Object.assign(new TypeError('Pega un código de acceso válido.'), { code: 'INVALID_INPUT' })
    }
    const match = ACCESS_CODE_PATTERN.exec(value.trim())
    if(!match) {
        throw Object.assign(new TypeError('El código debe tener el formato keke-12hex.64hex.'), { code: 'INVALID_INPUT' })
    }
    return { name: match[1].toLowerCase(), secret: match[2].toLowerCase() }
}

function metricText(value, suffix = '') {
    if(typeof value !== 'string' && typeof value !== 'number') return '-'
    const text = String(value).trim()
    if(text === '-') return text
    if(!/^\d{1,7}(?:\.\d{1,4})?%?$/.test(text)) return '-'
    return suffix && !text.endsWith(suffix) ? `${text}${suffix}` : text
}

function mapFriendsForUi(friends) {
    if(!Array.isArray(friends)) return []
    return friends.filter(friend => friend !== null && typeof friend === 'object' && !Array.isArray(friend))
        .slice(0, 50)
        .map(friend => ({
            hostname: sanitizeDiagnosticText(String(friend.hostname || 'Compañero')).slice(0, 100),
            mode: String(friend.mode || friend.cost || '').toLowerCase() === 'p2p' ? 'p2p' : 'relay',
            lat_ms: metricText(friend.lat_ms),
            loss_rate: metricText(friend.loss_rate, '%')
        }))
}

function getRoleViewState(role, guestCodeSaved, status, transitionLabel = '') {
    const isHost = role === 'host'
    const active = status != null && (status.state === 'connecting' || status.state === 'connected')
    return {
        showHostActions: isHost,
        showGuestSaved: !isHost && guestCodeSaved,
        showGuestCodeInput: !isHost && !guestCodeSaved,
        showGuestAdvancedJoin: !isHost,
        showRoomCodeSettings: isHost || guestCodeSaved,
        actionLabel: transitionLabel
            || (active
                ? isHost ? 'Detener sala' : 'Salir de la sala'
                : isHost ? 'Crear sala' : guestCodeSaved ? 'Unirse a la sala' : 'Pegar y unirse')
    }
}

function mapLanAlert(code, role = 'guest') {
    const alerts = {
        BINARY_BLOCKED_OR_MISSING: {
            title: 'EasyTier está bloqueado o no está disponible',
            message: 'Comprueba que easytier-core.exe esté presente y revisa Smart App Control o Windows Defender. Después, vuelve a iniciar la sala.'
        },
        NODE_UNREACHABLE: {
            title: 'El nodo de señalización no responde',
            message: role === 'host'
                ? 'Revisa tu conexión y el nodo configurado. Si persiste, permite EasyTier en el Firewall de Windows para redes privadas y verifica el tráfico TCP 11010.'
                : 'Revisa tu conexión e inténtalo de nuevo más tarde. El anfitrión también debe mantener su sala activa.'
        },
        HOST_UNREACHABLE: {
            title: 'El anfitrión todavía no está disponible',
            message: 'Pide al anfitrión que mantenga la sala activa y pulse Abrir en LAN dentro de Minecraft. Si sigue sin responder, comprueba el Firewall de Windows y el acceso TCP 11010.'
        },
        HOST_FIREWALL: {
            title: 'Permite la conexión en el Firewall de Windows',
            message: 'Como anfitrión, habilita el tráfico TCP 11010 en el Firewall de Windows y permite EasyTier en redes privadas para que los invitados puedan conectarse.'
        },
        PORT_IN_USE: {
            title: 'Un puerto está ocupado',
            message: role === 'guest'
                ? 'Cierra la aplicación que usa el puerto local o vuelve a intentar; si se asignó otro puerto, copia la dirección que aparece en este panel.'
                : 'Cierra la aplicación que usa un puerto requerido y vuelve a iniciar la sala.'
        },
        IP_CONFLICT: {
            title: 'Hay una colisión de identidad en la sala',
            message: 'EasyTier no pudo resolver la identidad duplicada después de varios intentos. Detén la sala y vuelve a unirte con el código compartido.'
        },
        PROCESS_EXITED: {
            title: 'El túnel se cerró inesperadamente',
            message: 'Revisa el diagnóstico y vuelve a iniciar la sala. Si el problema continúa, copia el diagnóstico para compartirlo con soporte.'
        },
        INVALID_INPUT: {
            title: 'No se pudo guardar la configuración',
            message: 'Revisa el rol y el formato del código de acceso e inténtalo de nuevo.'
        },
        START_CANCELLED: {
            title: 'El inicio de la sala se canceló',
            message: 'Puedes volver a iniciar la conexión cuando quieras.'
        },
        IP_POOL_EXHAUSTED: {
            title: 'No quedan identidades LAN disponibles',
            message: 'Detén las conexiones antiguas y vuelve a intentarlo.'
        },
        INVALID_PEER_JSON: {
            title: 'La respuesta de EasyTier no se pudo leer',
            message: 'Reinicia la sala y copia el diagnóstico si el problema continúa.'
        }
    }
    return Object.prototype.hasOwnProperty.call(alerts, code) ? alerts[code] : null
}

function sanitizeDiagnosticText(value, secret = '') {
    let text = String(value == null ? '' : value)
    if(secret) text = text.split(secret).join('[REDACTED]')
    return text
        .replace(/network_secret\s*=\s*.*/ig, 'network_secret = "[REDACTED]"')
        .replace(/ET_NETWORK_SECRET\s*=\s*.*/ig, 'ET_NETWORK_SECRET=[REDACTED]')
        .replace(/\b(ipv4|cidr|local_addr|remote_addr)\b\s*[:=]\s*[^,\r\n]*/ig, '$1=[REDACTED]')
        .replace(IPV4_PATTERN, '[IP redactada]')
        .replace(IPV6_PATTERN, '[IP redactada]')
}

function createLanPanel() {
    const { ipcRenderer, clipboard } = require('electron')
    const byId = id => document.getElementById(id)
    const openButton = byId('lanOpenButton')
    const topIndicator = byId('lanTopIndicator')
    const panel = byId('lanPanel')
    const backdrop = byId('lanBackdrop')
    const statusCard = document.querySelector('.lanStatusCard')
    const statusLabel = byId('lanStatusLabel')
    const statusDetail = byId('lanStatusDetail')
    const peerCount = byId('lanPeerCount')
    const alertCard = byId('lanAlert')
    const alertTitle = byId('lanAlertTitle')
    const alertMessage = byId('lanAlertMessage')
    const roleInput = byId('lanRole')
    const autoConnectInput = byId('lanAutoConnect')
    const closeBehaviorInput = byId('lanCloseBehavior')
    const secretInput = byId('lanSecret')
    const roomName = byId('lanRoomName')
    const joinCode = byId('lanJoinCode')
    const advancedJoinCode = byId('lanJoinCodeAdvanced')
    const startStopButton = byId('lanStartStop')
    const endpointSection = byId('lanEndpointSection')
    const endpointOutput = byId('lanEndpoint')
    const friendsList = byId('lanFriends')
    const friendsEmpty = byId('lanFriendsEmpty')
    const logsOutput = byId('lanLogs')
    const codeConfirm = byId('lanCodeConfirm')
    const generateCodeButton = byId('lanGenerateCode')
    const firewallNote = byId('lanFirewallNote')

    let config = null
    let latestStatus = null
    let panelOpen = false
    let transition = false
    let transitionLabel = ''
    let pollInFlight = false
    let pollTimer = null
    let closeTimer = null
    let codeConfirmTimer = null
    let codeGenerationArmed = false
    let previousFocus = null

    function renderIndicator(state) {
        const indicatorState = state === 'connected' || state === 'connecting' || state === 'error'
            ? state
            : 'disconnected'
        const labels = {
            disconnected: 'desconectado',
            connecting: 'conectando',
            connected: 'conectado',
            error: 'error'
        }
        topIndicator.dataset.state = indicatorState
        openButton.setAttribute('aria-label', `Abrir panel LAN. Estado: ${labels[indicatorState]}`)
    }

    function setAlert(code, role = config ? config.lanRole : 'guest', message = '') {
        const alert = mapLanAlert(code, role)
        if(!alert) {
            alertCard.hidden = true
            delete alertCard.dataset.code
            alertTitle.textContent = ''
            alertMessage.textContent = ''
            return
        }
        if(!alertCard.hidden && alertCard.dataset.code === code) return
        alertCard.dataset.code = code
        alertCard.dataset.kind = code === 'HOST_FIREWALL' ? 'info' : 'error'
        alertTitle.textContent = alert.title
        const safeMessage = sanitizeDiagnosticText(message, config && config.lanRoomCode.secret)
        alertMessage.textContent = safeMessage && safeMessage !== alert.message
            ? `${alert.message} (${safeMessage})`
            : alert.message
        alertCard.hidden = false
    }

    function clearAlert() {
        setAlert(null)
    }

    function isActive(status = latestStatus) {
        return status != null && (status.state === 'connecting' || status.state === 'connected')
    }

    function setJoinCode(value) {
        joinCode.value = value
        advancedJoinCode.value = value
        updateControls()
    }

    function updateControls() {
        if(config == null) return
        const view = getRoleViewState(config.lanRole, config.lanGuestCodeSaved, latestStatus, transitionLabel)
        const active = isActive()
        startStopButton.textContent = view.actionLabel
        startStopButton.disabled = transition
        roleInput.disabled = transition || active
        autoConnectInput.disabled = transition
        closeBehaviorInput.disabled = transition
        joinCode.disabled = transition || active
        advancedJoinCode.disabled = transition || active
        byId('lanPasteCode').disabled = transition || active
        byId('lanPasteCodeAdvanced').disabled = transition || active
        byId('lanJoin').disabled = transition || active
        byId('lanCopyInviteQuick').disabled = transition
        generateCodeButton.disabled = transition || config.lanRole !== 'host'
        byId('lanToggleSecret').disabled = transition
        byId('lanCopyEndpoint').disabled = transition
    }

    function setTransition(value, label = 'Conectando…') {
        transition = value
        transitionLabel = value ? label : ''
        updateControls()
    }

    function invoke(opcode, ...args) {
        return ipcRenderer.invoke(opcode, ...args).then(result => {
            if(result == null || typeof result.ok !== 'boolean') {
                throw Object.assign(new Error('El proceso principal devolvió una respuesta LAN no válida.'), { code: 'PROCESS_EXITED' })
            }
            if(!result.ok) {
                throw Object.assign(new Error(result.error && result.error.message || 'La operación LAN falló.'), {
                    code: result.error && result.error.code || 'PROCESS_EXITED'
                })
            }
            return result.value
        })
    }

    function renderConfig() {
        if(config == null) return
        const view = getRoleViewState(config.lanRole, config.lanGuestCodeSaved, latestStatus, transitionLabel)
        roleInput.value = config.lanRole
        autoConnectInput.checked = config.lanAutoConnect
        closeBehaviorInput.value = config.lanCloseBehavior
        roomName.textContent = config.lanRoomCode.name
        secretInput.value = config.lanRoomCode.secret
        byId('lanHostQuick').hidden = !view.showHostActions
        byId('lanGuestSavedQuick').hidden = !view.showGuestSaved
        byId('lanGuestNeedsCodeQuick').hidden = !view.showGuestCodeInput
        byId('lanJoinAdvanced').hidden = !view.showGuestAdvancedJoin
        byId('lanRoomCodeSettings').hidden = !view.showRoomCodeSettings
        generateCodeButton.hidden = !view.showHostActions
        roomName.hidden = !view.showHostActions
        byId('lanRoomCodeHelp').textContent = config.lanRole === 'host'
            ? 'La clave permanece oculta hasta que elijas mostrarla.'
            : 'Clave guardada de la invitación que estás usando.'
        firewallNote.hidden = config.lanRole !== 'host' || !isActive()
        byId('lanMinimizeNote').hidden = config.lanCloseBehavior !== 'minimize'
        byId('lanQuit').hidden = config.lanCloseBehavior !== 'minimize' && !isActive()
        if(config.lanRole === 'guest' && config.lanGuestCodeSaved) {
            const code = encodeAccessCode(config.lanRoomCode)
            if(!joinCode.value) joinCode.value = code
            if(!advancedJoinCode.value) advancedJoinCode.value = code
        } else if(config.lanRole === 'host') {
            setJoinCode('')
        }
        updateControls()
    }

    async function loadConfig() {
        config = await invoke(LAN_OPCODE.GET_CONFIG)
        renderConfig()
    }

    async function persistSettings(settings) {
        const updated = await invoke(LAN_OPCODE.SET_CONFIG, settings)
        config = { ...config, ...updated }
        renderConfig()
        return config
    }

    function renderFriends(friends) {
        const safeFriends = mapFriendsForUi(friends)
        friendsList.replaceChildren()
        friendsEmpty.hidden = safeFriends.length > 0
        peerCount.textContent = String(safeFriends.length)
        safeFriends.forEach(friend => {
            const row = document.createElement('li')
            row.className = 'lanFriend'
            const name = document.createElement('span')
            name.className = 'lanFriendName'
            name.textContent = friend.hostname
            const mode = document.createElement('span')
            mode.className = 'lanFriendMode'
            mode.textContent = friend.mode === 'p2p' ? 'P2P' : 'Relay'
            const latency = document.createElement('span')
            latency.className = 'lanLatency'
            latency.textContent = friend.lat_ms === '-' ? '— ms' : `${friend.lat_ms} ms`
            row.append(name, mode, latency)
            friendsList.appendChild(row)
        })
    }

    function renderLogs(logs) {
        const secret = config && config.lanRoomCode.secret
        const safeLines = Array.isArray(logs)
            ? logs.slice(-100).map(line => sanitizeDiagnosticText(line, secret))
            : []
        logsOutput.textContent = safeLines.length ? safeLines.join('\n') : 'Sin registros disponibles.'
    }

    function renderStatus(status) {
        if(status == null || typeof status !== 'object') return
        latestStatus = status
        renderIndicator(status.state)
        if(config == null) return
        const state = ['connecting', 'connected', 'error'].includes(status.state) ? status.state : 'stopped'
        statusCard.dataset.state = state
        const labels = {
            stopped: 'Desconectado',
            connecting: 'Conectando',
            connected: 'Conectado',
            error: 'Error'
        }
        statusLabel.textContent = labels[state]
        if(state === 'connected') {
            statusDetail.textContent = config.lanRole === 'guest'
                ? 'Estás en la sala.'
                : 'La sala está activa.'
            byId('lanGuestSavedText').textContent = 'Ya estás dentro de la sala.'
            byId('lanHostQuickHelp').textContent = 'La sala está activa. Comparte tu invitación.'
        } else if(state === 'connecting') {
            statusDetail.textContent = status.nodeConnected
                ? 'Túnel listo; esperando al anfitrión.'
                : 'Conectando con el nodo de señalización.'
            byId('lanGuestSavedText').textContent = 'Pulsa el botón de abajo para entrar a la sala.'
            byId('lanHostQuickHelp').textContent = 'Comparte el código con las personas que quieras invitar.'
        } else if(state === 'error') {
            statusDetail.textContent = 'Revisa la alerta guiada y el diagnóstico.'
        } else {
            statusDetail.textContent = 'La sala no está activa.'
            byId('lanGuestSavedText').textContent = 'Pulsa el botón de abajo para entrar a la sala.'
            byId('lanHostQuickHelp').textContent = 'Envía el código a las personas que quieras invitar.'
        }

        if(state === 'error') {
            setAlert(status.code || 'PROCESS_EXITED', config.lanRole, status.message)
        } else if(state === 'connecting' && status.code) {
            setAlert(status.code, config.lanRole, status.message)
        } else if(state === 'connecting' && config.lanRole === 'guest' && status.nodeConnected && !status.hostReachable) {
            setAlert('HOST_UNREACHABLE', config.lanRole)
        } else {
            clearAlert()
        }

        const showEndpoint = config.lanRole === 'guest'
            && state === 'connected'
            && Number.isInteger(status.localPort)
            && status.localPort >= 1
            && status.localPort <= 65535
        endpointSection.hidden = !showEndpoint
        if(showEndpoint) endpointOutput.textContent = `127.0.0.1:${status.localPort}`

        firewallNote.hidden = config.lanRole !== 'host' || !isActive(status)
        byId('lanQuit').hidden = config.lanCloseBehavior !== 'minimize' && !isActive(status)
        renderFriends(status.friends)
        renderLogs(status.logs)
        updateControls()
        schedulePoll()
    }

    function showOperationError(error) {
        const code = error && typeof error.code === 'string' ? error.code : 'PROCESS_EXITED'
        setAlert(code, config ? config.lanRole : 'guest', error && error.message)
        const message = sanitizeDiagnosticText(error && error.message, config && config.lanRoomCode.secret)
        statusCard.dataset.state = 'error'
        statusLabel.textContent = 'Error'
        statusDetail.textContent = 'Revisa la alerta guiada y el diagnóstico.'
        renderIndicator('error')
        latestStatus = {
            state: 'error',
            code,
            message,
            logs: latestStatus && latestStatus.logs || [],
            friends: latestStatus && latestStatus.friends || []
        }
        updateControls()
        schedulePoll()
    }

    function schedulePoll() {
        clearTimeout(pollTimer)
        pollTimer = null
        if(!panelOpen && !isActive()) return
        pollTimer = setTimeout(pollStatus, panelOpen ? 2000 : 5000)
    }

    async function pollStatus() {
        if(pollInFlight) return
        pollInFlight = true
        try {
            renderStatus(await invoke(LAN_OPCODE.STATUS))
        } catch(error) {
            showOperationError(error)
        } finally {
            pollInFlight = false
            schedulePoll()
        }
    }

    function setPanelOpen(open) {
        clearTimeout(closeTimer)
        panelOpen = open
        openButton.setAttribute('aria-expanded', String(open))
        if(open) {
            previousFocus = document.activeElement
            panel.hidden = false
            backdrop.hidden = false
            requestAnimationFrame(() => {
                panel.dataset.open = 'true'
                backdrop.dataset.open = 'true'
            })
            byId('lanClose').focus()
            void pollStatus()
        } else {
            delete panel.dataset.open
            delete backdrop.dataset.open
            closeTimer = setTimeout(() => {
                panel.hidden = true
                backdrop.hidden = true
                if(previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus()
            }, 240)
        }
        schedulePoll()
    }

    function generateRoomCode() {
        const crypto = require('node:crypto')
        return {
            name: `keke-${crypto.randomBytes(6).toString('hex')}`,
            secret: crypto.randomBytes(32).toString('hex')
        }
    }

    function clearCodeConfirmation() {
        clearTimeout(codeConfirmTimer)
        codeConfirmTimer = null
        codeGenerationArmed = false
        codeConfirm.hidden = true
        codeConfirm.textContent = ''
        generateCodeButton.textContent = 'Generar nuevo código'
    }

    async function startRoom(accessCode) {
        if(transition) return
        if(isActive()) {
            setAlert('INVALID_INPUT', config.lanRole, 'Detén la sala actual antes de unirte con otro código.')
            return
        }
        setTransition(true, 'Conectando…')
        try {
            if(accessCode != null) {
                const roomCode = decodeAccessCode(accessCode)
                setJoinCode(accessCode)
                await persistSettings({
                    lanRole: 'guest',
                    lanRoomCode: roomCode,
                    lanGuestCodeSaved: true
                })
            }
            if(config.lanRole === 'guest' && !config.lanGuestCodeSaved) {
                throw Object.assign(new Error('Pega el código de acceso de la sala.'), { code: 'INVALID_INPUT' })
            }
            clearAlert()
            renderStatus({
                state: 'connecting',
                nodeConnected: false,
                hostReachable: false,
                friends: [],
                logs: latestStatus && latestStatus.logs || []
            })
            await invoke(LAN_OPCODE.START)
            config = await invoke(LAN_OPCODE.GET_CONFIG)
            renderConfig()
            await pollStatus()
        } catch(error) {
            showOperationError(error)
        } finally {
            setTransition(false)
        }
    }

    async function stopRoom() {
        if(transition) return
        setTransition(true, 'Deteniendo…')
        try {
            await invoke(LAN_OPCODE.STOP)
            config = await invoke(LAN_OPCODE.GET_CONFIG)
            latestStatus = null
            clearTimeout(pollTimer)
            pollTimer = null
            await pollStatus()
        } catch(error) {
            showOperationError(error)
        } finally {
            setTransition(false)
        }
    }

    async function copyText(value, successText) {
        try {
            await clipboard.writeText(value)
            statusDetail.textContent = successText
        } catch(error) {
            setAlert('PROCESS_EXITED', config && config.lanRole, 'No se pudo acceder al portapapeles. Copia el texto manualmente.')
        }
    }

    async function pasteCode(target) {
        try {
            setJoinCode(await clipboard.readText())
            target.focus()
        } catch(error) {
            setAlert('PROCESS_EXITED', config && config.lanRole, 'No se pudo leer el portapapeles. Pega el código en el campo.')
        }
    }

    async function generateRoomCodeFromButton() {
        if(transition) return
        if(config.lanRole !== 'host') {
            setAlert('INVALID_INPUT', config.lanRole, 'Cambia el rol a Anfitrión para generar un código de sala.')
            return
        }
        if(isActive() && !codeGenerationArmed) {
            codeGenerationArmed = true
            codeConfirm.hidden = false
            codeConfirm.textContent = 'La sala se detendrá. Pulsa «Generar nuevo código» otra vez para confirmar.'
            generateCodeButton.textContent = 'Confirmar y generar'
            clearTimeout(codeConfirmTimer)
            codeConfirmTimer = setTimeout(clearCodeConfirmation, 5000)
            return
        }

        clearCodeConfirmation()
        setTransition(true, 'Generando…')
        try {
            if(isActive()) {
                await invoke(LAN_OPCODE.STOP)
                config = await invoke(LAN_OPCODE.GET_CONFIG)
            }
            const roomCode = generateRoomCode()
            await persistSettings({ lanRoomCode: roomCode, lanGuestCodeSaved: false })
            setJoinCode('')
            latestStatus = null
            await pollStatus()
        } catch(error) {
            showOperationError(error)
        } finally {
            setTransition(false)
        }
    }

    openButton.addEventListener('click', () => setPanelOpen(true))
    byId('lanClose').addEventListener('click', () => setPanelOpen(false))
    backdrop.addEventListener('click', () => setPanelOpen(false))

    ipcRenderer.on(LAN_OPCODE.STATUS_CHANGED, (_event, status) => {
        if(status && typeof status.state === 'string') renderStatus(status)
    })

    panel.addEventListener('keydown', event => {
        if(event.key === 'Escape') {
            event.preventDefault()
            setPanelOpen(false)
            return
        }
        if(event.key !== 'Tab') return
        const focusable = Array.from(panel.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary'))
            .filter(element => !element.hidden && element.getClientRects().length > 0)
        if(focusable.length === 0) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if(event.shiftKey && document.activeElement === first) {
            event.preventDefault()
            last.focus()
        } else if(!event.shiftKey && document.activeElement === last) {
            event.preventDefault()
            first.focus()
        }
    })

    roleInput.addEventListener('change', async () => {
        try {
            await persistSettings({ lanRole: roleInput.value })
            setJoinCode(config.lanRole === 'guest' && config.lanGuestCodeSaved
                ? encodeAccessCode(config.lanRoomCode)
                : '')
        } catch(error) {
            roleInput.value = config.lanRole
            showOperationError(error)
        }
    })

    autoConnectInput.addEventListener('change', async event => {
        try {
            await persistSettings({ lanAutoConnect: event.currentTarget.checked })
            statusDetail.textContent = event.currentTarget.checked
                ? 'La conexión automática se intentará al abrir el launcher.'
                : 'La conexión automática está desactivada.'
        } catch(error) {
            event.currentTarget.checked = config.lanAutoConnect
            showOperationError(error)
        }
    })

    closeBehaviorInput.addEventListener('change', async event => {
        try {
            await persistSettings({ lanCloseBehavior: event.currentTarget.value })
        } catch(error) {
            event.currentTarget.value = config.lanCloseBehavior
            showOperationError(error)
        }
    })

    byId('lanToggleSecret').addEventListener('click', event => {
        const visible = secretInput.type === 'text'
        secretInput.type = visible ? 'password' : 'text'
        event.currentTarget.textContent = visible ? 'Mostrar' : 'Ocultar'
        event.currentTarget.setAttribute('aria-pressed', String(!visible))
    })

    byId('lanCopyInviteQuick').addEventListener('click', () => {
        void copyText(encodeAccessCode(config.lanRoomCode), 'Invitación copiada.')
    })
    generateCodeButton.addEventListener('click', () => {
        void generateRoomCodeFromButton()
    })
    byId('lanPasteCode').addEventListener('click', () => {
        void pasteCode(joinCode)
    })
    byId('lanPasteCodeAdvanced').addEventListener('click', () => {
        void pasteCode(advancedJoinCode)
    })
    joinCode.addEventListener('input', () => {
        advancedJoinCode.value = joinCode.value
    })
    advancedJoinCode.addEventListener('input', () => {
        joinCode.value = advancedJoinCode.value
    })
    byId('lanJoin').addEventListener('click', () => {
        void startRoom(advancedJoinCode.value)
    })

    startStopButton.addEventListener('click', () => {
        if(isActive()) {
            void stopRoom()
        } else if(config.lanRole === 'host' || config.lanGuestCodeSaved) {
            void startRoom(null)
        } else {
            void startRoom(joinCode.value)
        }
    })

    byId('lanCopyEndpoint').addEventListener('click', () => {
        if(latestStatus && Number.isInteger(latestStatus.localPort)) {
            void copyText(`127.0.0.1:${latestStatus.localPort}`, 'Dirección de Minecraft copiada.')
        }
    })

    byId('lanCopyDiagnostics').addEventListener('click', () => {
        const status = latestStatus || {}
        const friends = mapFriendsForUi(status.friends)
        const lines = [
            `Estado: ${statusLabel.textContent}`,
            `Rol: ${config ? (config.lanRole === 'host' ? 'Anfitrión' : 'Invitado') : '—'}`,
            `Nodo de señalización: ${status.nodeConnected ? 'conectado' : 'sin confirmar'}`,
            `Anfitrión: ${status.hostReachable ? 'disponible' : 'sin confirmar'}`,
            `Compañeros: ${friends.length}`,
            status.code ? `Error: ${sanitizeDiagnosticText(status.code, config && config.lanRoomCode.secret)}` : ''
        ].filter(Boolean)
        const logs = Array.isArray(status.logs)
            ? status.logs.slice(-100).map(line => sanitizeDiagnosticText(line, config && config.lanRoomCode.secret))
            : []
        void copyText([...lines, '', 'Registros:', ...logs].join('\n'), 'Diagnóstico copiado sin direcciones de red.')
    })

    closeBehaviorInput.addEventListener('change', () => {
        byId('lanMinimizeNote').hidden = closeBehaviorInput.value !== 'minimize'
    })

    byId('lanMinimize').addEventListener('click', async () => {
        try {
            await invoke(LAN_OPCODE.MINIMIZE)
        } catch(error) {
            showOperationError(error)
        }
    })
    byId('lanQuit').addEventListener('click', async () => {
        try {
            await invoke(LAN_OPCODE.QUIT)
        } catch(error) {
            showOperationError(error)
        }
    })

    startStopButton.disabled = true
    loadConfig().then(async () => {
        startStopButton.disabled = false
        await pollStatus()
    }).catch(showOperationError)
}

const lanPanelHelpers = {
    LAN_OPCODE,
    decodeAccessCode,
    encodeAccessCode,
    getRoleViewState,
    mapFriendsForUi,
    mapLanAlert,
    sanitizeDiagnosticText
}

if(typeof module !== 'undefined' && (typeof process === 'undefined' || process.type !== 'renderer')) {
    module.exports = lanPanelHelpers
}

if(typeof document !== 'undefined') {
    const initialize = () => createLanPanel()
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true })
    else initialize()
}
