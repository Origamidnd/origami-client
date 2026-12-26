import { createHash } from 'node:crypto'

/**
 * SHA-256 of the programs a build takes from elsewhere at a fixed version. A file replaced at its
 * source stops the build instead of going into the installer. A new version of the core or of the
 * service needs its own lines: `gh api repos/<owner>/<repo>/releases/tags/<tag> --jq '.assets[] | .digest + " " + .name'`.
 */
const SHA256 = {
  'mihomo-darwin-amd64-v2-go122-v1.19.35.gz':
    'adaa3d0b8cd5448d3dbd8aa939cd5c1b90856d5b1889d4bf3d7dff2ed729e6ac',
  'mihomo-darwin-arm64-go122-v1.19.35.gz':
    '01db91d0727da71f1b99dec4601307e4897f36b73c36c64717865ff04f824798',
  'mihomo-linux-386-v1.19.35.gz':
    '139ca52dd4514cbe27e49643885005e82058e9a52ec966d71ee4bf971a901423',
  'mihomo-linux-amd64-v2-v1.19.35.gz':
    '26a8e371e4332edf8e1800e884ed26cadd91e1851c3b992bd189781e9edafc02',
  'mihomo-linux-arm64-v1.19.35.gz':
    'c905e5b269be631c0b0335ea23e26693d168f01ffc6bedcd818f6e7fa86fcf94',
  'mihomo-linux-armv7-v1.19.35.gz':
    'd25c93042cbb908e84b48a02eb048fd134954d275b79fbe60d1da726614c8a68',
  'mihomo-linux-riscv64-v1.19.35.gz':
    'f74ab5c0cff22580fd1f2cbf50420261cc624b290d41fde659eec0b79a1bc40c',
  'mihomo-windows-386-v1.19.35.zip':
    '0b1c077a61c8580ae5d679f48ff8366b8bfddd8862dfbdc9319b86ccce816527',
  'mihomo-windows-amd64-v2-v1.19.35.zip':
    '51fbb44fc87c9a2f0f39b2734525114599120e9b2a0c604b921dc26a1c041186',
  'mihomo-windows-arm64-v1.19.35.zip':
    '1c97ca17a867bad9a5052cb3a3e2773c7ae6da814acb662c6047549ed7c243d2',
  'clash-verge-service-ipc-v2.8.2-aarch64-apple-darwin.tar.gz':
    'eb8384ab45f98b6e55af731ad6c459416aabdf6e2f8d1331ea4948d70447f67f',
  'clash-verge-service-ipc-v2.8.2-aarch64-pc-windows-msvc.zip':
    '02344334085660f3f955a7e28974e59e985ff466d9f96e06d8716b58d73cd930',
  'clash-verge-service-ipc-v2.8.2-aarch64-unknown-linux-gnu.tar.gz':
    'c1cfdd523008110638141f38177a918adb0016f1e6e4ae446255ed4bff1f7b0c',
  'clash-verge-service-ipc-v2.8.2-armv7-unknown-linux-gnueabihf.tar.gz':
    '41f0357f76c35b65dc70395c41e63fc8804123143a5342a57d9fb7bbae6a1831',
  'clash-verge-service-ipc-v2.8.2-i686-pc-windows-msvc.zip':
    'ebce1d7393100509c46464ec751e3b9e785411c560fef2faad3cd0ed2bccac41',
  'clash-verge-service-ipc-v2.8.2-i686-unknown-linux-gnu.tar.gz':
    '447f66426c10ade23e68bf23c04d38cdd526284fb7cc8c29e1e7bd479bcfcd2e',
  'clash-verge-service-ipc-v2.8.2-x86_64-apple-darwin.tar.gz':
    '3e972e4f5fdc85643e7ea4ffa33a90bcfec0e8cb4747637233a459cecd91f671',
  'clash-verge-service-ipc-v2.8.2-x86_64-pc-windows-msvc.zip':
    'eb245d8d88061d3e546918904b4c93eca9c6c8e6cfb5e71b7b0c282d6ee09d59',
  'clash-verge-service-ipc-v2.8.2-x86_64-unknown-linux-gnu.tar.gz':
    '4a1868c58c4bd88e9a08e6d6331b789518ef4e33ce947421fdbb02b88a0db160',
  'NSIS_Simple_Service_Plugin_Unicode_1.30.zip':
    '58a58f257fc5906e3a0215f67ae7a72f468a8d7d7d3019065423eb704fbfaf66',
  'enableLoopback.exe':
    'f0c328376bd5ae0ef3b0eb19ac1f343c24a9abfe7bc1008d3b2f6ef3573d04d1',
}

/** Throws unless `bytes` of `url` are the ones pinned here. */
export function checkPinned(url, bytes) {
  const file = new URL(url).pathname.split('/').pop()
  const expected = SHA256[file]
  if (!expected) {
    throw new Error(`No checksum for ${file} in scripts/pinned-downloads.mjs`)
  }
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected) {
    throw new Error(`${file} is not the pinned one: ${actual}, not ${expected}`)
  }
}
