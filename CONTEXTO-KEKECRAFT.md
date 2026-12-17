# Contexto de KekeLauncher / KekeCraft

Este resumen está pensado para pasar el proyecto a otra IA o persona y continuar el trabajo sin repetir los experimentos que ya se hicieron.

## Objetivo del proyecto

Personalizar Meridian Launcher para que el usuario y sus amigos instalen y ejecuten un modpack de Minecraft 1.20.1 con Forge 47.2.0. El launcher se llama KekeLauncher, usa perfiles locales/offline cuando corresponde, y tiene una interfaz personalizada con vista previa 3D del personaje y un video de fondo.

El usuario es nuevo en desarrollo y prefiere explicaciones paso a paso, evitar jerga innecesaria y probar cambios pequeños antes de añadir más funciones.

## Arquitectura

- **Meridian** es la aplicación de escritorio basada en Electron. La interfaz se escribe con HTML/EJS, CSS y JavaScript, pero no es simplemente un sitio HTTP: se carga desde archivos locales (`file://`) y también usa Node/Electron.
- **Helios Core** aporta buena parte de la lógica del launcher y del juego.
- **Nebula** es una herramienta independiente para generar el índice de distribución `distribution.json`; no renderiza la interfaz.
- El índice remoto configurado está en `app/assets/js/distromanager.js` y apunta a `https://github.com/adrian320-code/RepositorioMods/raw/refs/heads/main/distribution.json`.
- El launcher puede cargar una copia local del índice y actualizarla en segundo plano. Los `504` de GitHub observados hasta ahora ocurrieron durante esa actualización; el launcher conservó el índice local.
- El usuario lo inicia desde PowerShell:

  ```powershell
  Set-Location 'C:\xampp\htdocs\KekeCraft\Meridian-Launcher-master'
  npm start
  ```

- `package.json` pide Node 22; varias validaciones locales se ejecutaron con Node 24, aunque funcionaron.

## Personalización implementada

- Marca visible y producto cambiados a KekeLauncher; se conserva `appId: meridian` para no cambiar identidad interna ni la carpeta de datos.
- El splash animado original de Meridian se conserva. El video pertenece solo a la pantalla principal (landing), no al splash.
- La landing muestra solo una vista previa 3D de la skin/perfil; no ofrece controles para aplicar skins al personaje dentro de Minecraft. El gato decorativo junto a **Jugar** alterna izquierda/derecha cada segundo, respetando la preferencia de movimiento reducido.
- La landing intenta mostrar el video de fondo detrás de la interfaz y del visor 3D.
- Se añadió un botón de audio junto a **Jugar**. El sonido debe iniciar apagado; el usuario lo activa explícitamente por las restricciones de autoplay.

## Video: diagnóstico y estado verificado

No basta con cambiar la extensión: Electron/Chromium debe poder demultiplexar y decodificar tanto el contenedor como sus códecs. `canPlayType()` solo expresa soporte declarado/probable; no confirma que la reproducción vaya a funcionar.

Archivos multimedia propios del launcher:

- **`app/assets/media/fondogatos.mp4`** — copia dentro del proyecto del video original que el usuario compartió. Contiene video H.264 y audio AAC; se usa como fondo y como fuente de audio para Web Audio, de modo que imagen y sonido proceden del mismo archivo y no dependen de que el archivo en Descargas permanezca.
- **`app/assets/videos/kekecraft-background-vp8.webm`** — fallback de video VP8 sin audio.
- La carpeta `D:\01_recursos para el minecraft\capeta_mods2_lucky` ahora ocupa aprox. 85 MB y no tiene `saves`; contiene configuraciones, siete JARs de mods y 12 archivos de add-on en `addons/lucky_block`. Se añadió `CustomSkinLoader_Universal-15.1.jar`; el JAR declara un FML core plugin y un descriptor Fabric, por lo que su compatibilidad real con Forge 1.8 debe confirmarse al iniciar el juego. La detección automática inicialmente eligió 1.7.10 porque UniMixins repite esa versión ocho veces en el mismo `mcmod.info`. `packdetect.js` ahora cuenta cada versión una sola vez por JAR y entiende listas separadas por comas; el caso está cubierto por `test/packdetect.test.js`. La carpeta detecta ahora Minecraft 1.8 y Forge, aunque no declara la build Forge. Se comprobó que Forge 11.14.4.1563 está disponible para 1.8. El usuario indicó incluir `+unimixins-all-1.7.10-0.3.1.jar` aunque declara 1.7.10; si Forge falla al iniciar, este JAR es uno de los candidatos a aislar.
- Ya se importó como perfil local `Lucky Blocks 1.8`, ID `local-lucky-blocks-1-8-5017b6`, usando Minecraft 1.8, Forge 11.14.4.1563 y Java 8 (`8.x`). El perfil tiene siete JARs en `mods/` y los 13 ZIP/JARs de Lucky Block en `addons/lucky_block/`; no se copiaron mundos. La instancia está en `%APPDATA%\.meridian\instances\local-lucky-blocks-1-8-5017b6`. El registro del perfil está en `%APPDATA%\KekeLauncher\localpacks.json`. Aún falta iniciar el juego para comprobar la compatibilidad real de UniMixins y CustomSkinLoader. No generar instaladores `.exe` hasta que el usuario lo solicite.
- El selector de instalación permite cambiar entre las instalaciones. Las etiquetas visibles son `BINGO` para `KekeCraft-1.20.1` y `Lucky Block` para el perfil nuevo. Sus PNG originales están incluidos en `app/assets/images/profile-icons/` y se copiaron también al almacenamiento de iconos del launcher para que la interfaz no dependa de la carpeta de adjuntos. Se corrigió una regla CSS del fondo personalizado que ocultaba el selector.
- Los nombres visibles `BINGO` y `Lucky Block`, y sus PNG, están asociados explícitamente a los IDs `KekeCraft-1.20.1` y `local-lucky-blocks-1-8-5017b6` mediante `app/assets/js/profileicons.js`; así aparecen también en instalaciones nuevas y no solo en la PC donde se eligieron. Un nombre configurado por el usuario y una imagen elegida manualmente siguen teniendo prioridad.
- Helios puede recibir ocasionalmente `HTTP 501 (First fragment: Transfer-Encoding not supported)` al descargar un archivo de GitHub Raw. `downloadchild.js` reintenta ese caso específico, con un límite, para el archivo afectado; otros errores HTTP siguen mostrándose normalmente y se conserva la copia anterior del archivo si falla la descarga.
- CustomSkinLoader para Forge sí funciona en 1.8-1.14.4, pero no ofrece GUI ni hotkey para cambiar skin dentro del juego. La documentación oficial dice que una skin local se guarda en `<instancia>/CustomSkinLoader/LocalSkin/skins/<usuario>.png` y que no será visible para otros jugadores. El launcher ahora sincroniza la skin local seleccionada en Quick Skin al perfil activo con CustomSkinLoader justo antes de iniciar el juego y prioriza el proveedor LocalSkin en el `loadlist` ya existente. La integración usa `app/assets/js/customskinloader.js` y `test/customskinloader.test.js`; skins alojadas remotamente siguen su sistema de origen.
- El perfil Bingo (`KekeCraft-1.20.1`) tiene `address: localhost:25565` como valor de relleno, por eso el selector enseñaba erróneamente “Sin conexión”. El launcher ya no consulta ni muestra estado de conexión para direcciones loopback (`localhost`, `127.0.0.1`, `::1`) o perfiles locales; los servidores reales siguen mostrando sus jugadores/estado normal.
- En una nueva prueba aislada con el Electron instalado del proyecto, el VP8 exacto y los otros tres videos disponibles (VP9/Opus y dos MP4) emitieron `loadedmetadata` y `playing`; también se probó VP8 con aceleración de hardware desactivada. Esto contradice el último error del launcher: no volver a convertir los videos hasta comparar la instancia real, su configuración y el archivo que está leyendo.
- La secuencia de carga de la landing (video oculto al inicio, carga temprana, revelar la vista y reproducir) también pasó en Electron aislado. `landing.js` prueba primero el MP4 original local y usa VP8 y MP4 anteriores como fallbacks; solo vuelve al wallpaper cuando se agotan.
- `fondogatos.webm` es VP9; en una sesión anterior del launcher dio `MEDIA_ELEMENT_ERROR: Format error`, pero la prueba aislada actual sí lo reprodujo.
- Los MP4 originales y una conversión H.264 Baseline también dieron error en sesiones anteriores del launcher; la prueba aislada actual sí reprodujo los dos MP4 que siguen en la carpeta.
- Una conversión WebM que contenía VP8 + Vorbis también fue rechazada como contenedor combinado. Por eso se mantienen video y audio como archivos separados.
- `kekecraft-background-test.mp4` y `kekecraft-background.mp4` son fuentes de prueba/originales, no la fuente activa.

`app/assets/js/scripts/landing.js` usa rutas locales construidas desde `__dirname` (que en el renderer apunta a `app`) y carga los videos como Blob URL. Los diagnósticos `[KekeLauncher media]` muestran las rutas, existencia/tamaño, soporte anunciado, cada fallback y eventos de carga/reproducción.

`app/app.ejs` contiene el `<video class="bg-video">`; la lógica carga el archivo de video en un Blob URL local para que Chromium pueda demultiplexarlo dentro del renderer, y el audio de la landing se decodifica con Web Audio desde `app/assets/media/fondogatos.mp4`. El video se carga al hacer visible la landing, tras el splash. `app/assets/css/launcher.css` controla dimensiones y capas: el video queda detrás de la UI; durante la landing se ocultan el wallpaper y su scrim. Si el video falla, la lógica retira el atributo `kekeLanding` para volver a mostrar el wallpaper normal en vez de dejar el fondo negro.

### Audio: decodificación Web Audio

El usuario reportó `MEDIA_ELEMENT_ERROR: Format error` tanto con la pista OGG como con la pista AAC embebida en el MP4. La consola confirmaba que el control sí recibía clics, pero el reproductor multimedia rechazaba el formato.

El usuario confirmó que Web Audio sí reproduce sonido, pero señaló que la pista OGG anterior correspondía a otro video. El archivo original ahora se guarda en `app/assets/media/fondogatos.mp4`; se verificó con Electron 45 que el mismo MP4 reproduce video (1280x720, 11.925 s) y que `AudioContext.decodeAudioData()` decodifica su pista AAC (48 kHz, estéreo, 11.925 s). La implementación usa ese único MP4 para el video y el audio; el OGG anterior ya no es la fuente activa. En el renderer real, Chromium rechazó `file://` con `MEDIA_ELEMENT_ERROR: Format error`, pero reprodujo el mismo archivo cuando se entregó como Blob URL (`loadedmetadata` y `playing` confirmados en `npm start`). Los diagnósticos `[KekeLauncher media]` indican si falla la API, la decodificación o el inicio del `AudioContext`.

El botón se mantiene junto a **Jugar**, empieza silenciado y permite activar/desactivar el sonido. Al salir de la landing, la fuente de audio se detiene. El usuario confirmó que el audio funciona.

### Instalador de Windows

Se generó el instalador x64 con `npm run dist:win`:

- `dist/KekeLauncher-setup-1.1.4.exe` (NSIS, instalador interactivo).
- SHA-256: `D6A093CC8C6A5FB7355988AD9F0D51FE099CC43C5F1AE52986211E743E92965F`.
- El archivo se comprobó como instalador presente; está sin firma digital, por lo que Windows puede mostrar SmartScreen/Publisher desconocido.
- Se verificó que el `app.asar` empaquetado incluye la lógica de landing, la mascota, el icono y `app/assets/media/fondogatos.mp4`. El hash SHA-256 del MP4 extraído del paquete coincide con el original compartido.
- El proyecto pide Node 22 pero esta compilación se generó con Node 24.22.0; electron-builder terminó correctamente. El instalador actualizado incluye el MP4 original y la carga por Blob URL.

El usuario proporcionó un logo cuadrado para el icono del launcher y un gato transparente para mostrar sobre **Jugar**. El logo está en `app/assets/images/SealCircle.png` y `app/assets/images/SealCircle.ico`, además de `build/icon.png` y `build/icon.ico`. La mascota está en `app/assets/images/keke-cat-mascot.png`; la landing envuelve el botón en `#launchAction` para mostrarla.

## Otros fallos observados y corregidos

- La captura inicial del splash mostraba que `landing.js` redeclaraba `ipcRenderer` y no llegaba a ejecutarse. Se eliminó la redeclaración.
- `settings.js` llamaba helpers de Java no importados localmente. Ahora importa `helios-core/java` directamente.
- El error de conexión al servidor `localhost:25565` es un estado offline/local del servidor; no afecta al video. El índice consultado tenía autoconnect desactivado.
- Los 404 de `stamp.distribution.json` corresponden a un stamp opcional de actualización; no bloquean la landing. El chequeo usa `got` en Node para que un 404 esperado no aparezca como error rojo de red en DevTools.
- Los wallpapers de Photon Shaders son imágenes administradas por `ThemeEngine`; son independientes del video y del splash. El usuario los vio aparecer cuando falló el video, lo que confirmó que el fallback CSS funciona.
- La advertencia de Node `[DEP0040] punycode` es una advertencia de dependencia y no es la causa de los problemas multimedia.

## Archivos importantes

- `app/landing.ejs`: estructura de la landing, skin, botón de audio, mascota y botón Jugar.
- `app/app.ejs`: estructura raíz, splash y elementos multimedia.
- `app/assets/js/scripts/landing.js`: carga y reproducción del video/audio, skin 3D y lógica de lanzamiento.
- `app/assets/media/fondogatos.mp4`: copia local del video original y pista de audio correspondiente.
- `app/assets/css/launcher.css`: capas, wallpaper, transparencia y estilos de la landing/botón de audio.
- `app/assets/js/scripts/splash.js`: splash original.
- `app/assets/js/themeengine.js`: wallpaper de Meridian/Photon.
- `app/assets/js/distromanager.js`: URL de `distribution.json`.
- `app/assets/lang/es_ES.toml` y `app/assets/lang/en_US.toml`: etiquetas del botón de audio y otras traducciones; otros idiomas heredan de inglés.
- `CONTEXTO-KEKECRAFT.md`: este resumen técnico para continuidad.

## Validación reciente

- `npm run lint`: pasó.
- `npm test`: 58 aprobadas, 2 omitidas, 0 fallidas.
- `node --check app\assets\js\scripts\landing.js`: pasó.
- Electron 45 decodificó con `AudioContext` el OGG de audio y el MP4 AAC.
- Electron 45 reprodujo `app/assets/media/fondogatos.mp4` y decodificó su audio AAC; en `npm start` directo, el MP4 fallaba como `file://`, pero la carga del mismo archivo desde Blob URL ya registró `Video metadata loaded` y `Video playback started`.
- Se verificó que el instalador incluye el MP4 original (SHA-256 idéntico) y el nuevo cargador Blob.
- El código JS pasó `node --check` y `npm run lint`; la plantilla EJS compila.
- `app/landing.ejs` compila y el `.ico` nuevo abre como imagen de 256x256.
- `npm run dist:win`: terminó correctamente y generó el instalador con mascota, iconos y la última variante de audio.
- El usuario ya confirmó que el audio Web Audio funciona; falta su confirmación visual final del video en la ventana del launcher.

## Sugerencias para continuar

1. Probar el fondo y el audio en la ventana completa; ambos deben corresponder a `fondogatos.mp4`.
2. Compartir/probar el instalador actualizado en los equipos del usuario y su amigo. Al no tener firma digital, Windows podría mostrar SmartScreen.
3. Si el video original falla en algún dispositivo, `landing.js` conserva fallbacks locales.
4. Para gadgets nuevos, preferir widgets locales y simples; evitar cargar scripts/extensiones remotas arbitrarias dentro de Electron.
5. Antes de implementar una adición grande, acordar ubicación, aspecto y comportamiento.
6. Si se propone distribuir el launcher, revisar derechos/licencias de los mods, políticas de Mojang/Microsoft, el índice/archivos, privacidad y mecanismo de actualización.
