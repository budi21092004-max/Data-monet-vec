const { Client, GatewayIntentBits, SlashCommandBuilder, MessageFlags, AttachmentBuilder } = require('discord.js');
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname;
const PORT = Number(process.env.PORT || 7009);
const ADMIN_ROLE = process.env.MONET_ADMIN_ROLE_ID || '1533476290403762317';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const skinsPath = path.join(DATA_DIR, 'vec_skins_db.json');
const authPath = path.join(DATA_DIR, 'vec_auth_db.json');
fs.mkdirSync(DATA_DIR, { recursive: true });

const broken = new Set();
function load(file) {
    try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { broken.add(file); console.error(`${file} rusak, pulihkan dari .bak`); }
    return {};
}
function save(file, data) {
    if (broken.has(file)) return false;
    try {
        const text = '{\n' + Object.entries(data).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n') + '\n}';
        fs.writeFileSync(file + '.tmp', text);
        if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
        fs.renameSync(file + '.tmp', file);
        return true;
    } catch (e) { console.error(`Gagal simpan ${file}:`, e); return false; }
}
let skinsDB = load(skinsPath), authDB = load(authPath), skinsRev = Date.now();
for (const k of Object.keys(skinsDB)) if (typeof skinsDB[k] !== 'object' || !skinsDB[k]) skinsDB[k] = { skinId: skinsDB[k] };

const nameKey = n => String(n).toLowerCase().replace(/[\s_]+/g, '_').replace(/^_+|_+$/g, '');
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const cleanToken = t => String(t).toUpperCase().replace(/[^A-Z0-9]/g, '');
const RESERVED = ['__proto__', 'constructor', 'prototype'];

function createToken(nama, adminId) {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const raw = Array.from({ length: 10 }, () => abc[crypto.randomInt(abc.length)]).join('');
    const key = nameKey(nama), old = authDB[key];
    authDB[key] = { nama, tokenHash: sha(raw), tokenExp: Date.now() + TOKEN_TTL_MS, by: adminId };
    if (!save(authPath, authDB)) { if (old) authDB[key] = old; else delete authDB[key]; return null; }
    return raw.slice(0, 5) + '-' + raw.slice(5);
}
function revokeAccess(nama) {
    const key = nameKey(nama), old = authDB[key];
    if (!old) return false;
    delete authDB[key];
    if (save(authPath, authDB)) return true;
    authDB[key] = old;
    return false;
}
function updateMember(nama, patch) {
    const keys = Object.keys(skinsDB).filter(k => nameKey(k) === nameKey(nama));
    const next = Object.assign({}, ...keys.map(k => skinsDB[k]), patch);
    const target = keys.includes(nama) ? nama : (keys[0] || nama);
    if (keys.length === 1 && JSON.stringify(next) === JSON.stringify(skinsDB[target])) return true;
    const copy = { ...skinsDB };
    for (const k of keys) delete copy[k];
    copy[target] = next;
    if (!save(skinsPath, copy)) return false;
    skinsDB = copy; skinsRev++;
    return true;
}

// ===== API Monet =====
const app = express();
app.use(express.json({ limit: '100kb' }));
app.get('/', (req, res) => res.send('VEC Monet OK'));

const fails = new Map();
app.post('/api/skins/activate', (req, res) => {
    const { namaIC, token } = req.body || {};
    const fail = (code, message) => res.status(code).json({ status: 'error', message });
    if (typeof namaIC !== 'string' || typeof token !== 'string') return fail(400, 'Data tidak lengkap');
    const id = nameKey(namaIC), now = Date.now();
    // lewat proxy Railway semua IP terlihat sama, jadi batas percobaan dihitung per nama
    let f = fails.get(id);
    if (!f || f.until < now) f = { n: 0, until: now + 10 * 60 * 1000 };
    if (f.n >= 10) return fail(429, 'Terlalu banyak percobaan, tunggu 10 menit');
    const a = Object.prototype.hasOwnProperty.call(authDB, id) ? authDB[id] : null;
    if (!a || !a.tokenHash || a.tokenExp < now || a.tokenHash !== sha(cleanToken(token))) {
        f.n++; fails.set(id, f);
        return fail(403, 'Token salah, sudah dipakai, atau kedaluwarsa');
    }
    const key = 'vk_' + crypto.randomBytes(24).toString('hex');
    authDB[id] = { nama: a.nama, keyHash: sha(key), by: a.by, activatedAt: now };
    if (!save(authPath, authDB)) { authDB[id] = a; return fail(500, 'Bot gagal menyimpan'); }
    res.json({ status: 'success', key });
});

app.use('/api/skins', (req, res, next) => {
    const k = typeof req.query.k === 'string' ? req.query.k : '';
    const hash = k && sha(k);
    const id = hash && Object.keys(authDB).find(n => authDB[n].keyHash === hash);
    if (!id) return res.status(401).json({ status: 'error', message: 'Akses ditolak' });
    req.monetName = id;
    next();
});
app.get('/api/skins/me', (req, res) => res.json({ status: 'success' }));
app.get('/api/skins/version', (req, res) => res.json({ v: skinsRev }));
app.get('/api/skins', (req, res) => {
    if (req.query.full) return res.json(skinsDB);
    res.json(Object.fromEntries(Object.entries(skinsDB).filter(([, v]) => v.skinId).map(([k, v]) => [k, v.skinId])));
});
app.post('/api/skins', (req, res) => {
    const { namaIC, skinId, toy, toys, cars } = req.body || {};
    const bad = (message, code = 400) => res.status(code).json({ status: 'error', message });
    if (typeof namaIC !== 'string' || !namaIC.trim() || namaIC.length > 64 || RESERVED.includes(namaIC)) return bad('Nama IC tidak valid');
    if (nameKey(namaIC) !== req.monetName) return bad('Hanya bisa mengubah data sendiri', 403);
    const patch = {};
    if (skinId !== undefined) {
        patch.skinId = parseInt(skinId);
        if (!patch.skinId) return bad('skinId tidak valid');
    }
    const toyKeys = ['on', 'var', 'bone', 'px', 'py', 'pz', 'rx', 'ry', 'rz', 'sx', 'sy', 'sz'];
    if (toy !== undefined) {
        patch.toy = Object.fromEntries(toyKeys.map(k => [k, Number(toy?.[k])]));
        if (!Object.values(patch.toy).every(Number.isFinite)) return bad('toy tidak valid');
    }
    if (toys !== undefined) {
        if (!Array.isArray(toys) || toys.length > 4) return bad('toys tidak valid');
        const list = toys.map(t => Object.fromEntries(['s', ...toyKeys].map(k => [k, Number(t?.[k])])));
        if (list.some(t => !Object.values(t).every(Number.isFinite) || t.s < 1 || t.s > 4)) return bad('toys tidak valid');
        patch.toys = list;
    }
    if (cars !== undefined) {
        const entries = Object.entries(cars || {});
        if (typeof cars !== 'object' || entries.length > 40) return bad('cars tidak valid');
        patch.cars = {};
        for (const [model, v] of entries) {
            const id = Number(model), n = Number(v?.[0]), paint = Number(v?.[1]);
            if (![id, n, paint].every(Number.isInteger)) return bad('cars tidak valid');
            patch.cars[id] = [n, paint];
        }
    }
    if (!Object.keys(patch).length) return bad('Data tidak lengkap');
    if (!updateMember(namaIC, patch)) return bad('Gagal menyimpan', 500);
    res.json({ status: 'success' });
});
app.listen(PORT, '0.0.0.0', () => console.log(`API Monet di port ${PORT}, data di ${DATA_DIR}`));

// ===== Discord =====
const namaOpt = o => o.setName('nama').setDescription('Nama IC persis seperti di game').setRequired(true).setMaxLength(24);
const commands = [
    new SlashCommandBuilder().setName('tokenmonet').setDescription('Buat token aktivasi Monet').addStringOption(namaOpt),
    new SlashCommandBuilder().setName('cabutmonet').setDescription('Cabut akses Monet').addStringOption(namaOpt),
    new SlashCommandBuilder().setName('importmonet').setDescription('Salin data dari bot utama')
        .addAttachmentOption(o => o.setName('file').setDescription('vec_auth_db.json atau vec_skins_db.json').setRequired(true)),
    new SlashCommandBuilder().setName('backupmonet').setDescription('Ambil file data bot ini'),
].map(c => c.toJSON());

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
client.once('clientReady', async () => {
    for (const guild of client.guilds.cache.values()) await guild.commands.set(commands).catch(console.error);
    console.log(`Bot siap: ${client.user.tag}`);
});
client.on('guildCreate', g => g.commands.set(commands).catch(console.error));

client.on('interactionCreate', async i => {
    if (!i.isChatInputCommand()) return;
    try {
        await i.deferReply({ flags: MessageFlags.Ephemeral });
        if (!i.member?.roles?.cache?.has(ADMIN_ROLE)) return await i.editReply('❌ Khusus Admin Monet.');

        if (i.commandName === 'backupmonet') {
            const files = [authPath, skinsPath].filter(f => fs.existsSync(f)).map(f => new AttachmentBuilder(f));
            return await i.editReply(files.length ? { content: 'Data Monet:', files } : 'Belum ada data.');
        }
        if (i.commandName === 'importmonet') {
            const file = i.options.getAttachment('file');
            const isAuth = /auth/i.test(file.name), isSkins = /skins/i.test(file.name);
            if (isAuth === isSkins || file.size > 2_000_000) return await i.editReply('❌ Kirim vec_auth_db.json atau vec_skins_db.json.');
            const data = await (await fetch(file.url)).json();
            if (!data || typeof data !== 'object' || Array.isArray(data)) return await i.editReply('❌ Isi file tidak valid.');
            if (isAuth && !Object.values(data).every(v => v && typeof v === 'object' && (v.keyHash || v.tokenHash))) return await i.editReply('❌ Bukan data akses Monet.');
            const target = isAuth ? authPath : skinsPath;
            broken.delete(target);
            if (!save(target, data)) return await i.editReply('❌ Gagal menyimpan.');
            if (isAuth) authDB = data; else { skinsDB = data; skinsRev = Date.now(); }
            return await i.editReply(`✅ ${Object.keys(data).length} data disalin.`);
        }

        const nama = i.options.getString('nama').trim();
        if (!/^[A-Za-z0-9_ .\[\]]{3,24}$/.test(nama) || !nameKey(nama) || RESERVED.includes(nameKey(nama))) return await i.editReply('❌ Nama IC tidak valid.');
        if (i.commandName === 'cabutmonet') return await i.editReply(revokeAccess(nama) ? `✅ Akses **${nama}** dicabut.` : `❌ **${nama}** tidak punya akses.`);
        const token = createToken(nama, i.user.id);
        await i.editReply(token ? `🔑 Token Monet untuk **${nama}**:\n\`\`\`${token}\`\`\`\nSekali pakai, berlaku 24 jam.` : '❌ Gagal menyimpan token.');
    } catch (e) {
        console.error(e);
        await i.editReply('❌ Command gagal. Cek log.').catch(() => {});
    }
});

if (!process.env.DISCORD_TOKEN) console.error('DISCORD_TOKEN belum diisi di Variables.');
else client.login(process.env.DISCORD_TOKEN).catch(e => console.error('Login gagal:', e.message));
