// The small page shown when the Mac's Keychain won't open the data: asks for the recovery code.
import http from 'node:http';
import crypto from 'node:crypto';

const page = (action, wrong) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Unlock BrickVault</title>
<style>body{font:16px/1.5 -apple-system,sans-serif;color:#1b2a3a;max-width:30rem;margin:18vh auto;padding:0 2rem}h1{font-size:1.6rem}
input{font:600 1.05rem ui-monospace,monospace;width:100%;box-sizing:border-box;padding:.7rem;border:1.5px solid #1b2a3a;border-radius:5px}
button{font:inherit;font-weight:650;background:#1b2a3a;color:#fff;border:0;border-radius:5px;padding:.65rem 1.1rem;margin-top:1rem}.bad{color:#a3180e}</style>
<h1>Type your recovery code</h1><p>Your Mac’s Keychain didn’t open BrickVault’s data. Your data is safe. Type the recovery code you saved, or quit, open BrickVault again and choose Always Allow when your Mac asks.</p>
<form method="post" action="${action}"><input name="code" aria-label="Recovery code" autofocus autocomplete="off" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX">
${wrong ? '<p class="bad" role="alert">That code doesn’t open this data. Check it and try again.</p>' : ''}<button>Unlock</button></form></html>`;

/** Serves the page until `tryCode(code)` says yes. */
export async function askForCode(tryCode) {
  const secret = `/${crypto.randomBytes(16).toString('hex')}`;
  let done; const unlocked = new Promise((r) => { done = r; });
  const server = http.createServer((req, res) => {
    if (req.url !== secret) { res.writeHead(404).end(); return; }
    const send = (html) => res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" }).end(html);
    if (req.method !== 'POST') { send(page(secret, false)); return; }
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1000) req.destroy(); });
    req.on('end', async () => {
      const code = new URLSearchParams(body).get('code') || '';
      if (await tryCode(code)) { send('<!doctype html><title>BrickVault</title>'); done(code); } else send(page(secret, true));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}${secret}`, unlocked, close: () => server.close() };
}
