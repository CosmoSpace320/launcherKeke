'use strict'

const { HeliosDistribution, RestResponseStatus } = require('helios-core/common')
const LocalPacks = require('./localpacks')

module.exports = async function refreshRemoteDistribution(api){
    const response = await api.pullRemote()
    if(response.responseStatus !== RestResponseStatus.SUCCESS || response.data == null){
        return { success: false }
    }

    const rawDistribution = LocalPacks.mergeInto(response.data, api.launcherDirectory)
    await api.writeDistributionToDisk(rawDistribution)
    api.rawDistribution = rawDistribution
    api.distribution = new HeliosDistribution(rawDistribution, api.commonDir, api.instanceDir)
    return { success: true, distribution: api.distribution }
}
