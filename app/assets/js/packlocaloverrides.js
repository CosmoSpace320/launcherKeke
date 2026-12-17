'use strict'

const path = require('path')
const { LoggerUtil } = require('helios-core')
const PackCleanup = require('./packcleanup')

const logger = LoggerUtil.getLogger('PackLocalOverrides')
const trustedFiles = new WeakMap()

/**
 * Do not restore an unchanged published file over its local copy. When the
 * publisher changes that file's hash, normal validation and download resume.
 *
 * @param {Function} DistributionIndexProcessor helios-core's processor class.
 * @param {{ instanceDirectory?: string, manifestDirectory?: string, logger?: Object }} [options]
 */
exports.patchIndexProcessor = function(DistributionIndexProcessor, options = {}){
    const proto = DistributionIndexProcessor.prototype
    if(proto.packLocalOverridesPatched) return
    proto.packLocalOverridesPatched = true

    const validateModules = proto.validateModules
    proto.validateModules = async function(modules, accumulator){
        const server = this.distribution.getServerById(this.serverId)
        const instanceDirectory = options.instanceDirectory || process.env.KEKE_INSTANCE_DIRECTORY
        const manifestDirectory = options.manifestDirectory || process.env.KEKE_PACK_MANIFEST_DIRECTORY
        const serverId = server?.rawServer?.id
        if(server == null || typeof instanceDirectory !== 'string' || typeof manifestDirectory !== 'string'
            || typeof serverId !== 'string' || serverId.length === 0
            || path.basename(serverId) !== serverId || serverId === '.' || serverId === '..'){
            return validateModules.call(this, modules, accumulator)
        }

        let trusted = trustedFiles.get(this)
        if(trusted == null){
            trusted = PackCleanup.unchangedManagedFiles(
                server,
                path.join(instanceDirectory, serverId),
                options.logger || logger,
                { manifestDirectory }
            )
            trustedFiles.set(this, trusted)
        }
        const unchanged = await trusted
        const toValidate = modules.filter(module =>
            module.hasSubModules() || !unchanged.has(path.resolve(module.getPath()))
        )
        if(toValidate.length !== modules.length){
            logger.info(`Keeping ${modules.length - toValidate.length} pack file(s) whose published hashes are unchanged.`)
        }
        return validateModules.call(this, toValidate, accumulator)
    }
}
