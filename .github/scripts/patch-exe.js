'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

function parseVersion(rawVersion) {
  const cleaned = String(rawVersion || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0];
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    throw new Error(`Invalid version "${rawVersion}"; expected semver like 0.2.3 or v0.2.3`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  for (const [label, val] of [
    ['major', major],
    ['minor', minor],
    ['patch', patch],
  ]) {
    if (!Number.isInteger(val) || val < 0 || val > 65535) {
      throw new Error(`Version component ${label}=${val} out of uint16 range`);
    }
  }
  return {
    major,
    minor,
    patch,
    versionStr: `${major}.${minor}.${patch}.0`,
  };
}

async function main() {
  const [exePath, icoPath, rawVersion, toolsDir] = process.argv.slice(2);
  if (!exePath || !icoPath || !rawVersion || !toolsDir) {
    console.error('Usage: node patch-exe.js <exePath> <icoPath> <version> <toolsDir>');
    process.exit(1);
  }
  if (!fs.existsSync(exePath)) {
    throw new Error(`Executable not found: ${exePath}`);
  }
  if (!fs.existsSync(icoPath)) {
    throw new Error(`Icon file not found: ${icoPath}`);
  }

  const toolsPkg = path.join(path.resolve(toolsDir), 'package.json');
  if (!fs.existsSync(toolsPkg)) {
    throw new Error(`Tools package.json not found: ${toolsPkg}`);
  }

  const { major, minor, patch, versionStr } = parseVersion(rawVersion);
  const req = createRequire(toolsPkg);
  const { NtExecutable, NtExecutableResource, Resource, Data } = await req('resedit/cjs').load();

  const exeBuf = fs.readFileSync(exePath);
  const icoBuf = fs.readFileSync(icoPath);

  const exe = NtExecutable.from(exeBuf, { ignoreCert: true });
  const res = NtExecutableResource.from(exe);

  const iconGroups = Resource.IconGroupEntry.fromEntries(res.entries);
  const primaryGroup =
    iconGroups.find(g => g.id === 'IDR_MAINFRAME') ||
    iconGroups[0] || { id: 1, lang: 1033 };

  const iconFile = Data.IconFile.from(icoBuf);
  if (!iconFile.icons.length) {
    throw new Error(`Icon file contains no entries: ${icoPath}`);
  }
  const expectedIconCount = iconFile.icons.length;
  const expectedSizes = iconFile.icons.map((_, idx) => icoBuf.readUInt32LE(6 + idx * 16 + 8));

  Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    primaryGroup.id,
    primaryGroup.lang,
    iconFile.icons.map(item => item.data)
  );

  const versions = Resource.VersionInfo.fromEntries(res.entries);
  if (!versions.length) {
    throw new Error(`No VersionInfo resource found in ${exePath}`);
  }
  const ver = versions[0];
  const langEntry = ver.getAllLanguagesForStringValues()[0] || { codepage: 1200, lang: 1033 };
  ver.setFileVersion(major, minor, patch, 0, langEntry.lang);
  ver.setProductVersion(major, minor, patch, 0, langEntry.lang);
  ver.setStringValues(langEntry, {
    CompanyName: '',
    CompanyShortName: '',
    FileDescription: 'Crave Saga',
    FileVersion: versionStr,
    InternalName: 'CraveSaga',
    LegalCopyright: '',
    OriginalFilename: 'CraveSaga.exe',
    ProductName: 'Crave Saga',
    ProductShortName: 'Crave Saga',
    ProductVersion: versionStr,
    LastChange: '',
  });
  ver.outputToResourceEntries(res.entries);

  res.outputResource(exe);
  const generated = Buffer.from(exe.generate());
  fs.writeFileSync(exePath, generated);

  // Independent verification pass reading back the written binary
  const patchedBuf = fs.readFileSync(exePath);
  assert.strictEqual(patchedBuf.subarray(0, 2).toString('ascii'), 'MZ', 'Missing MZ header');

  const verifyExe = NtExecutable.from(patchedBuf);
  const verifyRes = NtExecutableResource.from(verifyExe);

  const verifyGroups = Resource.IconGroupEntry.fromEntries(verifyRes.entries);
  const verifyGroup = verifyGroups.find(
    g => g.id === primaryGroup.id && g.lang === primaryGroup.lang
  );
  assert.ok(verifyGroup, `Patched icon group ${primaryGroup.id} not found`);
  assert.strictEqual(verifyGroup.icons.length, expectedIconCount, 'Icon entry count mismatch');
  assert.strictEqual(verifyGroup.icons[0].bitCount, 32, 'Primary icon entry must be 32bpp');
  assert.strictEqual(
    verifyGroup.icons[0].dataSize,
    expectedSizes[0],
    'Primary icon data size mismatch'
  );
  assert.strictEqual(
    verifyGroup.getIconItemsFromEntries(verifyRes.entries).length,
    expectedIconCount,
    'RT_ICON entries missing for icon group'
  );

  const verifyVersions = Resource.VersionInfo.fromEntries(verifyRes.entries);
  assert.strictEqual(verifyVersions.length, 1, 'Expected one VersionInfo resource');
  const verifyVer = verifyVersions[0];
  const verifyLang = verifyVer.getAllLanguagesForStringValues()[0];
  const vals = verifyVer.getStringValues(verifyLang);

  assert.strictEqual(vals.FileDescription, 'Crave Saga');
  assert.strictEqual(vals.ProductName, 'Crave Saga');
  assert.strictEqual(vals.OriginalFilename, 'CraveSaga.exe');
  assert.strictEqual(vals.InternalName, 'CraveSaga');
  assert.strictEqual(vals.FileVersion, versionStr);
  assert.strictEqual(vals.ProductVersion, versionStr);

  console.log(`PE patch and verification OK (${exePath}, version ${versionStr})`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
