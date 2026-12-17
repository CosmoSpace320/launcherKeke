const got  = require('got')
const { DistributionAPI, HeliosDistribution, HeliosModule, RestResponseStatus, handleGotError } = require('helios-core/common')
const { DistributionIndexProcessor, MojangIndexProcessor } = require('helios-core/dl')
const { LoggerUtil } = require('helios-core')
const path = require('path')

const ConfigManager = require('./configmanager')
const GitHubMirror = require('./githubmirror')
const HeliosFixes   = require('./heliosfixes')
const LocalPacks    = require('./localpacks')
const refreshRemoteDistribution = require('./distributionrefresh')

// Player-added modpacks are part of every distribution load (see localpacks.js).
LocalPacks.patchDistributionAPI(DistributionAPI)
LocalPacks.patchIndexProcessor(DistributionIndexProcessor)
HeliosFixes.patchMojangIndexProcessor(MojangIndexProcessor)
HeliosFixes.patchHeliosModule(HeliosModule)
// Before landing.js and modpackmanager.js take their functions from helios-core/java.
HeliosFixes.patchJavaGuard(require(path.join(path.dirname(require.resolve('helios-core')), 'java', 'JavaGuard.js')))

// Old WesterosCraft url.
// exports.REMOTE_DISTRO_URL = 'http://mc.westeroscraft.com/WesterosCraftLauncher/distribution.json'
exports.REMOTE_DISTRO_URL = 'https://raw.githubusercontent.com/adrian320-code/RepositorioMods/main/distribution.json'

const api = new DistributionAPI(
    ConfigManager.getLauncherDirectory(),
    null, // Injected forcefully by the preloader.
    null, // Injected forcefully by the preloader.
    exports.REMOTE_DISTRO_URL,
    false
)

// helios-core fetches distribution.json with no timeout: on a network that
// drops the connection without an answer, the request hangs for minutes.
// Give up like a stalled download does; the saved copy is used meanwhile.
const logger = LoggerUtil.getLogger('DistroManager')
api.pullRemote = async function(){
    this.lastRemotePullError = null
    this.lastRemotePullUsedFallback = false
    try {
        const res = await GitHubMirror.withFallback(
            this.remoteUrl,
            url => got.get(url, {
                responseType: 'json',
                timeout: { request: 8000 },
                retry: { limit: 0 }
            }),
            (primaryUrl, mirrorUrl, error) => {
                this.lastRemotePullUsedFallback = true
                logger.warn(`Distribution request failed; retrying through ${mirrorUrl}.`, error)
            }
        )
        return { data: res.body, responseStatus: RestResponseStatus.SUCCESS }
    } catch(error) {
        this.lastRemotePullError = error
        return handleGotError('Pull Remote', error, logger, () => null)
    }
}

exports.DistroAPI = api

/**
 * Fetch and apply the remote distribution without falling back to the cache.
 *
 * @returns {Promise.<{success: boolean, distribution?: HeliosDistribution}>}
 */
exports.refreshRemoteDistribution = () => refreshRemoteDistribution(api)

/**
 * @returns {string} The distribution.json url in use: the player's or the built-in one.
 */
exports.getRemoteDistroUrl = function(){
    return ConfigManager.getDistributionURL() || exports.REMOTE_DISTRO_URL
}

/**
 * Rebuild the loaded distribution after the local modpacks changed, without
 * fetching the remote one again.
 *
 * @returns {Promise.<HeliosDistribution>} The updated distribution.
 */
exports.reloadLocalPacks = async function(){
    if(api.rawDistribution == null){
        return await api.getDistribution()
    }
    api.rawDistribution = LocalPacks.mergeInto(api.rawDistribution, api.launcherDirectory)
    api.distribution = new HeliosDistribution(api.rawDistribution, api.commonDir, api.instanceDir)
    return api.distribution
}