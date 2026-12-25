// Run after prebuild, ONLY in the isolated test build. Never add a test CA to the installable app.
import fs from 'node:fs'
import { X509Certificate } from 'node:crypto'
const dir = 'android/app/src/main/'
const manifest = dir + 'AndroidManifest.xml'
const gradle = 'android/app/build.gradle'
const lab = process.env.KIVIO_TEST_CERT
for (const file of ['raw/kivio_lab.pem', 'xml/kivio_network.xml'])
  fs.rmSync(dir + 'res/' + file, { force: true })
const xml = fs
  .readFileSync(manifest, 'utf8')
  .replace(' android:networkSecurityConfig="@xml/kivio_network"', '')
const expectedId = process.env.KIVIO_PHONE_BUILD === '1' ? 'app.kivio.mobile.local' : 'app.kivio.mobile'
const build = fs
  .readFileSync(gradle, 'utf8')
  .replace(/applicationId ['"]app\.kivio\.mobile\.lab(?:\.integration)?['"]/, `applicationId "${expectedId}"`)
if (lab) {
  const pem = fs.readFileSync(lab)
  const cert = new X509Certificate(pem)
  if (
    !cert.checkIP('10.0.2.2') ||
    !cert.checkHost('localhost') ||
    Date.parse(cert.validTo) > Date.now() + 3 * 86400000
  )
    throw Error('Unexpected test CA')
  if (!/applicationId ['"]app\.kivio\.mobile(?:\.local)?['"]/.test(build)) throw Error('Invalid app ID')
  fs.writeFileSync(
    gradle,
    build.replace(/applicationId ['"]app\.kivio\.mobile(?:\.local)?['"]/, 'applicationId "app.kivio.mobile.lab.integration"'),
  )
  for (const name of ['raw', 'xml']) fs.mkdirSync(dir + 'res/' + name, { recursive: true })
  fs.writeFileSync(dir + 'res/raw/kivio_lab.pem', cert.toString())
  fs.writeFileSync(
    dir + 'res/xml/kivio_network.xml',
    '<network-security-config><domain-config cleartextTrafficPermitted="false"><domain includeSubdomains="false">10.0.2.2</domain><domain includeSubdomains="false">localhost</domain><trust-anchors><certificates src="@raw/kivio_lab"/></trust-anchors></domain-config></network-security-config>',
  )
  fs.writeFileSync(
    manifest,
    xml.replace('<application ', '<application android:networkSecurityConfig="@xml/kivio_network" '),
  )
} else {
  fs.writeFileSync(gradle, build)
  fs.writeFileSync(manifest, xml)
}
