'use strict';

function isNewerVersion(candidate, installed) {
  const current = installed.split(/[.-]/).map(Number);
  const next = candidate.split(/[.-]/).map(Number);
  for (let i = 0; i < next.length; i++) {
    if (next[i] !== current[i]) return next[i] > current[i];
  }
  return false;
}

async function findUpdate(installed) {
  const repo = 'chackl1990/syno-simple-usb-mirror';
  const releases = `https://github.com/${repo}/releases`;
  let release;
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    release = await response.json();
  } catch {
    // Offline clients must still be able to manage backups.
    return null;
  }
  if (release?.prerelease !== false || release.draft !== false || !Array.isArray(release.assets)) return null;
  const tag = /^v?(\d+\.\d+\.\d+)(?:-(\d+))?$/.exec(release.tag_name);
  if (!tag) return null;

  // Release tags may omit the DSM build number. The package filename includes it.
  let update = null;
  for (const asset of release.assets) {
    if (asset?.state !== 'uploaded') continue;
    const spk = /^synosimpleusbmirror-(\d+\.\d+\.\d+)-(\d+)-noarch\.spk$/.exec(asset.name);
    if (!spk || spk[1] !== tag[1] || (tag[2] && Number(tag[2]) !== Number(spk[2]))) continue;
    const version = `${spk[1]}-${spk[2]}`;
    if (isNewerVersion(version, update?.version ?? installed)) {
      update = {
        version,
        page: `${releases}/tag/${release.tag_name}`,
        download: `${releases}/download/${release.tag_name}/${asset.name}`,
      };
    }
  }
  return update;
}
