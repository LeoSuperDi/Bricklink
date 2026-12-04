// Self-updater: checks GitHub Releases for a newer build, downloads it and swaps the app in place.
// Works without Apple code signing (which electron-updater needs on macOS) by replacing the .app bundle ourselves.
import { app, dialog, shell, BrowserWindow } from 'electron';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const run = promisify(execFile);
const REPO = 'LeoSuperDi/Bricklink';
const RELEASES = `https://github.com/${REPO}/releases`;
let busy = false;

export function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

async function latestRelease() {
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'BrickVault-updater' },
  });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  return r.json();
}

// The running bundle, e.g. /Applications/BrickVault.app
function bundlePath() {
  const exe = app.getPath('exe');
  const i = exe.indexOf('.app/');
  return i < 0 ? null : exe.slice(0, i + 4);
}

function win() { return BrowserWindow.getAllWindows()[0] || null; }

async function ask(opts) { const w = win(); return w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts); }

export async function checkForUpdates({ manual = false } = {}) {
  if (busy || !app.isPackaged || process.platform !== 'darwin') {
    if (manual && !app.isPackaged) await ask({ message: 'Updates only work in the installed app.' });
    return;
  }
  busy = true;
  try {
    const rel = await latestRelease();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    const current = app.getVersion();
    if (!latest || !newer(latest, current)) {
      if (manual) await ask({ message: 'BrickVault is up to date.', detail: `You have version ${current}.` });
      return;
    }
    const asset = (rel.assets || []).find((a) => a.name === `BrickVault-${latest}-${process.arch}-mac.zip`);
    const app_ = bundlePath();
    const canSwap = app_ && !/AppTranslocation|^\/Volumes\//.test(app_) && writable(path.dirname(app_));
    if (!asset || !canSwap) {
      const { response } = await ask({
        message: `BrickVault ${latest} is available`,
        detail: `You have ${current}. ${!canSwap ? 'Move BrickVault into your Applications folder so it can update itself. ' : ''}Download it from the releases page?`,
        buttons: ['Open Download Page', 'Later'], defaultId: 0, cancelId: 1,
      });
      if (response === 0) shell.openExternal(`${RELEASES}/latest`);
      return;
    }
    const { response } = await ask({
      message: `BrickVault ${latest} is available`,
      detail: `You have ${current}. BrickVault will download the update (about ${Math.round(asset.size / 1e6)} MB), then restart. Your collection is kept.`,
      buttons: ['Update and Restart', 'Later'], defaultId: 0, cancelId: 1,
    });
    if (response !== 0) return;
    await install(asset, app_);
  } catch (e) {
    if (manual) await ask({ type: 'warning', message: 'Could not check for updates', detail: String(e?.message || e) });
  } finally {
    busy = false;
    win()?.setProgressBar(-1);
  }
}

function writable(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
}

async function install(asset, target) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brickvault-update-'));
  const zip = path.join(dir, 'update.zip');
  const r = await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'BrickVault-updater' } });
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`);
  const total = Number(r.headers.get('content-length')) || asset.size || 0;
  let got = 0;
  const body = Readable.fromWeb(r.body);
  body.on('data', (c) => { got += c.length; if (total) win()?.setProgressBar(got / total); });
  await pipeline(body, fs.createWriteStream(zip));
  if (total && got < total) throw new Error('The download was cut off. Try again.');

  const out = path.join(dir, 'new');
  await run('/usr/bin/ditto', ['-x', '-k', zip, out]);
  const fresh = path.join(out, 'BrickVault.app');
  if (!fs.existsSync(fresh)) throw new Error('The update did not contain BrickVault.app');
  await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', fresh]).catch(() => {});

  // Swap after we quit: wait for this process to exit, move the new bundle in, relaunch.
  const script = path.join(dir, 'swap.sh');
  fs.writeFileSync(script, `#!/bin/sh
while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done
OLD="$2.old-$$"
if mv "$2" "$OLD" && mv "$1" "$2"; then rm -rf "$OLD"; else [ -d "$OLD" ] && mv "$OLD" "$2"; fi
open "$2"
rm -rf "$3"
`);
  spawn('/bin/sh', [script, fresh, target, dir], { detached: true, stdio: 'ignore' }).unref();
  app.quit();
}

export function startUpdateChecks() {
  setTimeout(() => checkForUpdates(), 5000);
  setInterval(() => checkForUpdates(), 6 * 60 * 60 * 1000);
}
