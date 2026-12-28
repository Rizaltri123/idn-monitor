// Perintah admin di server: node manage.js add-user <nama> [--admin] | reset-password <nama> | users | backup <file>
const path = require('path');
const fs = require('fs');
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
const store = require('./store')(process.env.DATA_FILE || path.join(__dirname, 'data', 'network.db'), require('./seed'));
const auth = require('./auth')(store.sql);
const [cmd, arg, flag] = process.argv.slice(2);

let piped;
function ask(label) {
  if (!process.stdin.isTTY) { piped ??= fs.readFileSync(0, 'utf8').split(/\r?\n/); return Promise.resolve(piped.shift() ?? ''); }
  return new Promise(res => {
    process.stdout.write(label);
    let v = '';
    const on = d => {
      for (const c of d.toString('utf8')) {
        if (c === '\r' || c === '\n') { process.stdin.off('data', on).setRawMode(false).pause(); process.stdout.write('\n'); return res(v); }
        if (c === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (c === '\u007f' || c === '\b') v = v.slice(0, -1); else v += c;
      }
    };
    process.stdin.setRawMode(true).resume().on('data', on);
  });
}
async function newPassword() {
  const a = await ask('Password (tidak terlihat saat diketik, minimal 10 karakter): ');
  if (a !== await ask('Ulangi password: ')) throw new Error('Password tidak sama');
  return a;
}
(async () => {
  if (cmd === 'add-user' && arg) { await auth.add(arg, await newPassword(), flag === '--admin'); console.log(`Pengguna ${arg} dibuat.`); }
  else if (cmd === 'reset-password' && arg) { await auth.setPassword(arg, await newPassword()); console.log(`Password ${arg} diganti.`); }
  else if (cmd === 'users') auth.list().forEach(u => console.log(u.name + (u.admin ? ' (admin)' : '')));
  else if (cmd === 'backup' && arg) {
    if (fs.existsSync(arg)) throw new Error('File tujuan sudah ada');
    store.sql.prepare('VACUUM INTO ?').run(path.resolve(arg)); console.log(`Backup disimpan: ${path.resolve(arg)}`);
  } else { console.log('Perintah: add-user <nama> [--admin] | reset-password <nama> | users | backup <file>'); process.exitCode = 1; }
})().catch(e => { console.error('Gagal: ' + e.message); process.exitCode = 1; });
